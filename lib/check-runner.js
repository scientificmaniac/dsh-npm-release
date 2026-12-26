/**
 * 十项发布前检查。
 *
 * 每一项都对应一次真实浪费，所以这里的顺序也是「先便宜的、先能确定原因的」：
 *
 * | # | 检查 | 不检查的代价 |
 * |---|---|---|
 * | 1 | 版本与元数据 | 已发布版本不能覆盖，只能提版本重发 |
 * | 2 | 凭据形态 | `Bearer <新token>` 报的是「非法 HTTP 头值」，把人引向网络问题 |
 * | 3 | 凭据包级 scope | `403 ... these credentials` 完全指错方向 |
 * | 4 | 注册源 | 镜像源发布必然失败，且报错与真实原因无关 |
 * | 5 | 代理可用性 | 端口在听、TLS 失败、请求静默超时 |
 * | 6 | 缓存可写 | 沙箱下连 `npm pack --dry-run` 都 EPERM，日志也写不出来 |
 * | 7 | 打包内容 | 该在的不在（`files` 漏项），不该在的在（宣传图进包） |
 * | 8 | registry 上是否已被占用 | 抢到别人的包名才发现 |
 * | 9 | 2FA 必要性 | 不带凭据会 401；带上凭据可查 `tfa.mode`，据此预判发布会否被要求授权 |
 * | 10 | 内容泄露 | 本机路径、账号、凭据进了公开包；版本一旦发布就无法覆盖 |
 *
 * @module dsh-npm-release/lib/check-runner
 */

import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  OFFICIAL_REGISTRY,
  fetchAccountAuth,
  inspectTokenScopes,
  isMirrorRegistry,
} from './credentials.js'
import { scanForLeaks } from './leak-check.js'
import { probeProxy } from './proxy.js'
import { inspectQuality, checkPacklist, checkVersion, formatBytes, readManifest, summarizePackList } from './package-check.js'
import { fetchPackageState } from './registry.js'
import { checkCache, createRunEnv, locateNpm, runCommand, tempRoot } from './npm-run.js'
import { reason, sortFindings } from './reason.js'

import semver from 'semver'
import { resolveSettings, displayUrl, redact } from './config.js'
import { inspectArchive } from './archive.js'
import { gitState } from './release.js'

/**
 * 扫描「真正会进 tgz 的文件」里有没有敏感信息。
 *
 * 关键点是**以打包清单为准**，而不是递归扫整个目录：
 * 目录里可能有 .env、.npmrc、测试数据，那些不会进包，扫它们只会淹没真正的问题；
 * 反过来，`files` 之外但被 npm 默认包含的 README/package.json 恰恰是泄露高发区，
 * 只看 `files` 又会漏掉它们。真实打包清单同时解决这两头。
 *
 * @param options - 包目录与第 7 项得到的打包摘要。
 * @returns 扫描结果，附 `scanned` 表示实际读取了多少个文件。
 */
export async function scanPackagedLeaks({ dir, packSummary }) {
  const paths = Array.isArray(packSummary?.files) ? packSummary.files.map((entry) => entry.path) : []
  if (paths.length === 0) {
    return { ok: true, findings: [], errorCount: 0, warnCount: 0, scanned: 0 }
  }
  const files = []
  for (const relative of paths) {
    try {
      // 统一按 utf8 读；二进制文件在 scanForLeaks 里按后缀跳过，
      // 这里即使读出乱码也不会命中任何规则。
      const content = await readFile(path.join(dir, relative), 'utf8')
      files.push({ path: relative, content })
    } catch {
      // 单个文件读不到不应让整项检查失败。
    }
  }
  const result = scanForLeaks(files)
  return { ...result, scanned: files.length }
}

/**
 * 执行全部发布前检查。
 *
 * @param options - 包目录、registry、代理覆盖、各类超时、跳过的检查。
 * @returns 结构化检查报告。
 */
export async function runChecks({
  dir,
  registry, settings, signal, budgets, packResult: prepared, checkRemote = false, gitRemote,
  proxy: proxyOverride,
  proxyProbeUrl,
  timeoutMs = 60000, networkTimeoutMs = 15000,
  verifyPackageName = true,
  skip = [],
} = {}) {
  const skipSet = new Set(Array.isArray(skip) ? skip : [])
  const findings = []
  const facts = {}
  const startedAt = Date.now()

  // —— 1. 清单与版本 ——
  let manifest
  let manifestError
  try {
    const result = await readManifest(dir)
    manifest = result.manifest
    facts.manifestPath = result.file
  } catch (error) {
    manifestError = reason('manifest', error.message, '确认传入的是包含 package.json 的包目录。')
    findings.push({ level: 'error', code: 'manifest-unreadable', message: manifestError.message })
  }

  const name = typeof manifest?.name === 'string' ? manifest.name : undefined
  settings ??= await resolveSettings({ dir, manifest, args: { registry, proxy: proxyOverride } })
  registry = settings.registry
  proxyOverride = settings.proxy
  const { network } = settings
  facts.authMode = settings.authMode
  if (!network.tls.rejectUnauthorized) findings.push({ level: 'warn', code: 'tls-disabled', message: 'strict-ssl=false，未验证服务器证书。' })
  if (settings.mirrorIgnored) findings.push({ level: 'info', code: 'mirror-ignored', message: `忽略安装镜像，发布目标为 ${registry}` })
  facts.name = name
  facts.requestedRegistry = registry
  facts.registryIsMirror = isMirrorRegistry(registry)

  if (manifest !== undefined) {
    const versionCheck = await checkVersion({ dir, manifest })
    facts.version = versionCheck.version
    findings.push(...versionCheck.findings)

    const packCheck = await checkPacklist({ dir, manifest })
    findings.push(...packCheck.findings)

    const git = await gitState(dir, versionCheck.version, checkRemote, signal, gitRemote)
    facts.gitTag = git
    if (git?.dirty) findings.push({ level: 'warn', code: 'git-dirty', message: '工作树存在未提交变更。' })
    if (git?.exists) findings.push({ level: 'warn', code: git.matches ? 'git-tag-exists' : 'git-tag-mismatch',
      message: `${git.tag} ${git.matches ? '已指向 HEAD' : '指向其它提交'}` })
    if (checkRemote && git?.remote !== 'matches') findings.push({ level: 'warn', code: 'git-remote-tag',
      message: `远端 tag ${git.tag} 状态 ${git.remote ?? 'unknown'}` })
  }

  // —— 4. 注册源 ——
  if (facts.registryIsMirror) {
    findings.push({
      level: 'error',
      code: 'registry-mirror',
      message: `${registry} 是镜像源，不能用于发布。镜像适合装包，不承载登录态。`,
    })
  }

  // —— 2/3. 凭据 ——
  if (!skipSet.has('credentials')) {
    const shape = settings.tokenShape
    facts.credentials = { authMode: settings.authMode, shape: shape?.shape }
    if (shape && !shape.ok) findings.push({ level: 'error', code: 'token-shape', message: shape.reason })
    if (settings.unbound) findings.push({ level: 'warn', code: 'credential-unbound', message: '目标源与插件配置的可信源不同，未转发环境或 DSH 凭据。请配置该路径专属的 npmrc 凭据。' })
    if (settings.authMode === 'none' && !settings.unbound) findings.push({ level: 'warn', code: 'token-absent', message: '未找到目标源凭据。CI 可使用 OIDC。' })
    if (shape?.ok && registry === OFFICIAL_REGISTRY) {
      const scopeReport = await inspectScopes({ dir, registry, packageName: name, settings, signal, networkTimeoutMs })
      facts.tokenScopes = scopeReport
      if (scopeReport?.available !== true) {
        // 读不到 token 列表 ≠ token 不能发布。这一区分很重要：granular token
        // 只给 package:write 时读列表就 401，但它照样能发。
        //
        // 但「401 且带了凭据」是另一回事：那是凭据本身无效，发布必然失败。
        // 这时不能再说「不影响发布」（第 9 项也会独立报一次 token-invalid），
        // 所以只保留阻断项，不再附这条容易误导的 info。
        if (scopeReport?.unauthorized !== true) {
          findings.push({
            level: 'info',
            code: 'scopes-unknown',
            message: scopeReport?.error ?? '无法读取 token 的权限范围。',
          })
        }

        // 关键修正：`token list` 拿 401 有两种截然不同的原因，旧实现一律归成
        // 「没有读列表的权限，但不影响发布」——这条说辞只在**带凭据被拒 403** 时成立。
        // 真正拿到 401 Unauthorized 时，token 多半已失效（吊销、过期、被删除），
        // 此时发布必然失败，而 check 却返回 ok:true。本机就撞到过：删包时 token 一并失效，
        // check 全绿、publish 直接 401。
        if (scopeReport?.unauthorized === true) {
          findings.push({
            level: 'error',
            code: 'token-invalid',
            message: '这条 token 被 registry 判为无效（HTTP 401 Unauthorized），不是「没有读 token 列表的权限」。'
              + '吊销、过期、或在网页上删除当时都可能造成它失效。此时发布必然失败，先重新登录：`npm login`。',
          })
        }
      } else if (scopeReport.blockingAll !== undefined && name !== undefined) {
        // 只有「每一条可写 token 的 scope 都不含这个包」才是必然 403。
        // 列表里出现别的包的 token（例如只授权了另一个包）本身不是问题。
        findings.push({
          level: 'error',
          code: 'token-scope',
          message: `账号下 ${scopeReport.tokens.filter((token) => token.canWrite).length} 条可写 token，没有一条的包范围包含 ${name}`
            + `（例如「${scopeReport.blockingAll.name ?? '未命名'}」的 scope 是 ${formatScopes(scopeReport.blockingAll)}）。`
            + '这正是 `403 You may not perform that action with these credentials` 的真实原因。',
        })
      } else if (scopeReport.covering === undefined && name !== undefined) {
        findings.push({
          level: 'warn',
          code: 'token-scope-unknown',
          message: `token 列表里没有可写 token，无法核对 ${name} 的包范围。发布是否成功只能看实际响应。`,
        })
      } else if (scopeReport.covering !== undefined && scopeReport.covering.coversAllPackages !== true) {
        // 有覆盖，但覆盖它的那条不是「全包」token——本机到底用哪一条无法从打码列表反推，
        // 所以只能说「存在一条能覆盖的」，不能说「你正在用的就是它」。
        findings.push({
          level: 'info',
          code: 'token-scope-partial',
          message: `有一条可写 token「${scopeReport.covering.name ?? '未命名'}」的包范围包含 ${name}（全包 token 也可能存在）。`
            + '`.npmrc` 里只存了一条凭据且列表接口打码，无法反推本机正在用哪一条；发布时若 403 再回来核对。',
        })
      }
    }
  }

  // —— 5. 代理 ——
  if (!skipSet.has('proxy')) {
    const proxy = displayUrl(proxyOverride)
    const resolved = { source: 'config' }
    const probe = await probeProxy({ url: proxyProbeUrl ?? registry + '/-/ping', proxy: proxyOverride,
      signal, tls: network.tls, retries: 0, timeoutMs: Math.min(timeoutMs, networkTimeoutMs) })
    facts.proxy = { url: proxy, source: resolved.source, probe }
    if (probe.ok !== true) {
      findings.push({
        level: 'error',
        code: `proxy-${probe.category}`,
        message: buildProxyMessage(proxy, resolved, probe),
      })
    } else if (probe.flaky === true) {
      // 重试后才通，说明网络不稳。不当成错误，但必须说出来——
      // 否则下一次发布超时会被当成插件的问题。
      findings.push({
        level: 'warn',
        code: 'proxy-flaky',
        message: `网络在重试后才连通（第 ${probe.attempts.length} 次尝试成功，共 ${probe.elapsedMs} ms）。代理可能不稳，发布时若超时先怀疑它，不要重发。`,
      })
    }
  }

  if (!skipSet.has('cache')) {
    try {
      const probe = await checkCache(dir, settings.cacheDir)
      await rm(probe, { recursive: true, force: true })
      facts.cache = { dir: path.dirname(probe), writable: true }
    } catch (error) {
      findings.push({ level: 'error', code: 'cache-unwritable', message: error.message })
    }
  }

  // —— 7. 真实打包清单 ——
  if (!skipSet.has('pack')) {
    const packResult = prepared ?? await previewPack({ dir, settings, signal, timeoutMs })
    facts.pack = packResult.summary
    if (packResult.error !== undefined) {
      findings.push({
        level: 'error',
        code: 'pack-failed',
        detail: packResult.error,
        message: `npm pack --dry-run 失败：${packResult.error}`,
      })
    } else if (packResult.summary !== undefined) {
      const summary = packResult.summary
      if (summary.missing !== undefined && summary.missing.length > 0) {
        findings.push({
          level: 'error',
          code: 'pack-missing',
          detail: summary.missing.join(', '),
          message: `npm 报告打包缺文件：${summary.missing.join(', ')}`,
        })
      }
      if (summary.heavy !== undefined && summary.heavy.length > 0) {
        const top = summary.heavy[0]
        findings.push({
          level: 'warn',
          code: 'pack-heavy',
          detail: `${summary.heavy.length} files over 256 KB · ${top.path} · ${formatBytes(top.size)}`,
          message: `包里有 ${summary.heavy.length} 个超过 ${formatBytes(256 * 1024)} 的文件，最大的是 ${top.path}（${formatBytes(top.size)}）。`
            + 'README 里的图片可以从仓库加载，放进包只会让每次安装都多下一份。',
        })
      }
      if (typeof summary.size === 'number' && summary.size > 5 * 1024 * 1024) {
        findings.push({
          level: 'warn',
          code: 'pack-large',
          message: `打包后 ${formatBytes(summary.size)}，超过 5 MB 的包会明显拖慢安装。`,
        })
      }
    }
  }

  if (manifest) {
    let npmVersion
    if (manifest.engines?.npm) {
      const npm = await locateNpm()
      npmVersion = (await runCommand({ command: npm.command, args: [...npm.prefixArgs, '--version'], cwd: dir, signal, timeoutMs })).stdout.trim()
    }
    findings.push(...inspectQuality(manifest, facts.pack, { budgets, npmVersion }))
  }
  // —— 8. registry 上的占用情况 ——
  if (verifyPackageName && name !== undefined && !skipSet.has('registry')) {
    const state = await fetchPackageState({ registry, name, network, signal, timeoutMs: Math.min(timeoutMs, networkTimeoutMs) })
    facts.registry = {
      state: state.state,
      error: state.error,
      latest: state.latest,
      unpublishedAt: state.unpublishedAt,
      versions: state.versions.slice(-10),
      versionCount: state.versions.length,
    }
    if (state.state === 'not-visible') {
      findings.push({ level: 'error', code: 'registry-processing', message: '源仍在处理请求（HTTP 202），请稍后核验，暂勿重发。' })
    } else if (state.state === 'unknown') {
      findings.push({ level: 'warn', code: 'registry-unknown', message: `无法查询 registry：${state.error ?? '未知原因'}` })
    } else if (state.state === 'package-absent') {
      findings.push({
        level: 'info',
        code: 'registry-new-package',
        message: `${name} 在 registry 上还不存在——这是首次发布。确认这个名字你确实要占用。`,
      })
    } else if (state.state === 'unpublished') {
      // unpublish 之后仍返回 200，但没有任何可用版本。这不是「首次发布」，
      // 包名依然被占着；发布是可行的，不需要改名字。
      findings.push({
        level: 'info',
        code: 'registry-unpublished',
        message: `${name} 曾经发布过，当前没有可安装版本（unpublish 于 ${state.unpublishedAt ?? '未知时间'}）。`
          + '请核对下架时间和版本是否允许复用。',
      })
    } else if (state.placeholderOnly === true) {
      // 真实踩过的判断陷阱：刚 PUT 202 之后，registry 上只有 npm 自己建的
      // 0.0.0-stage 占位符，latest 也指向它。看起来像「包名被别人占了」，
      // 实际是「上一次发布还没传播完」。
      findings.push({
        level: 'info',
        code: 'registry-placeholder-only',
        message: `${name} 在 registry 上目前只有 npm 的占位版本 ${state.latest ?? '0.0.0-stage'}`
          + '（Temporary package placeholder for staged publishing）。这是 npm 为正在传播的发布预建的 stub，'
          + '不是别人抢注了包名，也不是你的版本已存在。稍等片刻再查一次即可。',
      })
    } else if (facts.version !== undefined) {
      if (state.versions.includes(facts.version)) {
        findings.push({
          level: 'error',
          code: 'version-already-published',
          message: `${name}@${facts.version} 已经发布过了。npm 不允许覆盖，必须提升版本号。`,
        })
      } else if (state.latest !== undefined && compareVersions(facts.version, state.latest) < 0) {
        findings.push({
          level: 'warn',
          code: 'version-older-than-latest',
          message: `待发布版本 ${facts.version} 低于 registry 上的 latest ${state.latest}。显式指定 latest 可能回退默认版本。`,
        })
      }
    }
  }

  // —— 9. 账号认证状态（2FA） ——
  //
  // 这条曾经被误判成「查不到」：当时隔离了 userconfig 却没继承 token，请求裸奔拿到 401，
  // 于是被读成「granular token 没有读用户资料的权限」。带上凭据后这个接口返回 200，
  // 响应里直接有 tfa.mode。所以现在如实去查，查不到时也要说清是哪一种查不到。
  if (!skipSet.has('auth') && !skipSet.has('credentials') && registry === OFFICIAL_REGISTRY && settings.tokenShape?.ok) {
    const { token } = settings
    const auth = await fetchAccountAuth({ registry, network, signal, timeoutMs: Math.min(timeoutMs, networkTimeoutMs) })
    facts.account = auth
    if (auth.ok === true) {
      findings.push({
        level: 'info',
        code: 'tfa-mode',
        message: `账号 ${auth.username ?? '(未知)'} 的 2FA 模式：${auth.mode ?? '未启用'}。${auth.implication}`,
      })
    } else {
      // 401 且确实带了凭据 = 凭据无效，这是**阻断项**而不是「查不到」。
      // 旧实现把它归成 info「没有读用户资料的权限，或已失效」，两件事并列，
      // 于是使用者会以为「多半只是没权限，不影响发布」，而实际上发布会 401。
      const tokenWasSent = typeof token === 'string' && token.length > 0
      const invalidToken = auth.status === 401 && tokenWasSent
      // 第 3 项已经报过同一个结论时不再重复：两项查到的是同一件事，
      // 报告里出现两条一样的阻断只会稀释它。
      if (invalidToken && facts.tokenScopes?.unauthorized === true) {
        // 跳过：第 3 项已给出 token-invalid。
      } else {
        findings.push({
          level: invalidToken ? 'error' : 'info',
          code: invalidToken ? 'token-invalid' : 'tfa-unreadable',
          message: invalidToken
            ? '凭据被 registry 判为无效（HTTP 401）。这不是「granular token 没有读用户资料的权限」，'
              + '而是 token 本身已失效——吊销、过期、或在网页上删除包的同时被删除都可能造成。'
              + '先重新登录（`npm login`），否则后续每一步都会 401。'
            : (auth.error ?? '无法查询账号认证状态。'),
        })
      }
    }
  }

  // —— 10. 内容泄露 ——
  //
  // 这一项是事后补的，代价很真实：v1.0.0 与 v1.0.1 都上线之后才发现 README 的示例输出里
  // 带着主目录、项目绝对路径、代理端口、账号名与邮箱域名。前面九项一条都没覆盖它，
  // 而 npm 不允许覆盖已发布版本——泄露发出去就只能 unpublish 或提版本重发。
  //
  // 顺序放在最后是有意的：它需要知道「哪些文件真的会进包」，
  // 而那正是第 7 项（真实打包清单）的结果。
  if (!skipSet.has('leak')) {
    const leak = prepared?.leak ?? await scanPackagedLeaks({ dir, packSummary: facts.pack })
    facts.leak = { ok: leak.ok, errorCount: leak.errorCount, warnCount: leak.warnCount, scanned: leak.scanned }
    for (const entry of leak.findings) {
      findings.push({
        level: entry.level,
        code: entry.code,
        detail: entry.file ? [entry.file, entry.line].filter(Boolean).join(':') : entry.detail,
        message: `${entry.message}\n  ${entry.why}`,
      })
    }
    if (leak.scanned === 0) {
      findings.push({
        level: 'info',
        code: 'leak-not-scanned',
        message: '没能拿到真实的打包文件清单，因此跳过了内容泄露扫描。'
          + '这一项检查的是「会不会把你的本机信息发到公开 registry」，发布前值得单独确认一次。',
      })
    }
  }

  const sorted = sortFindings(findings)
  return {
    ok: sorted.every((entry) => entry.level !== 'error'),
    name,
    version: facts.version,
    registry,
    dir,
    findings: sorted,
    facts,
    elapsedMs: Date.now() - startedAt,
  }
}

/**
 * 用 `npm pack --dry-run --json` 拿到真实打包清单。
 *
 * @param options - 目录、registry、代理、超时。
 * @returns `{ summary, error }`。
 */
export async function previewPack(options = {}) {
  const { dir, registry, proxy, signal, timeoutMs = 120000, destination } = options
  const settings = options.settings ?? await resolveSettings({ dir, args: { registry, proxy } })
  const npm = await locateNpm()
  if (npm.viaShell) throw new Error('Set DSH_NPM_RELEASE_NPM_CLI to npm-cli.js')
  const runEnv = await createRunEnv({ cwd: dir, settings, inheritUserToken: false })
  try {
    const result = await runCommand({
      command: npm.command, cwd: runEnv.root, env: runEnv.env, timeoutMs, signal,
      args: [...npm.prefixArgs, 'pack', path.resolve(dir), '--json', '--ignore-scripts', '--registry', settings.registry,
        ...(destination ? ['--pack-destination', destination] : ['--dry-run'])],
    })
    if (result.timedOut) return { error: `npm pack timeout (${timeoutMs} ms)` }
    if (result.spawnError) return { error: result.spawnError }
    signal?.throwIfAborted()
    const payload = extractJson(result.stdout)
    const summary = summarizePackList(payload)
    if (result.exitCode !== 0 || !summary.fileCount || summary.error) {
      return { error: `npm pack (exit ${result.exitCode}) ${tail(redact(result.combined, settings), 500)}` }
    }
    if (!destination) return { summary }
    if (path.basename(summary.filename) !== summary.filename || !summary.filename.endsWith('.tgz')) throw new Error('Invalid tarball name')
    const artifact = path.join(destination, summary.filename)
    const archive = await inspectArchive(artifact, { signal, scan: options.scan })
    const { findings } = archive
    const errorCount = findings.filter(item => item.level === 'error').length
    const warnCount = findings.filter(item => item.level === 'warn').length
    return { summary, archive, artifact, leak: { findings, errorCount, warnCount, scanned: archive.files.size, ok: !errorCount } }
  } finally {
    await runEnv.cleanup()
  }
}

export async function withArtifact(options, task) {
  const destination = await tempRoot(options.dir)
  try {
    const pack = await previewPack({ ...options, destination })
    if (pack.error) throw new Error(pack.error)
    return await task(pack)
  } finally {
    await rm(destination, { recursive: true, force: true, maxRetries: 3 })
  }
}

/**
 * 读 `npm token list --json` 并判断是否覆盖目标包。
 *
 * @param options - 目录、registry、包名、代理。
 * @returns {@link inspectTokenScopes} 的结果，或带 `error` 的对象。
 */
async function inspectScopes({ dir, registry, packageName, settings, signal, networkTimeoutMs }) {
  const npm = await locateNpm()
  const runEnv = await createRunEnv({ cwd: dir, settings })
  try {
    const result = await runCommand({
      command: npm.command,
      args: [...npm.prefixArgs, 'token', 'list', '--json', '--registry', registry],
      cwd: runEnv.root, signal,
      env: runEnv.env,
      timeoutMs: networkTimeoutMs,
    })
    if (result.timedOut) return { error: 'npm token list 超时' }
    if (result.spawnError !== undefined) return { error: result.spawnError }
    const payload = extractJson(result.stdout)
    if (payload === undefined) {
      return { error: `npm token list 没有输出 JSON（exit ${result.exitCode}）：${tail(redact(result.combined, settings), 400)}` }
    }
    const report = inspectTokenScopes(payload, packageName)
    // 把「这次到底有没有带凭据」一并交出去：读不到 token 列表时，
    // 「没带凭据」与「凭据没权限」是两种完全不同的原因，不能混为一谈。
    //
    // 还要把「无效凭据」单独标出来：npm 对失效 token 返回的是 401 Unauthorized，
    // 措辞是 "your authentication token seems to be invalid"——这跟「带凭据但没有
    // tokens:read 权限」不是一回事，前者发布必然失败，后者完全能发。
    const combined = String(result.combined ?? '')
    const unauthorized = report.available !== true
      && runEnv.hasToken === true
      && (/E401/.test(combined) || /401 Unauthorized/i.test(combined))
    return {
      ...report,
      tokenAttached: runEnv.hasToken === true,
      tokenSource: runEnv.tokenSource,
      unauthorized,
      exitCode: result.exitCode,
    }
  } finally {
    await runEnv.cleanup()
  }
}

/**
 * 把 blockng token 的 scope 渲染成一句人话。
 * @param token - token 记录。
 * @returns 文本。
 */
function formatScopes(token) {
  if (token.scopes === undefined || token.scopes.length === 0) return '（未知）'
  return token.scopes.join(', ')
}

/**
 * 代理不可用时的解释。
 * @param proxy - 代理 URL。
 * @param resolved - 解析结果。
 * @param probe - 探测结果。
 * @returns 一句话。
 */
function buildProxyMessage(proxy, resolved, probe) {
  const where = proxy === undefined ? '直连' : `${proxy}（来源：${resolved.source}）`
  const tried = probe.attempts === undefined ? '' : `，共尝试 ${probe.attempts.length} 次`
  const base = `网络不可用：${where} → ${probe.message ?? '未知原因'}（${probe.elapsedMs} ms${tried}）`
  const hint = probe.category === 'timeout'
    ? '代理端口可能在监听但上游不通；先确认代理客户端已启动并且订阅可用，再试直连作对照。'
    : probe.category === 'reset'
      ? '连接被重置：代理接受了连接又断开，通常是对端代理在抖动或上游不可达。稍后重试，或换一个代理端口。'
      : probe.category === 'tls'
        ? 'TLS 握手失败：端口在监听但代理不可用。探测端口会通过，请求却全部失败。改用可用的代理端口或关掉代理。'
        : probe.category === 'refused'
          ? '代理端口没有在监听：先启动代理客户端，或改用直连。'
          : '检查网络与 DNS；若开启了系统代理但开关为 0，浏览器能通而命令行不通。'
  return `${base}\n${hint}`
}

/**
 * 从可能夹杂噪声的输出里取出第一段 JSON。
 * @param text - 原始输出。
 * @returns 解析结果或 undefined。
 */
export function extractJson(text) {
  const source = String(text ?? '').trim()
  if (source.length === 0) return undefined
  try {
    return JSON.parse(source)
  } catch {
    // npm 偶尔会在 JSON 前打警告，从第一个 [ 或 { 开始再试一次。
  }
  const arrayStart = source.indexOf('[')
  const objectStart = source.indexOf('{')
  const start = arrayStart === -1 ? objectStart : objectStart === -1 ? arrayStart : Math.min(arrayStart, objectStart)
  if (start === -1) return undefined
  const end = Math.max(source.lastIndexOf(']'), source.lastIndexOf('}'))
  try { return JSON.parse(source.slice(start, end + 1)) } catch { return undefined }
}

/**
 * 比较两个语义化版本。
 * @param left - 版本号。
 * @param right - 版本号。
 * @returns 负数表示 left < right。
 */
export function compareVersions(left, right) {
  return semver.valid(left) && semver.valid(right) ? semver.compare(left, right) : 0
}

/**
 * 取输出尾部。
 * @param text - 文本。
 * @param limit - 字符数。
 * @returns 尾部。
 */
function tail(text, limit) {
  const source = String(text ?? '').trim()
  return source.length <= limit ? source : `…${source.slice(-limit)}`
}
