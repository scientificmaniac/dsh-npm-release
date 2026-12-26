import { randomUUID } from 'node:crypto'
import { mkdir, lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import semver from 'semver'
import mapWorkspaces from '@npmcli/map-workspaces'
import { resolveSettings } from './config.js'
import { createRunEnv, locateNpm, inside, runCommand } from './npm-run.js'
import { readManifest } from './package-check.js'

export async function workspacePlan(root, args, strategy = 'independent') {
  const { manifest } = await readManifest(root)
  if (!args.workspaces && !args.workspace) return [{ dir: root, manifest, dependencies: [] }]
  const paths = await mapWorkspaces({ cwd: root, pkg: manifest })
  if (args.include_workspace_root) paths.set(manifest.name, root)
  const selected = new Set([args.workspace ?? []].flat())
  const packages = new Map()
  for (const [name, folder] of paths) {
    const dir = await realpath(folder)
    if (!inside(await realpath(root), dir)) throw new Error(`Workspace outside root: ${name}`)
    const rel = path.relative(root, dir).split(path.sep).join('/') || '.'
    if (selected.size && !selected.has(name) && !selected.has(rel) && !(dir === root && args.include_workspace_root)) continue
    const { manifest: pkg } = await readManifest(dir)
    const dependencies = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })
    packages.set(name, { manifest: pkg, dir, rel, dependencies })
  }
  for (const spec of selected) {
    if (![...packages.values()].some(item => [item.rel, item.manifest.name].includes(spec))) throw new Error(`Unknown workspace: ${spec}`)
  }
  if (!packages.size) throw new Error('No matching workspaces')
  const result = []
  const visiting = new Set()
  const done = new Set()
  function visit(name) {
    if (done.has(name)) return
    if (visiting.has(name)) throw new Error(`Workspace dependency cycle: ${[...visiting, name].join(' → ')}`)
    visiting.add(name)
    const item = packages.get(name)
    item.dependencies = item.dependencies.filter(dep => packages.has(dep))
    for (const dep of item.dependencies) visit(dep)
    visiting.delete(name)
    done.add(name)
    result.push(item)
  }
  for (const name of packages.keys()) visit(name)
  if (strategy === 'shared' && new Set(result.filter(item => !item.manifest.private).map(item => item.manifest.version)).size > 1) {
    throw new Error('Shared workspaces require a common version / 共享版本不一致')
  }
  return result
}

async function git(dir, args, signal) {
  const result = await runCommand({ command: 'git', args, cwd: dir, signal, timeoutMs: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  signal?.throwIfAborted()
  return result.exitCode === 0 ? result.stdout.trim() : undefined
}

export async function gitState(dir, version, checkRemote, signal, remoteName = 'origin') {
  if (!/^[\w][\w.-]*$/.test(remoteName)) throw new Error('Invalid Git remote name')
  const changes = await git(dir, ['status', '--porcelain', '--untracked-files=normal'], signal)
  if (changes === undefined) return
  const tag = 'v' + version
  const head = await git(dir, ['rev-parse', '--verify', 'HEAD'], signal)
  const commit = semver.valid(version) && await git(dir, ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`], signal)
  let remote
  if (checkRemote && semver.valid(version)) {
    const fetchUrl = await git(dir, ['remote', 'get-url', remoteName], signal)
    const pushUrl = await git(dir, ['remote', 'get-url', '--push', '--all', remoteName], signal)
    const refs = fetchUrl && pushUrl === fetchUrl
      ? await git(dir, ['ls-remote', '--tags', remoteName, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], signal)
      : undefined
    remote = refs === undefined ? 'unknown' : !refs ? 'absent' : refs.split(/\s+/).includes(head) ? 'matches' : 'mismatch'
  }
  return { tag, head, dirty: !!changes, exists: !!commit, matches: !!commit && head === commit, remote }
}

async function optionalText(file) {
  try { return await readFile(file, 'utf8') }
  catch (e) { if (e.code !== 'ENOENT') throw e }
}

function encode(original, data) {
  const indent = /^\s*?(\t+| +)"/m.exec(original)?.[1] || '  '
  const text = JSON.stringify(data, null, indent) + '\n'
  return original.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text
}

// 一次 release 对应一个 git 提交。多工作区只对显式选择的包写入版本和内部依赖。
// Resolve in a scratch tree so failed installs cannot mutate the checkout or its node_modules.
async function resolveLock(root, all, changes, lock, args, config, signal, credentials) {
  const npm = await locateNpm()
  if (npm.viaShell) throw new Error('Set DSH_NPM_RELEASE_NPM_CLI')
  const settings = await resolveSettings({ dir: root, args, config, credentials })
  const env = await createRunEnv({ cwd: root, settings })
  try {
    const project = path.join(env.root, 'project')
    for (const folder of [root, ...all.values()]) {
      const source = path.join(folder, 'package.json')
      const target = path.resolve(project, path.relative(root, folder))
      if (!inside(project, target)) throw new Error('Invalid workspace path')
      await mkdir(target, { recursive: true })
      await writeFile(path.join(target, 'package.json'), changes.get(source) ?? await readFile(source))
    }
    const file = path.join(project, path.basename(lock))
    if (changes.get(lock)) await writeFile(file, changes.get(lock))
    const result = await runCommand({ command: npm.command, cwd: project, signal, env: env.env,
      args: [...npm.prefixArgs, 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=true'] })
    signal?.throwIfAborted()
    if (result.exitCode !== 0) throw new Error('Lock resolution failed (exit ' + result.exitCode + '). No files written.')
    const text = await readFile(file, 'utf8')
    if (!JSON.parse(text).packages) throw new Error('Expected an npm v2/v3 lockfile')
    changes.set(lock, text)
  } finally { await env.cleanup() }
}

async function githubTarget(root, remote, signal) {
  const url = await git(root, ['remote', 'get-url', '--push', remote], signal)
  const match = /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)
  if (!match) throw new Error('GitHub Release requires a github.com push URL')
  return match[1]
}

export async function prepareRelease(root, items, args, config, signal, credentials) {
  const remote = args.git_remote ?? config.gitRemote ?? 'origin'
  const resume = args.resume_head
  if (resume && (!args.git_tag || args.bump || args.regenerate_lock)) throw new Error('resume_head requires git_tag without bump or regenerate_lock')
  const write = args.dry_run === false
  const { commit, git_tag: tag, push, github_release: github } = args
  if (tag && !commit || push && !tag || github && !push) throw new Error('Required order: commit → git_tag → push → github_release')
  if (write && (config.permissions?.release !== true || push && config.permissions?.push !== true ||
      github && config.permissions?.githubRelease !== true)) throw new Error('Release write permissions disabled')
  const versions = new Map()
  for (const { manifest } of items) {
    if (manifest.private) continue
    const next = resume ? semver.valid(manifest.version) : semver.valid(args.bump) ?? semver.inc(manifest.version, args.bump ?? 'patch', args.preid)
    if (!next || !resume && !semver.gt(next, manifest.version)) throw new Error('Invalid version bump')
    versions.set(manifest.name, next)
  }
  if (!versions.size) throw new Error('No publishable packages')
  const shared = new Set(versions.values()).size === 1
  if (tag && !shared) throw new Error('Select one workspace or use a shared version for git_tag')
  const version = [...versions.values()][0]
  const state = await gitState(root, version, push || args.check_remote, signal, remote)
  const branch = write && push && await git(root, ['symbolic-ref', '--quiet', 'HEAD'], signal)
  if (write && push && !branch?.startsWith('refs/heads/')) throw new Error('Push requires a checked-out branch')
  if (resume && (resume !== state?.head || state.dirty || state.exists && !state.matches ||
      push && !['absent', 'matches'].includes(state.remote))) throw new Error('Resume requires the exact clean release HEAD and compatible tags')
  const repo = github && write && await githubTarget(root, remote, signal)
  if (write && !resume && (state?.dirty || commit && !state?.head || tag && state?.exists || push && state.remote !== 'absent')) {
    throw new Error('Check git working tree, HEAD and local/remote tags before release')
  }
  const changes = new Map()
  const bumps = new Map()
  const problems = new Set()
  const updateDeps = (manifest, owner, selected) => {
    for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
      for (const [name, range] of Object.entries(manifest[group] ?? {})) {
        const alias = /^npm:((?:@[^/]+\/)?[^@]+)(?:@(.+))?$/.exec(range)
        const target = alias?.[1] ?? name
        const v = versions.get(target)
        if (!v) continue
        const raw = alias ? alias[2] ?? '*' : range
        const workspace = typeof raw === 'string' && raw.startsWith('workspace:')
        const spec = workspace ? raw.slice(10) : raw
        if (!workspace && typeof spec === 'string' && semver.validRange(spec) && semver.satisfies(v, spec)) continue
        let updated
        const simple = typeof spec === 'string' && /^([~^]?)(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/.exec(spec)
        if (workspace && args.expand_ranges && ['^', '~', '*'].includes(spec)) updated = (spec === '*' ? '' : spec) + v
        else if (simple && semver.valid(simple[2]) && (!workspace || args.expand_ranges)) updated = simple[1] + v
        else if (args.expand_ranges && typeof spec === 'string' && semver.validRange(spec)) {
          updated = semver.satisfies(v, spec) ? spec : spec + ' || ' + v
        }
        if (!selected && !args.sync_dependents || !updated) {
          const reason = !selected && !args.sync_dependents ? 'unselected dependent' : 'unsupported internal range'
          problems.add(`${reason}: ${owner} · ${group}.${name} → ${target}@${v}`)
          continue
        }
        manifest[group][name] = (alias ? 'npm:' + target + '@' : '') + updated
      }
    }
  }
  if (!resume) {
    const rootPkg = (await readManifest(root)).manifest
    const all = rootPkg.workspaces ? await mapWorkspaces({ cwd: root, pkg: rootPkg }) : new Map()
    for (const folder of new Set([root, ...all.values()])) {
      if (!inside(await realpath(root), await realpath(folder))) throw new Error('Workspace outside root')
      const { manifest } = await readManifest(folder)
      if (!versions.has(manifest.name)) {
        const file = path.join(folder, 'package.json')
        const original = await readFile(file, 'utf8')
        const pkg = JSON.parse(original)
        updateDeps(pkg, manifest.name || '.', false)
        if (JSON.stringify(pkg) !== JSON.stringify(JSON.parse(original))) {
          changes.set(file, encode(original, pkg))
          bumps.set(path.relative(root, folder).split(path.sep).join('/'), pkg)
        }
      }
    }
    for (const { dir, manifest } of items) {
      if (manifest.private) continue
      const next = versions.get(manifest.name)
      const file = path.join(dir, 'package.json')
      const original = await readFile(file, 'utf8')
      const pkg = JSON.parse(original)
      if (pkg.version !== manifest.version || pkg.name !== manifest.name) throw new Error('Manifest changed')
      pkg.version = next
      updateDeps(pkg, pkg.name, true)
      changes.set(file, encode(original, pkg))
      bumps.set(path.relative(root, dir).split(path.sep).join('/'), pkg)
      const log = path.join(dir, 'CHANGELOG.md')
      const prior = await optionalText(log) ?? '# Changelog\n'
      const heading = /^# [^\n]*\n/.exec(prior)?.[0] ?? ''
      const notes = args.notes || `${manifest.name} ${manifest.version} → ${next}`
      changes.set(log, `${heading}\n## ${next} - ${new Date().toISOString().slice(0, 10)}\n\n${notes}\n\n${prior.slice(heading.length).trimStart()}`)
    }
    const locks = []
    for (const name of ['package-lock.json', 'npm-shrinkwrap.json']) {
      const file = path.join(root, name)
      const original = await optionalText(file)
      if (!original) continue
      locks.push(file)
      if (args.regenerate_lock) {
        changes.set(file, original)
        continue
      }
      const lock = JSON.parse(original)
      for (const [rel, pkg] of bumps) {
        if (!rel && pkg.version) lock.version = pkg.version
        if (lock.packages?.[rel]) {
          if (pkg.version) lock.packages[rel].version = pkg.version
          updateDeps(lock.packages[rel], name + ':' + rel, true)
        } else if (rel) throw new Error(`Missing lock entry: ${rel}`)
      }
      changes.set(file, encode(original, lock))
    }
    if (args.regenerate_lock) {
      if (locks.length > 1) problems.add('Choose package-lock.json or npm-shrinkwrap.json')
      const lock = locks[0] ?? path.join(root, 'package-lock.json')
      if (!locks.length) changes.set(lock, '')
      if (write && !problems.size) {
        const originals = new Map()
        for (const file of changes.keys()) originals.set(file, await optionalText(file))
        await resolveLock(root, all, changes, lock, args, config, signal, credentials)
        for (const [file, original] of originals) {
          if (await optionalText(file) !== original) throw new Error('Concurrent edit: ' + file)
        }
      }
    }
  }
  const label = [...versions].map(([name, v]) => name + '@' + v).join(', ')
  const files = [...changes.keys()].map(file => path.relative(root, file))
  const preview = [label, ...(resume ? ['resume ' + resume] : []), ...(push ? ['remote ' + remote] : []),
    ...(args.regenerate_lock ? ['npm install --package-lock-only --ignore-scripts'] : []), ...files, ...problems].join('\n')
  if (!write) return (problems.size ? 'dry-run · blocked · ' : 'dry-run · ') + preview
  if (problems.size) throw new Error('Review internal dependencies before release:\n' + [...problems].join('\n'))
  for (const file of changes.keys()) {
    const info = await lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (info && (!info.isFile() || info.nlink > 1)) throw new Error('Refusing linked release file')
  }
  const prepared = []
  const written = []
  try {
    for (const [file, contents] of changes) {
      const temp = file + '.' + randomUUID() + '.tmp'
      const original = await optionalText(file)
      const mode = original == null ? 0o644 : (await lstat(file)).mode
      prepared.push({ file, temp, original, mode })
      await writeFile(temp, contents, { signal, mode, flag: 'wx' })
    }
    for (const entry of prepared) {
      signal?.throwIfAborted()
      if (entry.original !== await optionalText(entry.file)) throw new Error('Concurrent edit: ' + entry.file)
      await rename(entry.temp, entry.file)
      written.push(entry)
    }
  } catch (error) {
    const restore = []
    for (const { file, original, mode } of written.reverse()) {
      try {
        if (await optionalText(file) !== changes.get(file)) throw new Error('Concurrent edit')
        if (original === undefined) await unlink(file)
        else await writeFile(file, original, { mode })
      } catch { restore.push(file) }
    }
    throw new Error([error.message, ...restore.map(file => 'Inspect manually: ' + file)].join('\n'))
  } finally {
    for (const entry of prepared) await unlink(entry.temp).catch(() => {})
  }
  let step = 'add'
  let releaseHead = resume
  const run = async argv => {
    step = argv[0]
    if (await git(root, argv, signal) === undefined) throw new Error('git ' + step + ' failed')
  }
  try {
    if (commit && !resume) {
      await run(['add', '--', ...files])
      await run(['commit', '-m', 'release ' + label, '--', ...files])
      releaseHead = await git(root, ['rev-parse', '--verify', 'HEAD'], signal)
      if (!releaseHead || await git(root, ['rev-parse', 'HEAD^'], signal) !== state.head) {
        throw new Error('Unexpected release commit parent')
      }
    }
    if (tag) {
      step = 'tag'
      const current = await gitState(root, version, false, signal)
      if (!current?.head || current.dirty || current.head !== releaseHead) throw new Error('Unexpected HEAD or worktree changes')
      if (!resume || !state.exists) await run(['tag', state.tag, current.head])
      if (push) {
        step = 'push'
        const verified = await gitState(root, version, true, signal, remote)
        if (!verified?.matches || verified.dirty || verified.head !== releaseHead || !['absent', 'matches'].includes(verified.remote) ||
            await git(root, ['symbolic-ref', '--quiet', 'HEAD'], signal) !== branch) {
          throw new Error('Check local and remote tag before pushing')
        }
        if (verified.remote === 'absent') {
          const ref = 'refs/tags/' + state.tag
          const oid = await git(root, ['rev-parse', '--verify', ref], signal)
          if (!oid || await git(root, ['rev-parse', oid + '^{commit}'], signal) !== releaseHead) throw new Error('Tag changed before push')
          await run(['push', '--atomic', remote, releaseHead + ':' + branch, oid + ':' + ref])
        }
        const pushed = await gitState(root, version, true, signal, remote)
        const branchRef = await git(root, ['ls-remote', '--heads', remote, branch], signal)
        if (!pushed?.matches || pushed.head !== releaseHead || pushed.remote !== 'matches' ||
            branchRef !== releaseHead + '\t' + branch) {
          throw new Error('Remote branch, tag or local HEAD unconfirmed. GitHub Release stopped.')
        }
      }
    }
    if (github) {
      step = 'github'
      const published = async () => {
        const existing = await runCommand({ command: 'gh', args: ['release', 'view', state.tag, '--repo', repo, '--json', 'tagName,isDraft'], cwd: root, signal })
        signal?.throwIfAborted()
        if (existing.exitCode !== 0) return false
        const release = JSON.parse(existing.stdout)
        if (release.tagName !== state.tag || release.isDraft !== false) throw new Error('Review the existing GitHub Release or draft')
        return true
      }
      if (resume && await published()) return label + ' · GitHub Release already exists'
      const result = await runCommand({ command: 'gh', args: ['release', 'create', state.tag, '--repo', repo, '--verify-tag',
        ...(args.notes ? ['--notes', args.notes] : ['--generate-notes'])], cwd: root, signal })
      if (!await published()) throw new Error('GitHub Release unconfirmed after push (exit ' + result.exitCode + ')')
    }
  } catch (error) {
    const current = await gitState(root, version)
    if (!resume && ['add', 'commit'].includes(step) && current?.head === state?.head && state?.head) {
      const unchanged = await Promise.all(written.map(async entry => await optionalText(entry.file) === changes.get(entry.file)))
      if (unchanged.every(Boolean) && await git(root, ['diff', '--quiet', '--', ...files]) !== undefined &&
          await git(root, ['restore', '--staged', '--', ...files]) !== undefined) {
        for (const { file, original, mode } of written.reverse()) {
          if (await optionalText(file) !== changes.get(file)) throw new Error('Concurrent edit: ' + file)
          if (original === undefined) await unlink(file)
          else await writeFile(file, original, { mode })
        }
        throw new Error(error.message + ' · release files and staging restored')
      }
    }
    const recovery = [error.message, 'Files written. Do not bump again.',
      'HEAD ' + (current?.head || '?'), 'git status --short', 'git diff --cached']
    if (tag && current?.head && current.head === releaseHead && !current.dirty) {
      recovery.push('resume_head=' + releaseHead, JSON.stringify({ action: 'release', package_dir: args.package_dir,
        workspace: args.workspace, workspaces: args.workspaces, include_workspace_root: args.include_workspace_root,
        commit: true, git_tag: true, git_remote: remote, push, github_release: github, resume_head: releaseHead, dry_run: true }))
    }
    if (tag) recovery.push(state.tag + (current?.matches ? ' → HEAD' : current?.exists ? ' → another commit' : ' absent'))
    if (step === 'tag' && !current?.exists) recovery.push('After confirming HEAD: git tag ' + state.tag)
    if (step === 'push') recovery.push('git ls-remote ' + remote + ' ' + branch + ' refs/tags/' + state.tag,
      'Check both refs before resuming. Never force-push a release tag.')
    if (step === 'github') recovery.push('gh release view ' + state.tag + ' --repo ' + repo,
      'If absent: gh release create ' + state.tag + ' --repo ' + repo + ' --verify-tag --generate-notes')
    throw new Error(recovery.join('\n'))
  }
  return label + '\n' + files.join('\n')
}
