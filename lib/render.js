/**
 * 把结构化结果渲染成有界的工具文本。
 *
 * 这里的取舍来自一条实测数据：一次 `npm publish` 的 tarball 清单约 27–32 行，
 * 全部塞给模型是纯浪费。所以默认只输出「版本 / 体积 / 文件数 / 值得注意的项」，
 * 原始行只在失败时附上尾部。
 *
 * @module dsh-npm-release/lib/render
 */

import { formatBytes } from './package-check.js'
import { readFileSync } from 'node:fs'

// 在模块加载时固定版本，避免同一进程里磁盘上的包升级后回执混报两个版本。
const runtimeVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

/** 检查项等级的中文标签。 */
const LEVEL_LABEL = Object.freeze({ error: '✗', warn: '!', info: '·' })

/**
 * 渲染一份检查报告。
 *
 * @param report - {@link runChecks} 的返回值。
 * @returns 文本。
 */
export function renderCheckReport(report, locale) {
  if (locale === 'en') return renderEnglishCheck(report)
  const lines = []
  const head = report.name === undefined
    ? '发布前检查'
    : `${report.name}${report.version === undefined ? '' : `@${report.version}`}`
  lines.push(`npm 发布前检查：${head}`)
  lines.push(`目录：${report.dir}`)
  lines.push(`registry：${report.registry}`)

  const errors = report.findings.filter((entry) => entry.level === 'error')
  const warns = report.findings.filter((entry) => entry.level === 'warn')
  const infos = report.findings.filter((entry) => entry.level === 'info')

  lines.push('')
  if (errors.length === 0 && warns.length === 0) {
    lines.push('结论：没有阻断项。')
  } else if (errors.length === 0) {
    lines.push('结论：没有阻断项，但有需要注意的地方。')
  } else {
    lines.push(`结论：有 ${errors.length} 项阻断，请在发布前修复。`)
  }

  for (const entry of report.findings.slice(0, 80)) {
    lines.push(`${LEVEL_LABEL[entry.level] ?? '·'} [${entry.code}] ${entry.message}`)
  }

  if (report.findings.length > 80) lines.push(`另有 ${report.findings.length - 80} 项未展开`)
  // 打包摘要：这是唯一值得给出的「结构化替代品」。
  const pack = report.facts?.pack
  if (pack !== undefined && pack !== null && pack.error === undefined) {
    lines.push('')
    lines.push(`打包预览：${pack.fileCount ?? '?'} 个文件，压缩后 ${formatBytes(pack.size)}，展开后 ${formatBytes(pack.unpackedSize)}`)
    if (Array.isArray(pack.heavy) && pack.heavy.length > 0) {
      for (const item of pack.heavy.slice(0, 3)) {
        lines.push(`  · ${item.path}  ${formatBytes(item.size)}`)
      }
      if (pack.heavy.length > 3) lines.push(`  · 另有 ${pack.heavy.length - 3} 个大文件未列出`)
    }
  }

  const registry = report.facts?.registry
  if (registry !== undefined && registry !== null) {
    const latest = registry.latest === undefined ? '（无）' : registry.latest
    lines.push('')
    lines.push(`registry 现状：latest = ${latest}，已知版本 ${registry.versionCount} 个`)
  }

  // 泄露扫描的规模要露出来：报告里看不到「扫了几个文件」时，
  // 使用者无法判断这项检查是真的跑了，还是被静默跳过了。
  const leak = report.facts?.leak
  if (leak !== undefined && leak !== null) {
    lines.push('')
    lines.push(`内容泄露扫描：${leak.scanned ?? 0} 个待发布文件，${leak.errorCount ?? 0} 项阻断 / ${leak.warnCount ?? 0} 项待判断`)
  }

  const proxy = report.facts?.proxy
  if (proxy !== undefined && proxy !== null) {
    const source = proxy.url === undefined ? '直连' : `${proxy.url}（${proxy.source === 'argument' ? '调用指定' : proxy.source === 'env' ? '环境变量' : '系统代理'}）`
    const verdict = proxy.probe?.ok === true ? '可用' : '不可用'
    lines.push(`网络：${source} → ${verdict}${proxy.probe?.flaky === true ? '（重试后才通）' : ''}`)
  }

  lines.push('')
  lines.push(`用时 ${report.elapsedMs} ms`)
  return lines.join('\n')
}

/**
 * 渲染发布结果。
 *
 * @param result - {@link runPublish} 的返回值。
 * @returns 文本。
 */
const messages = {
  'authorization-timeout': ['浏览器授权等待超时，入口已关闭。发布结果仍待确认，请勿重发。', 'Browser authorization timed out. The link has expired. Outcome pending, do not republish.'],
  published: ['已发布。registry 的 versions 已包含目标版本。', 'Published. The registry lists this version.'],
  'outcome-unknown': ['发布结果未知。请稍后用 verify 复查，不要重发。', 'Outcome unknown. Run verify later. Do not publish again.'],
  'not-visible': ['已提交但等待窗口内尚未确认可见，这不是失败：npm registry 传播可能需要数分钟。请稍后 verify（会继续查询），不要重新 publish，避免 E409。', 'Submitted but not confirmed visible within the wait window. This is not a failure: registry propagation can take minutes. Run verify later (it keeps checking); do not republish (E409).'],
  locked: ['同名包正在发布。请等待并用 verify 确认。', 'Another publish is running. Wait and verify.'],
  staged: ['已暂存，尚未发布。请人工核对后审批，再用 verify 确认。', 'Staged only. Review and approve manually, then verify.'],
  'needs-authorization': ['需要人工 2FA 授权（EOTP 或 web 授权），本次上传未完成，版本尚未提交。请更换为已开启 bypass_2fa 且具备包写入权限的 Token 后重新发布；或用交互模式（interactive: true）在本机浏览器/终端完成 2FA。', 'Human 2FA authorization required (EOTP or web authorization). The upload did not complete and nothing was submitted. Switch to a token with bypass_2fa=true and package write permission and publish again, or use interactive mode (interactive: true) to complete 2FA locally.'],
  failed: ['发布失败', 'Publish failed'],
}

export function renderPublishResult(result, locale) {
  const en = locale === 'en'
  const t = (zh, english) => en ? english : zh
  const lines = [`${result.name ?? '?'}@${result.version ?? '?'} · ${result.registry ?? ''}`]
  if (result.dryRun) {
    lines.push('dry-run · ' + (result.exitCode === 0 ? t('完成，未上传', 'complete, no upload') : t('失败，未上传', 'failed, no upload')))
  } else {
    lines.push(messages[result.status]?.[en ? 1 : 0] ?? result.status)
    if (result.attemptId) lines.push('attempt_id = ' + result.attemptId)
    if (result.taskId) lines.push('task_id=' + result.taskId)
    if (result.resumed) {
      if (result.status === 'needs-authorization') {
        lines.push(t('上次发布停在需要人工 2FA 授权（EOTP 或 web 授权），上传未完成，新 Token 尚未被使用。要恢复：把 Token 换成已开启 bypass_2fa（Bypass 2FA for publishing）且有包写入权限的 Token 后重新 publish，插件会自动重试；或使用交互模式（interactive: true）。',
          'The previous publish stopped at a human 2FA challenge (EOTP or web authorization); the upload did not complete and the new token was not used. To recover, switch to a token with bypass_2fa=true (Bypass 2FA for publishing) and package write permission and publish again; this retries automatically. Or use interactive mode (interactive: true).'))
        lines.push(t('只有在使用不支持绕过 2FA 的凭据、或无法更换 Token 时，才在确认未上传后用上方 attempt_id 作为 retry_attempt 手动重试。',
          'Only when the token cannot be changed, confirm nothing was submitted and use the attempt_id above as retry_attempt.'))
      } else {
        lines.push(t('沿用待定记录，本次未上传。未启动新的授权会话。', 'Existing pending receipt. No upload attempted. No new authorization session started.'))
        if (result.status !== 'staged') lines.push(t('先核验。仅在本人确认上次未上传后，才可将 attempt_id 用作 retry_attempt。',
          'Verify first. Use the attempt_id as retry_attempt only after a human confirms no upload occurred.'))
      }
    }
    if (result.recoveredFrom) lines.push(t('上次尝试停在需要人工 2FA 授权（EOTP 或 web 授权），上传未完成；当前 Token 已核对为 bypass_2fa=true 且具备包写入权限，本次已自动重试并生成新的 attempt_id。',
      'The previous attempt stopped at a human 2FA challenge (EOTP or web authorization) without a completed upload. The current token was verified with bypass_2fa=true and package write permission, so this publish retried automatically with a new attempt_id.'))
    if (result.receiptError) lines.push(t('回执更新失败，请 verify。', 'Receipt update failed. Run verify.'))
    if (result.status === 'staged' && !result.stageId) lines.push('npm stage list --registry ' + result.registry + '/')
    if (result.stageId) lines.push('npm stage approve ' + result.stageId + ' --registry ' + result.registry)
    if (result.status === 'published') {
      if (result.tag) lines.push(`dist-tags.${result.tag} = ${result.tagVersion ?? '—'} ${result.inDistTag ? '✓' : '⚠'}`)
      if (result.mismatch) lines.push(t('警告：发布包与 registry 的 integrity 不一致。', 'Warning: uploaded artifact and registry integrity differ.'))
      for (const key of ['shasum', 'integrity', 'tarball']) if (result[key]) lines.push(key + ' = ' + result[key])
    }
    if (result.authorizationUrl) lines.push(result.authorizationUrl)
    if (result.redacted) lines.push(t('授权 URL 已打码，无法在终端外恢复。', 'Redacted authorization URL.'))
    if (result.cooldown) lines.push(t('24 小时冷却期，不是凭据问题，重试无效。', '24-hour cooldown. Do not retry.'))
    if (result.mismatch && result.status !== 'published') lines.push(t('源摘要缺失或与上传包不匹配，回执未确认。', 'Registry integrity missing or different. Receipt unconfirmed.'))
    if (result.wait) lines.push(`${t('轮询次数', 'Polls')} ${result.wait.count ?? result.wait.attempts?.length ?? 0} · ${result.wait.lastState ?? ''} ${result.wait.error ?? ''}`)
  }
  if (result.timedOut) lines.push(t('npm 命令超时，当前进程已结束。', 'npm timed out. The process has exited.'))
  if (result.authNotified && result.status !== 'published') lines.push(t(
    '浏览器确认会话已结束，旧入口失效。请先核验版本，确认没有提交后再重新授权。',
    'Authorization session ended. The old link is inactive. Verify the version before starting another authorization.'))
  if (result.stage && ['outcome-unknown', 'authorization-timeout', 'needs-authorization'].includes(result.status)) {
    lines.push(JSON.stringify({ action: 'stage_list', package_name: result.name, registry: result.registry }))
  } else if (['not-visible', 'outcome-unknown', 'needs-authorization', 'authorization-timeout'].includes(result.status)) {
    lines.push(JSON.stringify({ action: 'verify', package_name: result.name, version: result.version, registry: result.registry,
      tag: result.tag, wait_ms: 600000, compare_local: false }))
  }
  if (result.aborted) lines.push(t('已取消。', 'Cancelled.'))
  if (result.classification) lines.push(`npm · ${result.classification} (exit ${result.exitCode})`)
  if (result.failure) {
    if (!en) lines.push(result.failure.message, result.failure.hint)
    else lines.push(failureHints[result.classification] ?? 'Check the npm output and verify the version before retrying.')
  }
  if (result.output && result.status === 'failed') lines.push(result.output)
  return lines.join('\n')
}

export function renderVerifyResult(result, locale) {
  const t = (zh, en) => locale === 'en' ? en : zh
  const { name, version, tag, latest, integrity, local, receipt } = result
  const lines = [`${name}${version ? '@' + version : ''} · ${result.registry ?? ''}`]
  if (result.pending) {
    lines.push(t('版本或标签仍待确认，请勿重发。可继续查询。', 'Version or tag still pending. Do not republish. Continue with verify.'))
    lines.push(JSON.stringify({ action: 'verify', package_name: name, registry: result.registry, version, tag, follow: true,
      expected_integrity: result.expected, ...result.retryOptions }))
  } else if (result.ok !== undefined) lines.push(result.ok ? t('核验通过', 'Verification passed') : t('核验未通过或证据不足', 'Verification failed or incomplete'))
  if (result.attempts) lines.push(t('查询次数 ', 'Queries ') + result.attempts + ' · ' + (result.source ?? 'package metadata'))
  if (result.versionError) lines.push('GET /' + name + '/' + version + ' · ' + result.versionError)
  if (result.adoptError) lines.push(t('未采纳外部发布，请提供与源匹配的 SHA-512 或同版本本地包。', 'External receipt not adopted. Provide matching expected_integrity or a local build.'))
  if (result.visible) {
    lines.push(t('已在 registry 上可见。', 'Visible in registry.'))
    if (latest) lines.push(`dist-tags.latest = ${latest}`)
    if (tag && version) lines.push(`dist-tags.${tag} = ${result.tagVersion ?? '—'} · ${result.inDistTag ? '✓' : t('不匹配', 'mismatch')}`)
    if (integrity) lines.push('integrity = ' + integrity)
    if (result.shasum) lines.push('shasum = ' + result.shasum)
    if (result.publishedAt) lines.push(result.publishedAt)
    if (version) {
      lines.push(`access = ${result.access ?? t('源未提供', 'not reported')} · deprecated = ${result.deprecated || '—'}`)
      lines.push(`provenance: ${result.attestations?.provenance ? t('存在声明', 'declared') : t('未提供声明', 'not reported')} · signatures: ${result.signatures ?? '?'} · ${t('源声明', 'registry metadata')}`)
      for (const kind of ['signatures', 'provenance']) {
        const check = result.evidence?.[kind]
        const status = check?.ok ? '✓ ' : check?.status === 'unavailable' ? t('证据不可用 · ', 'unavailable · ') : t('验签失败 · ', 'invalid · ')
        lines.push(kind + ' · ' + (check ? status + check.detail : t('未验签', 'not verified')))
      }
    }
  } else if (result.state === 'unknown') {
    lines.push(t('registry 查询失败，无法判断。', 'Registry query failed. Outcome unknown.') + ' ' + (result.error || ''))
  } else if (result.state === 'unpublished') {
    lines.push(t('包名有 unpublish 记录，目前没有可安装版本。', 'Unpublished. No installable versions.') + ' ' + (result.unpublishedAt ?? ''))
  } else if (result.placeholderOnly) {
    lines.push(t('只有占位版本 0.0.0-stage，不是别人抢注的证据。稍后再查，不要重新发布。', 'Only a 0.0.0-stage placeholder. Verify later. Do not republish.'))
  } else lines.push(t('目标版本尚不可见。若已提交，稍后 verify，不要重发。', 'Not visible. If submitted, verify later. Do not retry.'))
  if (receipt) lines.push(`receipt ${receipt.attemptId} · ${receipt.status} · ${receipt.startedAt} · ${receipt.access} · ${receipt.authMode}`)
  for (const [source, value] of [['expected', result.expected], ['receipt', receipt?.integrity], ['local', local?.integrity], ['download SHA-512', result.downloadHash]]) {
    if (value) lines.push(`${source} · ${value} · ${!integrity ? t('无法对比', 'no registry hash') : value === integrity ? t('一致', 'match') : t('不一致', 'mismatch')}`)
  }
  if (result.identity === false) lines.push(t('下载包的名称或版本不匹配。', 'Downloaded package identity mismatch.'))
  if (result.localError) lines.push(t('本次未能对比本地包', 'Local comparison unavailable') + ' · ' + result.localError)
  if (result.downloadError) lines.push(t('深度校验失败', 'Deep verification failed') + ' · ' + result.downloadError)
  if (result.diff) for (const [kind, paths] of Object.entries(result.diff)) lines.push(`${kind} (${paths.length}) ${paths.slice(0, 20).join(', ')}`)
  if (result.smoke) lines.push('smoke · ' + result.smoke.status + ' · ' + result.smoke.message)
  if (result.smoke?.status === 'failed') lines.push(t('离线安装需要缓存依赖。请检查 smokeCacheDir 和模块入口。', 'Offline installs require cached dependencies. Check smokeCacheDir and the module entry point.'))
  return lines.join('\n')
}

export function renderStatus({ dir, registry, npm, probe, proxy, account, receipt, auth, shape, tag, access, unbound }, locale) {
  const t = (zh, en) => locale === 'en' ? en : zh
  return [
    t('npm 发布环境', 'npm release environment'), `dsh-npm-release@${runtimeVersion}`,
    dir, `npm · ${npm.command} (${npm.source})`,
    `registry · ${registry} · ${tag} · ${access}`,
    `${proxy ?? t('直连', 'direct')} · ${probe.ok ? 'OK' : probe.category} ${probe.status ?? ''}`,
    `${t('认证方式', 'Authentication')} · ${auth} ${shape?.ok === false ? t('形态无效', 'invalid format') : shape?.shape ?? ''}`,
    `/-/ping · ${probe.elapsedMs} ms · ${probe.attempts?.length ?? 1} ${t('次', 'attempt(s)')}`,
    !probe.ok && (locale !== 'en' && probe.message || t('请检查目标源、代理和 TLS。', 'Check registry, proxy and TLS settings.')),
    unbound && t('目标源与可信源不同。已隔离环境和 DSH 凭据，请配置路径专属 npmrc。', 'Environment and DSH credentials withheld for this registry. Configure path-scoped npmrc credentials.'),
    account && !account.ok && (locale === 'en' ? 'Account lookup failed · ' + (account.status ?? 'network error') : account.error || 'HTTP ' + account.status),
    `2FA · ${account?.ok ? account.mode ?? 'disabled' : t('未查明', 'unknown')}`,
    receipt && `${receipt.name}@${receipt.version} · ${receipt.status} · ${receipt.attemptId} · ${receipt.startedAt}`,
    receipt?.taskId && 'task_id=' + receipt.taskId,
    receipt?.status === 'staged' && receipt?.stageId && `npm stage approve ${receipt.stageId} --registry ${registry}`,
  ].filter(Boolean).join('\n')
}

function englishDetail(item, { facts, registry, version, name }) {
  if (item.detail) return item.detail
  const { gitTag, account, proxy } = facts
  switch (item.code) {
    case 'version-shape': case 'changelog-version': case 'release-notes-absent': return version
    case 'registry-mirror': case 'mirror-ignored': return registry
    case 'registry-unknown': return facts.registry?.error
    case 'registry-unpublished': return facts.registry?.unpublishedAt
    case 'version-older-than-latest': return `${version} < ${facts.registry?.latest}`
    case 'git-tag-exists': case 'git-tag-mismatch': return gitTag?.tag
    case 'git-remote-tag': return `${gitTag?.tag} · ${gitTag?.remote ?? 'unknown'}`
    case 'tfa-mode': return [account?.username, account?.mode ?? 'disabled'].filter(Boolean).join(' · ')
    case 'tfa-unreadable': return account?.status && 'HTTP ' + account.status
    case 'token-invalid': return 'HTTP 401'
    case 'token-shape': return facts.credentials?.shape
    case 'token-scope': case 'token-scope-partial': case 'token-scope-unknown': return name
    case 'cache-unwritable': case 'manifest-unreadable': return item.message
    default: return item.code.startsWith('proxy-') && proxy?.probe
      ? [proxy.probe.category, proxy.probe.status, proxy.probe.attempts?.length + ' attempts'].filter(Boolean).join(' · ')
      : undefined
  }
}

function renderEnglishCheck(report) {
  const pack = report.facts.pack
  return [`Preflight · ${report.name}@${report.version} · ${report.ok ? 'passed' : 'blocked'}`, report.dir, report.registry,
    ...report.findings.slice(0, 80).map(item => {
      const advice = hints[item.code] ?? (item.code.startsWith('leak-') ? 'Review the flagged file and remove sensitive material.'
        : item.code.startsWith('proxy-') ? 'Check the registry URL, proxy, DNS and TLS certificate.' : 'Review this preflight finding.')
      return [`${item.level} [${item.code}] ${advice}`, englishDetail(item, report)].filter(Boolean).join('\n  ')
    }),
    pack && `${pack.fileCount} files · ${formatBytes(pack.size)} compressed · ${formatBytes(pack.unpackedSize)} unpacked`,
    report.facts.proxy && `Network · ${report.facts.proxy.probe.category} · ${report.facts.proxy.probe.elapsedMs} ms`,
    report.facts.leak && `Leak scan · ${report.facts.leak.scanned} files`,
  ].filter(Boolean).join('\n')
}

/**
 * 渲染打包预览。
 *
 * @param summary - {@link summarizePackList} 的结果。
 * @param dir - 包目录。
 * @returns 文本。
 */
export function renderPackSummary(summary, dir, locale) {
  if (locale === 'en' && summary?.files) return [
    `Pack · ${summary.name}@${summary.version} · ${summary.fileCount} files`, dir,
    `${formatBytes(summary.size)} compressed · ${formatBytes(summary.unpackedSize)} unpacked`, summary.integrity,
    ...summary.files.slice(0, 40).map(file => file.path + ' · ' + formatBytes(file.size)),
  ].join('\n')
  if (summary === undefined || summary.error !== undefined) {
    return `打包预览失败：${summary?.error ?? '没有结果'}`
  }
  const lines = []
  lines.push(`打包预览：${summary.name}@${summary.version}`)
  lines.push(`目录：${dir}`)
  lines.push(`文件：${summary.fileCount} 个，压缩后 ${formatBytes(summary.size)}，展开后 ${formatBytes(summary.unpackedSize)}`)
  if (summary.shasum !== undefined) lines.push(`shasum = ${summary.shasum}`)
  if (summary.integrity !== undefined) lines.push(`integrity = ${summary.integrity}`)
  if (summary.missing.length > 0) {
    lines.push('')
    lines.push(`缺失文件（npm 认为应当存在）：${summary.missing.join(', ')}`)
  }
  if (summary.heavy.length > 0) {
    lines.push('')
    lines.push('较大的文件：')
    for (const item of summary.heavy.slice(0, 8)) lines.push(`  ${formatBytes(item.size).padStart(9)}  ${item.path}`)
    if (summary.heavy.length > 8) lines.push(`  … 另有 ${summary.heavy.length - 8} 个`)
  }
  if (Array.isArray(summary.files) && summary.files.length > 0) {
    lines.push('')
    lines.push(`文件清单（${summary.files.length} 项）：`)
    for (const item of summary.files.slice(0, 40)) lines.push(`  ${formatBytes(item.size).padStart(9)}  ${item.path}`)
    if (summary.files.length > 40) lines.push(`  … 另有 ${summary.files.length - 40} 项`)
  }
  return lines.join('\n')
}
const failureHints = {
  'spawn-failed': 'npm could not start. Check Node, npm-cli.js and executable permissions.',
  'bad-token': 'Remove placeholders and the Bearer prefix from the registry credential.',
  'cache-unwritable': 'Set cacheDir to a writable directory outside the package.',
  'already-published': 'Version already exists. Verify it before choosing another version.',
  forbidden: 'Check package scope, write permission and registry access.',
  'not-logged-in': 'Sign in to the target registry and check the matching npmrc path.',
}

const hints = {
  ...failureHints,
  'manifest-unreadable': 'Cannot read package.json. Check permissions and JSON syntax.',
  'version-missing': 'Add a version to package.json.',
  'name-missing': 'Add a package name to package.json.',
  'version-shape': 'Use a valid semantic version.',
  'files-heavy-asset': 'Review large assets in the files list.',
  'pack-large': 'The compressed package exceeds 5 MB.',
  'git-dirty': 'Commit or review pending changes.',
  'git-tag-exists': 'Local tag already points to HEAD.',
  'git-tag-mismatch': 'Local tag points to a different commit.',
  'git-remote-tag': 'Check the tag on the selected remote.',
  'registry-mirror': 'Choose a writable registry.',
  'mirror-ignored': 'The install mirror was ignored. Check the target.',
  'registry-new-package': 'No existing package returned. Check spelling and authentication.',
  'registry-unpublished': 'Previously unpublished. Check cooldown and version availability.',
  'registry-placeholder-only': 'Only a placeholder exists. Wait and verify.',
  'registry-unknown': 'Registry lookup failed. Verify connectivity and credentials.',
  'registry-processing': 'Registry returned HTTP 202. Wait for propagation and verify before publishing again.',
  'version-already-published': failureHints['already-published'],
  'version-older-than-latest': 'Check whether the chosen tag would roll back latest.',
  'token-shape': failureHints['bad-token'],
  'credential-unbound': 'Credentials withheld for a different registry. Configure a path-scoped token.',
  'token-invalid': 'Credentials rejected. Sign in again to the target registry.',
  'token-absent': 'No credential found. Configure npmrc or use trusted publishing.',
  'token-scope': failureHints.forbidden,
  'token-scope-partial': 'A writable token covers this package. Confirm the active token has that scope.',
  'token-scope-unknown': 'No writable token was listed. Confirm write access.',
  'pack-missing': 'npm reported missing files.',
  'proxy-flaky': 'Registry connection succeeded only after a retry.',
  'leak-omitted': 'Additional matches omitted.',
  'leak-config': 'Remove the local configuration or credential file.',
  'leak-key': 'Remove the private key from the archive.',
  'leak-db': 'Remove connection strings containing passwords.',
  'leak-cloud': 'Remove cloud credentials from the archive.',
  'leak-email': 'Review the exposed email address.',
  'leak-home-path': 'Remove local user paths.',
  'leak-posix-home': 'Remove local user paths.',
  'leak-loopback': 'Review loopback addresses.',
  'leak-private-ip': 'Review private network addresses.',
  'leak-abs-path': 'Remove absolute local paths.',
  'scopes-unknown': 'The registry did not disclose token scopes.',
  'tfa-mode': 'Check the account 2FA requirement.',
  'tfa-unreadable': 'Account 2FA status unavailable.',
  'metadata-file': 'Add the missing file to the archive.',
  'metadata-missing': 'Supply the missing manifest field.',
  'missing-entry': 'Build and include the referenced file in the package.',
  'invalid-entry': 'Correct the manifest target.',
  'bin-mode': 'Make the executable entry runnable.',
  engines: 'Check runtime compatibility with package engines.',
  'peer-range': 'Provide a valid peer dependency range.',
  'peer-conflict': 'Align development and peer dependency ranges.',
  'case-collision': 'Rename paths differing only by case.',
  'portable-path': 'Rename the nonportable path.',
  'pack-budget': 'Reduce the package size or file count.',
  'file-budget': 'Reduce file size.',
  'pack-cache': 'Exclude stale npm cache files from packaging.',
  'pack-failed': 'npm pack failed. Inspect the command error.',
  'pack-heavy': 'Review large files before publishing.',
  'release-notes-absent': 'Optional version notes missing.',
  'changelog-version': 'Add a changelog entry for this version.',
  'leak-not-scanned': 'Rerun check with packing enabled.',
  private: 'Package is private and cannot be published.',
  'tls-disabled': 'Server certificate verification disabled. Check strictSSL.',
}
