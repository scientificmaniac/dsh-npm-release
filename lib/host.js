import { randomUUID } from 'node:crypto'
import { stagedAction } from './staged.js'
import { resolveSettings, redact } from './config.js'
import { OFFICIAL_REGISTRY, isMirrorRegistry } from './credentials.js'
import { reconnect, session } from './sessions.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { defaultStateDir, recentAttempts } from './attempts.js'

export function connectHost(ctx, config) {
  const active = new Map()
  const stateDir = config.stateDir ?? defaultStateDir
  let history = []
  let refreshed = 0
  const prefs = path.join(stateDir, 'preferences.json')
  const preferences = async () => {
    try { return sanitize(JSON.parse(await readFile(prefs, 'utf8'))) }
    catch { return {} }
  }
  // 客户端只能设置展示语言和常用发布选项，不能放开权限、替换目标源或指定凭据。
  function sanitize(input) {
    const result = {}
    if (['zh', 'en'].includes(input.locale)) result.locale = input.locale
    if (typeof input.interactive === 'boolean') result.interactive = input.interactive
    if (typeof input.tag === 'string' && /^[\w][\w.-]*$/.test(input.tag)) result.tag = input.tag
    if (['public', 'restricted'].includes(input.access)) result.access = input.access
    return result
  }
  ctx.inject?.(['webServer', 'connection'], sub => {
    const handler = async (req, res) => {
      function send(code, value) {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end(JSON.stringify(value))
      }
      try {
        if (typeof sub.connection?.requestRejection !== 'function') return send(403, {})
        const reject = sub.connection.requestRejection(req)
        if (reject !== undefined) return send(reject, {})
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return send(405, {})
        let input = ''
        for await (const chunk of req) {
          input += chunk
          if (input.length > 4096) return send(413, {})
        }
        const body = JSON.parse(input || '{}')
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
              if (item.id !== id || !item.packageName || !item.version || item.packageName !== body.name ||
                  item.version !== body.version || item.shasum !== body.shasum || item.tag !== body.tag) return send(409, {})
              if ([...active.values()].some(j => j.progress.stageId === id)) return send(409, {})
              Object.assign(review, { name: item.packageName, version: item.version, stageId: id })
              active.set(review.id, { progress: review, cancel: () => controller.abort() })
            }
            return send(200, { registry, data: await run(op) })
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
        }
        const locked = sanitize(config)
        return send(200, { settings: { ...await preferences(), ...locked }, locked: Object.keys(locked), history, manage: config.permissions?.stageManage === true,
          jobs: [...[...active.values()].map(job => job.progress), ...await reconnect(stateDir, active)], publish: config.permissions?.publish !== false })
      } catch { send(400, {}) }
    }
    sub.effect(() => sub.webServer.register({ kind: 'prefix', path: '/npm-release', handler }))
  })
  ctx.effect(() => () => { for (const job of active.values()) if (!job.progress.detached) job.cancel() }, 'npm-release: cancel active tasks')
  return {
    preferences,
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
        progress, update,
        authorize({ url, attemptId, link }) {
          update({ url, phase: 'authorization', attemptId })
          return exec.onAuthRequired?.({ url, attemptId, link, name: progress.name, version: progress.version, registry: progress.registry })
        },
        finish() { active.delete(progress.id); refreshed = 0 },
      }
    },
  }
}
