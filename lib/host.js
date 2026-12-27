import { randomUUID } from 'node:crypto'
import { stagedAction } from './staged.js'
import { resolveSettings, redact, registryUrl } from './config.js'
import { OFFICIAL_REGISTRY, isMirrorRegistry } from './credentials.js'
import { testIdentity, tokenRequest } from './token-store.js'
import { reconnect, session } from './sessions.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { defaultStateDir, recentAttempts, reconcileAttempt, recordDecision } from './attempts.js'

export function connectHost(ctx, config) {
  const active = new Map()
  const stateDir = config.stateDir ?? defaultStateDir
  let history = []
  let refreshed = 0
  const shutdown = new AbortController()
  const checked = new Map()
  let reconciling = false
  // Only the configured registry may receive credentials. Never follow registry URLs from history.
  async function refreshPending() {
    if (reconciling || shutdown.signal.aborted || config.autoReconcile === false) return
    reconciling = true
    try {
      const registry = (config.registry || OFFICIAL_REGISTRY).replace(/\/+$/, '')
      const item = history.find(r => r.registry === registry && r.integrity && r.tag &&
        ['publishing', 'staged', 'outcome-unknown', 'not-visible', 'needs-authorization', 'authorization-timeout'].includes(r.status) &&
        Date.now() - (checked.get(r.attemptId) ?? 0) > 60000)
      if (!item) return
      checked.set(item.attemptId, Date.now())
      const dir = config.stageDir ?? process.cwd()
      const settings = await resolveSettings({ dir, config, args: { registry }, credentials: ctx.get?.('credentials') })
      if (!registry.startsWith('https://') || !settings.network.tls.rejectUnauthorized) return
      const receipt = await reconcileAttempt({ ...item, stateDir, config, settings, signal: shutdown.signal })
      if (receipt?.status === 'published') refreshed = 0
    } finally { reconciling = false }
  }
  const prefs = path.join(stateDir, 'preferences.json')
  const preferences = async () => {
    try { return sanitize(JSON.parse(await readFile(prefs, 'utf8'))) }
    catch { return {} }
  }
  // 普通偏好与凭据分开保存。页面不能放开权限、替换目标源或指定 Loader 的凭据引用。
  function sanitize(input) {
    const result = {}
    if (['zh', 'en'].includes(input.locale)) result.locale = input.locale
    if (typeof input.interactive === 'boolean') result.interactive = input.interactive
    if (typeof input.tag === 'string' && /^[\w][\w.-]*$/.test(input.tag)) result.tag = input.tag
    if (['public', 'restricted'].includes(input.access)) result.access = input.access
    return result
  }
  ctx.inject?.(['webServer', 'connection'], sub => {
    const handler = async (req, res, peer) => {
      function send(code, value) {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end(JSON.stringify(value))
      }
      try {
        // 新版 DSH 在路由分发前鉴权并传入 Peer，旧版由 connection 校验请求。
        if (peer !== undefined && (peer?.principal?.kind !== 'owner' || peer.signal?.aborted !== false)) return send(403, {})
        if (typeof sub.connection?.requestRejection === 'function') {
          const reject = sub.connection.requestRejection(req)
          if (reject !== undefined) return send(reject, {})
        } else if (!peer) return send(403, {})
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return send(405, {})
        let input = ''
        for await (const chunk of req) {
          input += chunk
          if (input.length > 4096) return send(413, {})
        }
        const body = JSON.parse(input || '{}')
        if (req.url === '/npm-release/token') {
          if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(403, {})
          if (!body || typeof body.op !== 'string') return send(400, {})
          const registry = registryUrl(config.registry || OFFICIAL_REGISTRY)
          const result = await tokenRequest({ credentials: ctx.get?.('credentials'), config, registry, body,
            async probe(testToken) {
              let settings
              try {
                settings = await resolveSettings({ dir: config.stageDir ?? process.cwd(), config, args: { registry }, testToken })
              } catch { return { code: 'configuration' } }
              if (settings.registry !== registry || settings.token !== testToken) return { code: 'unsafe' }
              return testIdentity(settings, shutdown.signal, Math.min(config.networkTimeoutMs ?? 12000, 20000))
            },
          })
          return send(200, result)
        }
        if (req.url === '/npm-release/stage') {
          if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(403, {})
          const { op, id } = body
          if (!['list', 'view', 'download', 'approve', 'reject'].includes(op)) return send(400, {})
          const dir = config.stageDir ?? process.cwd()
          const settings = await resolveSettings({ dir, config, args: { registry: config.registry || OFFICIAL_REGISTRY },
            credentials: ctx.get?.('credentials') })
          const registry = settings.registry
          const controller = new AbortController()
          const review = { id: randomUUID(), registry, phase: op, index: 1, total: 1 }
          const run = action => stagedAction({ dir, settings, config, registry, signal: controller.signal, review,
            args: { action: 'stage_' + action, stage_id: id }, timeoutMs: config.authTimeoutMs ?? 240000 })
          try {
            if (['approve', 'reject'].includes(op)) {
              if (config.permissions?.publish === false || config.permissions?.stageManage !== true ||
                  !registry.startsWith('https://') || !settings.network.tls.rejectUnauthorized || isMirrorRegistry(registry) ||
                  body.registry !== registry || body.confirm !== op + ' ' + id) return send(403, {})
              const item = await run('view')
              if (item.id !== id || !item.packageName || !item.version || !item.tag || !/^[a-f0-9]{40}$/i.test(item.shasum) || item.packageName !== body.name ||
                  item.version !== body.version || item.shasum !== body.shasum || item.tag !== body.tag) return send(409, {})
              if ([...active.values()].some(j => j.progress.stageId === id)) return send(409, {})
              Object.assign(review, { name: item.packageName, version: item.version, stageId: id, tag: item.tag, shasum: item.shasum })
              active.set(review.id, { progress: review, cancel: () => controller.abort() })
            }
            const data = await run(op)
            if (review.stageId) {
              delete review.url
              const saved = await recordDecision({ ...review, stateDir }, op).catch(() => ({ status: 'error' }))
              if (saved?.status) return send(200, { registry, data, receiptError: true })
            }
            return send(200, { registry, data })
          } catch (error) { return send(400, { error: redact(error.message, settings) }) }
          finally { active.delete(review.id); refreshed = 0 }
        }
        if (req.url === '/npm-release/cancel') {
          if (active.has(body.id)) active.get(body.id).cancel()
          else await session(stateDir, body.id, true)
        } else if (req.url === '/npm-release/settings') {
          await mkdir(stateDir, { recursive: true, mode: 0o700 })
          await writeFile(prefs, JSON.stringify(sanitize(body)), { mode: 0o600 })
        } else if (req.url !== '/npm-release/status') return send(404, {})
        if (Date.now() - refreshed > 5000) {
          history = await recentAttempts(stateDir)
          refreshed = Date.now()
          for (const id of checked.keys()) if (!history.some(item => item.attemptId === id)) checked.delete(id)
          void refreshPending().catch(() => {}) // Offline settings remain usable.
        }
        const locked = sanitize(config)
        return send(200, { settings: { ...await preferences(), ...locked }, locked: Object.keys(locked), history, manage: config.permissions?.stageManage === true,
          jobs: [...[...active.values()].map(job => job.progress), ...await reconnect(stateDir, active)], publish: config.permissions?.publish !== false })
      } catch { send(400, {}) }
    }
    sub.effect(() => sub.webServer.register({ kind: 'prefix', path: '/npm-release', auth: 'required', handler }))
  })
  ctx.effect(() => () => {
    shutdown.abort()
    for (const job of active.values()) if (!job.progress.detached) job.cancel()
  }, 'npm-release: cancel active tasks')
  return {
    preferences,
    cancel(id) {
      const job = active.get(id)
      job?.cancel()
      return !!job
    },
    async jobs() {
      const running = [...active.values()].map(job => job.progress)
      return [...running, ...await reconnect(stateDir, active)].map(({ id, name, version, registry, phase, polls }) =>
        ({ id, name, version, registry, phase, polls }))
    },
    start(progress, cancel, exec) {
      active.set(progress.id, { progress, cancel })
      const update = change => {
        if (change.phase === 'verifying' || change.phase === 'exited') delete progress.url
        Object.assign(progress, change)
        const { url, ...safe } = progress
        try { Promise.resolve(exec.onProgress?.(safe)).catch(() => {}) } catch { /* optional host callback */ }
      }
      update({})
      return {
        progress, update, ready: exec.onInteractiveReady,
        authorize({ url, attemptId, link }) {
          update({ url, phase: 'authorization', attemptId })
          return exec.onAuthRequired?.({ url, attemptId, link, name: progress.name, version: progress.version, registry: progress.registry })
        },
        finish() { active.delete(progress.id); refreshed = 0 },
      }
    },
  }
}
