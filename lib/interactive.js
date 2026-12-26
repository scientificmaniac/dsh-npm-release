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
    res.end(`<!doctype html><title>npm 2FA</title><h1>npm 2FA</h1><p>${escape(label)}</p><a rel="noreferrer" href="${escape(url)}">本人确认 / Authorize on ${escape(new URL(url).host)}</a>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  return { link: 'http://' + host + key, close() { server.close(); server.closeAllConnections() } }
}

// 只在没有实时回调的工具调用遇到挑战时提前返回。原任务继续持有 PTY、锁和归档。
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
    if (!['publish', 'stage'].includes(args.action) || exec.onAuthRequired || args.dry_run) return execute(args, exec)
    const id = randomUUID()
    const task = { controller: new AbortController() }
    const abort = () => task.controller.abort()
    if (exec.signal?.aborted) abort()
    exec.signal?.addEventListener('abort', abort, { once: true })
    let notify
    const challenge = new Promise(resolve => { notify = resolve })
    const clear = () => {
      task.page?.close()
      task.page = undefined
      task.waiting = false
    }
    const run = execute(args, {
      taskId: id, agent: exec.agent, session: exec.session, cwd: exec.cwd, signal: task.controller.signal,
      onProgress(event) {
        if (event.phase !== 'authorization') {
          clear()
          task.message = `${event.name}@${event.version} · ${event.phase} · task_id=${id}`
        }
        return exec.onProgress?.(event)
      },
      async onAuthRequired({ url, link, attemptId, name, version, registry }) {
        task.waiting = true
        const label = `${name}@${version} · ${registry}`
        const page = link ? { link, close() {} } : await landing(url, label).catch(() => undefined)
        if (!task.waiting || task.controller.signal.aborted) return page?.close()
        task.page = page
        exec.signal?.removeEventListener('abort', abort)
        task.message = [label, 'waiting-for-authorization · ' + t('npm 正在后台等待本人确认', 'npm is waiting for human approval.'),
          page?.link, t('在本机打开上方入口，或在 DSH 设置页中确认。不要重发。', 'Open locally or in DSH settings → npm release. Do not republish.'),
          'attempt_id=' + attemptId, JSON.stringify({ action: 'status', task_id: id }),
          t('取消 ', 'Cancel ') + JSON.stringify({ action: 'cancel', task_id: id })].filter(Boolean).join('\n')
        tasks.set(id, task)
        notify(task.message)
      },
    }).catch(() => t('任务中断，请 verify。', 'Task interrupted. Run verify.')).then(result => {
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
