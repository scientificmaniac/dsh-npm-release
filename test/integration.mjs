import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { apply } from '../index.js'
import { runChecks, previewPack, compareVersions } from '../lib/check-runner.js'
import { runPublish, buildPublishArgs } from '../lib/publish-runner.js'
import { readAttempt } from '../lib/attempts.js'
import { resolveSettings } from '../lib/config.js'
import { createRunEnv, runCommand } from '../lib/npm-run.js'
import { extractWebAuth, inspectVersion, waitForVersion } from '../lib/registry.js'
import { sha512, diffFiles } from '../lib/archive.js'
import { inspectQuality } from '../lib/package-check.js'
import { scanForLeaks } from '../lib/leak-check.js'
import { workspacePlan, gitState } from '../lib/release.js'
import { fetchWithFallback } from '../lib/http.js'

const tmp = await mkdtemp(path.join(tmpdir(), 'npm-release-tests-'))
const stateDir = path.join(tmp, 'state')
const fake = path.join(tmp, 'stub.cjs')
const saved = { ...process.env }
const documents = new Map()
const requests = []
let registry
let uploads = 0
let delivered = false
const server = http.createServer(async (req, res) => {
  const uri = decodeURIComponent(req.url).split('?')[0]
  requests.push({ method: req.method, uri, auth: req.headers.authorization })
  const name = uri.slice('/repo/'.length)
  if (uri.endsWith('/-/ping')) return res.end('{}')
  if (name === '-/v1/done') {
    if (!delivered) {
      res.writeHead(202, { 'retry-after': '1' })
      return res.end('{}')
    }
    return res.end('{"token":"fixture-session"}')
  }
  if (name === 'slow') return
  if (name === 'broken') { res.statusCode = 503; return res.end('{}') }
  if (req.method === 'PUT') {
    if (req.headers.authorization !== 'Bearer fake-private-token') { res.statusCode = 403; return res.end('{}') }
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (['prompt-fixture', 'prompt-tool'].includes(name) && req.headers['npm-otp'] !== 'fixture-session') {
      res.writeHead(401, { 'www-authenticate': 'OTP' })
      return res.end(JSON.stringify({ authUrl: 'https://www.npmjs.com/auth/cli/abc-123', doneUrl: registry + '/-/v1/done?authId=local' }))
    }
    const body = JSON.parse(raw)
    const bytes = Buffer.from(Object.values(body._attachments)[0].data, 'base64')
    documents.set(name, { tags: body['dist-tags'], bytes, versions: body.versions })
    uploads++
    res.statusCode = 201
    return res.end('{"ok":true}')
  }
  if (name.endsWith('.tgz')) return res.end(documents.get(name.slice(0, -4))?.bytes)
  const entry = documents.get(name)
  if (!entry) { res.statusCode = 404; return res.end('{}') }
  const versions = structuredClone(entry.versions)
  for (const item of Object.values(versions)) {
    item.dist ??= {}
    item.dist.tarball = registry + '/' + name + '.tgz'
  }
  res.end(JSON.stringify({ name, 'dist-tags': entry.tags, versions }))
})
before(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  registry = `http://127.0.0.1:${server.address().port}/repo`
  for (const key of Object.keys(process.env)) {
    if (/^(npm_config_|npm_token|node_auth_token|dsh_npm_release_|NPM_ID_TOKEN|ACTIONS_ID_TOKEN|SIGSTORE_ID_TOKEN)/i.test(key)) delete process.env[key]
  }
  process.env.npm_config_userconfig = path.join(tmp, 'user.npmrc')
  process.env.npm_config_globalconfig = path.join(tmp, 'global.npmrc')
  await writeFile(fake, `
    const mode = process.env.FAKE_MODE
    if (mode === '202') console.error('http fetch PUT 202')
    if (mode === 'redacted') console.error('https://www.npmjs.com/auth/cli/***')
    if (mode === 'auth') {
      if (!process.stdout.isTTY || !process.stdin.isTTY) process.exit(4)
      process.stdout.write('Authenticate your account at:\\nhttps://www.npmjs.com/auth/cli/')
      setTimeout(() => console.log('abc-123'), 30)
      setTimeout(() => { console.log('+ stub@1.0.0'); process.exit(0) }, 600)
    }
    if (mode === '5xx') { console.error('E503'); process.exit(1) }
    if (mode === 'stage') { console.log('+ stub@1.0.0 (staged with id abc-123)'); process.exit(0) }
    if (mode === 'ok') process.exit(0)
    setInterval(() => {}, 1000)
  `)
})
after(async () => {
  server.closeAllConnections()
  server.close()
  process.env = saved
  await rm(tmp, { force: true, recursive: true, maxRetries: 3 })
})

async function fixture(name = 'small', fields = {}) {
  const dir = await mkdtemp(path.join(tmp, 'fixture-'))
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...fields }))
  await writeFile(path.join(dir, 'index.js'), 'module.exports = 1\n')
  return dir
}

function plugin(dir, overrides = {}) {
  let tool, service, handler
  const ctx = {
    tools: { register(def) { tool = def } },
    effect(fn) { fn() },
    provide(key, value) { service = value },
    inject(keys, fn) {
      if (keys.includes('webServer')) fn({ ...ctx, connection: { requestRejection: req => req.headers.block ? 403 : undefined },
        webServer: { register(spec) { handler = spec.handler } } })
    },
    get: key => key === 'credentials' ? { resolve: async () => ({ value: 'fake-private-token' }) } : undefined,
  }
  apply(ctx, { stateDir, registry, proxy: 'off', verifyTimeoutMs: 400, verifyIntervalMs: 30, timeoutMs: 12000, ...overrides })
  return { service, handler, execute: (args, exec) => tool.execute(args, { agent: { session: { header: { cwd: dir } } }, ...exec }) }
}

function attempt(t, mode, name = randomUUID()) {
  process.env.DSH_NPM_RELEASE_NPM_CLI = fake
  process.env.FAKE_MODE = mode
  t.after(() => { delete process.env.DSH_NPM_RELEASE_NPM_CLI; delete process.env.FAKE_MODE })
  return { dir: tmp, stateDir: path.join(tmp + '-receipts'), name, version: '1.0.0', registry, proxy: 'off',
    timeoutMs: 450, waitTimeoutMs: 140, waitIntervalMs: 20 }
}
after(() => rm(tmp + '-receipts', { recursive: true, force: true }))

for (const [mode, expected] of [['timeout', 'outcome-unknown'], ['202', 'not-visible'], ['redacted', 'outcome-unknown'], ['5xx', 'outcome-unknown'], ['ok', 'not-visible']]) {
  test('registry confirmation for ' + mode, async t => {
    const opts = attempt(t, mode)
    const result = await runPublish(opts)
    assert.equal(result.status, expected)
    assert.ok(result.wait.attempts.length)
    assert.equal(result.timedOut, !['5xx', 'ok'].includes(mode))
    if (mode === 'redacted') assert.equal(result.redacted, true)
    const receipt = await readAttempt(opts)
    assert.equal(receipt.attemptId, result.attemptId)
    assert.equal(receipt.status, expected)
    assert.equal((await runPublish(opts)).resumed, true)
    assert.ok(!JSON.stringify(receipt).includes('auth/cli'))
  })
}

test('a timeout can be confirmed as visible', async t => {
  // 450ms 后进程被终止，第一次 registry 查询仍要经历调度、TCP 与解码；
  // 原 140ms 窗口在 CI 的负载下会让第一个请求还没返回就超时。放宽的是确认窗口，
  // 命令超时仍保持 450ms，测试的语义不变。
  const opts = { ...attempt(t, 'timeout'), waitTimeoutMs: 3000 }
  documents.set(opts.name, { versions: { '1.0.0': {} }, tags: { latest: '0.9.0', next: '1.0.0' } })
  const result = await runPublish(opts)
  assert.equal(result.status, 'published')
  assert.equal(result.inDistTag, false)
  assert.equal(result.timedOut, true)
})

test('spawn error is definitive, stage is not published, no registry polling for either', async t => {
  const initial = requests.length
  const opts = attempt(t, 'stage')
  const stage = await runPublish({ ...opts, stage: true })
  assert.equal(stage.status, 'staged')
  assert.equal(stage.stageId, 'abc-123')
  process.env.DSH_NPM_RELEASE_NODE = path.join(tmp, 'missing')
  try {
    const result = await runPublish({ ...opts, name: 'spawn' })
    assert.equal(result.status, 'failed')
    assert.equal(result.classification, 'spawn-failed')
  } finally { delete process.env.DSH_NPM_RELEASE_NODE }
  assert.equal(requests.length, initial)
})

test('concurrent attempts lock by package and abort reconciles once', async t => {
  const opts = attempt(t, 'timeout')
  const controller = new AbortController()
  let started
  const ready = new Promise(resolve => { started = resolve })
  const first = runPublish({ ...opts, signal: controller.signal, timeoutMs: 10000, onProgress: started })
  await ready
  try {
    const second = await runPublish({ ...opts, version: '1.0.1' })
    assert.equal(second.status, 'locked')
  } finally { controller.abort() }
  const result = await first
  assert.equal(result.aborted, true)
  assert.equal(result.wait.attempts.length, 1)
  assert.equal(result.status, 'outcome-unknown')
})

test('bounded registry deadline and 5xx are both unknown', async () => {
  for (const name of ['broken', 'slow']) {
    const result = await waitForVersion({ registry, name, version: '1.0.0', timeoutMs: 95, intervalMs: 20 })
    assert.equal(result.lastState, 'unknown')
    assert.ok(result.elapsedMs < 1000)
  }
  assert.equal(extractWebAuth('https://www.npmjs.com/auth/cli/***').redacted, true)
  assert.equal(inspectVersion({ state: 'visible', doc: { versions: {} } }, 'constructor').visible, false)
})

test('PTY delivers a live unredacted URL before the command exits', async t => {
  try { await import('node-pty') } catch { return t.skip('optional node-pty unavailable') }
  const opts = attempt(t, 'auth')
  const events = []
  const result = await runPublish({ ...opts, timeoutMs: 8000, interactive: true,
    onAuthRequired: ({ url }) => events.push(url), onPoll: () => events.push('poll') })
  assert.equal(events[0], 'https://www.npmjs.com/auth/cli/abc-123', JSON.stringify(result))
  assert.equal(events[1], 'poll')
  assert.ok(!JSON.stringify(result).includes('abc-123'))
})

test('pack with real npm outside package, no files field or ignores', async () => {
  const dir = await fixture()
  const pack = await previewPack({ dir, registry, proxy: 'off' })
  assert.deepEqual(pack.summary?.files.map(item => item.path).sort(), ['index.js', 'package.json'], pack.error)
  assert.deepEqual((await readdir(dir)).sort(), ['index.js', 'package.json'])
  await mkdir(path.join(dir, '.npm-cache'))
  await writeFile(path.join(dir, '.npm-cache', 'debug.log'), 'local')
  const check = await runChecks({ dir, registry, proxy: 'off', skip: ['credentials', 'registry'] })
  assert.equal(check.ok, false)
  assert.ok(check.findings.some(f => f.code === 'pack-cache'))
  assert.ok(requests.some(r => r.uri === '/repo/-/ping'))
  const skipped = await runChecks({ dir, registry, proxy: 'off', skip: ['credentials', 'pack', 'registry', 'proxy', 'cache'] })
  assert.equal(skipped.facts.leak.scanned, 0)
  assert.ok(!skipped.facts.account && !skipped.facts.registry)
})

test('real npm publishes only to loopback, downloads, hashes and detects same-size changes', async () => {
  const name = '@test/local-only'
  const dir = await fixture(name, { publishConfig: { registry, tag: 'next', access: 'restricted' },
    scripts: { prepublishOnly: 'exit 1', prepack: 'exit 1' } })
  const { execute } = plugin(dir, { credentialRef: 'fixture' })
  const progress = []
  const result = await execute({ action: 'publish' }, { onProgress: payload => progress.push(payload.phase) })
  assert.match(result, /已发布/, result)
  assert.deepEqual(progress, ['starting', 'packing', 'checking', 'publishing', 'verifying'])
  const doc = documents.get(name)
  assert.equal(doc.tags.next, '1.0.0')
  assert.ok(requests.some(r => r.method === 'PUT' && r.auth === 'Bearer fake-private-token'))
  const hash = sha512(doc.bytes)
  const receipt = await readAttempt({ stateDir, name, version: '1.0.0', registry })
  assert.equal(receipt.integrity, hash)
  assert.equal(receipt.access, 'restricted')
  assert.ok(!JSON.stringify(receipt).includes('fake-private-token'))
  const verified = await execute({ action: 'verify', download: true, expected_integrity: hash, smoke: true })
  assert.match(verified, /changed \(0\)/, verified)
  assert.match(verified, /installed offline/, verified)
  assert.doesNotMatch(verified, /不一致/)
  await writeFile(path.join(dir, 'index.js'), 'module.exports = 2\n')
  const changed = await execute({ action: 'verify', download: true, tag: 'latest' })
  assert.match(changed, /changed \(1\) index.js/, changed)
  assert.match(changed, /不一致/)
  assert.match(changed, /不匹配/)
  assert.match(await execute({ action: 'publish', resume: true }), /跳过/)
})

test('apply respects permissions, session cwd, strict pack guard and explicit dry-run override', async () => {
  const dir = await fixture('guard')
  await writeFile(path.join(dir, '.env'), 'SECRET=hidden')
  assert.match(await plugin(dir, { permissions: { publish: false } }).execute({ action: 'stage' }), /已关闭/)
  const { execute } = plugin(dir)
  const before = uploads
  assert.match(await execute({ action: 'pack' }), /guard@1.0.0/)
  assert.match(await execute({ action: 'publish', skip: ['pack', 'leak'], dry_run: true }), /leak-config/)
  const dry = await execute({ action: 'publish', skip_check: true, dry_run: true })
  assert.match(dry, /完成，未上传/, dry)
  assert.equal(uploads, before)
  assert.match(await execute({ action: 'verify', package_name: 'missing' }), /未能对比/)
  assert.match(await execute({ action: 'status', locale: 'en' }), /npm release environment/)
})

test('config precedence, target-bound environment tokens, TLS and longest credential path', async () => {
  const dir = await fixture()
  const env = { npm_config_userconfig: path.join(dir, 'user.ini'), npm_config_globalconfig: path.join(dir, 'global.ini'),
    NODE_AUTH_TOKEN: 'fallback', DEMO_TOKEN: 'long-path' }
  await writeFile(env.npm_config_globalconfig, 'registry=https://global.invalid/\n')
  await writeFile(env.npm_config_userconfig, '//private.invalid/:_authToken=short\n//private.invalid/team2/:_authToken=wrong\n')
  await writeFile(path.join(dir, '.npmrc'), [
    '@org:registry=https://private.invalid/team/',
    '//private.invalid/team/:_authToken=${DEMO_TOKEN}',
    'cafile=ca.pem',
    '//private.invalid/team/:certfile=cert.pem',
    '//private.invalid/team/:keyfile=key.pem',
  ].join('\n'))
  for (const file of ['ca.pem', 'cert.pem', 'key.pem']) await writeFile(path.join(dir, file), 'demo')
  const input = { dir, manifest: { name: '@org/a' }, env, args: { proxy: 'off' } }
  const scoped = await resolveSettings(input)
  assert.equal(scoped.registry, 'https://private.invalid/team')
  assert.equal(scoped.network.authorization, 'Bearer long-path')
  assert.equal(scoped.network.tls.ca.toString(), 'demo')
  const isolated = await createRunEnv({ cwd: dir, settings: scoped })
  try {
    const rc = await readFile(isolated.userconfigPath, 'utf8')
    assert.match(rc, /team\/:_authToken=long-path/)
    assert.ok(!rc.includes('wrong') && !rc.includes('short'))
    assert.ok(!isolated.env.NODE_AUTH_TOKEN)
  } finally { await isolated.cleanup() }
  const plain = await resolveSettings({ ...input, manifest: {} })
  assert.equal(plain.registry, 'https://global.invalid')
  assert.equal(plain.token, undefined)
  const target = { ...input, manifest: { name: '@org/a', publishConfig: { tag: 'next', registry, access: 'restricted' } } }
  const published = await resolveSettings(target)
  assert.equal(published.registry, registry)
  assert.equal(published.tag, 'next')
  assert.equal(published.accessLevel, 'restricted')
  const explicit = await resolveSettings({ ...target, args: { registry: 'https://registry.npmjs.org/', tag: 'dev', proxy: 'off' } })
  assert.equal(explicit.tag, 'dev')
  assert.equal(explicit.token, 'fallback')
  delete env.DEMO_TOKEN
  await assert.rejects(resolveSettings(input), /DEMO_TOKEN/)
  const oidc = await resolveSettings({ ...input, args: { auth_mode: 'oidc', registry: 'https://registry.npmjs.org', proxy: 'off' } })
  assert.equal(oidc.token, undefined)
  assert.equal(oidc.authMode, 'oidc')
  const args = buildPublishArgs({ prefixArgs: [] }, { settings: { ...oidc, provenance: true }, registry, stage: true, tag: 'next', accessLevel: 'restricted' })
  assert.ok(args.includes('--provenance'))
  assert.deepEqual(args.slice(0, 2), ['stage', 'publish'])
  assert.throws(() => buildPublishArgs({ prefixArgs: [] }, { settings: { provenanceFile: 'f', provenance: true } }), /mutually/)
})

test('basic auth is path-bound, fallback may be disabled and preflight respects proxy off', async () => {
  const dir = await fixture()
  const host = registry.slice('http:'.length)
  await writeFile(path.join(dir, '.npmrc'), `${host}/:_auth=YWxpY2U6YWJj\n`)
  const settings = await resolveSettings({ dir, args: { proxy: 'off', registry } })
  assert.equal(settings.network.authorization, 'Basic YWxpY2U6YWJj')
  assert.equal((await resolveSettings({ dir, args: { proxy: 'off', registry: registry + '2' } })).basic, undefined)
  const options = { proxy: 'http://127.0.0.1:1', timeoutMs: 800 }
  assert.equal((await fetchWithFallback(registry, { ...options, allowDirectFallback: false })).via, 'proxy')
  assert.equal((await fetchWithFallback(registry, options)).fellBack, true)
})

test('recursive exports, peer and engine ranges, path collisions, budgets and leak scans', () => {
  assert.equal(compareVersions('2.0.0-rc.10', '2.0.0-rc.2'), 1)
  assert.equal(compareVersions('1.2.0+build', '1.2.0'), 0)
  const quality = inspectQuality({ exports: { '.': { import: { types: './missing.d.ts' } } }, engines: { node: '<10' },
    bin: './bin.js', peerDependencies: { abc: 'bad-range' } },
  { size: 100, files: [{ path: 'bin.js', mode: 0o644 }, { path: 'BIN.js' }, { path: 'aux.txt' }] }, { budgets: { size: 10 } })
  for (const code of ['case-collision', 'engines', 'peer-range', 'bin-mode', 'missing-entry', 'portable-path', 'pack-budget']) {
    assert.ok(quality.some(item => item.code === code), code)
  }
  const secret = 'postgres://admin:secret@service.internal/db'
  const result = scanForLeaks([
    { path: 'x.sh', content: '-----BEGIN RSA PRIVATE KEY-----' },
    { path: 'a.log', content: ' '.repeat(2 ** 21) + '\n' + secret },
    { path: '.env', content: 'token=eyJhbGciOiJIUzI1NiJ9.abcdefghijk.abcdefghijk' },
  ])
  assert.ok(!JSON.stringify(result).includes('secret@service'))
  for (const code of ['leak-db', 'leak-key', 'leak-jwt', 'leak-config']) assert.ok(result.findings.some(f => f.code === code), code)
  assert.deepEqual(diffFiles(new Map([['a', 'x']]), new Map([['b', 'y']])), { missing: ['a'], extra: ['b'], changed: [] })
})

test('workspace selection, ordering, independent errors, dependency blocking and cycles', async () => {
  const root = await fixture('root', { workspaces: ['packages/*'], private: true })
  const write = async (name, dependencies) => {
    const dir = path.join(root, 'packages', name)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, dependencies, version: '1.0.0' }))
    return dir
  }
  await write('a', { b: '^1.0.0' })
  const b = await write('b')
  await write('c')
  const plan = await workspacePlan(root, { workspaces: true })
  assert.ok(plan.findIndex(item => item.manifest.name === 'b') < plan.findIndex(item => item.manifest.name === 'a'))
  await writeFile(path.join(b, '.env'), 'private')
  const result = await plugin(root, { credentialRef: 'fixture' }).execute({ action: 'publish', workspaces: true, dry_run: true })
  assert.match(result, /依赖未完成/)
  assert.match(result, /完成 1\/3/, result)
  await write('b', { a: '^1.0.0' })
  await assert.rejects(workspacePlan(root, { workspaces: true }), /cycle/)
  await assert.rejects(workspacePlan(root, { workspace: ['unknown'] }), /Unknown/)
})

test('release defaults to preview, respects permissions, updates a clean fixture repo and tags HEAD', async () => {
  const dir = await fixture('versioned')
  const git = async (...args) => {
    const r = await runCommand({ command: 'git', args, cwd: dir })
    assert.equal(r.exitCode, 0, r.combined)
  }
  await git('init')
  await git('config', 'user.name', 'Fixture')
  await git('config', 'user.email', 'fixture@example.org')
  await git('config', 'commit.gpgsign', 'false')
  await git('config', 'tag.gpgsign', 'false')
  await git('add', '.')
  await git('commit', '-m', 'initial')
  const args = { action: 'release', bump: 'preminor', preid: 'beta', commit: true, git_tag: true }
  assert.match(await plugin(dir).execute(args), /dry-run/)
  assert.match(await plugin(dir).execute({ ...args, dry_run: false }), /permissions disabled/)
  assert.equal((await gitState(dir, '1.0.0')).dirty, false)
  const { execute } = plugin(dir, { permissions: { release: true } })
  const updated = await execute({ ...args, dry_run: false })
  assert.match(updated, /1.1.0-beta.0/, updated)
  assert.match(await readFile(path.join(dir, 'CHANGELOG.md'), 'utf8'), /1.1.0-beta.0/)
  assert.equal((await gitState(dir, '1.1.0-beta.0')).matches, true)
  await writeFile(path.join(dir, 'dirty'), 'unsaved')
  assert.match(await execute({ ...args, dry_run: false }), /working tree/)
})

test('DSH settings endpoint checks host authorization, filters fields and propagates defaults', async () => {
  const dir = await fixture()
  const { handler, execute } = plugin(dir, { stateDir: path.join(tmp, 'settings') })
  const request = async (url, block, data) => {
    const req = { method: 'POST', url: '/npm-release/' + url, headers: { 'content-type': 'application/json', block },
      async * [Symbol.asyncIterator]() { yield JSON.stringify(data) } }
    const res = { writeHead(code) { this.code = code }, end(value) { this.data = JSON.parse(value) } }
    await handler(req, res)
    return res
  }
  assert.equal((await request('status', true, {})).code, 403)
  const saved = await request('settings', false, { locale: 'en', interactive: true, tag: 'beta', token: 'never', permissions: { push: true } })
  assert.deepEqual(saved.data.settings, { locale: 'en', tag: 'beta', interactive: true })
  assert.match(await execute({ action: 'status' }), /npm release environment/)
})

test('authorized dry run emits no PUT, even when static credentials are available', async () => {
  const dir = await fixture('dry-guard')
  const start = requests.length
  const { execute } = plugin(dir, { credentialRef: 'fixture' })
  const result = await execute({ action: 'publish', dry_run: true })
  assert.match(result, /完成，未上传/, result)
  assert.ok(requests.slice(start).every(item => item.method === 'GET'))
  assert.equal(await readAttempt({ registry, name: 'dry-guard', version: '1.0.0', stateDir }), undefined)
})


test('real npm holds the same PTY while a loopback registry waits for a simulated browser confirmation', async t => {
  delivered = false
  try { await import('node-pty') } catch { return t.skip('optional node-pty unavailable') }
  const dir = await fixture('prompt-fixture')
  const { execute, handler } = plugin(dir, { credentialRef: 'fixture' })
  const start = requests.length
  const result = await execute({ action: 'publish', interactive: true }, {
    async onAuthRequired({ url }) {
      if (url !== 'https://www.npmjs.com/auth/cli/abc-123') return
      const req = { method: 'POST', url: '/npm-release/status', headers: { 'content-type': 'application/json' },
        async * [Symbol.asyncIterator]() { yield '{}' } }
      await handler(req, { writeHead() {}, end(value) { delivered = JSON.parse(value).jobs.some(job => job.url === url) } })
    },
  })
  assert.ok(delivered, result)
  assert.match(result, /已发布/, result)
  assert.ok(!result.includes('abc-123') && !result.includes('fixture-session'))
  assert.equal(requests.slice(start).filter(r => r.method === 'PUT').length, 2)
})

test('tool without callback returns a live link before real npm finishes the loopback challenge', { timeout: 30000 }, async t => {
  try { await import('node-pty') } catch { return t.skip('optional node-pty unavailable') }
  delivered = false
  const name = 'prompt-tool'
  const dir = await fixture(name)
  const { execute } = plugin(dir, { credentialRef: 'fixture', authTimeoutMs: 16000, verifyTimeoutMs: 3000 })
  const start = requests.length
  const caller = new AbortController()
  const result = await execute({ action: 'publish', interactive: true }, { signal: caller.signal })
  const status = JSON.parse(result.split('\n').find(line => line.startsWith('{"action":"status"')) ?? '{}')
  assert.ok(status.task_id, result)
  try {
    caller.abort()
    const link = result.match(/http:\/\/127\.0\.0\.1:\d+\/[\da-f-]+/)?.[0]
    assert.ok(link, result)
    let current
    for (let i = 0; i < 100; i++) {
      current = await execute(status)
      if (current.includes('waiting-for-authorization')) break
      await delay(50)
    }
    assert.match(current, /waiting-for-authorization/)
    assert.doesNotMatch(result + current, /abc-123|fixture-session/)
    assert.equal(documents.has(name), false)
    assert.match(await (await fetch(link)).text(), /auth\/cli\/abc-123/)
    delivered = true
    for (let i = 0; i < 150; i++) {
      current = await execute(status)
      if (current.includes('已发布')) break
      await delay(50)
    }
    assert.match(current, /已发布/, current)
    assert.equal(requests.slice(start).filter(r => r.method === 'PUT').length, 2)
    const receipt = await readAttempt({ registry, name, version: '1.0.0', stateDir })
    assert.equal(receipt.taskId, status.task_id)
    assert.equal(receipt.integrity, sha512(documents.get(name).bytes))
    assert.equal(receipt.status, 'published')
    await assert.rejects(fetch(link))
  } finally { await execute({ action: 'cancel', task_id: status.task_id }) }
})

test('release resumes a rejected atomic push to an isolated bare repository without bumping twice', async () => {
  const dir = await fixture('resume-demo')
  const remote = await mkdtemp(path.join(tmp, 'bare-'))
  const git = async (...args) => {
    const result = await runCommand({ command: 'git', cwd: dir, args })
    assert.equal(result.exitCode, 0, result.combined)
    return result.stdout.trim()
  }
  await git('init', '-b', 'main')
  await git('init', '--bare', remote)
  await git('config', 'user.name', 'Fixture')
  await git('config', 'user.email', 'fixture@example.org')
  await git('config', 'commit.gpgsign', 'false')
  await git('config', 'tag.gpgsign', 'false')
  await git('add', '.')
  await git('commit', '-m', 'initial')
  await git('remote', 'add', 'local-fixture', remote)
  const hook = path.join(remote, 'hooks', 'pre-receive')
  await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const { execute } = plugin(dir, { permissions: { release: true, push: true } })
  const args = { action: 'release', git_remote: 'local-fixture', commit: true, git_tag: true, push: true, dry_run: false }
  const outcome = await execute(args)
  const head = await git('rev-parse', 'HEAD')
  assert.ok(outcome.includes('resume_head=' + head), outcome)
  assert.equal(await git('ls-remote', 'local-fixture'), '')
  await rm(hook)
  assert.match(await execute({ ...args, resume_head: await git('rev-parse', 'HEAD^') }), /Resume requires/)
  const resumed = await execute({ ...args, resume_head: head })
  assert.match(resumed, /resume-demo@1\.0\.1/, resumed)
  assert.equal(await git('rev-parse', 'HEAD'), head)
  assert.equal(await git('ls-remote', 'local-fixture', 'refs/heads/main'), head + '\trefs/heads/main')
  assert.equal(await git('ls-remote', 'local-fixture', 'refs/tags/v1.0.1'), head + '\trefs/tags/v1.0.1')
})
