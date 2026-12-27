/** 只管理 npm-release 自己的 DSH record。浏览器没有读取密钥或指定其他凭据引用的接口。 */
import { createHash, randomUUID } from 'node:crypto'
import { OFFICIAL_REGISTRY, assessTokenReadiness, inspectTokenAccess, inspectTokenShape, isMirrorRegistry } from './credentials.js'
import { fetchWithFallback } from './http.js'

const recordKey = registry => 'npm-release/registry-' + createHash('sha256').update(registry).digest('hex')
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
const validName = name => typeof name === 'string' && /^[\p{L}\p{N} ._@/-]{1,32}$/u.test(name) && !/npm_/i.test(name)

function validToken(token, registry) {
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(token)) return false
  const shape = inspectTokenShape(token)
  return shape.ok || registry !== OFFICIAL_REGISTRY && shape.shape === 'unknown' && /^[\w.~+/-]+=*$/.test(token)
}

function unpack(record, registry) {
  if (record === undefined) return { version: 1, registry, active: null, items: [] }
  const data = record?.payload
  if (record?.kind !== 'grant' || data?.version !== 1 || data.registry !== registry || !Array.isArray(data.items) ||
      !data.items.every(item => validId(item?.id) && validName(item.name) && validToken(item.token, registry) &&
        Number.isSafeInteger(item.updated)) || data.active !== null && !data.items.some(item => item.id === data.active)) {
    throw new Error('Invalid npm-release credential record')
  }
  return data
}

export async function selectedToken(credentials, registry) {
  if (!credentials?.readRecord || !registry.startsWith('https://') || isMirrorRegistry(registry)) return
  try {
    const data = unpack(await credentials.readRecord(recordKey(registry)), registry)
    return data.items.find(item => item.id === data.active)?.token
  } catch {
    // 存储异常时不能静默切换到另一个 npm 账号。
    throw new Error('DSH token store unavailable / 无法读取 DSH 发布凭据')
  }
}

// 只读身份查询，再尽力核对 Token 自身的发布属性；任何探测失败都不会阻断保存或发布。
export async function testIdentity(settings, signal, timeoutMs = 12000) {
  const { registry, network, token } = settings
  if (!registry.startsWith('https://') || isMirrorRegistry(registry) || !network.tls.rejectUnauthorized ||
      !validToken(token, registry) || network.authorization !== 'Bearer ' + token) return { code: 'unsafe' }
  const response = await fetchWithFallback(registry + '/-/whoami', {
    ...network, signal, timeoutMs, maxBytes: 16384,
    headers: { accept: 'application/json', authorization: network.authorization, 'user-agent': 'dsh-npm-release' },
  })
  const status = response.status
  if (status !== 200) return { code: status ? 'rejected' : 'network', status }
  let username
  try { username = JSON.parse(response.body)?.username } catch { /* 不回传源站原始内容。 */ }
  if (typeof username !== 'string' || !/^[\w.@-]{1,100}$/.test(username) ||
      /npm_/i.test(username) || username.includes(token)) return { code: 'unexpected' }
  // 身份有效只说明 Token 没写错。发布是否就绪（bypass_2fa、包写入权限、到期）另行尽力核对。
  const access = await inspectTokenAccess({ registry, network, token, signal, proxy: settings.proxy, timeoutMs: Math.min(timeoutMs, 8000) })
  if (signal?.aborted) return { code: 'network' }
  return { code: 'verified', username, publish: assessTokenReadiness(access) }
}

class InputError extends Error {}

// 返回给页面的对象始终显式选字段。测试不写入，保存不触网，所有修改都在宿主的记录锁内完成。
export async function tokenRequest({ credentials, config, registry, body, probe }) {
  const { op, id } = body
  const locked = !registry.startsWith('https://') || isMirrorRegistry(registry) || String(config.tls?.strictSSL) === 'false'
    ? 'unsafe' : config.authMode === 'oidc' ? 'oidc' : config.credentialRef ? 'loader' : null
  const writable = typeof credentials?.modifyRecord === 'function'
  const view = data => ({
    registry, locked, writable, active: data.active,
    items: data.items.map(({ id, name, updated }) => ({ id, name, updated })),
  })
  if (op !== 'list' && body.registry !== registry) return { code: 'changed' }
  if (locked && !['list', 'remove'].includes(op)) return { code: locked }
  const value = typeof body.token === 'string' ? body.token.trim() : ''
  const key = recordKey(registry)
  try {
    if (op === 'test' && id === undefined) {
      if (!validToken(value, registry)) return { code: 'format' }
      return await probe(value)
    }
    if (typeof credentials?.readRecord !== 'function') return { code: 'unavailable', registry }
    if (op === 'list' || op === 'test') {
      const data = unpack(await credentials.readRecord(key), registry)
      if (op === 'list') return view(data)
      const item = data.items.find(entry => entry.id === id)
      if (!item || body.token !== undefined) return { code: 'changed' }
      return await probe(item.token)
    }
    if (!writable) return { code: 'unavailable' }
    if (!['save', 'activate', 'disable', 'remove'].includes(op)) return { code: 'invalid' }
    if (op === 'remove' && (!validId(id) || body.confirm !== 'remove ' + id)) return { code: 'confirmation' }
    const result = await credentials.modifyRecord(key, async current => {
      const previous = unpack(current, registry)
      const data = { ...previous, items: [...previous.items] }
      const index = data.items.findIndex(item => item.id === id)
      if ((op !== 'save' || id !== undefined) && index === -1) throw new InputError('changed')
      if (op === 'disable' && data.active !== id) throw new InputError('changed')
      if (op === 'save' && index === -1 && body.activate === true && data.active) throw new InputError('changed')
      if (op === 'save') {
        if (!validToken(value, registry)) throw new InputError('format')
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (!validName(name) || name.includes(value) || data.items.some(item => name.includes(item.token) || item.name.includes(value))) {
          throw new InputError('name')
        }
        if (data.items.some(item => item.id !== id && (item.name === name || item.token === value))) throw new InputError('duplicate')
        // 替换后分配新 ID，使旧页面的测试、切换和移除操作失效。
        const item = { id: randomUUID(), name, token: value, updated: Date.now() }
        if (index === -1) data.items.push(item)
        else data.items[index] = item
        if (data.active === id || (index === -1 && body.activate === true)) data.active = item.id
      } else if (op === 'activate') data.active = id
      else {
        if (op === 'remove') data.items.splice(index, 1)
        if (data.active === id) data.active = null
      }
      return { kind: 'grant', payload: data }
    })
    return view(unpack(result, registry))
  } catch (error) {
    return { code: error instanceof InputError ? error.message : 'store' }
  }
}
