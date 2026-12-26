import { createPublicKey, verify } from 'node:crypto'
import semver from 'semver'
import { fetchWithFallback } from './http.js'

class Unavailable extends Error {}

async function registryJSON(target, { settings, signal }) {
  const base = new URL(settings.registry + '/')
  const url = new URL(target, base)
  const { authorization, ...net } = settings.network
  if (url.origin !== base.origin || url.protocol !== 'https:' || !net.tls.rejectUnauthorized ||
      url.username || url.password || !url.pathname.startsWith(base.pathname)) throw new Unavailable('Trusted registry HTTPS required')
  const response = await fetchWithFallback(url, { ...net, signal, timeoutMs: 30000, maxBytes: 4194304,
    headers: { accept: 'application/json', ...(authorization ? { authorization } : {}) } })
  signal?.throwIfAborted()
  if (!response.ok || response.status !== 200) throw new Unavailable(response.error || 'HTTP ' + response.status)
  try { return JSON.parse(response.body) }
  catch { throw new Unavailable('Malformed registry evidence response') }
}

async function signatures(options, dist, publishedAt) {
  if (!Array.isArray(dist.signatures) || !dist.signatures.length) throw new Unavailable('Missing registry signature')
  const pinned = options.config.registryKeys?.[options.settings.registry]
  const keys = pinned ?? (await registryJSON('-/npm/v1/keys', options)).keys
  if (!Array.isArray(keys) || !keys.length) throw new Unavailable('Missing trusted registry keys')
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
  if (!dist.attestations?.url) throw new Unavailable('Missing attestations URL')
  const { attestations } = await registryJSON(dist.attestations.url, options)
  if (!Array.isArray(attestations)) throw new Unavailable('Registry returned no attestation list')
  if (!semver.valid(options.version)) throw new Error('Expected an exact package version')
  const purl = 'pkg:npm/' + options.name.replace(/^@/, '%40') + '@' + options.version
  const digest = Buffer.from(dist.integrity.slice(7), 'base64').toString('hex')
  const proofs = attestations.filter(a => /^https:\/\/slsa\.dev\/provenance\/v(?:0\.2|1)$/.test(a.predicateType))
  if (!proofs.length) throw new Unavailable('No SLSA provenance')
  let verifier
  try {
    const sigstore = await import('sigstore')
    if (typeof sigstore.createVerifier !== 'function') throw new Unavailable('Incompatible sigstore API. Install sigstore 4.x.')
    verifier = await sigstore.createVerifier({ tlogThreshold: 1, retry: 0, timeout: 10000,
      tufForceCache: options.config.sigstoreOffline === true })
  } catch (error) {
    if (error instanceof Unavailable) throw error
    if (['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error.code)) throw new Unavailable('Install the optional sigstore dependency on a supported Node version.')
    throw new Unavailable('Cannot load Sigstore trust roots or verifier: ' + error.message)
  }
  for (const { predicateType, bundle } of proofs) {
    options.signal?.throwIfAborted()
    const envelope = bundle.dsseEnvelope
    if (envelope?.payloadType !== 'application/vnd.in-toto+json') throw new Error('Missing in-toto envelope')
    await verifier.verify(bundle)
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
      checks[kind] = { ok: true, status: 'verified', detail: await check(options, dist, result.publishedAt) }
    } catch (error) {
      options.signal?.throwIfAborted()
      checks[kind] = { ok: false, status: error instanceof Unavailable ? 'unavailable' : 'invalid', detail: error.message }
    }
  }
  return checks
}
