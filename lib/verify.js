import { verifyEvidence } from './evidence.js'
import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { fetchWithFallback } from './http.js'
import { fetchPackageState, inspectVersion, waitForVersion } from './registry.js'
import { readAttempt, confirmAttempt } from './attempts.js'
import { diffFiles, inspectArchive, sha512 } from './archive.js'
import { withArtifact, previewPack } from './check-runner.js'
import { createRunEnv, inside, locateNpm, runCommand } from './npm-run.js'

async function smoke(bytes, options) {
  const { settings, dir, signal, name, load } = options
  const npm = await locateNpm()
  const env = await createRunEnv({ cwd: dir, settings, inheritUserToken: false })
  try {
    const file = path.join(env.root, 'check.tgz')
    await writeFile(file, bytes)
    await writeFile(path.join(env.root, 'package.json'), '{"private":true}')
    if (options.config.smokeCacheDir) {
      const cache = path.resolve(options.config.smokeCacheDir)
      if (inside(dir, cache)) throw new Error('smokeCacheDir must be outside the package')
      env.env.npm_config_cache = cache
    }
    const result = await runCommand({ command: npm.command, cwd: env.root, env: env.env, signal,
      args: [...npm.prefixArgs, 'install', file, '--ignore-scripts', '--no-fund', '--no-audit', '--offline', '--no-save'] })
    if (result.exitCode !== 0) return { ok: false, status: 'failed', message: /ENOTCACHED|cache mode is 'only-if-cached'/.test(result.combined)
      ? 'offline install failed (dependency missing from cache)' : 'offline install failed (exit ' + result.exitCode + ')' }
    if (!load) return { ok: true, status: 'installed', message: 'installed offline (scripts disabled)' }
    const loaded = await runCommand({ command: process.execPath, cwd: env.root, signal, timeoutMs: 15000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: env.root, USERPROFILE: env.root },
      args: ['--input-type=module', '-e', 'await import(process.argv[1])', '--', name] })
    return loaded.exitCode === 0 ? { ok: true, status: 'imported', message: 'installed + imported' }
      : { ok: false, status: 'failed', message: loaded.timedOut ? 'import timed out' : 'import failed' }
  } finally { await env.cleanup() }
}

async function download(dist, options) {
  const { settings, signal, name, version } = options
  const url = new URL(dist.tarball)
  const base = new URL(settings.registry)
  if (url.origin !== base.origin || url.username || url.password ||
      !url.pathname.startsWith(base.pathname.replace(/\/?$/, '/'))) throw new Error('Tarball outside registry scope')
  const { authorization, ...net } = settings.network
  const response = await fetchWithFallback(url, { ...net, signal, headers: authorization ? { authorization } : {},
    binary: true, maxBytes: 64 * 1024 * 1024, timeoutMs: 60000 })
  if (!response.ok) throw new Error(response.error ?? `Tarball HTTP ${response.status}`)
  const hash = sha512(response.body)
  const archive = await inspectArchive(response.body, { signal })
  const identity = archive.manifest.name === name && archive.manifest.version === version
  return { hash, identity, archive, bytes: response.body }
}

export async function verifyPackage(options) {
  const { args, settings, name, version, signal, config } = options
  const { registry, network } = settings
  const receipt = version && await readAttempt(options)
  const tag = args.tag || receipt?.tag || settings.tag
  const proof = args.verify_signatures || args.verify_provenance
  if ((proof || args.follow) && !version) throw new Error('Specify a version for verification')
  if (args.follow && args.wait_ms != null) throw new Error('Choose follow or wait_ms')
  const waitMs = args.follow ? Infinity : args.wait_ms ?? config.verifyRetryMs ?? 60000
  const wait = version && await waitForVersion({ registry, name, version, tag, network, signal,
    timeoutMs: waitMs || config.networkTimeoutMs || 40000, requestTimeoutMs: config.networkTimeoutMs ?? 40000,
    intervalMs: args.follow ? Math.max(2000, config.verifyIntervalMs ?? 10000) : waitMs === 0 ? 0 : config.verifyIntervalMs ?? 1000, requireTag: true,
    maxAttempts: args.follow ? Infinity : waitMs === 0 ? 1 : args.wait_ms != null || config.verifyRetryMs != null ? Infinity : 3, onPoll: options.onPoll })
  const state = wait?.snapshot ?? await fetchPackageState({ registry, name, network, signal, timeoutMs: config.networkTimeoutMs ?? 20000 })
  const detail = version ? inspectVersion(state, version, tag) : { visible: !!state.realVersions?.length }
  const result = { name, version, registry, state: state.state, latest: state.latest, error: state.error,
    versionCount: state.versions.length, placeholderOnly: state.placeholderOnly, unpublishedAt: state.unpublishedAt,
    ...detail, source: state.source, attempts: wait?.count ?? wait?.attempts.length, versionError: state.versionError, tag, receipt, expected: args.expected_integrity }
  if (args.smoke || args.load) result.smoke = { status: 'skipped', ok: false, message: 'skipped' }
  let remote
  if (proof || args.download || args.smoke || args.load) {
    try {
      if (!detail.tarball) throw new Error('No dist.tarball')
      remote = await download(detail, options)
      result.downloadHash = remote.hash
      result.identity = remote.identity
      result.matchesMetadata = remote.hash === detail.integrity
      if (proof) {
        result.evidence = await verifyEvidence(options, state.doc.versions[version].dist, result)
        if (Object.values(result.evidence).some(check => !check.ok)) throw new Error('Required evidence failed verification')
      }
      if (args.smoke || args.load) {
        if (!result.identity || !result.matchesMetadata || [result.expected, receipt?.integrity].some(hash => hash && hash !== remote.hash)) {
          throw new Error('Integrity or identity mismatch. Smoke test refused.')
        }
        if (args.load && (!config.permissions?.load || !args.expected_integrity)) throw new Error('Import requires permissions.load and expected_integrity')
        result.smoke = await smoke(remote.bytes, { ...options, load: args.load })
      }
    } catch (error) { result.downloadError = error.message }
  }
  if (args.compare_local !== false) {
    try {
      const compare = pack => {
        if (pack.error) throw new Error(pack.error)
        const { name, version, size, integrity, fileCount } = pack.summary
        if (name !== result.name || result.version && version !== result.version) throw new Error(`Local package: ${name}@${version}`)
        if (!integrity) throw new Error('Missing local integrity')
        result.local = { size, integrity, fileCount }
        if (remote) result.diff = diffFiles(pack.archive.files, remote.archive.files)
      }
      if (remote) await withArtifact(options, compare)
      else compare(await previewPack(options))
    } catch (error) { result.localError = error.message }
  }
  signal?.throwIfAborted()
  if ((!proof || !result.downloadError) && detail.visible && (receipt || args.adopt_external)) {
    result.receipt = await confirmAttempt({ ...options, localIntegrity: result.local?.integrity }, receipt, result)
    if (args.adopt_external && result.receipt?.status !== 'published') result.adoptError = true
  }
  result.ok = result.visible && !result.downloadError && !result.localError && !result.adoptError &&
    (!version || result.inDistTag) && result.identity !== false && result.matchesMetadata !== false &&
    (!result.smoke || result.smoke.ok) && (!result.diff || Object.values(result.diff).every(files => files.length === 0)) && [result.expected, result.receipt?.integrity, result.local?.integrity, result.downloadHash]
      .every(hash => !hash || hash === result.integrity)
  return result
}
