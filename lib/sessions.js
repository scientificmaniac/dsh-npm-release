import { fork } from 'node:child_process'
import { connect } from 'node:net'
import { readFile, readdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { defaultStateDir } from './attempts.js'

export const sessionRoot = (dir = defaultStateDir) => path.resolve(dir, 'sessions')
const valid = s => typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s)
export function endpoint(dir, key) {
  if (process.platform === 'win32') return '\\\\.\\pipe\\dsh-npm-' + key
  // Linux 抽象命名空间不受 sun_path 长度限制，状态目录再深也能启动后台任务；
  // 套接字只用于本机的控制通道，数据文件仍在 stateDir，访问仍需进程生成的随机密钥。
  if (process.platform === 'linux') return '\0dsh-npm-' + key
  return path.join(dir, key.slice(0, 16) + '.sock')
}

export async function session(stateDir, id, cancel = false) {
  if (!valid(id)) return
  const dir = sessionRoot(stateDir)
  try {
    const { key, pid } = JSON.parse(await readFile(path.join(dir, id + '.json'), 'utf8'))
    if (!valid(key) || !Number.isInteger(pid) || pid < 1) return
    try { process.kill(pid, 0) }
    catch (error) {
      if (error.code === 'ESRCH') {
        const file = path.join(dir, id + '.json')
        if (JSON.parse(await readFile(file, 'utf8')).key === key) await unlink(file)
      }
      return
    }
    return await new Promise(resolve => {
      const socket = connect(endpoint(dir, key))
      let data = ''
      socket.setTimeout(1200, () => socket.destroy())
      socket.on('error', () => resolve())
      socket.on('connect', () => socket.write(key + (cancel ? '!' : '?')))
      socket.setEncoding('utf8').on('data', chunk => {
        data += chunk
        if (data.length > 32768) socket.destroy()
      })
      socket.on('close', () => {
        try {
          const job = JSON.parse(data)
          resolve(job.id === id ? job : undefined)
        } catch { resolve() }
      })
    })
  } catch { return undefined }
}

export async function reconnect(stateDir, active) {
  const files = await readdir(sessionRoot(stateDir)).catch(() => [])
  const ids = files.filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(id => !active.has(id))
  return (await Promise.all(ids.map(id => session(stateDir, id)))).filter(Boolean)
}

export function backgroundPublish(options, progress, onReady) {
  if (!valid(progress.id)) throw new Error('Invalid task identifier')
  const { signal, onProgress, onAuthRequired, config, pack, ...input } = options
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = fork(new URL('./publish-worker.js', import.meta.url), [], {
      execArgv: [], detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
    })
    const abort = () => { if (child.connected) child.send({ cancel: true }, () => {}) }
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', reject)
    child.once('close', () => {
      signal.removeEventListener('abort', abort)
      reject(new Error('Interactive worker exited. Verify the version before retrying.'))
    })
    child.on('message', msg => {
      if (msg.progress) onProgress(msg.progress)
      if (msg.ready) onReady?.(msg.ready)
      if (msg.auth) Promise.resolve().then(() => onAuthRequired(msg.auth)).catch(() => {})
      if (msg.result) resolve(msg.result)
      if (msg.error) reject(new Error(msg.error))
    })
    const { integrity, shasum, size, fileCount } = pack
    try {
      child.send({ options: { ...input, pack: { integrity, shasum, size, fileCount },
        config: { authTimeoutMs: config.authTimeoutMs } }, progress }, error => {
        if (error) { child.kill(); reject(error) }
      })
    } catch (error) { child.kill(); reject(error) }
  })
}
