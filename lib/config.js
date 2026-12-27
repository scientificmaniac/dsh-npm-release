import path from 'node:path'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import ini from 'ini'
import { OFFICIAL_REGISTRY, inspectTokenShape, isMirrorRegistry } from './credentials.js'
import { resolveProxy } from './proxy.js'
import { selectedToken } from './token-store.js'

export function registryUrl(value) {
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid registry URL. Use HTTP(S) without credentials or query parameters.')
  }
  return url.href.replace(/\/+$/, '')
}

export function displayUrl(value) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return `${url.protocol}//${url.host}${url.pathname}`
  } catch { return '[invalid URL]' }
}

function expand(value, env) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{([a-zA-Z_]\w*)(\?)?\}/g, (match, key, optional) => {
    if (env[key] === undefined && !optional) throw new Error(`.npmrc 缺少环境变量 / missing environment variable ${key}`)
    return env[key] ?? ''
  })
}

async function readConfig(file) {
  try {
    return ini.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error(`Cannot read npm config (${error.code ?? 'invalid INI'}): ${file}`)
  }
}

// npm 的认证键不含协议，需要按完整 host、端口和最长路径边界选择。
function selectAuth(rc, registry) {
  const { host, pathname } = new URL(registry)
  const target = '//' + host + pathname.replace(/\/?$/, '/')
  const keys = Object.keys(rc).filter(key => /\/:(?:_authToken|_auth|username|_password|certfile|keyfile)$/.test(key))
  const prefixes = keys.map(key => key.slice(0, key.lastIndexOf(':')))
    .filter(prefix => target.startsWith(prefix)).sort((a, b) => b.length - a.length)
  const selected = {}
  for (const prefix of new Set(prefixes)) {
    const get = key => rc[`${prefix}:${key}`]
    if (!selected.certfile && get('certfile')) Object.assign(selected, { certfile: get('certfile'), keyfile: get('keyfile') })
    if (selected.key) continue
    if (get('_authToken') != null) Object.assign(selected, { key: prefix, token: get('_authToken') })
    else if (get('_auth')) Object.assign(selected, { key: prefix, basic: get('_auth') })
    else if (get('username')) Object.assign(selected, { key: prefix, username: get('username'), password: get('_password') })
  }
  return selected
}

export async function resolveSettings({
  dir = process.cwd(), root = dir, manifest = {}, args = {}, config = {}, env = process.env, credentials, token, testToken,
} = {}) {
  const prefix = env.npm_config_prefix ?? env.NPM_CONFIG_PREFIX ?? (process.platform === 'win32'
    ? path.join(env.APPDATA || homedir(), 'npm') : path.resolve(path.dirname(process.execPath), '..'))
  const globalFile = env.npm_config_globalconfig || env.NPM_CONFIG_GLOBALCONFIG || path.join(prefix, 'etc', 'npmrc')
  const userFile = env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG || path.join(homedir(), '.npmrc')
  const [global, user, project] = await Promise.all([globalFile, userFile, path.join(root, '.npmrc')].map(readConfig))
  const rc = { ...global, ...user, ...project }
  const pc = manifest.publishConfig ?? {}
  const scope = (args.package_name || manifest.name)?.match(/^(@[^/]+)\//)?.[1]
  const scoped = scope && `${scope}:registry`
  const scopedRegistry = scoped && (pc[scoped] || rc[scoped])
  const configured = env.npm_config_registry || env.NPM_CONFIG_REGISTRY || rc.registry
  // 保留原先的镜像分流。项目、scope 或调用显式指向镜像时由发布检查阻断。
  const fallback = isMirrorRegistry(configured) && !project.registry ? undefined : configured
  const target = args.registry || pc.registry || scopedRegistry || config.registry || fallback || OFFICIAL_REGISTRY
  const registry = registryUrl(expand(target, env))
  const tag = args.tag || pc.tag || config.tag || env.npm_config_tag || rc.tag || 'latest'
  const accessLevel = args.access || pc.access || config.access || env.npm_config_access || rc.access || 'public'
  if (!/^[\w][\w.-]*$/.test(tag) || !['public', 'restricted'].includes(accessLevel)) throw new Error('Invalid tag or access')
  const chosenProxy = args.proxy ?? (typeof config.proxy === 'object' ? config.proxy?.url : config.proxy)
    ?? expand(rc['https-proxy'] || rc.proxy, env)
  const proxy = chosenProxy === 'off' ? undefined : chosenProxy || (await resolveProxy({ env })).url
  if (proxy && !/^(?:https?|socks[45]h?):\/\//i.test(proxy)) throw new Error('Invalid proxy scheme')

  const oidc = (args.auth_mode ?? config.authMode) === 'oidc'
  const trustedRegistry = registryUrl(config.registry || OFFICIAL_REGISTRY)
  if (oidc && registry !== trustedRegistry) throw new Error('OIDC target must match the configured registry')
  const auth = selectAuth(rc, registry)
  let tokenSource
  if (!oidc) {
    if (testToken && registry === trustedRegistry) {
      token = testToken
      tokenSource = 'DSH Token'
    } else if (token) tokenSource = 'argument'
    else if (config.credentialRef && registry === trustedRegistry) {
      token = (await credentials?.resolve(config.credentialRef))?.value
      if (!token) throw new Error('DSH credential unavailable / 无法读取 DSH 凭据')
      tokenSource = 'DSH'
    } else if (registry === trustedRegistry && config.authMode !== 'oidc') {
      token = await selectedToken(credentials, registry)
      if (token) tokenSource = 'DSH Token'
    }
    if (!token && auth.token != null) {
      token = expand(auth.token, env)
      tokenSource = 'npmrc'
    } else if (!token && !auth.key && registry === trustedRegistry) {
      token = env.NODE_AUTH_TOKEN || env.NPM_TOKEN
      if (token) tokenSource = env.NODE_AUTH_TOKEN ? 'NODE_AUTH_TOKEN' : 'NPM_TOKEN'
    }
  }
  let basic
  if (!oidc && !token && auth.username) {
    if (!auth.password) throw new Error('Missing npmrc _password')
    basic = Buffer.from(`${expand(auth.username, env)}:${Buffer.from(expand(auth.password, env), 'base64').toString()}`).toString('base64')
  } else if (!oidc && !token) basic = expand(auth.basic, env)
  if (basic && !/^[A-Za-z0-9+/]+=*$/.test(basic)) throw new Error('Invalid npmrc _auth')
  const tokenShape = token == null ? undefined : inspectTokenShape(token)
  if (tokenShape?.shape === 'unknown' && registry !== OFFICIAL_REGISTRY && /^[!-~]+$/.test(token)) {
    Object.assign(tokenShape, { ok: true, shape: 'private', reason: undefined })
  }
  const tlsConfig = config.tls ?? {}
  const managed = tokenSource === 'DSH Token'
  // 项目 npmrc 不能为托管 Token 注入自己的根证书、关闭 TLS 或冒用客户端证书通过身份测试。
  if (managed && (String(tlsConfig.strictSSL ?? rc['strict-ssl']) === 'false' ||
      (rc.cafile && !tlsConfig.cafile) || (tlsConfig.cafile && !path.isAbsolute(tlsConfig.cafile) && !tlsConfig.cafile.startsWith('~/')))) {
    throw new Error('DSH Token requires strict TLS. Configure an absolute CA path in Loader if needed.')
  }
  const resolveFile = value => value ? path.resolve(root, expand(value, env).replace(/^~[\\/]/, homedir() + path.sep)) : undefined
  const configuredFile = (key, override, selected) => {
    if (override) return resolveFile(override)
    const source = [project, user, global].find(rc => Object.entries(rc).some(([k, v]) =>
      (k === key || k.endsWith(':' + key)) && v === selected))
    const base = source === global ? path.dirname(globalFile) : source === user ? path.dirname(userFile) : root
    return selected ? path.resolve(base, expand(selected, env).replace(/^~[\\/]/, homedir() + path.sep)) : undefined
  }
  const files = {
    cafile: configuredFile('cafile', tlsConfig.cafile, rc.cafile),
    certfile: !oidc && !managed && configuredFile('certfile', tlsConfig.certfile, auth.certfile),
    keyfile: !oidc && !managed && configuredFile('keyfile', tlsConfig.keyfile, auth.keyfile),
  }
  if (!!files.certfile !== !!files.keyfile) throw new Error('Both certfile and keyfile are required')
  const tls = { rejectUnauthorized: String(tlsConfig.strictSSL ?? rc['strict-ssl'] ?? true) !== 'false' }
  for (const [key, file] of Object.entries(files)) {
    if (file) tls[key.replace('file', '')] = await readFile(file)
  }
  const authorization = token && tokenShape.ok ? `Bearer ${token}` : basic ? `Basic ${basic}` : undefined
  const authMode = oidc ? 'oidc' : tokenSource ?? (basic ? 'basic' : files.certfile ? 'mTLS' : 'none')
  const unbound = authMode === 'none' && registry !== trustedRegistry && !!(config.credentialRef || env.NODE_AUTH_TOKEN || env.NPM_TOKEN)
  const network = { proxy, tls, allowDirectFallback: config.allowDirectFallback === true, authorization }
  return { registry, tag, accessLevel, scope, proxy, network, unbound, files, token, basic, tokenShape, authMode,
    cacheDir: config.cacheDir, userFile, oidc, configuredRegistry: displayUrl(configured),
    provenance: args.provenance ?? pc.provenance ?? config.provenance,
    provenanceFile: args.provenance_file ?? pc['provenance-file'] ?? config.provenanceFile,
    mirrorIgnored: !fallback && isMirrorRegistry(configured) }
}

export function redact(text, settings = {}) {
  let result = String(text ?? '')
  for (const secret of [settings.token, settings.basic, process.env.NODE_AUTH_TOKEN, process.env.NPM_TOKEN,
    process.env.NPM_ID_TOKEN, process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, process.env.SIGSTORE_ID_TOKEN]) {
    if (secret) result = result.replaceAll(secret, '[redacted]')
  }
  return result.replace(/https?:\/\/[^\s"'<>]*\/(?:auth\/cli\/|login\?next=|-\/v1\/done\?)[^\s"'<>]+/gi, '[authorization]')
    .replace(/(\/\/)[^\s/@]+:[^\s/@]+@/g, '$1***@').replace(/npm_[a-z0-9]{20,}/gi, '[redacted]')
}
