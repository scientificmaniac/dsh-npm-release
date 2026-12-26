#!/usr/bin/env node
/**
 * 联网验收：对 npmjs 上真实存在的公开包执行下载 + registry ECDSA 签名 +
 * Sigstore 透明日志/SLSA 来源证明校验。默认 npm test 不运行本脚本。
 *
 * 运行：npm run test:live
 * 可用 LIVE_PACKAGE / LIVE_VERSION / LIVE_REGISTRY 指向其他可信源。
 * 输出只包含公开的包标识、摘要与验收结论，不读取或打印本机 npm 凭据。
 */
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { verifyPackage } from '../lib/verify.js'

const registry = process.env.LIVE_REGISTRY || 'https://registry.npmjs.org'
const name = process.env.LIVE_PACKAGE || 'semver'
const version = process.env.LIVE_VERSION || '7.8.6'
// 固定验收样本，避免同一版本号被重新打包时把“摘要变了”误当成验签成功。
const expected = process.env.LIVE_INTEGRITY
  || (name === 'semver' && version === '7.8.6'
    ? 'sha512-9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw=='
    : '')

const started = Date.now()
const signal = AbortSignal.timeout(120000)
const result = await verifyPackage({
  args: {
    verify_signatures: true,
    verify_provenance: true,
    download: true,
    compare_local: false,
    expected_integrity: expected,
    wait_ms: 45000,
  },
  settings: { registry, network: { tls: { rejectUnauthorized: true } }, tag: 'latest' },
  config: { networkTimeoutMs: 30000, verifyIntervalMs: 1000, permissions: {} },
  name, version, stateDir: path.join(tmpdir(), 'dsh-npm-release-live-' + randomUUID()),
  dir: process.cwd(), signal, manifest: null,
})

const report = {
  registry, name, version, elapsedMs: Date.now() - started,
  ok: result.ok === true,
  visible: result.visible === true,
  inDistTag: result.inDistTag === true,
  identity: result.identity,
  matchesMetadata: result.matchesMetadata,
  registryIntegrity: result.integrity,
  downloadHash: result.downloadHash,
  signatures: result.evidence?.signatures,
  provenance: result.evidence?.provenance,
  error: result.error || result.downloadError || result.localError,
}
console.log(JSON.stringify(report, null, 2))
const complete = report.ok && ['signatures', 'provenance'].every(kind => report[kind]?.ok === true && report[kind]?.status === 'verified')
if (!complete) {
  console.error('LIVE_EVIDENCE_UNCONFIRMED')
  process.exitCode = 1
}
