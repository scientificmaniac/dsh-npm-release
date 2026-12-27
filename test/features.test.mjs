/**
 * 1.1.2 之后新增路径的直接断言。
 *
 * 与 integration.mjs 不同，这里不启动真实 npm，只让插件面对回环 registry、
 * 本地生成的 Sigstore/ECDSA 测试材料与临时状态目录；所有默认等待预算都通过
 * 纯策略函数断言，不会让测试真的睡六分钟。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import { resolveSettings } from '../lib/config.js'
import { EventEmitter, once } from 'node:events'
import { Readable } from 'node:stream'
import { createHash, generateKeyPairSync, randomUUID, sign as signData } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { c as createTar } from 'tar'
import { fetchPackageState, inspectVersion, lookupVersion, waitForVersion } from '../lib/registry.js'
import { confirmAttempt, readAttempt, recentAttempts, reconcileAttempt, recordDecision, recordPublish } from '../lib/attempts.js'
import { verifyEvidence } from '../lib/evidence.js'
import { verificationPolicy, verifyPackage } from '../lib/verify.js'
import { renderPublishResult, renderStatus, renderVerifyResult } from '../lib/render.js'
import { runPublish, authorizationLink } from '../lib/publish-runner.js'
import { apply } from '../index.js'
import { setTimeout as delay } from 'node:timers/promises'
import { interactiveTools } from '../lib/interactive.js'
import { connectHost } from '../lib/host.js'
import { maskedTokenMatches, assessTokenReadiness, inspectTokenAccess } from '../lib/credentials.js'
import { publishRelease, readGitHubToken } from '../lib/github-release.js'
import { authorizationRecovery } from '../lib/service.js'

const tmp = await mkdtemp(path.join(tmpdir(), 'npm-release-features-'))
after(() => rm(tmp, { recursive: true, force: true, maxRetries: 3 }))

const stateDir = name => path.join(tmp, 'state-' + name + '-' + randomUUID())
const sha512 = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const integrity = sha512('fixture tarball')
const shasum = 'a'.repeat(40)

async function serve(handler) {
  const server = http.createServer(async (req, res) => {
    try { await handler(req, res) }
    catch (error) { res.statusCode = 500; res.end(String(error)) }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: `http://127.0.0.1:${server.address().port}/repo`,
    close() { server.closeAllConnections(); server.close() },
  }
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

const network = { tls: { rejectUnauthorized: true } }
const tagAndDist = (name, version, digest = integrity, tags = { latest: version }) => ({
  name, 'dist-tags': tags, versions: { [version]: { name, version, dist: { integrity: digest, shasum, tarball: `https://registry.example.test/${name}/-/${version}.tgz` } } },
})

// ——————————————————————————————————————————————
// registry：202 不是失败，单版本端点不能冒充标签已传播
// ——————————————————————————————————————————————
test('registry 202 先待定，单版本端点补全摘要，标签传播后才确认', async t => {
  let phase = 0
  const target = '2.0.0'
  const endpoint = await serve((req, res) => {
    if (req.url === '/repo/demo') {
      if (phase === 0) return json(res, {}, 202)
      if (phase === 1) return json(res, { name: 'demo', 'dist-tags': {}, versions: { [target]: { name: 'demo', version: target, dist: { tarball: 'https://registry.example.test/demo/-/demo.tgz' } } } })
      return json(res, tagAndDist('demo', target))
    }
    if (req.url === '/repo/demo/' + target) {
      if (phase === 1) return json(res, { name: 'demo', version: target, dist: { integrity, shasum, tarball: 'https://registry.example.test/demo/-/demo.tgz' } })
      return json(res, {}, 202)
    }
    json(res, {}, 404)
  })
  t.after(() => endpoint.close())

  const raw = await fetchPackageState({ registry: endpoint.url, name: 'demo', network })
  assert.equal(raw.state, 'not-visible')
  assert.deepEqual(raw.versions, [])
  assert.equal(inspectVersion(raw, target, 'latest').visible, false)

  const seen = new Map()
  const result = await waitForVersion({ registry: endpoint.url, name: 'demo', version: target, tag: 'latest', network,
    timeoutMs: 4000, requestTimeoutMs: 1000, intervalMs: 15, requireTag: true,
    onPoll({ state, count }) {
      seen.set(count, state)
      if (count === 1) phase = 1
      if (count === 2) phase = 2
    } })
  assert.equal(result.ok, true)
  assert.equal(result.count, 3)
  assert.equal(result.source, undefined)
  assert.equal(result.integrity, integrity)
  assert.equal(result.inDistTag, true)
  assert.equal(result.tagVersion, target)
  assert.equal(seen.get(1).state, 'not-visible')
  assert.equal(seen.get(2).source, 'version-endpoint')
  assert.equal(seen.get(2).doc.versions[target].dist.integrity, integrity)
  assert.equal(inspectVersion(seen.get(2), target, 'latest').inDistTag, false)
  assert.deepEqual(result.attempts.map(item => item.state), ['not-visible', 'visible', 'visible'])
})

test('lookupVersion 拒绝错名版本、端点摘要冲突，并忽略无效的单版本文档', async t => {
  let mode = 'listed-name'
  const endpoint = await serve((req, res) => {
    if (req.url === '/repo/conflict') {
      if (mode === 'listed-name') return json(res, { name: 'conflict', versions: { '2.0.0': { name: 'other', version: '2.0.0', dist: { integrity } } } })
      if (mode === 'listed-version') return json(res, { name: 'conflict', versions: { '2.0.0': { name: 'conflict', version: '9.9.9', dist: { integrity } } } })
      if (mode === 'disagree') return json(res, { name: 'conflict', versions: { '2.0.0': { name: 'conflict', version: '2.0.0', dist: { integrity } } } })
      return json(res, { name: 'conflict', versions: { '2.0.0': { name: 'conflict', version: '2.0.0', dist: { tarball: 'https://registry.example.test/conflict/-/conflict.tgz' } } } })
    }
    if (req.url === '/repo/conflict/2.0.0') {
      if (mode === 'disagree') return json(res, { name: 'conflict', version: '2.0.0', dist: { integrity: sha512('different bytes'), tarball: 'https://registry.example.test/conflict/-/conflict.tgz' } })
      if (mode === 'invalid-exact') return json(res, { name: 'not-conflict', version: '2.0.0', dist: { integrity } })
      return json(res, {}, 202)
    }
    json(res, {}, 404)
  })
  t.after(() => endpoint.close())
  const base = { registry: endpoint.url, name: 'conflict', version: '2.0.0', tag: 'latest', network, timeoutMs: 1000 }

  const listedName = await lookupVersion(base)
  assert.equal(listedName.conflict, true)
  assert.equal(listedName.state, 'unknown')
  assert.equal(listedName.error, 'Invalid registry version identity')
  mode = 'listed-version'
  const listedVersion = await lookupVersion(base)
  assert.equal(listedVersion.conflict, true)
  assert.equal(listedVersion.error, 'Invalid registry version identity')

  mode = 'disagree'
  const disagree = await lookupVersion(base)
  assert.equal(disagree.conflict, true)
  assert.equal(disagree.state, 'unknown')
  assert.equal(disagree.error, 'Registry endpoints disagree on integrity')

  mode = 'invalid-exact'
  const invalid = await lookupVersion(base)
  assert.equal(invalid.conflict, undefined)
  assert.equal(invalid.integrity, undefined)
  assert.equal(invalid.source, undefined)
  const detail = inspectVersion(invalid, '2.0.0', 'latest')
  assert.equal(detail.visible, true)
  assert.equal(detail.integrity, undefined)

  const wrongEntry = { state: 'visible', distTags: { latest: '2.0.0' }, doc: { name: 'conflict', versions: { '2.0.0': { name: 'other', dist: { integrity } } } } }
  assert.equal(inspectVersion(wrongEntry, '2.0.0', 'latest').visible, false)
  wrongEntry.doc.versions['2.0.0'] = { name: 'conflict', version: '9.9.9', dist: { integrity } }
  assert.equal(inspectVersion(wrongEntry, '2.0.0', 'latest').visible, false)
})

test('waitForVersion 对 401/503 快速收敛，并有界保留 attempts', async t => {
  let status = 401
  const endpoint = await serve((req, res) => json(res, {}, status))
  t.after(() => endpoint.close())
  const common = { registry: endpoint.url, name: 'demo', version: '1.2.3', tag: 'latest', network, timeoutMs: 3000, requestTimeoutMs: 1000, intervalMs: 10 }

  const denied = await waitForVersion(common)
  assert.equal(denied.ok, false)
  assert.equal(denied.count, 1)
  assert.equal(denied.lastState, 'unknown')
  assert.ok(denied.error.includes('401'))

  status = 503
  const unavailable = await waitForVersion(common)
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.count, 3)
  assert.equal(unavailable.lastState, 'unknown')
  assert.equal(unavailable.attempts.length, 3)
  assert.ok(unavailable.error.includes('503'))

  status = 200
  let reads = 0
  const slow = await serve((req, res) => {
    reads++
    if (req.url === '/repo/slow/1.2.3') return json(res, {}, 404)
    json(res, { name: 'slow', versions: { '9.9.9': { name: 'slow', version: '9.9.9', dist: { integrity } } } })
  })
  t.after(() => slow.close())
  const bounded = await waitForVersion({ ...common, registry: slow.url, name: 'slow', timeoutMs: 15000, maxAttempts: 105, requireTag: true })
  assert.equal(bounded.ok, false)
  assert.equal(bounded.count, 105)
  assert.equal(bounded.attempts.length, 100)
  assert.equal(bounded.lastState, 'visible')
  assert.ok(reads >= 105)

  const controller = new AbortController()
  let polls = 0
  const cancelled = await waitForVersion({ ...common, registry: slow.url, name: 'slow', timeoutMs: 15000, signal: controller.signal,
    onPoll() { polls++; if (polls === 3) controller.abort() } })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.count, 3)
  assert.equal(cancelled.lastState, 'visible')
})

// ——————————————————————————————————————————————
// verify：默认预算与等待策略是可直接断言的契约
// ——————————————————————————————————————————————
test('verificationPolicy 明确默认 360000ms、follow 1800000ms 及快捷路径', () => {
  const version = '1.2.3'
  const base = verificationPolicy({ args: {}, version })
  assert.equal(base.waitMs, 360000)
  assert.equal(base.maxAttempts, Infinity)
  assert.equal(base.timeoutMs, 360000)
  assert.equal(base.requestTimeoutMs, 40000)
  assert.equal(base.intervalMs, 5000)
  assert.equal(base.compareLocal, true)
  assert.equal(base.proof, undefined)

  const confirmed = verificationPolicy({ args: {}, version, receipt: { status: 'published' } })
  assert.equal(confirmed.waitMs, 0)
  assert.equal(confirmed.maxAttempts, 1)
  assert.equal(confirmed.timeoutMs, 40000)
  assert.equal(confirmed.intervalMs, 0)

  const otherPackage = verificationPolicy({ args: {}, version, manifest: { name: 'not-the-target' }, name: 'target' })
  assert.equal(otherPackage.waitMs, 0)
  assert.equal(otherPackage.maxAttempts, 1)

  const external = verificationPolicy({ args: { adopt_external: true, expected_integrity: integrity }, version, manifest: { name: 'not-the-target' }, name: 'target' })
  assert.equal(external.compareLocal, false)
  assert.equal(external.waitMs, 360000)
  assert.equal(verificationPolicy({ args: { adopt_external: true, expected_integrity: integrity, compare_local: true }, version }).compareLocal, true)
  assert.equal(verificationPolicy({ args: { compare_local: false }, version }).compareLocal, false)

  const follow = verificationPolicy({ args: { follow: true }, version, receipt: { status: 'published' } })
  assert.equal(follow.waitMs, 1800000)
  assert.equal(follow.timeoutMs, 1800000)
  assert.equal(follow.intervalMs, 10000)
  assert.equal(follow.maxAttempts, Infinity)
  const tuned = verificationPolicy({ args: { follow: true }, version, config: { followTimeoutMs: 6000, verifyIntervalMs: 500 } })
  assert.equal(tuned.waitMs, 6000)
  assert.equal(tuned.timeoutMs, 6000)
  assert.equal(tuned.intervalMs, 2000)

  assert.equal(verificationPolicy({ args: { wait_ms: 0 }, version, config: { networkTimeoutMs: 1234 } }).maxAttempts, 1)
  assert.equal(verificationPolicy({ args: { wait_ms: 800 }, version }).intervalMs, 200)
  assert.equal(verificationPolicy({ args: {}, version, config: { verifyRetryMs: 4321 } }).waitMs, 4321)
  assert.equal(verificationPolicy({ args: { verify_signatures: true }, version }).proof, true)
  for (const args of [{ follow: true, wait_ms: 1 }, { wait_ms: -1 }, { wait_ms: 1.5 }, { wait_ms: Infinity }]) {
    assert.throws(() => verificationPolicy({ args, version }), /Choose follow or wait_ms|Invalid verification timeout/)
  }
  for (const args of [{ verify_signatures: true }, { verify_provenance: true }, { expected_integrity: integrity }, { adopt_external: true }, { follow: true }]) {
    assert.throws(() => verificationPolicy({ args }), /Specify a version for verification/)
  }
})

test('verifyPackage 在 202 时保持 pending，并给出可继续的 follow 选项', async t => {
  const endpoint = await serve((req, res) => json(res, {}, 202))
  t.after(() => endpoint.close())
  const options = {
    args: { wait_ms: 0, compare_local: false, expected_integrity: integrity, package_dir: tmp },
    settings: { registry: endpoint.url, network, tag: 'latest' }, name: 'pending-demo', version: '1.2.3',
    stateDir: stateDir('pending'), dir: tmp, signal: new AbortController().signal,
    config: { networkTimeoutMs: 1000, verifyIntervalMs: 10, permissions: {} },
  }
  const result = await verifyPackage(options)
  assert.equal(result.state, 'not-visible')
  assert.equal(result.visible, false)
  assert.equal(result.ok, false)
  assert.equal(result.pending, true)
  assert.equal(result.attempts, 1)
  assert.equal(result.expected, integrity)
  assert.deepEqual(result.retryOptions, { verify_signatures: undefined, verify_provenance: undefined, compare_local: false, package_dir: tmp, download: undefined, adopt_external: undefined })
  const zh = renderVerifyResult(result, 'zh').split('\n')
  assert.ok(zh.some(line => line.includes('版本或标签仍待确认，请勿重发')))
  const hint = JSON.parse(zh.find(line => line.startsWith('{"action":"verify"')))
  assert.equal(hint.follow, true)
  assert.equal(hint.wait_ms, undefined)
  assert.equal(hint.expected_integrity, integrity)
  assert.equal(hint.compare_local, false)
  assert.equal(hint.package_dir, tmp)
  const en = renderVerifyResult(result, 'en')
  assert.ok(en.includes('Version or tag still pending'))
  assert.ok(en.includes('"follow":true'))
})

// ——————————————————————————————————————————————
// attempts：待定回执、人工决定与对账
// ——————————————————————————————————————————————
function publishOptions(name, extra = {}) {
  const registry = extra.registry ?? 'https://registry.example.test'
  return { stateDir: extra.stateDir ?? stateDir(name), name, version: '1.2.3', registry, tag: 'latest', accessLevel: 'public',
    settings: { authMode: 'token', registry }, pack: { integrity, shasum, size: 123, fileCount: 2 }, ...extra }
}

test('recordPublish 抛错落为 outcome-unknown，待定回执阻止重发，显式 retry 才开新回执', async () => {
  const opts = publishOptions('crash')
  await assert.rejects(recordPublish(opts, () => { throw new Error('connection reset') }), /connection reset/)
  const crashed = await readAttempt(opts)
  assert.equal(crashed.status, 'outcome-unknown')
  assert.match(crashed.endedAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(crashed.command, 'npm publish')
  let called = false
  const resumed = await recordPublish(opts, async () => { called = true; return { status: 'published' } })
  assert.equal(called, false)
  assert.equal(resumed.resumed, true)
  assert.equal(resumed.status, 'outcome-unknown')
  assert.equal(resumed.stage, false)
  assert.equal(resumed.attemptId, crashed.attemptId)
  assert.equal((await readAttempt(opts)).status, 'outcome-unknown')
  const retried = await recordPublish({ ...opts, retryAttempt: crashed.attemptId }, async () => ({ status: 'published', exitCode: 0 }))
  assert.equal(retried.resumed, undefined)
  assert.notEqual(retried.attemptId, crashed.attemptId)
  assert.equal((await readAttempt(opts)).status, 'published')

  const staged = publishOptions('stage-resume', { stage: true })
  await assert.rejects(recordPublish(staged, async () => { throw new Error('ipc lost') }), /ipc lost/)
  const again = await recordPublish(staged, async () => ({ status: 'published' }))
  assert.equal(again.resumed, true)
  assert.equal(again.stage, true)
  assert.equal(again.status, 'outcome-unknown')
  assert.equal((await readAttempt(staged)).command, 'npm stage publish')
})

test('confirmAttempt 只接受同源、同标签、合法 SHA-512 的可见版本', async () => {
  const opts = publishOptions('confirm')
  await assert.rejects(recordPublish(opts, async () => { throw new Error('lost') }))
  const pending = await readAttempt(opts)
  const good = { visible: true, inDistTag: true, integrity, shasum, tarball: 'https://registry.example.test/confirm/-/confirm-1.2.3.tgz', tag: 'latest', source: 'version-endpoint' }
  assert.equal((await confirmAttempt(opts, pending, { ...good, inDistTag: false })).status, 'outcome-unknown')
  assert.equal((await confirmAttempt(opts, pending, { ...good, visible: false })).status, 'outcome-unknown')
  assert.equal((await confirmAttempt(opts, pending, { ...good, integrity: 'sha512-short' })).status, 'outcome-unknown')
  assert.equal((await confirmAttempt(opts, pending, { ...good, tag: 'next' })).status, 'outcome-unknown')
  assert.equal((await confirmAttempt(opts, pending, { ...good, integrity: sha512('other') })).status, 'outcome-unknown')
  assert.equal((await confirmAttempt({ ...opts, args: { expected_integrity: sha512('other') } }, pending, good)).status, 'outcome-unknown')
  assert.equal((await confirmAttempt({ ...opts, args: { expected_integrity: integrity } }, pending, good)).status, 'published')
  const confirmed = await readAttempt(opts)
  assert.equal(confirmed.status, 'published')
  assert.equal(confirmed.confirmedAt.length > 0, true)
  assert.equal(confirmed.confirmation, 'version-endpoint')
  assert.equal(confirmed.registryIntegrity, integrity)
  assert.equal(confirmed.integrity, integrity)
  assert.equal((await confirmAttempt(opts, confirmed, good)).status, 'published')

  const adoptOpts = { ...publishOptions('adopt'), args: { adopt_external: true }, localIntegrity: integrity }
  assert.equal(await confirmAttempt({ ...adoptOpts, args: {} }, undefined, { ...good, source: undefined }), undefined)
  const adopted = await confirmAttempt(adoptOpts, undefined, { ...good, source: 'registry' })
  assert.equal(adopted.status, 'published')
  assert.equal(adopted.authMode, 'external')
  assert.equal(adopted.command, 'external')
  assert.equal(adopted.confirmation, 'registry')
  assert.equal((await confirmAttempt({ ...adoptOpts, args: { adopt_external: true, expected_integrity: sha512('other') } }, undefined, good)), undefined)
})

test('reconcileAttempt 只在目标源且未被禁用时对账，并按可见性/标签/摘要决定是否确认', async t => {
  let mode = 'visible'
  const endpoint = await serve((req, res) => {
    if (req.url === '/repo/reconcile/1.2.3') return json(res, {}, 404)
    if (mode === 'absent') return json(res, {}, 404)
    if (mode === '503') return json(res, {}, 503)
    if (mode === 'other-tag') return json(res, tagAndDist('reconcile', '1.2.3', integrity, { stable: '1.2.3' }))
    if (mode === 'other-integrity') return json(res, tagAndDist('reconcile', '1.2.3', sha512('replaced')))
    json(res, tagAndDist('reconcile', '1.2.3'))
  })
  t.after(() => endpoint.close())
  const opts = publishOptions('reconcile', { registry: endpoint.url, settings: { authMode: 'token', registry: endpoint.url, network }, config: { networkTimeoutMs: 1000 } })
  await assert.rejects(recordPublish(opts, async () => { throw new Error('lost') }))

  const disabled = await reconcileAttempt({ ...opts, config: { ...opts.config, autoReconcile: false } })
  assert.equal(disabled.status, 'outcome-unknown')
  const foreign = await reconcileAttempt({ ...opts, settings: { ...opts.settings, registry: 'https://other.example.test' } })
  assert.equal(foreign.status, 'outcome-unknown')

  mode = 'absent'
  assert.equal((await reconcileAttempt(opts)).status, 'outcome-unknown')
  mode = '503'
  assert.equal((await reconcileAttempt(opts)).status, 'outcome-unknown')
  mode = 'other-tag'
  const wrongTag = await reconcileAttempt(opts)
  assert.equal(wrongTag.status, 'outcome-unknown')
  assert.equal((await reconcileAttempt({ ...opts, tag: 'latest' })).status, 'outcome-unknown')
  mode = 'other-integrity'
  assert.equal((await reconcileAttempt(opts)).status, 'outcome-unknown')

  mode = 'visible'
  const confirmed = await reconcileAttempt({ ...opts, signal: new AbortController().signal })
  assert.equal(confirmed.status, 'published')
  assert.equal(confirmed.confirmation, 'registry')
  assert.equal(confirmed.integrity, integrity)
})

test('recordDecision 只改匹配的 staged 回执，approve 转 not-visible、reject 转 rejected', async () => {
  const seed = async name => {
    const opts = publishOptions(name, { tag: 'next' })
    await recordPublish(opts, async () => ({ status: 'staged', stageId: 'stage-' + name, exitCode: 0 }))
    return opts
  }
  const decision = { stateDir: undefined, registry: 'https://registry.example.test', name: 'decision', version: '1.2.3', stageId: 'stage-decision', tag: 'next', shasum }
  const approved = publishOptions('decision', { tag: 'next' })
  await recordPublish(approved, async () => ({ status: 'staged', stageId: decision.stageId, exitCode: 0 }))
  for (const wrong of [{ shasum: 'b'.repeat(40) }, { stageId: 'stage-other' }, { tag: 'latest' }]) {
    await recordDecision({ ...decision, stateDir: approved.stateDir, ...wrong }, 'approve')
    assert.equal((await readAttempt(approved)).status, 'staged')
  }
  await recordDecision({ ...decision, stateDir: approved.stateDir }, 'approve')
  const afterApprove = await readAttempt(approved)
  assert.equal(afterApprove.status, 'not-visible')
  assert.equal(afterApprove.decision, 'approve')
  assert.equal(afterApprove.stageId, decision.stageId)
  assert.equal(typeof afterApprove.decidedAt, 'string')
  await recordDecision({ ...decision, stateDir: approved.stateDir }, 'reject')
  assert.equal((await readAttempt(approved)).status, 'not-visible', '非 staged 回执不得再被改')

  const rejected = await seed('decision-reject')
  await recordDecision({ ...decision, stateDir: rejected.stateDir, name: rejected.name, stageId: 'stage-decision-reject' }, 'reject')
  assert.equal((await readAttempt(rejected)).status, 'rejected')
  assert.equal((await readAttempt(rejected)).decision, 'reject')
  const published = publishOptions('decision-published', { tag: 'next' })
  await recordPublish(published, async () => ({ status: 'published', exitCode: 0 }))
  await recordDecision({ ...decision, stateDir: published.stateDir, name: published.name, stageId: undefined }, 'approve')
  assert.equal((await readAttempt(published)).status, 'published')
})

test('recentAttempts 只暴露白名单字段、按时间倒序并限制 20 条', async () => {
  const dir = stateDir('history')
  await mkdir(dir, { recursive: true })
  for (let index = 0; index < 21; index++) {
    const opts = publishOptions('history', { stateDir: dir, version: `1.0.${index}`, settings: { authMode: 'token', authorization: 'npm_SUPERSECRETVALUE', authToken: 'npm_SUPERSECRETVALUE' }, registry: `https://r${index}.example.test` })
    await recordPublish(opts, async attemptId => ({ status: 'outcome-unknown', attemptId, stageId: `stage-${index}`, classification: 'unknown', exitCode: 1, timedOut: true }))
    // 回执按毫秒时间戳倒序；让每条的 startedAt 真正递增，避免快文件系统上同毫秒写入导致排序并列。
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  await writeFile(path.join(dir, 'not-a-receipt.json'), '{}')
  const history = await recentAttempts(dir)
  assert.equal(history.length, 20)
  assert.equal(history[0].version, '1.0.20')
  assert.equal(history.at(-1).version, '1.0.1')
  const serialized = JSON.stringify(history)
  assert.ok(!serialized.includes('SUPERSECRET'))
  assert.deepEqual(Object.keys(history[0]).sort(), ['attemptId', 'classification', 'exitCode', 'integrity', 'name', 'registry', 'stageId', 'startedAt', 'status', 'tag', 'taskId', 'timedOut', 'version'].sort())
  assert.deepEqual(await recentAttempts(path.join(tmp, 'does-not-exist')), [])
})

// ——————————————————————————————————————————————
// evidence：本地密码学材料验证真实签名分支，不把缺依赖说成验签失败
// ——————————————————————————————————————————————
test('verifyEvidence 区分 verified、unavailable 与 invalid，并拒绝不匹配归档', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const keyid = 'SHA256:local-test-key'
  const registry = 'https://registry.example.test'
  const dist = {
    integrity,
    signatures: [{ keyid, sig: signData('sha256', Buffer.from(`demo@1.2.3:${integrity}`), privateKey).toString('base64') }],
  }
  const options = {
    name: 'demo', version: '1.2.3', signal: new AbortController().signal,
    settings: { registry, network },
    config: { registryKeys: { [registry]: [{ keyid, scheme: 'ecdsa-sha2-nistp256', key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), expires: null }] } },
    args: { verify_signatures: true, verify_provenance: true },
  }
  const archive = { identity: true, matchesMetadata: true, publishedAt: '2026-01-01T00:00:00.000Z' }
  const valid = await verifyEvidence(options, dist, archive)
  assert.deepEqual(valid.signatures, { ok: true, status: 'verified', detail: 'pinned keys' })
  assert.deepEqual(valid.provenance, { ok: false, status: 'unavailable', detail: 'Missing attestations URL' })

  const tampered = { integrity, signatures: [{ ...dist.signatures[0], sig: signData('sha256', Buffer.from('other'), privateKey).toString('base64') }] }
  const invalid = await verifyEvidence(options, tampered, archive)
  assert.deepEqual(invalid.signatures, { ok: false, status: 'invalid', detail: 'Invalid registry signature' })
  const mismatched = await verifyEvidence(options, dist, { ...archive, matchesMetadata: false })
  assert.equal(mismatched.signatures.status, 'invalid')
  assert.equal(mismatched.signatures.detail, 'Matching archive required')
  const expired = await verifyEvidence({ ...options, config: { registryKeys: { [registry]: [{ ...options.config.registryKeys[registry][0], expires: '2025-01-01T00:00:00Z' }] } } }, { ...dist, signatures: [] }, archive)
  assert.equal(expired.signatures.status, 'unavailable')
  assert.equal(expired.signatures.detail, 'Missing registry signature')
  const expiredKey = await verifyEvidence({ ...options, config: { registryKeys: { [registry]: [{ ...options.config.registryKeys[registry][0], expires: '2025-01-01T00:00:00Z' }] } } }, dist, archive)
  assert.equal(expiredKey.signatures.status, 'invalid')
  assert.equal(expiredKey.signatures.detail, 'Unknown or expired registry key')

  // 已中止的信号必须原样抛出，而不是被记成无效证据。
  const aborted = new AbortController(); aborted.abort()
  await assert.rejects(verifyEvidence({ ...options, signal: aborted.signal }, dist, archive), { name: 'AbortError' })
})

// ——————————————————————————————————————————————
// verify：不可用证据不能当成功通过，失败也不得写入已发布回执
// ——————————————————————————————————————————————
test('renderVerifyResult 区分不可用与无效证据，并保留中英文结果', () => {
  const base = { name: 'demo', version: '1.2.3', registry: 'https://registry.example.test', ok: false, visible: true, state: 'visible', integrity, tags: { latest: '1.2.3' }, latest: '1.2.3', attempts: [{ state: 'visible' }], evidence: {} }
  const unavailable = renderVerifyResult({ ...base, evidence: { signatures: { ok: false, status: 'unavailable', detail: 'Install the optional sigstore dependency.' }, provenance: { ok: false, status: 'unavailable', detail: 'Missing attestations URL' } } }, 'zh')
  assert.ok(unavailable.includes('证据不可用 · Install the optional sigstore dependency.'))
  assert.ok(unavailable.includes('证据不可用 · Missing attestations URL'))
  assert.ok(!unavailable.includes('验签失败'))
  const invalid = renderVerifyResult({ ...base, evidence: { signatures: { ok: false, status: 'invalid', detail: 'Invalid registry signature' } } }, 'en')
  assert.ok(invalid.includes('invalid · Invalid registry signature'))
  assert.ok(invalid.includes('Verification failed or incomplete'))
  const unavailableEn = renderVerifyResult({ ...base, evidence: { provenance: { ok: false, status: 'unavailable', detail: 'Missing attestations URL' } } }, 'en')
  assert.ok(unavailableEn.includes('unavailable · Missing attestations URL'))
})

test('verifyPackage 在证据不可用时保留 ok=false 且不写 published 回执', async t => {
  const source = stateDir('source')
  await mkdir(path.join(source, 'package'), { recursive: true })
  await writeFile(path.join(source, 'package', 'package.json'), JSON.stringify({ name: 'unavailable-demo', version: '1.2.3', main: 'index.js' }))
  await writeFile(path.join(source, 'package', 'index.js'), 'export const ok = true\n')
  const tgz = path.join(source, 'fixture.tgz')
  await createTar({ gzip: true, cwd: source, file: tgz }, ['package'])
  const bytes = await readFile(tgz)
  const digest = sha512(bytes)
  let endpoint
  endpoint = await serve((req, res) => {
    if (req.url === '/repo/unavailable-demo') return json(res, {
      name: 'unavailable-demo', 'dist-tags': { latest: '1.2.3' },
      versions: { '1.2.3': { name: 'unavailable-demo', version: '1.2.3', dist: { integrity: digest, shasum, tarball: endpoint.url + '/-/1.2.3.tgz' } } },
    })
    if (req.url === '/repo/-/1.2.3.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length })
      return res.end(bytes)
    }
    json(res, { name: 'unavailable-demo', version: '1.2.3', dist: { integrity: digest, tarball: endpoint.url + '/-/1.2.3.tgz' } })
  })
  t.after(() => endpoint.close())
  const options = {
    args: { wait_ms: 0, compare_local: false, expected_integrity: digest, package_dir: tmp, verify_signatures: true, verify_provenance: true },
    settings: { registry: endpoint.url, network, tag: 'latest' }, name: 'unavailable-demo', version: '1.2.3',
    stateDir: stateDir('unavailable'), dir: tmp, signal: new AbortController().signal,
    config: { networkTimeoutMs: 1000, verifyIntervalMs: 10, permissions: {} },
  }
  const result = await verifyPackage(options)
  assert.equal(result.ok, false)
  assert.equal(result.visible, true)
  assert.equal(result.matchesMetadata, true)
  assert.equal(result.identity, true)
  assert.equal(result.evidenceFailed, true)
  assert.equal(result.evidence.signatures.status, 'unavailable')
  assert.equal(result.evidence.provenance.status, 'unavailable')
  assert.equal(result.pending, false)
  assert.equal(await readAttempt(options), undefined)
})

// ——————————————————————————————————————————————
// 交互式授权：原任务继续后台执行，模型入口只返回有界状态与取消方法
// ——————————————————————————————————————————————
test('interactiveTools 遇到挑战先返回任务入口，随后可查询、取消并取回结果', async () => {
  let execSignal
  const wrapped = interactiveTools(async (args, exec) => {
    execSignal = exec.signal
    exec.onProgress({ phase: 'publishing', name: 'demo', version: '1.2.3' })
    const link = 'http://127.0.0.1:45678/local-token'
    await exec.onAuthRequired({ url: 'https://www.npmjs.com/auth/cli/secret-token', link, attemptId: 'attempt-1', name: 'demo', version: '1.2.3', registry: 'https://registry.example.test' })
    await new Promise(resolve => exec.signal.addEventListener('abort', resolve, { once: true }))
    return 'explicitly cancelled'
  }, { stateDir: stateDir('interactive') })

  const waiting = await wrapped({ action: 'publish', locale: 'zh' })
  assert.match(waiting, /waiting-for-authorization/)
  assert.ok(waiting.includes('http://127.0.0.1:45678/local-token'))
  assert.ok(!waiting.includes('secret-token'))
  const statusArgs = JSON.parse(waiting.split('\n').find(line => line.startsWith('{"action":"status"')))
  const liveStatus = await wrapped({ action: 'status', task_id: statusArgs.task_id })
  assert.match(liveStatus, /demo@1\.2\.3/, JSON.stringify({ waiting, liveStatus, statusArgs }))
  assert.equal(execSignal.aborted, false)
  const cancelArgs = JSON.parse(waiting.match(/\{"action":"cancel"[^}]+\}/)[0])
  assert.match(await wrapped({ action: 'cancel', task_id: cancelArgs.task_id }), /正在取消/)
  assert.equal(execSignal.aborted, true)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await wrapped({ action: 'status', task_id: statusArgs.task_id }), 'explicitly cancelled')

  const dry = await interactiveTools(async args => 'dry:' + args.dry_run)({ action: 'publish', dry_run: true })
  assert.equal(dry, 'dry:true')
  const passthrough = await interactiveTools(async () => 'unused')({ action: 'status', locale: 'en' })
  assert.equal(passthrough, 'unused')
  assert.equal(await interactiveTools(async () => 'unused')({ action: 'cancel' }), '缺少 task_id')
  const expiry = await interactiveTools(async () => 'unused', { stateDir: stateDir('expired') })({ action: 'status', task_id: '00000000-0000-4000-8000-000000000000', locale: 'zh' })
  assert.match(expiry, /任务已过期/)
})

test('follow: cancelling a long polling budget interrupts the sleep without another request', async t => {
  let requests = 0
  const endpoint = await serve((req, res) => { requests++; json(res, {}, 202) })
  t.after(() => endpoint.close())
  const controller = new AbortController()
  await assert.rejects(verifyPackage({ name: 'pending', version: '1.0.0', registry: endpoint.url, stateDir: stateDir('follow'),
    settings: { registry: endpoint.url, network, tag: 'latest' }, signal: controller.signal,
    args: { follow: true, compare_local: false }, config: { followTimeoutMs: 3000 },
    onPoll() { setTimeout(() => controller.abort(), 10) },
  }), { name: 'AbortError' })
  assert.equal(requests, 2)
})

test('bridge: distinguish a complete trusted PTY link from partial, masked and unrelated URLs', () => {
  const registry = 'https://registry.npmjs.org'
  const url = 'https://www.npmjs.com/auth/cli/abc-123'
  assert.equal(authorizationLink(url.slice(0, -2), registry), undefined)
  assert.equal(authorizationLink(url + '\x1b]0;terminal\x07\x1b[2KPress ENTER', registry), url)
  assert.equal(authorizationLink(url + 'Press ENTER to open in the browser...', registry), url)
  assert.equal(authorizationLink('https://www.npmjs.com/auth/cli/***\n' + url + '\r\n', registry), url)
  assert.equal(authorizationLink('https://other.invalid/auth/cli/abc\n', registry), undefined)
  assert.equal(authorizationLink('https://user@www.npmjs.com/auth/cli/abc\n', registry), undefined)
  assert.equal(authorizationLink('https://www.npmjs.com/auth/cli/***\n', registry), undefined)
})

test('bridge: a stalled host callback cannot hide the link or cancel the worker when the tool returns', async () => {
  const caller = new AbortController()
  let received, worker
  const tool = interactiveTools(async (_, exec) => {
    worker = exec.signal
    await exec.onAuthRequired({ name: 'demo', version: '1.0.0', attemptId: 'a1', registry: 'https://registry.example',
      url: 'https://www.npmjs.com/auth/cli/private', link: 'http://127.0.0.1:4321/opaque' })
    await once(exec.signal, 'abort')
    return 'stopped'
  }, { interactiveReturnMs: 10 })
  const result = await tool({ action: 'publish', interactive: true }, { signal: caller.signal,
    onAuthRequired(event) { received = event; return new Promise(() => {}) } })
  assert.match(result, /waiting-for-authorization/)
  assert.ok(result.includes(received.link))
  assert.ok(!result.includes(received.url))
  caller.abort()
  assert.equal(worker.aborted, false)
  const id = JSON.parse(result.split('\n').find(line => line.startsWith('{"action":"status"'))).task_id
  await tool({ action: 'cancel', task_id: id })
  assert.equal(worker.aborted, true)
  await delay(0)
  assert.equal(await tool({ action: 'status', task_id: id }), 'stopped')
})

test('bridge: registered tool, detached worker, delayed PTY prompt, reconnect, cancel and receipt', { timeout: 20000 }, async t => {
  try { await import('node-pty') } catch { return t.skip('optional node-pty unavailable') }
  const dir = stateDir('bridge-fixture')
  const state = stateDir('bridge-history')
  const manifest = { name: 'bridge-fixture', version: '1.0.0' }
  await mkdir(dir)
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest))
  const archive = path.join(tmp, 'bridge.tgz')
  await createTar({ cwd: dir, prefix: 'package/', gzip: true, file: archive }, ['package.json'])
  const summary = { ...manifest, filename: 'bridge.tgz', files: [{ path: 'package.json' }], integrity: sha512(await readFile(archive)) }
  const endpoint = await serve((req, res) => json(res, {}, 404))
  t.after(() => endpoint.close())
  const gate = path.join(tmp, 'show-link')
  const stub = path.join(tmp, 'bridge-cli.cjs')
  await writeFile(stub, `
    const fs = require('node:fs')
    const path = require('node:path')
    if (process.argv[2] === 'pack') {
      fs.copyFileSync(${JSON.stringify(archive)}, path.join(process.argv[process.argv.indexOf('--pack-destination') + 1], 'bridge.tgz'))
      console.log(JSON.stringify([${JSON.stringify(summary)}]))
    } else if (process.argv[2] === 'publish' && process.stdout.isTTY) {
      const gate = ${JSON.stringify(gate)}
      const tick = setInterval(() => {
        if (!fs.existsSync(gate)) return
        clearInterval(tick)
        process.stdout.write('Authenticate your account at:\\r\\nhttps://www.npmjs.com/auth/cli/')
        setTimeout(() => console.log('private-demo-id'), 20)
      }, 30)
      setTimeout(() => process.exit(1), 12000)
    } else process.exit(2)
  `)
  const saved = { ...process.env }
  t.after(() => { process.env = saved })
  process.env.DSH_NPM_RELEASE_NPM_CLI = stub
  process.env.DSH_NPM_RELEASE_NODE = process.execPath
  process.env.npm_config_userconfig = path.join(tmp, 'empty-user.npmrc')
  process.env.npm_config_globalconfig = path.join(tmp, 'empty-global.npmrc')
  const connect = () => {
    let definition
    apply({ tools: { register(tool) { definition = tool } }, effect(fn) { fn() } },
      { stateDir: state, registry: endpoint.url, proxy: 'off', interactiveReturnMs: 40, authTimeoutMs: 10000, verifyTimeoutMs: 100 })
    return (args, exec) => definition.execute(args, { agent: { session: { header: { cwd: dir } } }, ...exec })
  }
  const execute = connect()
  const events = []
  const started = await execute({ action: 'publish', interactive: true, skip_check: true }, { onProgress: e => events.push(e) })
  const status = JSON.parse(started.split('\n').find(line => line.startsWith('{"action":"status"')) ?? '{}')
  assert.ok(status.task_id, started)
  const cancel = { action: 'cancel', task_id: status.task_id }
  const link = started.match(/http:\/\/127\.0\.0\.1:\d+\/[\da-f-]+/)?.[0]
  try {
    assert.ok(link, started)
    const pending = await fetch(link)
    assert.equal(pending.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(await pending.text(), /<a /)
    assert.equal((await fetch(new URL('/wrong', link))).status, 404)
    const reconnect = connect()
    assert.ok((await reconnect(status)).includes(link))
    await writeFile(gate, 'ready')
    let live
    for (let i = 0; i < 100; i++) {
      live = await execute(status)
      if (live.includes('waiting-for-authorization')) break
      await delay(40)
    }
    assert.match(live, /waiting-for-authorization/)
    assert.ok(live.includes(link))
    assert.match(await (await fetch(link)).text(), /auth\/cli\/private-demo-id/)
    assert.doesNotMatch(JSON.stringify([started, live, events, await reconnect(status)]), /private-demo-id/)
    await reconnect(cancel)
    const opts = { ...manifest, registry: endpoint.url, stateDir: state }
    let receipt
    for (let i = 0; i < 120; i++) {
      receipt = await readAttempt(opts)
      if (receipt?.endedAt) break
      await delay(40)
    }
    assert.equal(receipt.taskId, status.task_id)
    assert.equal(receipt.aborted, true)
    assert.equal(receipt.status, 'outcome-unknown')
    assert.doesNotMatch(JSON.stringify(receipt), /private-demo-id|127\.0\.0\.1:\d+\/[a-f0-9-]{36}/)
    await assert.rejects(fetch(link))
  } finally { await execute(cancel) }
})

test('runPublish 交互模式识别可信授权链接且不把原始链接写进回执或输出', async t => {
  const dir = stateDir('runner-fixture')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'interactive-demo', version: '1.2.3' }))
  const stub = path.join(tmp, 'fake-npm-' + randomUUID() + '.cjs')
  await writeFile(stub, [
    "if (process.env.FAKE_NPM_MODE === 'challenge') {",
    "  if (!process.stdout.isTTY || !process.stdin.isTTY) process.exit(4)",
    "  process.stdout.write('npm notice Authenticate your account at:\\nhttps://www.npmjs.com/auth/cli/secret-interactive-token\\r\\n')",
    "  setTimeout(() => { process.stdout.write('code-123\\r\\n'); process.exit(1) }, 100)",
    "}",
    "if (process.env.FAKE_NPM_MODE === 'untrusted') {",
    "  process.stdout.write('https://evil.example/auth/cli/secret\\n'); process.exit(1)",
    "}",
    "process.exit(1)",
  ].join('\n'))
  const before = process.env.DSH_NPM_RELEASE_NPM_CLI
  process.env.DSH_NPM_RELEASE_NPM_CLI = stub
  t.after(() => { if (before === undefined) delete process.env.DSH_NPM_RELEASE_NPM_CLI; else process.env.DSH_NPM_RELEASE_NPM_CLI = before })
  process.env.FAKE_NPM_MODE = 'challenge'
  t.after(() => { delete process.env.FAKE_NPM_MODE })
  let notified
  const seen = new Promise(resolve => { notified = resolve })
  const progress = []
  const runnerState = stateDir('runner-state')
  const result = await runPublish({ dir, name: 'interactive-demo', version: '1.2.3', registry: 'https://registry.npmjs.org', proxy: 'off',
    stateDir: runnerState, interactive: true, stage: true, timeoutMs: 5000,
    onProgress(event) { progress.push(event.phase) },
    onAuthRequired(event) { notified(event) } })
  const auth = await Promise.race([seen, new Promise((_, reject) => setTimeout(() => reject(new Error('auth callback not fired')), 3000))])
  assert.equal(auth.url, 'https://www.npmjs.com/auth/cli/secret-interactive-token')
  assert.equal(result.status, 'needs-authorization')
  assert.equal(result.authNotified, true)
  assert.ok(progress.includes('publishing'))
  assert.ok(progress.includes('exited'))
  assert.ok(!JSON.stringify(result).includes('secret-interactive-token'))
  const receipt = await readAttempt({ dir, name: 'interactive-demo', version: '1.2.3', registry: 'https://registry.npmjs.org', stateDir: runnerState })
  assert.equal(receipt.status, 'needs-authorization')
  assert.ok(!JSON.stringify(receipt).includes('secret-interactive-token'))
  const receiptFile = (await readdir(runnerState)).find(name => name.endsWith('.json'))
  const raw = await readFile(path.join(runnerState, receiptFile), 'utf8')
  assert.ok(!raw.includes('secret-interactive-token'))
})

// ——————————————————————————————————————————————
// 宿主 HTTP：仅 POST JSON、白名单偏好、锁定策略与任务入口
// ——————————————————————————————————————————————
test('stage: a changed digest blocks approval and a zero exit alone cannot confirm a decision', async t => {
  try { await import('node-pty') } catch { return t.skip('optional node-pty unavailable') }
  const registry = 'https://staging.invalid'
  const dir = stateDir('offline-stage')
  await mkdir(dir)
  const item = { id: randomUUID(), packageName: 'stage-fixture', version: '1.0.0', tag: 'next', shasum }
  const stub = path.join(dir, 'stage-stub.cjs')
  const log = path.join(dir, 'calls')
  await writeFile(stub, `
    const [, , command, op, id] = process.argv
    const item = ${JSON.stringify(item)}
    if (command !== 'stage' || item.id !== id) process.exit(2)
    require('node:fs').appendFileSync(${JSON.stringify(log)}, op + '\\n')
    if (op === 'view') console.log(JSON.stringify(item))
    else if (op === 'approve') console.log('Staged package ' + id + ' approved and published successfully.')
    else if (op === 'reject') console.log('Waiting for confirmation')
    else process.exit(2)
  `)
  const saved = { ...process.env }
  t.after(() => { process.env = saved })
  process.env.DSH_NPM_RELEASE_NODE = process.execPath
  process.env.DSH_NPM_RELEASE_NPM_CLI = stub
  process.env.npm_config_userconfig = path.join(dir, 'empty-user')
  process.env.npm_config_globalconfig = path.join(dir, 'empty-global')
  let handle
  connectHost({
    effect(fn) { fn() },
    inject(keys, fn) {
      fn({ effect(f) { f() }, connection: { requestRejection() {} }, webServer: { register(spec) { handle = spec.handler } } })
    },
  }, { stateDir: stateDir('stage-receipts'), stageDir: dir, registry, tls: { strictSSL: true },
    permissions: { stageManage: true }, proxy: 'off', authTimeoutMs: 5000 })
  async function request(op, overrides = {}) {
    const payload = { op, ...item, name: item.packageName, registry, confirm: op + ' ' + item.id, ...overrides }
    const req = Object.assign(Readable.from([JSON.stringify(payload)]), {
      method: 'POST', url: '/npm-release/stage', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    })
    const res = { writeHead(code) { this.code = code }, end(value) { this.data = JSON.parse(value) } }
    await handle(req, res)
    return res
  }
  assert.equal((await request('reject', { confirm: '' })).code, 403)
  assert.equal((await request('approve', { shasum: 'f'.repeat(40) })).code, 409)
  assert.equal(await readFile(log, 'utf8'), 'view\n')
  assert.equal((await request('approve')).data.data, 'approve')
  assert.match((await request('reject')).data.error, /unconfirmed/)
  assert.equal(await readFile(log, 'utf8'), 'view\nview\napprove\nview\nreject\n')
})

function mockTokenStore() {
  const records = new Map()
  return {
    records,
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, update) {
      const result = await update(records.get(key))
      records.set(key, result)
      return result
    },
  }
}

function tokenEndpoint(credentials, config = {}) {
  let handler
  connectHost({
    get: key => key === 'credentials' ? credentials : undefined,
    effect(fn) { fn() },
    inject(keys, apply) {
      apply({ effect(fn) { fn() }, webServer: { register(route) { handler = route.handler } }, connection: {} })
    },
  }, { stateDir: stateDir('tokens'), proxy: 'off', autoReconcile: false, ...config })
  return async (payload, { action = 'token', site = 'same-origin', kind = 'owner' } = {}) => {
    const req = Object.assign(Readable.from([JSON.stringify(payload)]), {
      method: 'POST', url: '/npm-release/' + action,
      headers: { 'content-type': 'application/json', 'sec-fetch-site': site },
    })
    const res = { writeHead(code) { this.code = code }, end(text) { this.body = JSON.parse(text) } }
    await handler(req, res, { principal: { kind }, signal: new AbortController().signal })
    return res
  }
}

test('Token 管理只修改插件自己的凭据，切换、停用、替换、移除立即作用于下一次解析', async () => {
  const credentials = mockTokenStore()
  const registry = 'https://registry.npmjs.org'
  const request = tokenEndpoint(credentials)
  const dir = stateDir('resolve-token')
  await mkdir(dir)
  const env = { NPM_TOKEN: 'env-value', npm_config_userconfig: path.join(dir, 'user'), npm_config_globalconfig: path.join(dir, 'global') }
  const file = path.join(dir, '.npmrc')
  const original = '//registry.npmjs.org/:_authToken=npm_' + 'c'.repeat(36)
  await writeFile(file, original)
  const resolve = (args = {}, config = {}) => resolveSettings({ dir, config: { proxy: 'off', ...config }, credentials, env, args })
  const first = 'npm_' + 'a'.repeat(36)
  const second = 'npm_' + 'b'.repeat(36)
  async function run(op, options = {}) {
    const result = await request({ op, registry, ...options })
    assert.equal(result.code, 200)
    assert.doesNotMatch(JSON.stringify(result.body), /npm_[a-z]{30}/)
    return result.body
  }
  assert.equal((await run('list')).items.length, 0)
  const created = await run('save', { token: first, name: '个人发布', activate: true })
  const id = created.items[0].id
  assert.equal(created.active, id)
  assert.deepEqual(Object.keys(created.items[0]).sort(), ['id', 'name', 'updated'])
  assert.match([...credentials.records.keys()][0], /^npm-release\/registry-[a-f0-9]+$/)
  assert.equal((await resolve()).network.authorization, 'Bearer ' + first)
  assert.equal((await resolve({ auth_mode: 'oidc' })).token, undefined)
  assert.equal((await resolve({ registry: registry + '/other' })).authMode, 'npmrc')
  assert.equal((await resolve({ registry: 'https://other.invalid' })).token, undefined)
  credentials.resolve = async () => ({ value: 'loader-value' })
  assert.equal((await resolve({}, { credentialRef: 'LOCKED' })).token, 'loader-value')
  assert.equal((await run('save', { token: first, name: 'same' })).code, 'duplicate')
  assert.equal((await run('save', { token: second, name: 'stale', activate: true })).code, 'changed')
  const added = await run('save', { token: second, name: '团队' })
  assert.equal(added.active, id)
  const other = added.items[1].id
  await run('activate', { id: other })
  assert.equal((await resolve()).token, second)
  assert.equal((await run('disable', { id })).code, 'changed')
  await run('disable', { id: other })
  assert.equal((await resolve()).authMode, 'npmrc')
  await run('activate', { id })
  const rotated = await run('save', { id, token: 'npm_' + 'd'.repeat(36), name: '个人发布' })
  assert.notEqual(rotated.active, id)
  assert.equal(rotated.active, rotated.items[0].id)
  assert.equal((await run('activate', { id })).code, 'changed')
  assert.equal((await run('remove', { id: rotated.active })).code, 'confirmation')
  const removed = await run('remove', { id: rotated.active, confirm: 'remove ' + rotated.active })
  assert.equal(removed.active, null)
  assert.equal(removed.items.length, 1)
  assert.equal((await resolve()).authMode, 'npmrc')
  assert.equal(await readFile(file, 'utf8'), original)
  assert.doesNotMatch(JSON.stringify((await request({}, { action: 'status' })).body), /npm_[a-z]{30}|个人发布|团队/)
})

test('Token 操作拒绝未授权、跨站、任意源、弱 TLS、镜像和 Loader 覆盖，失败不暴露原始错误', async () => {
  const credentials = mockTokenStore()
  const registry = 'https://registry.npmjs.org'
  const request = tokenEndpoint(credentials)
  const token = 'npm_' + 'm'.repeat(36)
  const save = { op: 'save', registry, token, name: 'demo', activate: true }
  assert.equal((await request(save, { kind: 'guest' })).code, 403)
  assert.equal((await request(save, { site: 'cross-site' })).code, 403)
  assert.equal((await request({ ...save, registry: 'https://other.invalid' })).body.code, 'changed')
  for (const value of ['', 'Bearer ' + token, 'npm_bad', token + '\nINJECT=1']) {
    assert.deepEqual((await request({ ...save, token: value })).body, { code: 'format' })
  }
  assert.equal((await request({ ...save, name: token })).body.code, 'name')
  for (const [config, code] of [[{ credentialRef: 'LOCKED' }, 'loader'], [{ authMode: 'oidc' }, 'oidc'],
    [{ tls: { strictSSL: false } }, 'unsafe'], [{ registry: 'http://localhost' }, 'unsafe'],
    [{ registry: 'https://registry.npmmirror.com' }, 'unsafe']]) {
    const locked = tokenEndpoint(credentials, config)
    const body = { ...save, registry: config.registry || registry }
    assert.equal((await locked(body)).body.code, code)
    assert.equal((await locked({ ...body, op: 'test' })).body.code, code)
  }
  assert.equal(credentials.records.size, 0)
  assert.equal((await tokenEndpoint(undefined)(save)).body.code, 'unavailable')
  const broken = tokenEndpoint({ ...credentials, async modifyRecord() { throw new Error(token) } })
  assert.deepEqual((await broken(save)).body, { code: 'store' })
  await request(save)
  const dir = stateDir('managed-strict')
  await mkdir(dir)
  const options = { dir, credentials, config: { proxy: 'off' },
    env: { npm_config_userconfig: path.join(dir, 'user'), npm_config_globalconfig: path.join(dir, 'global') } }
  await writeFile(path.join(dir, '.npmrc'), 'strict-ssl=false')
  await assert.rejects(resolveSettings(options), /strict TLS/)
  await writeFile(path.join(dir, '.npmrc'), 'cafile=local-ca')
  await assert.rejects(resolveSettings(options), /strict TLS/)
})

test('测试草稿及已保存 Token 只查询绑定源的 whoami 与 Token 属性，不保存草稿、不转发响应正文', async t => {
  const registry = 'https://packages.invalid/team'
  const credentials = mockTokenStore()
  const dir = stateDir('test-identity')
  await mkdir(dir)
  const savedEnv = { ...process.env }
  t.after(() => { process.env = savedEnv })
  process.env.npm_config_userconfig = path.join(dir, 'no-user')
  process.env.npm_config_globalconfig = path.join(dir, 'no-global')
  const request = tokenEndpoint(credentials, { registry, stageDir: dir, tls: { strictSSL: true } })
  const saved = 'sample-private-secret'
  const draft = 'draft-private-secret'
  const calls = []
  let statusCode = 200, username = 'release-user'
  t.mock.method(https, 'request', (url, options, callback) => {
    calls.push({ url: url.href, method: options.method, header: options.headers.authorization })
    const request = new EventEmitter()
    request.end = () => {
      const isTokenList = url.pathname.endsWith('/-/npm/v1/tokens')
      const payload = isTokenList ? { objects: [], total: 0, urls: {} } : { username, error: saved, token: draft }
      const response = Readable.from([Buffer.from(JSON.stringify(payload))])
      Object.assign(response, { statusCode, headers: { location: 'https://other.invalid' } })
      callback(response)
    }
    return request
  })
  const { active } = (await request({ op: 'save', registry, name: 'demo', token: saved, activate: true })).body
  assert.equal(calls.length, 0)
  const probe = async input => (await request({ op: 'test', registry, ...input })).body
  const expected = { code: 'verified', username, publish: { matched: false, readiness: 'unknown', reason: 'unmatched', status: 200 } }
  assert.deepEqual(await probe({ token: draft }), expected)
  assert.deepEqual(await probe({ id: active }), expected)
  assert.deepEqual(calls, [draft, saved].flatMap(token => [
    { url: registry + '/-/whoami', method: 'GET', header: 'Bearer ' + token },
    { url: registry + '/-/npm/v1/tokens?perPage=100', method: 'GET', header: 'Bearer ' + token },
  ]))
  assert.equal(JSON.stringify([...credentials.records.values()]).includes(draft), false)
  username = saved
  assert.deepEqual(await probe({ id: active }), { code: 'unexpected' })
  username = undefined
  assert.deepEqual(await probe({ token: draft }), { code: 'unexpected' })
  for (statusCode of [401, 403, 302]) assert.deepEqual(await probe({ id: active }), { code: 'rejected', status: statusCode })
  assert.equal(calls.length, 9)
  assert.equal((await probe({ id: active, token: draft })).code, 'changed')
  assert.equal(calls.length, 9)
})

test('设置页兼容新版 DSH 鉴权，只接受宿主传入且仍有效的 owner Peer', async () => {
  let route
  const connection = {}
  const host = connectHost({
    inject(keys, fn) {
      fn({ connection, webServer: { register(spec) { route = spec } }, effect(fn) { fn() } })
    },
    effect(fn) { fn() },
  }, { stateDir: stateDir('host-peer') })
  assert.equal(route.auth, 'required')
  const controller = new AbortController()
  const owner = { principal: { kind: 'owner' }, signal: controller.signal }
  async function request(peer, action = 'settings') {
    const req = Object.assign(Readable.from([JSON.stringify({ tag: 'beta', peer: owner })]), {
      method: 'POST', url: '/npm-release/' + action, headers: { 'content-type': 'application/json' },
    })
    const res = { writeHead(code) { this.code = code }, end(value) { this.data = JSON.parse(value) } }
    await route.handler(req, res, peer)
    return res
  }
  assert.equal((await request()).code, 403)
  assert.equal((await request({ principal: owner.principal })).code, 403)
  assert.equal((await request({ ...owner, principal: { kind: 'guest' } })).code, 403)
  assert.deepEqual(await host.preferences(), {})
  assert.equal((await request(owner)).code, 200)
  assert.equal((await request(owner, 'status')).data.settings.tag, 'beta')
  connection.requestRejection = () => 401
  assert.equal((await request(owner)).code, 401)
  delete connection.requestRejection
  controller.abort()
  assert.equal((await request(owner, 'status')).code, 403)
})

test('connectHost 的状态、设置和鉴权边界固定，偏好只接受白名单字段', async t => {
  const dir = stateDir('host-fixture')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'host-demo', version: '1.2.3' }))
  const historyDir = stateDir('host-history')
  const seed = publishOptions('host-demo', { stateDir: historyDir, registry: 'https://registry.example.test' })
  await recordPublish(seed, async () => ({ status: 'published', exitCode: 0 }))
  let handler, cleanup
  const ctx = {
    inject(keys, fn) {
      assert.deepEqual(keys, ['webServer', 'connection'])
      fn({
        connection: { requestRejection: req => req.headers.block ? 403 : undefined },
        webServer: { register(spec) { assert.equal(spec.kind, 'prefix'); assert.equal(spec.path, '/npm-release'); handler = spec.handler } },
        effect(fn) { fn() },
      })
    },
    effect(fn) { cleanup = fn() },
    get() { return undefined },
  }
  const host = connectHost(ctx, {
    stateDir: historyDir, registry: 'https://registry.example.test', proxy: 'off', locale: 'zh', interactive: false,
    access: 'restricted', authorization: 'Bearer SUPERSECRET', permissions: { publish: true, stageManage: false },
  })
  assert.equal(typeof cleanup, 'function')
  t.after(() => cleanup?.())
  assert.equal(typeof handler, 'function')
  const request = async (url, body, headers = {}) => {
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const req = Readable.from(chunks)
    Object.assign(req, { method: 'POST', url, headers: { 'content-type': 'application/json', ...headers } })
    let resolve
    const done = new Promise(r => { resolve = r })
    const res = { statusCode: undefined, writeHead(status) { this.statusCode = status }, end(text) { this.body = text ? JSON.parse(text) : undefined; resolve(this) } }
    await handler(req, res)
    return done
  }

  assert.equal((await request('/npm-release/status', {}, { block: '1' })).statusCode, 403)
  assert.equal((await request('/npm-release/status', {}, { 'content-type': 'text/plain' })).statusCode, 405)
  assert.equal((await request('/npm-release/status', 'x'.repeat(4097))).statusCode, 413)
  assert.equal((await request('/npm-release/status', '{bad')).statusCode, 400)
  assert.equal((await request('/npm-release/other', {})).statusCode, 404)
  assert.equal((await request('/npm-release/stage', { op: 'delete' })).statusCode, 400)
  assert.equal((await request('/npm-release/stage', { op: 'list' }, { 'sec-fetch-site': 'cross-site' })).statusCode, 403)
  assert.equal((await request('/npm-release/stage', { op: 'approve', id: 'stage-1' })).statusCode, 403)

  const initial = await request('/npm-release/status', {})
  assert.equal(initial.statusCode, 200)
  assert.equal(initial.body.publish, true)
  assert.equal(initial.body.manage, false)
  assert.equal(initial.body.history.length, 1)
  assert.equal(initial.body.history[0].status, 'published')
  assert.equal(initial.body.settings.authorization, undefined)
  assert.deepEqual(initial.body.settings, { locale: 'zh', interactive: false, access: 'restricted' })
  assert.deepEqual(initial.body.locked.sort(), ['access', 'interactive', 'locale'].sort())

  const saved = await request('/npm-release/settings', { locale: 'en', interactive: true, tag: 'next', access: 'public',
    permissions: { publish: false }, registry: 'https://evil.example', authorization: 'injected', stageManage: true })
  assert.equal(saved.statusCode, 200)
  const rawPrefs = JSON.parse(await readFile(path.join(historyDir, 'preferences.json'), 'utf8'))
  assert.deepEqual(rawPrefs, { locale: 'en', interactive: true, tag: 'next', access: 'public' })
  assert.deepEqual(await host.preferences(), rawPrefs)
  const updated = await request('/npm-release/status', {})
  assert.equal(updated.body.settings.locale, 'zh', '锁定字段应覆盖可修改偏好')
  assert.equal(updated.body.settings.access, 'restricted')
  assert.equal(updated.body.settings.tag, 'next')
  assert.equal(updated.body.settings.authorization, undefined)

  let cancelled = 0
  let reported
  let authEvent
  const job = host.start({ id: 'task-live', name: 'host-demo', version: '1.2.3', registry: 'https://registry.example.test', phase: 'publishing' },
    () => { cancelled++ }, { onProgress(event) { reported = event }, onAuthRequired(event) { authEvent = event } })
  job.authorize({ url: 'https://www.npmjs.com/auth/cli/secret', attemptId: 'attempt-live', link: 'http://127.0.0.1:5555/local' })
  assert.equal(job.progress.phase, 'authorization')
  assert.equal(reported.url, undefined, '实时进度不得把授权 URL 送进历史或模型')
  assert.equal(authEvent.link, 'http://127.0.0.1:5555/local')
  job.update({ phase: 'verifying', polls: 2 })
  assert.equal(job.progress.url, undefined)
  assert.deepEqual((await host.jobs()).map(item => ({ id: item.id, phase: item.phase, polls: item.polls })), [{ id: 'task-live', phase: 'verifying', polls: 2 }])
  const live = await request('/npm-release/status', {})
  assert.deepEqual(live.body.jobs.map(item => item.id), ['task-live'])
  assert.equal(host.cancel('task-live'), true)
  assert.equal(cancelled, 1)
  job.finish()
  assert.equal((await host.jobs()).length, 0)

  assert.equal((await request('/npm-release/cancel', { id: 'missing-task' })).statusCode, 200)
  cleanup()
  cleanup = undefined
})

test('renderPublishResult 对授权超时、阶段列表与摘要冲突给出可恢复提示', () => {
  const base = { name: 'demo', version: '1.2.3', registry: 'https://registry.example.test', status: 'authorization-timeout', attemptId: 'a1', tag: 'latest', stage: true }
  const zh = renderPublishResult(base, 'zh')
  assert.match(zh, /浏览器授权等待超时/)
  assert.ok(zh.includes('"action":"stage_list"'))
  const en = renderPublishResult({ ...base, status: 'outcome-unknown', stage: false, wait: { count: 3, lastState: 'not-visible', error: 'HTTP 503' } }, 'en')
  assert.ok(en.includes('Outcome unknown'))
  assert.ok(en.includes('Polls 3 · not-visible HTTP 503'))
  assert.ok(en.includes('"wait_ms":600000'))
  const mismatch = renderPublishResult({ ...base, stage: false, status: 'outcome-unknown', mismatch: true }, 'zh')
  assert.match(mismatch, /回执未确认/)
})

test('renderStatus 的版本行来自当前包且不泄露内部诊断标记', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const text = renderStatus({
    dir: 'C:\\workspace\\demo', registry: 'https://registry.npmjs.org', npm: { command: 'npm', source: 'test' },
    probe: { ok: true, status: 200, elapsedMs: 1, attempts: [1] }, proxy: null,
    account: { ok: true, mode: 'auth-only' }, receipt: null, auth: 'interactive', shape: { ok: true, shape: 'classic' },
    tag: 'latest', access: 'public', unbound: false,
  }, 'zh')
  assert.deepEqual(text.split('\n').slice(0, 2), ['npm 发布环境', `dsh-npm-release@${pkg.version}`])
  assert.doesNotMatch(text, /interactiveReturnMs|task_id/)
})

function mockHttps(t, handler) {
  t.mock.method(https, 'request', (url, options, callback) => {
    const request = new EventEmitter()
    let raw = ''
    request.end = chunk => {
      if (chunk) raw += String(chunk)
      const [status, payload] = handler({ url, options, body: raw })
      const response = Readable.from([Buffer.from(JSON.stringify(payload ?? {}))])
      Object.assign(response, { statusCode: status, headers: {} })
      callback(response)
    }
    return request
  })
}

test('Token 掩码匹配与发布就绪判定覆盖 ready、needs-2fa、blocked、unknown', () => {
  assert.equal(maskedTokenMatches('npm_ES2V…LkH2', 'npm_ES2VsecretsecretLkH2'), true)
  assert.equal(maskedTokenMatches('npm_ES2V…LkH2', 'npm_OTHERsecretsecretLkH2'), false)
  assert.equal(maskedTokenMatches('npm_ES2V...LkH2', 'npm_ES2VsecretsecretLkH2'), true)
  assert.equal(maskedTokenMatches('npm_exact', 'npm_exact'), true)
  assert.equal(maskedTokenMatches('np_…LkH2', 'npm_secretLkH2'), false)
  const ready = { matched: true, token: { bypass2fa: true, canWrite: true, revoked: false, expired: false, coversAllPackages: true, scopes: [] } }
  assert.deepEqual(assessTokenReadiness(ready), { ...ready.token, expiry: undefined, matched: true, readiness: 'ready', reason: 'ok' })
  assert.equal(assessTokenReadiness({ ...ready, token: { ...ready.token, bypass2fa: false } }).readiness, 'needs-2fa')
  assert.equal(assessTokenReadiness({ ...ready, token: { ...ready.token, bypass2fa: undefined } }).readiness, 'unknown')
  assert.equal(assessTokenReadiness({ ...ready, token: { ...ready.token, canWrite: false } }).reason, 'no-write')
  assert.equal(assessTokenReadiness({ ...ready, token: { ...ready.token, revoked: true } }).readiness, 'blocked')
  assert.equal(assessTokenReadiness({ ...ready, token: { ...ready.token, expired: true } }).reason, 'expired')
  assert.deepEqual(assessTokenReadiness({ matched: false, reason: 'denied', status: 403 }), { matched: false, readiness: 'unknown', reason: 'denied', status: 403 })
})

test('inspectTokenAccess 只按掩码匹配当前 Token，只返回白名单属性', async t => {
  mockHttps(t, ({ url, options }) => {
    assert.equal(url.href, 'https://registry.example.test/-/npm/v1/tokens?perPage=100')
    assert.equal(options.method, 'GET')
    return [200, {
      objects: [
        { token: 'npm_AAAA…BBBB', name: 'other', bypass_2fa: false },
        { token: 'npm_ES2V…LkH2', name: 'ci', description: 'secret description', bypass_2fa: true, revoked: null, expiry: null,
          permissions: [{ name: 'package', action: 'write' }], scopes: [{}] },
      ],
      total: 2, urls: {},
    }]
  })
  const access = await inspectTokenAccess({ registry: 'https://registry.example.test', token: 'npm_ES2VsecretsecretLkH2' })
  assert.equal(access.matched, true)
  assert.equal(access.token.name, 'ci')
  assert.equal(access.token.description, undefined)
  assert.deepEqual(access.token.scopes, [])
  assert.equal(access.token.coversAllPackages, true)
  assert.equal(assessTokenReadiness(access).readiness, 'ready')
  const serialized = JSON.stringify(access)
  assert.equal(serialized.includes('secretsecret'), false)
  assert.equal(serialized.includes('npm_ES2V'), false)
})

test('GitHub Release 通过 REST API 创建并回查，不依赖 gh CLI', async t => {
  const calls = []
  let created = false
  mockHttps(t, ({ url, options, body }) => {
    calls.push({ method: options.method, path: url.pathname, headers: options.headers, body })
    if (options.method === 'GET') {
      return created
        ? [200, { tag_name: 'v1.3.1', draft: false, html_url: 'https://github.com/acme/demo/releases/tag/v1.3.1' }]
        : [404, { message: 'Not Found' }]
    }
    created = true
    return [201, { tag_name: 'v1.3.1', draft: false, html_url: 'https://github.com/acme/demo/releases/tag/v1.3.1' }]
  })
  const release = await publishRelease({ repo: 'acme/demo', tag: 'v1.3.1', version: '1.3.1', token: 'gh-secret-token', notes: '' })
  assert.deepEqual(release, { tagName: 'v1.3.1', draft: false, htmlUrl: 'https://github.com/acme/demo/releases/tag/v1.3.1' })
  assert.deepEqual(calls.map(call => call.method + ' ' + call.path), [
    'GET /repos/acme/demo/releases/tags/v1.3.1',
    'POST /repos/acme/demo/releases',
    'GET /repos/acme/demo/releases/tags/v1.3.1',
  ])
  assert.equal(calls[1].headers.authorization, 'Bearer gh-secret-token')
  assert.equal(calls[1].headers['user-agent'], 'dsh-npm-release')
  assert.equal(calls[1].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1].body), { tag_name: 'v1.3.1', name: 'v1.3.1', draft: false, prerelease: false, generate_release_notes: true })
  assert.equal(JSON.stringify(release).includes('gh-secret-token'), false)
})

test('GitHub Release 已存在时直接复用；草稿和鉴权错误明确报出且不泄露 Token', async t => {
  let mode = 'existing'
  let posted
  mockHttps(t, ({ options, body }) => {
    if (mode === 'existing') return [200, { tag_name: 'v1.4.0-beta.1', draft: false, html_url: 'https://github.com/acme/demo/releases/tag/v1.4.0-beta.1' }]
    if (mode === 'draft') return [200, { tag_name: 'v1.3.1', draft: true }]
    if (mode === '401') return [401, { message: 'Bad credentials' }]
    if (options.method === 'GET') return posted ? [200, { tag_name: 'v1.3.1', draft: false }] : [404, { message: 'Not Found' }]
    posted = JSON.parse(body)
    return [201, { tag_name: 'v1.3.1', draft: false }]
  })
  const existing = await publishRelease({ repo: 'acme/demo', tag: 'v1.4.0-beta.1', version: '1.4.0-beta.1', token: 'gh-secret-token' })
  assert.equal(existing.tagName, 'v1.4.0-beta.1')
  assert.equal(posted, undefined, '已存在时不应再创建')
  mode = 'draft'
  await assert.rejects(publishRelease({ repo: 'acme/demo', tag: 'v1.3.1', version: '1.3.1', token: 'gh-secret-token' }), /draft/)
  mode = '401'
  await assert.rejects(publishRelease({ repo: 'acme/demo', tag: 'v1.3.1', version: '1.3.1', token: 'gh-secret-token' }),
    error => /401/.test(error.message) && !error.message.includes('gh-secret-token'))
  mode = 'create'
  await publishRelease({ repo: 'acme/demo', tag: 'v1.3.1', version: '1.3.1', token: 'gh-secret-token', notes: 'release notes' })
  assert.equal(posted.body, 'release notes')
  assert.equal(posted.generate_release_notes, undefined)
})

test('GitHub Token 优先读环境变量，缺失时明确提示', async () => {
  assert.equal(await readGitHubToken({ env: { GITHUB_TOKEN: ' from-env ', GH_TOKEN: 'other' }, repo: 'acme/demo' }), 'from-env')
  assert.equal(await readGitHubToken({ env: { GH_TOKEN: 'gh-token' }, repo: 'acme/demo' }), 'gh-token')
})

test('只有 needs-authorization 且当前 Token 核对为 ready 才自动重试', async () => {
  const prior = { status: 'needs-authorization', attemptId: 'attempt-eotp' }
  const ready = { matched: true, token: { bypass2fa: true, canWrite: true, revoked: false, expired: false, coversAllPackages: true, scopes: [] } }
  assert.equal(await authorizationRecovery({ prior, registry: 'https://registry.test', token: 'new-token', inspect: async () => ready }), 'attempt-eotp')
  const challengeToken = { matched: true, token: { ...ready.token, bypass2fa: false } }
  assert.equal(await authorizationRecovery({ prior, inspect: async () => challengeToken }), undefined)
  const denied = { matched: false, reason: 'denied', status: 403 }
  assert.equal(await authorizationRecovery({ prior, inspect: async () => denied }), undefined)
  for (const status of ['not-visible', 'outcome-unknown', 'publishing', 'authorization-timeout', 'published']) {
    let called = false
    assert.equal(await authorizationRecovery({ prior: { status, attemptId: 'other' }, inspect: async () => { called = true; return ready } }), undefined)
    assert.equal(called, false, status + ' 不应触发 Token 核对或自动重发')
  }
  assert.match(renderPublishResult({ ...prior, name: 'demo', version: '1.3.1', registry: 'https://registry.test', resumed: true }, 'zh'), /换.*bypass_2fa.*重新 publish.*自动重试/)
  assert.match(renderPublishResult({ ...prior, name: 'demo', version: '1.3.1', registry: 'https://registry.test', recoveredFrom: 'attempt-old' }, 'zh'), /自动重试/)
})
