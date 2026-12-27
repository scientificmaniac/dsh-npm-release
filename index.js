/** DSH 工具、设置页和其他插件共用同一个发布服务。 */
import { interactiveTools } from './lib/interactive.js'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { createService } from './lib/service.js'
import { connectHost } from './lib/host.js'

export const name = 'npm-release'
export const inject = ['tools']

const text = { type: 'string', minLength: 1 }
const flag = { type: 'boolean' }
const actions = ['status', 'check', 'pack', 'publish', 'stage', 'verify', 'release', 'cancel', 'stage_list', 'stage_view', 'stage_download', 'stage_reject']
const parameters = {
  type: 'object', required: ['action'], additionalProperties: false,
  properties: {
    action: { enum: actions, type: 'string', description: 'release prepares versions and changelogs locally (preview by default). stage requests human approval. verify never uploads.' },
    task_id: text, stage_id: text,
    follow: { ...flag, description: 'Follow the exact version and tag until visible, cancelled or followTimeoutMs (default 30 minutes). Omit wait_ms.' },
    verify_signatures: { ...flag, description: 'Require registry signature verification and a matching downloaded archive.' },
    verify_provenance: { ...flag, description: 'Require Sigstore verification of SLSA provenance for the exact archive.' },
    wait_ms: { type: 'integer', minimum: 0, maximum: 600000, description: 'Retry budget, normally 360000 ms for unconfirmed versions. Set 0 for one lookup.' },
    adopt_external: { ...flag, description: 'Create a receipt for an externally published version after confirming its SHA-512.' },
    package_dir: { ...text, description: 'Defaults to the session workspace. Relative paths resolve there.' },
    registry: text, proxy: { ...text, description: 'HTTP(S) or SOCKS proxy, or off.' },
    tag: text, access: { type: 'string', enum: ['public', 'restricted'] },
    dry_run: flag, skip_check: { ...flag, description: 'Explicit publish/stage override. Prefer full checks.' },
    skip: { type: 'array', items: { enum: ['credentials', 'auth', 'proxy', 'cache', 'pack', 'registry', 'leak'] },
      description: 'For check only. Skipping pack also skips its leak scan.' },
    auth_mode: { type: 'string', enum: ['auto', 'oidc'] },
    provenance: flag, provenance_file: text,
    interactive: { ...flag, description: 'Use a PTY for human browser confirmation. Return the local link and task_id while npm is running. Follow with status, never repeat the upload.' },
    package_name: text, version: text, compare_local: flag, expected_integrity: text,
    download: flag, smoke: { ...flag, description: 'Offline installation, lifecycle scripts disabled.' },
    load: { ...flag, description: 'Execute installed package only when explicitly trusted, requires a pinned expected_integrity and host permission.' },
    workspace: { type: 'array', items: text, minItems: 1 }, workspaces: flag, include_workspace_root: flag,
    resume: { ...flag, description: 'Skip already visible versions in a batch, recheck pending receipts without re-uploading.' },
    retry_attempt: { ...text, description: 'Only after a human has confirmed that this pending attempt did not publish.' },
    check_remote: flag, bump: { ...text, description: 'patch, minor, major, prerelease, prepatch, preminor, premajor or an exact version.' },
    git_remote: { ...text, description: 'Configured Git remote name. Defaults to origin.' },
    resume_head: { ...text, description: 'Resume tagging, push or GitHub Release at this full release commit SHA without bumping.' },
    sync_dependents: { ...flag, description: 'Also update incompatible internal ranges in unselected manifests without bumping them.' },
    expand_ranges: { ...flag, description: 'Translate workspace: ranges to npm ranges and extend complex semver ranges with the new version.' },
    regenerate_lock: { ...flag, description: 'Resolve the lock via npm with scripts disabled before committing.' },
    preid: text, notes: text, commit: flag, git_tag: flag, push: flag, github_release: flag,
    locale: { enum: ['zh', 'en'], type: 'string' },
  },
}

export function apply(ctx, config = {}) {
  const host = connectHost(ctx, config)
  const execute = interactiveTools(createService(ctx, config, host), config, host)
  const service = Object.fromEntries(actions.map(action => [action, (args = {}, exec) => execute({ ...args, action }, exec)]))
  const definition = {
    name: 'npm_release',
    description: 'Check, pack, publish, stage or verify npm packages. Show the user the local 2FA link immediately. Never open it yourself. Use status with task_id to follow the same publish. stage_reject only prepares manual instructions. Only registry versions confirm publication. Never repeat a pending upload. Use verify. Release writes and Git operations require explicit opt-in.',
    parameters,
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }] },
    execute,
  }
  ctx.effect(() => ctx.tools.register(definition), 'npm-release: npm_release tool')
  ctx.provide?.('npmRelease', service)
  ctx.inject?.(['commands'], sub => sub.effect(() => sub.commands.register({
    name: 'npm-release', description: 'npm · status / check / pack / verify',
    input: { hint: 'status | check | pack | verify | stage_list' },
    async handler(invocation) {
      const action = invocation.rawInput?.trim() || 'status'
      if (!['status', 'check', 'pack', 'verify', 'stage_list'].includes(action)) return { kind: 'error', text: 'status | check | pack | verify | stage_list' }
      return { kind: 'success', text: await execute({ action }, invocation) }
    },
  })))
}

export async function isPackageDir(dir) {
  try { await readFile(path.join(dir, 'package.json')); return true } catch { return false }
}
