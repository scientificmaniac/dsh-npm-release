/** 每次 GET 都显式选择连接方式。禁止重定向，避免跨站发送 registry 凭据。 */
import http from 'node:http'
import https from 'node:https'
import { HttpProxyAgent } from 'http-proxy-agent'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { SocksProxyAgent } from 'socks-proxy-agent'

export async function probeFetch(url, {
  proxy, timeoutMs = 20000, headers = {}, signal, tls, binary = false, maxBytes = 8 * 1024 * 1024,
  method = 'GET', body,
} = {}) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, Math.max(1, timeoutMs))
  let agent
  try {
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort, { once: true })
    const target = new URL(url)
    const secure = target.protocol === 'https:'
    if (!secure && target.protocol !== 'http:') throw new Error('Invalid registry protocol')
    if (proxy) {
      const Agent = /^socks/i.test(proxy) ? SocksProxyAgent : secure ? HttpsProxyAgent : HttpProxyAgent
      // 目标的客户端证书只能给 registry，绝不交给代理。
      agent = new Agent(proxy, { timeout: timeoutMs })
    }
    return await new Promise((resolve, reject) => {
      const request = (secure ? https : http).request(target, {
        ...(secure ? tls : {}), method, headers, agent: agent ?? false, signal: controller.signal,
      }, response => {
        const chunks = []
        let total = 0
        response.on('data', chunk => {
          total += chunk.length
          if (total > maxBytes) response.destroy(new Error('Response exceeds size limit'))
          else chunks.push(chunk)
        })
        response.once('error', reject)
        response.once('end', () => {
          const status = response.statusCode
          const bytes = Buffer.concat(chunks)
          resolve({ ok: status >= 200 && status < 300, status, headers: response.headers,
            body: binary ? bytes : bytes.toString('utf8') })
        })
      })
      request.once('error', reject)
      request.end(body)
    })
  } catch (error) {
    return { ok: false, body: '', headers: {}, error: error.message, code: error.code }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    agent?.destroy()
  }
}

export async function fetchWithFallback(url, { proxy, allowDirectFallback = true, ...options } = {}) {
  const attempts = []
  const started = Date.now()
  const request = async (via, settings) => {
    const result = await probeFetch(url, settings)
    attempts.push({ via, status: result.status, ok: result.ok, error: result.error })
    return { ...result, via, attempts }
  }
  if (!proxy) return request('direct', options)
  const result = await request('proxy', { ...options, proxy })
  const remaining = (options.timeoutMs ?? 20000) - (Date.now() - started)
  if (result.status !== undefined || !allowDirectFallback || remaining <= 0 || options.signal?.aborted) return result
  return { ...await request('direct', { ...options, timeoutMs: remaining }), fellBack: true, proxyError: result.error }
}
