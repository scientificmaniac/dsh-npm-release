/**
 * 通过 GitHub REST API 创建 Release，不依赖 gh CLI。
 *
 * 凭据优先读 GITHUB_TOKEN / GH_TOKEN，其次用 `git credential fill` 读取本机已保存的
 * github.com 凭据（Git Credential Manager、osxkeychain、libsecret 等均可）。Token 只在
 * 本进程内用于请求头，不写入日志、回执或错误消息。
 */
import { spawn } from 'node:child_process'
import { probeFetch } from './http.js'

const API = 'https://api.github.com'

function credentialPassword(text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('password=')) return line.slice(9).trim()
  }
  return ''
}

/** 读取 GitHub Token：环境变量优先，其次 git credential fill。 */
export function readGitHubToken({ cwd, repo, signal, env = process.env } = {}) {
  const fromEnv = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim()
  if (fromEnv) return Promise.resolve(fromEnv)
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn('git', ['credential', 'fill'], {
        cwd, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      })
    } catch {
      reject(new Error('无法启动 git 读取 GitHub 凭据。请设置 GITHUB_TOKEN（需 repo 权限），或先让 git 保存 github.com 凭据。'))
      return
    }
    let stdout = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      fn(value)
    }
    const fail = () => finish(reject, new Error('无法读取 GitHub 凭据。请设置 GITHUB_TOKEN（需 repo 权限），或先让 git 保存 github.com 凭据（如 git credential approve / 凭据管理器）。'))
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail() }, 15000)
    const onAbort = () => { child.kill('SIGKILL'); finish(reject, signal.reason ?? new Error('已取消')) }
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    // stderr 可能带本机路径，不写入错误消息。
    child.stderr.resume()
    child.once('error', fail)
    child.once('close', code => {
      const password = credentialPassword(stdout)
      if (code !== 0 || !password) fail()
      else finish(resolve, password)
    })
    child.stdin.end(`protocol=https\nhost=github.com\npath=${repo}.git\n\n`)
  })
}

function githubMessage(status, data, error) {
  const detail = typeof data?.message === 'string' ? data.message : ''
  if (status === 401) return 'GitHub 凭据被拒绝（HTTP 401），Token 可能已失效。'
  if (status === 403) return 'GitHub 拒绝访问（HTTP 403）：' + (detail || 'Token 缺少 repo 权限、触发限流或被 SAML 策略拦截。')
  if (status === 404) return 'GitHub 返回 404：仓库不存在，或 Token 无权访问该仓库。'
  if (status === undefined) return '无法连接 GitHub API' + (error ? '（' + error + '）' : '') + '。请检查网络或代理。'
  return `GitHub API 请求失败（HTTP ${status}）` + (detail ? '：' + detail : '。')
}

async function apiRequest({ method, path, token, body, signal, proxy, allowDirectFallback, timeoutMs = 30000 }) {
  const headers = {
    accept: 'application/vnd.github+json', authorization: 'Bearer ' + token, 'user-agent': 'dsh-npm-release',
    'x-github-api-version': '2022-11-28',
  }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await probeFetch(API + path, {
    method, headers, proxy, allowDirectFallback: allowDirectFallback === true, timeoutMs, signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data
  if (response.body) { try { data = JSON.parse(response.body) } catch { data = undefined } }
  return { status: response.status, data, error: response.error }
}

function normalize(data) {
  if (!data || typeof data.tag_name !== 'string') return undefined
  return { tagName: data.tag_name, draft: data.draft === true, htmlUrl: typeof data.html_url === 'string' ? data.html_url : undefined }
}

/** 查询 tag 对应的 Release；不存在返回 undefined，其他错误抛出。 */
export async function findRelease({ repo, tag, token, signal, proxy, allowDirectFallback, timeoutMs }) {
  const result = await apiRequest({
    method: 'GET', path: `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    token, signal, proxy, allowDirectFallback, timeoutMs,
  })
  if (result.status === 404) return undefined
  if (result.status !== 200) throw new Error(githubMessage(result.status, result.data, result.error))
  const release = normalize(result.data)
  if (!release) throw new Error('GitHub API 返回了无法解析的 Release 响应。')
  return release
}

/** 创建并回查 Release；Release 已存在且非草稿时视为已完成。 */
export async function publishRelease({ repo, tag, version, notes, token, signal, proxy, allowDirectFallback, timeoutMs }) {
  const existing = await findRelease({ repo, tag, token, signal, proxy, allowDirectFallback, timeoutMs })
  if (existing) {
    if (existing.draft) throw new Error('Review the existing GitHub Release or draft')
    return existing
  }
  const body = { tag_name: tag, name: tag, draft: false, prerelease: !!(version && String(version).includes('-')) }
  if (notes) body.body = notes
  else body.generate_release_notes = true
  const created = await apiRequest({
    method: 'POST', path: `/repos/${repo}/releases`, token, body, signal, proxy, allowDirectFallback, timeoutMs,
  })
  if (created.status !== 201) {
    // 并发下可能刚被创建：回查确认；仍不存在才报告错误。
    const again = await findRelease({ repo, tag, token, signal, proxy, allowDirectFallback, timeoutMs }).catch(() => undefined)
    if (again && !again.draft) return again
    throw new Error(githubMessage(created.status, created.data, created.error))
  }
  const confirmed = await findRelease({ repo, tag, token, signal, proxy, allowDirectFallback, timeoutMs })
  if (!confirmed || confirmed.tagName !== tag || confirmed.draft) throw new Error('GitHub Release 创建后回查未确认。')
  return confirmed
}
