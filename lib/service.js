import { backgroundPublish } from './sessions.js'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import semver from 'semver'
import { runChecks, previewPack, withArtifact } from './check-runner.js'
import { stagedAction } from './staged.js'
import { resolveSettings, redact, displayUrl } from './config.js'
import { fetchAccountAuth, inspectTokenAccess, assessTokenReadiness, isMirrorRegistry, OFFICIAL_REGISTRY } from './credentials.js'
import { locateNpm, runCommand } from './npm-run.js'
import { probeProxy } from './proxy.js'
import { lookupVersion, inspectVersion } from './registry.js'
import { readAttempt, confirmAttempt, reconcileAttempt } from './attempts.js'
import { runPublish } from './publish-runner.js'
import { prepareRelease, workspacePlan } from './release.js'
import { verifyPackage } from './verify.js'
import { renderCheckReport, renderPackSummary, renderPublishResult, renderVerifyResult, renderStatus } from './render.js'

/**
 * 判断一次待人工 2FA 的回执能否在换用新 Token 后自动重试。
 * 仅 needs-authorization（未出现已接受信号的非零退出）可自动恢复；
 * 提交后不可见、超时或结果未知仍需人工核验，绝不自动重发。
 */
export async function authorizationRecovery({ prior, registry, network, token, proxy, signal, timeoutMs, inspect = inspectTokenAccess }) {
  if (prior?.status !== 'needs-authorization') return undefined
  const access = await inspect({ registry, network, token, proxy, signal, timeoutMs })
  return assessTokenReadiness(access).readiness === 'ready' ? prior.attemptId : undefined
}

async function status(options) {
  const { name, version, settings, registry, signal, timeoutMs, dir, locale } = options
  const { network, proxy } = settings
  const npm = await locateNpm()
  const limit = Math.min(timeoutMs, options.config.networkTimeoutMs ?? 12000)
  const [probe, account, receipt] = await Promise.all([
    probeProxy({ url: registry + '/-/ping', proxy, tls: network.tls, signal, timeoutMs: limit, retries: 0 }),
    registry === OFFICIAL_REGISTRY && settings.tokenShape?.ok
      ? fetchAccountAuth({ registry, network, signal, timeoutMs: limit }) : undefined,
    name && version ? reconcileAttempt(options) : undefined,
  ])
  return renderStatus({ dir, registry, name, version, npm, probe, proxy: displayUrl(proxy), account, receipt,
    unbound: settings.unbound, auth: settings.authMode, shape: settings.tokenShape, tag: settings.tag, access: settings.accessLevel }, locale)
}

async function publish(options, job) {
  const { dir, name, version, settings, args, config, registry, signal, locale, timeoutMs } = options
  const en = locale === 'en'
  if (config.permissions?.publish === false) throw new Error(en ? 'Publishing disabled (permissions.publish = false)' : '发布能力已关闭（permissions.publish = false）。')
  if (isMirrorRegistry(registry)) throw new Error(en ? 'Cannot publish to a mirror' : '不能发布到镜像源')
  if (!name || !semver.valid(version) || options.manifest.private) throw new Error('Invalid name/version or private package')
  if (settings.unbound) throw new Error(en ? 'Credential withheld for a different registry. Configure a path-scoped npmrc credential.' : '凭据绑定了其他源。请为目标源配置路径专属 npmrc 凭据。')
  if (settings.tokenShape && !settings.tokenShape.ok) throw new Error(en ? 'Invalid npm credential format' : settings.tokenShape.reason)
  if (args.resume && !args.dry_run) {
    const state = await lookupVersion({ registry, network: settings.network, name, version, signal, timeoutMs: config.networkTimeoutMs ?? 40000 })
    const receipt = await readAttempt(options)
    const tag = receipt?.tag ?? settings.tag
    const detail = inspectVersion(state, version, tag)
    if (detail.visible) {
      if (receipt?.integrity && receipt.integrity !== detail.integrity) throw new Error('Receipt integrity mismatch')
      if (!detail.inDistTag) throw new Error('Version visible, awaiting dist-tag ' + tag + '. Verify before resuming.')
      await confirmAttempt(options, receipt, { ...detail, tag, source: state.source })
      return { ok: true, text: `${name}@${version} · ${en ? 'already visible, skipped' : '已可见，跳过'}` }
    }
    if (state.state === 'unknown') throw new Error('Cannot resume without registry confirmation')
  }
  if (Array.isArray(config.beforePack) && config.beforePack.length && !args.dry_run) {
    const [command, ...argv] = config.beforePack
    const result = await runCommand({ command, args: argv, cwd: dir, signal, timeoutMs })
    if (result.exitCode !== 0) throw new Error('beforePack failed')
  }
  job.update({ phase: 'packing' })
  return withArtifact({ ...options, scan: true }, async pack => {
    if (pack.archive.manifest.name !== name || pack.archive.manifest.version !== version || pack.archive.manifest.private) {
      throw new Error('Manifest changed during packing')
    }
    if (pack.summary.files.some(file => /(^|\/)\.npm-cache\//i.test(file.path))) throw new Error('Remove .npm-cache from the package')
    if (args.skip_check !== true) {
      job.update({ phase: 'checking' })
      const report = await runChecks({ ...options, packResult: pack, skip: [] })
      if (!report.ok) return { ok: false, text: (en ? 'Preflight failed.\n' : '发布前检查未通过，已中止。\n') + renderCheckReport(report, locale) }
    }
    signal.throwIfAborted()
    let retryAttempt = args.retry_attempt
    let recoveredFrom
    // 人工 2FA 挑战（EOTP / web 授权）以非零退出、未出现已接受信号，registry 没有接受过上传。若上一次因此停在
    // needs-authorization，而当前 Token 已核对为 bypass_2fa=true 且有包写入权限，
    // 允许直接换用新 Token 重发；其余待定状态（提交后不可见、超时、结果未知）仍需人工核验。
    if (!retryAttempt && args.dry_run !== true) {
      const prior = await readAttempt(options)
      const recovered = await authorizationRecovery({
        prior, registry, network: settings.network, token: settings.token, proxy: settings.proxy, signal,
        timeoutMs: Math.min(config.networkTimeoutMs ?? 12000, 8000),
      })
      if (recovered) {
        retryAttempt = recovered
        recoveredFrom = recovered
      }
    }
    const input = {
      ...options, artifact: pack.artifact, pack: pack.summary, stage: args.action === 'stage',
      dryRun: args.dry_run === true, tag: settings.tag, accessLevel: settings.accessLevel,
      interactive: args.interactive ?? config.interactive ?? false,
      waitTimeoutMs: config.verifyTimeoutMs, waitIntervalMs: config.verifyIntervalMs,
      retryAttempt, onProgress: job.update, onAuthRequired: job.authorize,
    }
    const result = input.interactive && !input.dryRun
      ? await backgroundPublish(input, job.progress, job.ready) : await runPublish(input)
    if (recoveredFrom) result.recoveredFrom = recoveredFrom
    if (result.stageId) job.update({ stageId: result.stageId, phase: 'staged' })
    return { ok: ['published', 'dry-run', 'staged'].includes(result.status) && !result.mismatch,
      text: renderPublishResult(result, locale) }
  })
}

export function createService(ctx, base, host) {
  return async function execute(args, exec = {}) {
    const config = { ...await host.preferences(), ...base }
    const session = exec.agent?.session?.header?.cwd ?? exec.session?.header?.cwd ?? exec.session?.cwd ?? exec.cwd ?? process.cwd()
    const root = path.resolve(session, args.package_dir?.trim() || '.')
    const locale = (args.locale ?? config.locale ?? 'zh').startsWith('en') ? 'en' : 'zh'
    const en = locale === 'en'
    const batch = !!(args.workspaces || args.workspace)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    if (exec.signal?.aborted) cancel()
    exec.signal?.addEventListener('abort', cancel, { once: true })
    const signal = controller.signal
    const id = exec.taskId ?? randomUUID()
    let job
    try {
      signal.throwIfAborted()
      let items
      try { items = await workspacePlan(root, args, config.versionStrategy) }
      catch (error) {
        if (error.code !== 'ENOENT' || batch || !['verify', 'status'].includes(args.action) && !args.action.startsWith('stage_')) throw error
        items = [{ dir: root, manifest: {}, dependencies: [] }]
      }
      if (args.action === 'release') return await prepareRelease(root, items, args, config, signal, ctx.get?.('credentials'))
      if (batch && (args.package_name || args.version || args.retry_attempt)) throw new Error('Specify package_name, version or retry_attempt only for a single package')
      const failed = new Set()
      const lines = []
      for (const { dir, manifest, dependencies } of items) {
        if (signal.aborted) break
        const lookup = ['verify', 'status'].includes(args.action) || args.action.startsWith('stage_')
        const name = (lookup && args.package_name) || manifest.name
        const version = (lookup && args.version) || manifest.version
        const publishing = ['publish', 'stage'].includes(args.action)
        if (batch && publishing && (manifest.private || dependencies.some(dep => failed.has(dep)))) {
          failed.add(name)
          lines.push(`${name} · ${manifest.private ? 'private' : en ? 'blocked by dependency' : '依赖未完成，跳过'}`)
          continue
        }
        let settings
        try {
          settings = await resolveSettings({ dir, root, args, config, manifest, credentials: ctx.get?.('credentials') })
          const options = { dir, name, version, args, config, manifest, locale, signal, settings, registry: settings.registry,
            stateDir: config.stateDir, timeoutMs: config.timeoutMs ?? 240000, checkRemote: args.check_remote, gitRemote: args.git_remote ?? config.gitRemote,
            budgets: config.budgets, networkTimeoutMs: config.networkTimeoutMs }
          const progress = { id, name, version, registry: options.registry, phase: 'starting', index: lines.length + 1, total: items.length }
          job = host.start(progress, cancel, exec)
          let text
          let ok = true
          switch (args.action) {
            case 'status': {
              text = await status(options)
              const running = (await host.jobs?.() ?? []).filter(item => item.id !== id && item.registry === settings.registry &&
                (!name || name === item.name) && (!version || version === item.version))
              for (const item of running) {
                text += `\n${item.name}@${item.version} · ${item.phase} · task_id=${item.id}`
                if (item.polls) text += ' · ' + item.polls
              }
              break
            }
            case 'pack': {
              const pack = await previewPack(options)
              if (pack.error) throw new Error(pack.error)
              text = renderPackSummary(pack.summary, dir, locale)
              break
            }
            case 'check': {
              const report = await runChecks({ ...options, skip: args.skip })
              text = renderCheckReport(report, locale)
              ok = report.ok
              break
            }
            case 'verify': {
              if (!name) throw new Error(en ? 'Missing package_name' : '无法确定包名')
              const result = await verifyPackage({ ...options, onPoll: ({ attempts, count }) => job.update({ phase: 'verifying', polls: count ?? attempts.length }) })
              text = renderVerifyResult(result, locale)
              ok = result.ok
              break
            }
            case 'stage_list':
            case 'stage_view':
            case 'stage_download':
            case 'stage_reject':
              if (batch) throw new Error('Select one registry for staging operations')
              text = await stagedAction(options)
              break
            case 'stage':
            case 'publish': ({ text, ok } = await publish(options, job)); break
            default: throw new Error(en ? 'Unknown action' : '未知动作')
          }
          if (!ok) failed.add(name)
          lines.push(redact(text, settings))
        } catch (error) {
          failed.add(name)
          lines.push(`${name ?? ''} ${en ? 'Error' : '错误'} · ${redact(error.message, settings)}`)
        } finally { job?.finish() }
      }
      if (signal.aborted) lines.push(en ? 'Cancelled. Verify any pending upload.' : '已取消。如有待定上传，请用 verify 核实。')
      if (batch) lines.push(`${en ? 'Completed' : '完成'} ${lines.length - failed.size - Number(signal.aborted)}/${items.length} · ${en ? 'failed or skipped' : '失败或跳过'} ${failed.size}`)
      return lines.join('\n\n')
    } catch (error) {
      return (en ? 'Error · ' : '错误 · ') + redact(error.message)
    } finally { exec.signal?.removeEventListener('abort', cancel) }
  }
}
