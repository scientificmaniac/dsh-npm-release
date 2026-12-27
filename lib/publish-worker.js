import { createServer } from 'node:net'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, unlink, writeFile, rmdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { runPublish } from './publish-runner.js'
import { sessionRoot, endpoint } from './sessions.js'
import { inside } from './npm-run.js'
import { landing } from './interactive.js'

const controller = new AbortController()
const send = message => { if (process.connected) process.send(message, () => {}) }

async function run(options, progress, signal) {
  const root = sessionRoot(options.stateDir)
  if (inside(options.dir, root)) throw new Error('stateDir must be outside the package')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const key = randomUUID()
  const file = path.join(root, progress.id + '.json')
  let page
  const server = createServer(socket => {
    socket.setTimeout(1500, () => socket.destroy())
    socket.on('error', () => {})
    let data = ''
    socket.on('data', chunk => {
      data += chunk
      if (data.length < key.length + 1) return
      if (data !== key + '?' && data !== key + '!') return socket.destroy()
      if (data.endsWith('!')) controller.abort()
      socket.end(JSON.stringify({ ...progress, link: page?.link }))
    })
  })
  server.listen(endpoint(root, key))
  await once(server, 'listening')
  let saved = false
  try {
    await writeFile(file, JSON.stringify({ key, pid: process.pid }), { flag: 'wx', mode: 0o600 })
    saved = true
    page = await landing(() => progress.url, `${progress.name}@${progress.version} · ${progress.registry}`).catch(() => undefined)
    return await runPublish({ ...options, taskId: progress.id, signal,
      onProgress(change) {
        Object.assign(progress, change)
        if (change.phase === 'exited' || change.phase === 'verifying') {
          page?.close()
          page = undefined
          delete progress.url
        }
        send({ progress: { ...change, detached: true } })
        if (change.phase === 'publishing') {
          const { name, version, registry, attemptId } = progress
          send({ ready: { name, version, registry, attemptId, link: page?.link } })
        }
      },
      onAuthRequired(auth) {
        if (signal.aborted) return
        Object.assign(progress, auth, { phase: 'authorization' })
        send({ auth: { ...auth, link: page?.link } })
      },
    })
  } finally {
    delete progress.url
    page?.close()
    server.close()
    if (saved) await unlink(file).catch(() => {})
    if (!process.connected && options.artifact) {
      await unlink(options.artifact).catch(() => {})
      await rmdir(path.dirname(options.artifact)).catch(() => {})
    }
  }
}

if (process.send && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let started = false
  process.once('disconnect', () => { if (!started) process.exitCode = 1 })
  process.on('message', message => {
    if (message.cancel) return controller.abort()
    if (started) return
    started = true
    run(message.options, message.progress, controller.signal)
      .then(result => send({ result }), error => send({ error: error.message }))
      .finally(() => { if (process.connected) process.disconnect() })
  })
}
