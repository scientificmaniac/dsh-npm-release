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
import { once } from 'node:events'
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
import { renderPublishResult, renderVerifyResult } from '../lib/render.js'
import { runPublish } from '../lib/publish-runner.js'
import { interactiveTools } from '../lib/interactive.js'
import { connectHost } from '../lib/host.js'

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
  assert.ok(en.includes('"wait_ms":360000'))
  const mismatch = renderPublishResult({ ...base, stage: false, status: 'outcome-unknown', mismatch: true }, 'zh')
  assert.match(mismatch, /回执未确认/)
})
