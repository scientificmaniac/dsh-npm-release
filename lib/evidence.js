import { createPublicKey, verify } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { locateNpm } from './npm-run.js'
import { fetchWithFallback } from './http.js'

async function registryJSON(target, { settings, signal }) {
  const base = new URL(settings.registry + '/')
  const url = new URL(target, base)
  const { authorization, ...net } = settings.network
  if (url.origin !== base.origin || url.protocol !== 'https:' || !net.tls.rejectUnauthorized ||
      url.username || url.password || !url.pathname.startsWith(base.pathname)) throw new Error('Trusted registry HTTPS required')
  const response = await fetchWithFallback(url, { ...net, signal, timeoutMs: 30000, maxBytes: 4194304,
    headers: { accept: 'application/json', ...(authorization ? { authorization } : {}) } })
  if (!response.ok) throw new Error(response.error || 'HTTP ' + response.status)
  return JSON.parse(response.body)
}

async function signatures(options, dist, publishedAt) {
  if (!Array.isArray(dist.signatures) || !dist.signatures.length) throw new Error('Missing registry signature')
  const pinned = options.config.registryKeys?.[options.settings.registry]
  const keys = pinned ?? (await registryJSON('-/npm/v1/keys', options)).keys
  const data = Buffer.from(`${options.name}@${options.version}:${dist.integrity}`)
  for (const { keyid, sig } of dist.signatures) {
    const key = keys.find(k => k.keyid && k.keyid === keyid && k.scheme === 'ecdsa-sha2-nistp256')
    if (!key || key.expires != null && !(Date.parse(publishedAt ?? new Date().toISOString()) < Date.parse(key.expires))) {
      throw new Error('Unknown or expired registry key')
    }
    const publicKey = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(key.key, 'base64') })
    if (publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        !verify('sha256', data, publicKey, Buffer.from(sig, 'base64'))) throw new Error('Invalid registry signature')
  }
  return pinned ? 'pinned keys' : 'registry keys'
}

async function provenance(options, dist) {
  if (!dist.attestations?.url) throw new Error('Missing attestations URL')
  const { attestations } = await registryJSON(dist.attestations.url, options)
  const npm = await locateNpm()
  if (!npm.prefixArgs.length || npm.viaShell) throw new Error('Set DSH_NPM_RELEASE_NPM_CLI to npm-cli.js')
  const cli = await realpath(npm.prefixArgs[0])
  const bundled = name => createRequire(cli)(path.resolve(path.dirname(cli), '../node_modules', name))
  const sigstore = bundled('sigstore')
  const purl = bundled('npm-package-arg').toPurl(options.name + '@' + options.version)
  const digest = Buffer.from(dist.integrity.slice(7), 'base64').toString('hex')
  const proofs = attestations.filter(a => /^https:\/\/slsa\.dev\/provenance\/v(?:0\.2|1)$/.test(a.predicateType))
  if (!proofs.length) throw new Error('No SLSA provenance')
  for (const { predicateType, bundle } of proofs) {
    options.signal?.throwIfAborted()
    const envelope = bundle.dsseEnvelope
    if (envelope?.payloadType !== 'application/vnd.in-toto+json') throw new Error('Missing in-toto envelope')
    await sigstore.verify(bundle, { tlogThreshold: 1 })
    const statement = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'))
    if (statement.predicateType !== predicateType || !statement.predicate ||
        !statement.subject?.some(s => s.name === purl && s.digest?.sha512 === digest)) {
      throw new Error('Provenance subject, digest or predicate mismatch')
    }
  }
  return 'Sigstore · ' + purl
}

export async function verifyEvidence(options, dist, result) {
  const checks = {}
  for (const [kind, check] of Object.entries({ signatures, provenance })) {
    if (!options.args['verify_' + kind]) continue
    try {
      if (!result.identity || !result.matchesMetadata) throw new Error('Matching archive required')
      checks[kind] = { ok: true, detail: await check(options, dist, result.publishedAt) }
    } catch (error) { checks[kind] = { ok: false, detail: error.message } }
  }
  return checks
}
