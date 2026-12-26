import { stripTerminalControls } from './publish-runner.js'
import { classifyPublishOutput } from './registry.js'
import { copyFile, constants, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { createRunEnv, locateNpm, runCommand, inside } from './npm-run.js'
import { defaultStateDir } from './attempts.js'
import { inspectArchive } from './archive.js'
import { redact } from './config.js'

export async function stagedAction({ settings, dir, args, name, config, signal, locale, registry, timeoutMs, review }) {
  const action = args.action.slice(6)
  const id = args.stage_id
  if (action !== 'list' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid stage_id (UUID)')
  if (!review && action === 'reject') {
    // 拒绝永久删除暂存版本，工具只给人工核对步骤。
    return [locale === 'en' ? 'Permanent deletion. Nothing deleted. Review before running in a terminal.' : '拒绝会永久删除暂存版本。尚未执行，请本人核对后在终端确认。',
      ...['view', 'reject'].map(cmd => `npm stage ${cmd} ${id} --registry ${registry}/`)].join('\n')
  }
  const decision = review && ['approve', 'reject'].includes(action)
  if (!decision && !['view', 'list', 'download'].includes(action)) throw new Error('Invalid stage operation')
  const npm = await locateNpm()
  if (npm.viaShell) throw new Error('Set DSH_NPM_RELEASE_NPM_CLI')
  const env = await createRunEnv({ cwd: dir, settings })
  try {
    const target = action === 'list' ? name : id
    if (target?.startsWith('-')) throw new Error('Invalid package name')
    let buffer = ''
    const pty = decision && await import('node-pty')
    const result = await runCommand({ command: npm.command, cwd: env.root, env: env.env, signal, timeoutMs, pty,
      onData(chunk) {
        if (!decision) return
        buffer = (buffer + chunk).slice(-8192)
        const text = stripTerminalControls(buffer)
        const url = classifyPublishOutput(text, 1).webAuth?.url
        if (!url || !URL.canParse(url) || !/\s/.test(text[text.indexOf(url) + url.length] || '')) return
        const target = new URL(url)
        if (!target.username && !target.password && ['https://www.npmjs.com', new URL(registry).origin].includes(target.origin)) {
          review.url = target.href
          review.phase = 'authorization'
        }
      },
      args: [...npm.prefixArgs, 'stage', action, ...(target ? [target] : []), ...(decision ? [] : ['--json']), '--registry', registry + '/'] })
    if (decision) {
      const expected = action === 'approve' ? 'approved and published successfully' : 'has been rejected'
      const output = stripTerminalControls(result.combined).replace(/\s+/g, ' ')
      if (result.exitCode !== 0 || result.aborted || result.timedOut || !output.includes('Staged package ' + id + ' ' + expected)) {
        throw new Error('Decision unconfirmed. Refresh staging and verify before retrying.')
      }
      return action
    }
    if (result.exitCode !== 0) throw new Error(redact(result.spawnError || result.combined.slice(-700) || 'npm stage failed', settings))
    if (review && action !== 'download') return JSON.parse(redact(result.stdout, settings))
    if (action !== 'download') return redact(result.stdout.slice(0, 24000), settings)
    const files = (await readdir(env.root)).filter(file => file.endsWith('.tgz'))
    if (files.length !== 1) throw new Error('Expected one staged archive')
    const source = path.join(env.root, files[0])
    const { manifest } = await inspectArchive(source, { signal })
    const output = path.resolve(config.stateDir ?? defaultStateDir, 'downloads')
    if (inside(dir, output)) throw new Error('Choose a stateDir outside the package')
    await mkdir(output, { recursive: true, mode: 0o700 })
    const dest = path.join(output, id + '.tgz')
    await copyFile(source, dest, constants.COPYFILE_EXCL)
    return `${manifest.name}@${manifest.version} · ${dest}`
  } finally { await env.cleanup() }
}
