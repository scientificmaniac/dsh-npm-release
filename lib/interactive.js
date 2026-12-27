import { session } from './sessions.js'
import { recentAttempts } from './attempts.js'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

// npm 的网页登录链接不进入工具历史。随机本机入口仅在当前授权会话有效，不自动跳转。
export async function landing(url, label) {
  const key = '/' + randomUUID()
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.headers.host !== host || req.url !== key) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    })
    const target = typeof url === 'function' ? url() : url
    const page = `<!doctype html><meta charset="utf-8"><title>npm 2FA</title><h1>npm 2FA</h1><p>${escape(label)}</p>`
    // Refresh this same loopback page only. Following the npm link always requires a click.
    if (!target) return res.end(page + '<meta http-equiv="refresh" content="2"><p>正在等待 npm 授权请求，请勿重发。 / Waiting for npm. Do not republish.</p>')
    res.end(page + `<a rel="noreferrer" href="${escape(target)}">本人确认 / Authorize on ${escape(new URL(target).host)}</a>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  return { link: 'http://' + host + key, close() { server.close(); server.closeAllConnections() } }
}

// Only a worker holding the publish lock may announce a background task.
export function interactiveTools(execute, config = {}, host) {
  const tasks = new Map()
  return async (args, exec = {}) => {
    const en = (args.locale ?? config.locale ?? (await host?.preferences())?.locale ?? 'zh').startsWith('en')
    const t = (zh, english) => en ? english : zh
    if (args.task_id && ['status', 'cancel'].includes(args.action)) {
      const task = tasks.get(args.task_id)
      if (!task) {
        if (args.action === 'cancel' && host?.cancel?.(args.task_id)) {
          return t('正在取消。请用 status 查询结果。', 'Cancelling. Check status for the outcome.')
        }
        const live = await session(config.stateDir, args.task_id, args.action === 'cancel')
        if (live) return [live.name + '@' + live.version, args.action === 'cancel' ? 'cancelling' : live.phase,
          args.action === 'status' && live.link, t('请在 DSH 设置页查看进度，不要重发。', 'See DSH settings for progress. Do not republish.')].filter(Boolean).join('\n')
        const current = (await host?.jobs?.() ?? []).find(item => item.id === args.task_id)
        if (current) return `${current.name}@${current.version} · ${current.phase} · task_id=${current.id}`
        const record = (await recentAttempts(config.stateDir)).find(item => item.taskId === args.task_id)
        return (record ? record.name + '@' + record.version + ' · ' + record.status : t('任务已过期', 'Task expired')) +
          t('。请用 verify 核对版本。', '. Check the version with verify.')
      }
      if (args.action === 'cancel' && !task.result) {
        task.controller.abort()
        return t('正在取消。请用 status 查询结果。', 'Cancelling. Check status for the outcome.')
      }
      return task.result ?? task.message
    }
    if (args.action === 'cancel') return t('缺少 task_id', 'Missing task_id')
    if (!['publish', 'stage'].includes(args.action) || args.dry_run) return execute(args, exec)
    const id = randomUUID()
    const task = { controller: new AbortController() }
    const callback = typeof exec.onAuthRequired === 'function'
    const commands = [JSON.stringify({ action: 'status', task_id: id }),
      t('取消 ', 'Cancel ') + JSON.stringify({ action: 'cancel', task_id: id })]
    const abort = () => task.controller.abort()
    if (exec.signal?.aborted) abort()
    exec.signal?.addEventListener('abort', abort, { once: true })
    let notify
    const challenge = new Promise(resolve => { notify = resolve })
    let timer
    let finished = false
    const handoff = () => {
      if (finished || task.controller.signal.aborted || tasks.has(id)) return
      clearTimeout(timer)
      exec.signal?.removeEventListener('abort', abort)
      tasks.set(id, task)
      notify(task.message)
    }
    const schedule = () => {
      if (timer || tasks.has(id) || finished) return
      // Give a live callback time to complete, but never block for the whole PTY timeout.
      const timeout = config.authTimeoutMs ?? config.timeoutMs ?? 240000
      const delay = config.interactiveReturnMs ?? (callback ? 8000 : 2000)
      timer = setTimeout(handoff, Math.max(0, Math.min(delay, timeout / 2)))
    }
    const clear = () => {
      task.page?.close()
      task.page = undefined
      task.waiting = false
    }
    const run = execute(args, {
      taskId: id, agent: exec.agent, session: exec.session, cwd: exec.cwd, signal: task.controller.signal,
      onInteractiveReady({ name, version, registry, link, attemptId }) {
        task.message = [`${name}@${version} · ${registry}`, 'publishing · ' +
          t('交互任务已启动。如需本人确认，请在本机入口或 DSH 设置页查看。请勿重发。',
            'Interactive task started. Check the local page or DSH settings for authorization. Do not republish.'),
          link, 'attempt_id=' + attemptId, ...commands].filter(Boolean).join('\n')
        schedule()
      },
      onProgress(event) {
        if (event.phase !== 'authorization') {
          clear()
          task.message = [`${event.name}@${event.version} · ${event.phase} · task_id=${id}`, ...commands].join('\n')
        }
        return exec.onProgress?.(event)
      },
      async onAuthRequired(event) {
        const { url, link, attemptId, name, version, registry } = event
        if (callback) Promise.resolve().then(() => exec.onAuthRequired(event)).catch(() => {})
        task.waiting = true
        const label = `${name}@${version} · ${registry}`
        const page = link ? { link, close() {} } : await landing(url, label).catch(() => undefined)
        if (!task.waiting || task.controller.signal.aborted) return page?.close()
        task.page = page
        task.message = [label, 'waiting-for-authorization · ' + t('npm 正在后台等待本人确认', 'npm is waiting for human approval.'),
          page?.link, page ? t('在本机打开上方入口，或在 DSH 设置页中确认。不要重发。', 'Open locally or in DSH settings → npm release. Do not republish.')
            : t('本机入口不可用，请在 DSH 设置页中确认。不要重发。', 'Local link unavailable. Use DSH settings. Do not republish.'),
          'attempt_id=' + attemptId, ...commands].filter(Boolean).join('\n')
        if (callback) schedule()
        else handoff()
      },
    }).catch(() => t('任务中断，请 verify。', 'Task interrupted. Run verify.')).then(result => {
      finished = true
      clearTimeout(timer)
      clear()
      exec.signal?.removeEventListener('abort', abort)
      if (tasks.has(id)) {
        task.result = result
        task.message = undefined
        setTimeout(() => tasks.delete(id), 900000).unref()
      }
      return result
    })
    return Promise.race([run, challenge])
  }
}
