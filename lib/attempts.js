/** 记录只包含白名单字段。令牌、授权链接、命令原始输出只在进程内存在。 */
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { mkdir, rmdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inside } from './npm-run.js'
import { displayUrl } from './config.js'

export const defaultStateDir = path.join(homedir(), '.dsh', 'npm-release')
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const fileOf = ({ stateDir = defaultStateDir, registry, name, version }) =>
  path.join(stateDir, hash([registry, name, version]) + '.json')

async function read(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function write(file, data) {
  const tmp = file + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 })
  await rename(tmp, file)
}

export async function readAttempt(options) {
  const record = await read(fileOf(options))
  if (record?.name === options.name && record?.version === options.version && record?.registry === options.registry) return record
}

export async function confirmAttempt(options, record, detail) {
  const adopt = options.args?.adopt_external === true
  if (!detail.visible || !record && !adopt) return record
  if (adopt && options.args.expected_integrity && detail.integrity !== options.args.expected_integrity) return record
  if (!record && (!detail.integrity || !detail.integrity.startsWith('sha512-') ||
      detail.integrity !== (options.args.expected_integrity || options.localIntegrity))) return
  if (record && !['publishing', 'outcome-unknown', 'not-visible', 'staged', 'needs-authorization'].includes(record.status) && !adopt) return record
  if (record?.integrity && record.integrity !== detail.integrity) return record
  const result = await withLock(options, async () => {
    const current = await readAttempt(options)
    if (current?.attemptId !== record?.attemptId) return current
    const now = new Date().toISOString()
    const base = record ?? { attemptId: randomUUID(), name: options.name, version: options.version,
      registry: options.registry, startedAt: detail.publishedAt ?? now, authMode: 'external',
      command: 'external', tag: options.args.tag || options.settings.tag, access: detail.access ?? 'unknown',
      integrity: detail.integrity, shasum: detail.shasum }
    const next = { ...base, status: 'published', confirmedAt: now,
      confirmation: detail.source ?? 'registry', registryIntegrity: detail.integrity, tarball: displayUrl(detail.tarball) }
    await write(fileOf(options), next)
    return next
  })
  return result?.status === 'locked' ? record : result
}

export async function recentAttempts(stateDir = defaultStateDir) {
  const files = await readdir(stateDir).catch(() => [])
  const history = []
  for (const file of files.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    const data = await read(path.join(stateDir, file)).catch(() => undefined)
    if (!data?.attemptId) continue
    const { attemptId, name, version, registry, tag, status, startedAt, classification, stageId, integrity, timedOut, exitCode } = data
    history.push({ taskId: data.taskId, attemptId, name, version, registry, tag, status, startedAt, classification, stageId, integrity, timedOut, exitCode })
  }
  return history.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, 20)
}

async function withLock({ stateDir = defaultStateDir, registry, name, dir }, fn) {
  if (dir && inside(dir, stateDir)) throw new Error('stateDir must be outside the package')
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const file = path.join(stateDir, hash([registry, name]) + '.lock')
  // wx 在多个进程间独占创建；Windows 沙箱中无需创建硬链接的权限。
  const locked = { status: 'locked', name, registry }
  const acquire = async () => {
    try {
      await writeFile(file, JSON.stringify({ pid: process.pid }), { mode: 0o600, flag: 'wx' })
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      return false
    }
  }
  if (!await acquire()) {
    const owner = await read(file).catch(() => undefined)
    if (!owner?.pid) return locked
    try { process.kill(owner.pid, 0); return locked }
    catch (error) { if (error.code !== 'ESRCH') return locked }
    const claim = file + '.recover'
    try { await mkdir(claim) }
    catch (error) { if (error.code === 'EEXIST') return locked; throw error }
    try {
      if ((await read(file))?.pid !== owner.pid) return locked
      await unlink(file)
      if (!await acquire()) return locked
    } finally { await rmdir(claim) }
  }
  try { return await fn() }
  finally { await unlink(file) }
}

export async function recordPublish(options, fn) {
  if (options.dryRun) return fn()
  const { name, version, registry, tag, accessLevel, pack, settings, stage } = options
  return withLock(options, async () => {
    const prior = await readAttempt(options)
    if (prior && ['staged', 'outcome-unknown', 'not-visible', 'publishing'].includes(prior.status) &&
        options.retryAttempt !== prior.attemptId) {
      return { ...prior, status: prior.status === 'publishing' ? 'outcome-unknown' : prior.status, resumed: true }
    }
    const receipt = {
      taskId: options.taskId, attemptId: randomUUID(), name, version, registry, tag, access: accessLevel, status: 'publishing',
      startedAt: new Date().toISOString(), command: stage ? 'npm stage publish' : 'npm publish',
      authMode: settings.authMode, provenance: !!(settings.provenance || settings.provenanceFile),
      integrity: pack?.integrity, shasum: pack?.shasum, size: pack?.size, fileCount: pack?.fileCount,
    }
    const file = fileOf(options)
    await write(file, receipt)
    const result = await fn(receipt.attemptId)
    try {
      await write(file, { ...receipt, status: result.status, endedAt: new Date().toISOString(),
        timedOut: result.timedOut, aborted: result.aborted, classification: result.classification,
        exitCode: result.exitCode, stageId: result.stageId, registryIntegrity: result.integrity,
        tarball: displayUrl(result.tarball) })
    } catch { result.receiptError = true }
    return { ...result, attemptId: receipt.attemptId }
  })
}
