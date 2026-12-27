/**
 * 发布编排：把「命令退出码」换成「registry 状态」作为成功判据。
 *
 * 这个文件里最重要的一段是 {@link classifyPublishOutput} 与它的调用顺序。真实日志里，
 * 一次成功的 `npm publish` 是这样走的：
 *
 * ```text
 * PUT 401 ...pkga            ← 2FA 挑战；把它当失败会掐死整个流程
 * GET 202 .../-/v1/done ×8   ← 人在浏览器里确认
 * PUT 202 ...pkga            ← 已接受，不是已生效
 * Your package is being processed and may take a few minutes
 * + pkga@1.2.3               ← npm 自己的本地成功提示
 * ```
 *
 * 所以这里有三种「不是失败」必须分别处理：
 *
 * 1. **需要人授权**（401/EOTP）：拿到授权 URL，把决定权交出去；插件不代替人完成 2FA。
 * 2. **已接受待传播**（202 / `+ pkg@ver`）：进入轮询，等 `dist-tags` 变。
 * 3. **轮询超时**（not-visible）：返回 `not-visible`，**不是** `failed`，绝不能重发。
 *    npm registry 的传播实测可达 4–5 分钟，默认等待 15 分钟（verifyTimeoutMs 可调），
 *    超时只表示「本次确认窗口内还不可见」，回执保持待确认。
 *
 * @module dsh-npm-release/lib/publish-runner
 */

import semver from 'semver'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { createRunEnv, locateNpm, runCommand } from './npm-run.js'
import { OFFICIAL_REGISTRY } from './credentials.js'
import { classifyPublishOutput, waitForVersion } from './registry.js'
import { reason } from './reason.js'

import { stripVTControlCharacters } from 'node:util'
import { recordPublish } from './attempts.js'
import { displayUrl, redact, resolveSettings } from './config.js'

export const RESULT_OK = 'published'
export const RESULT_PENDING = 'not-visible'
export const RESULT_UNKNOWN = 'outcome-unknown'
export const RESULT_NEEDS_HUMAN = 'needs-authorization'
export const RESULT_FAILED = 'failed'

export function buildPublishArgs(npm, { registry, tag, accessLevel, dryRun, stage, artifact, settings, dir }) {
  if (npm.viaShell) throw new Error('Publishing requires npm-cli.js. Set DSH_NPM_RELEASE_NPM_CLI.')
  const args = [...npm.prefixArgs, ...(stage ? ['stage'] : []), 'publish']
  if (artifact) args.push(artifact)
  args.push('--registry', registry + '/', '--tag', tag, '--access', accessLevel, '--ignore-scripts')
  if (settings.scope) args.push(`--${settings.scope}:registry=${registry}/`)
  if (dryRun) args.push('--dry-run=true')
  if (settings.provenanceFile && settings.provenance) throw new Error('provenance and provenance_file are mutually exclusive')
  if (settings.provenanceFile) args.push('--provenance-file', path.resolve(dir, settings.provenanceFile))
  else if (typeof settings.provenance === 'boolean') args.push(settings.provenance ? '--provenance' : '--no-provenance')
  return args
}

export async function runPublish(options = {}) {
  const { dir, token, name, version, onAuthRequired, onPoll, onProgress, signal, dryRun = false,
    stage = false, timeoutMs = 240000, waitTimeoutMs = 900000, waitIntervalMs = 10000 } = options
  const settings = options.settings ?? await resolveSettings({ dir, token, manifest: { name }, args: {
    registry: options.registry ?? OFFICIAL_REGISTRY, proxy: options.proxy ?? 'off',
    tag: options.tag, access: options.accessLevel, auth_mode: options.authMode,
    provenance: options.provenance, provenance_file: options.provenanceFile,
  } })
  const { registry, tag, accessLevel, network } = settings
  const npm = await locateNpm()
  if (settings.oidc) {
    const versionOf = async args => (await runCommand({ command: npm.command, cwd: dir, args, signal, timeoutMs: 10000 })).stdout.trim()
    const nodeVersion = npm.prefixArgs.length ? await versionOf(['--version']) : process.version
    const npmVersion = await versionOf([...npm.prefixArgs, '--version'])
    if (!semver.satisfies(nodeVersion, '>=22.14.0') || !semver.satisfies(npmVersion, '>=11.5.1')) {
      throw new Error(`OIDC requires Node >=22.14.0 and npm >=11.5.1 (Node ${nodeVersion}, npm ${npmVersion})`)
    }
  }
  const resolved = { ...options, settings, registry, tag, accessLevel }
  const args = buildPublishArgs(npm, resolved)
  if (settings.provenanceFile) await access(path.resolve(dir, settings.provenanceFile))
  let pty
  if (options.interactive && !dryRun) {
    try { pty = await import('node-pty') }
    catch { throw new Error('Interactive mode needs node-pty / 请安装 node-pty 后启用交互发布') }
  }
  const runEnv = await createRunEnv({ cwd: dir, settings, publishing: true })
  try {
    if (dryRun) runEnv.env.npm_config_dry_run = 'true'
    signal?.throwIfAborted()
    return await recordPublish(resolved, async attemptId => {
      onProgress?.({ phase: 'publishing', attemptId })
      let buffer = ''
      let notified = false
      const result = await runCommand({
        command: npm.command, args, cwd: options.artifact ? runEnv.root : dir, env: runEnv.env,
        timeoutMs: pty ? options.config?.authTimeoutMs ?? timeoutMs : timeoutMs, signal, pty,
        onData(chunk) {
          if (notified || !onAuthRequired) return
          buffer = (buffer + chunk).slice(-8192)
          const url = pty && authorizationLink(buffer, registry)
          if (!url) return
          notified = true
          // 链接仅送到实时人机界面，不进入日志、回执、模型返回值。
          Promise.resolve().then(() => onAuthRequired({ url, attemptId })).catch(() => {})
        },
      })
      if (notified) onProgress?.({ phase: 'exited', attemptId })
      const text = stripTerminalControls(result.combined)
      const { category, messages, webAuth, needsHuman } = classifyPublishOutput(text, result.exitCode)
      const common = { name, version, registry, tag, dryRun, stage, exitCode: result.exitCode,
        signal: result.signal, timedOut: !!result.timedOut, aborted: !!result.aborted, classification: category,
        authNotified: notified, notices: messages, elapsedMs: result.elapsedMs, redacted: webAuth?.redacted,
        output: tailOutput(redact(text, settings)) }
      if (result.spawnError) return { ...common, status: RESULT_FAILED, classification: 'spawn-failed',
        failure: reason('spawn-failed', result.spawnError, '请检查 npm 入口。') }
      if (dryRun) return { ...common, status: result.exitCode === 0 ? 'dry-run' : RESULT_FAILED }
      const interrupted = !!(result.timedOut || result.signal || result.aborted)
      if (!interrupted && needsHuman && result.exitCode !== 0) return { ...common, status: RESULT_NEEDS_HUMAN, needsHuman: true }
      if (!interrupted && category === 'republish-cooldown') return { ...common, status: RESULT_FAILED, cooldown: true }
      if (!interrupted && ['bad-token', 'cache-unwritable', 'already-published', 'forbidden', 'not-logged-in'].includes(category)) {
        return { ...common, status: RESULT_FAILED, failure: describePublishFailure({ category }, result) }
      }
      const challenged = !!(notified || webAuth || needsHuman)
      if (stage && !interrupted && result.exitCode === 0 && (!challenged || /staged with id |"stageId"/i.test(text))) {
        return { ...common, status: 'staged', notices: [], stageId: /staged with id ([\w-]+)/i.exec(text)?.[1] ?? /"stageId"\s*:\s*"([\w-]+)"/.exec(text)?.[1] }
      }
      if (stage) return { ...common, status: challenged && result.timedOut ? 'authorization-timeout' : RESULT_UNKNOWN }
      const accepted = category === 'accepted'
      const authExpired = !!pty && challenged && result.timedOut && !accepted
      const wait = await waitForVersion({
        registry, name, version, tag, network, signal, intervalMs: waitIntervalMs,
        requireTag: !!options.pack?.integrity,
        timeoutMs: accepted || notified && !interrupted && result.exitCode === 0 ? waitTimeoutMs : Math.min(waitTimeoutMs, 5000),
        onPoll(info) {
          onProgress?.({ phase: 'verifying', attemptId, polls: info.count })
          onPoll?.(info)
        },
      })
      common.elapsedMs += wait.elapsedMs
      if (wait.ok && options.pack?.integrity && wait.integrity !== options.pack.integrity) {
        return { ...common, status: RESULT_UNKNOWN, mismatch: true, integrity: wait.integrity, classification: 'integrity-unconfirmed' }
      }
      if (wait.ok) return { ...common, status: RESULT_OK, confirmedBy: wait.snapshot?.source ?? 'registry versions',
        shasum: wait.shasum, integrity: wait.integrity, tarball: displayUrl(wait.tarball),
        latest: wait.latest, tagVersion: wait.tagVersion, inDistTag: wait.inDistTag, mismatch: false }
      return { ...common, wait, status: accepted ? RESULT_PENDING : authExpired ? 'authorization-timeout' : RESULT_UNKNOWN, hint: wait.reason,
        aborted: !!signal?.aborted || common.aborted }
    })
  } finally {
    await runEnv.cleanup()
  }
}

/**
 * 把分类结果翻成「发生了什么 + 怎么修」。
 * @param classification - {@link classifyPublishOutput} 的结果。
 * @param result - 命令结果。
 * @returns 原因对象。
 */
function describePublishFailure(classification, result) {
  const output = String(result.combined ?? '')
  const table = {
    'bad-token': reason(
      'bad-token',
      'npm 拒绝了 _authToken：它不是合法的 HTTP 头值。',
      '几乎总是凭据里带了 "Bearer " 前缀，或是 <新token> 这样的占位符。检查 ~/.npmrc 里 //registry.npmjs.org/:_authToken= 这一行的形态。',
    ),
    'cache-unwritable': reason(
      'cache-unwritable',
      'npm 缓存目录不可写（EPERM / _cacache），连日志都写不出来。',
      '检查包外临时目录或 cacheDir 的写权限。',
    ),
    'already-published': reason(
      'already-published',
      '这个版本已经存在于 registry。',
      'npm 不允许覆盖已发布版本，必须提升版本号后重发。不要尝试 unpublish，它有 24 小时窗口且风险更高。',
    ),
    forbidden: reason(
      'forbidden',
      'registry 拒绝了这次发布（403）。',
      describe403(output),
    ),
    'not-logged-in': reason(
      'not-logged-in',
      '当前 registry 上没有登录态。',
      '登录态按 registry host 存一条；镜像源不承载登录态。用官方源登录或提供 token。',
    ),
    failed: reason('failed', `npm publish 以退出码 ${result.exitCode} 结束。`, '查看下面保留的输出；若其中有授权链接，先完成授权再重发。'),
  }
  return table[classification.category] ?? table.failed
}

/**
 * 403 有三种完全不同的原因，文案一模一样。
 *
 * 这是本插件最想解决的一次误导：`You may not perform that action with these credentials`
 * 听起来像账号被封，实际最常见的原因是**这条 granular token 的包范围不含这个包**。
 *
 * @param output - npm 输出。
 * @returns 一段分诊说明。
 */
function describe403(output) {
  const scoped = /with these credentials/i.test(output)
  return [
    scoped
      ? '按可能性排序：(1) 这条 granular token 的包范围（scopes）不包含此包——最常见，且 npm 的文案完全没说这件事；'
        + '(2) token 只有只读权限；(3) 账号对这些包名没有发布权。'
      : '区分三种原因：token 的包级 scope、token 的读写权限、账号的发布权限。',
    '用 `npm token list` 看 scopes：空数组表示全部包，有值则必须包含目标包名。注意 token 的 name 是人起的名字，不是权限说明。',
  ].join('\n')
}

/**
 * 保留输出的尾部：失败时才需要原始行，而发布成功的完整清单有三四十行。
 * @param text - 输出。
 * @returns 截断后的文本。
 */
function tailOutput(text, limit = 4000) {
  const source = String(text ?? '').trim()
  if (source.length <= limit) return source
  return `…（前 ${source.length - limit} 字符已省略）\n${source.slice(-limit)}`
}

/**
 * 清除 PTY 输出里的终端控制序列。
 *
 * Windows ConPTY 会在 stdout 中间插入 OSC 窗口标题
 * （`ESC ] 0 ; <可执行文件路径> BEL`）。Node 20/22 的
 * `stripVTControlCharacters` 不处理 OSC，标题会粘在授权 URL 后面，
 * 导致链接无法提取，也把本机路径带进模型可见的输出。先显式移除 OSC
 * （以及它的 C1 形式），再交给运行时的 VT 清洗。
 *
 * @param text - 原始或累计的终端输出。
 * @returns 不含 OSC 标题与 VT 控制字符的文本。
 */
export function stripTerminalControls(text) {
  const withoutOsc = String(text ?? '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x9d[^\x07\x1b]*(?:\x07|\x9c)/g, '')
  return stripVTControlCharacters(withoutOsc)
}

// ConPTY can move the cursor instead of emitting CR/LF. Preserve those boundaries
// but never treat a chunk boundary as the end of a partially received URL.
export function authorizationLink(buffer, registry) {
  const text = stripTerminalControls(buffer.replace(/(?:\x1b\[|\x9b)[\d;?]*[ABCDEFGHJKf]/g, '\n'))
    .replace(/Press ENTER to open in the browser/gi, '\n$&')
  const allowed = new Set(['https://www.npmjs.com', new URL(registry).origin])
  for (const [raw] of text.matchAll(/https:\/\/[^\s"'<>]+(?=\s|["'<>])/gi)) {
    if (raw.includes('***') || !URL.canParse(raw)) continue
    const url = new URL(raw)
    if (!allowed.has(url.origin) || url.username || url.password) continue
    if (/^\/auth\/cli\/[a-z0-9_.~-]+\/?$/i.test(url.pathname) ||
        url.origin === 'https://www.npmjs.com' && url.pathname === '/login' && url.searchParams.has('next')) {
      return url.href
    }
  }
}

/**
 * 确认某个目录确实是一个可发布的包。
 * @param dir - 目录。
 * @returns true 表示有 package.json。
 */
export async function isPackageDir(dir) {
  try {
    await access(path.join(dir, 'package.json'))
    return true
  } catch {
    return false
  }
}
