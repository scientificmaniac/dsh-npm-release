# dsh-npm-release

**Turns common npm packaging and publishing mistakes into defaults.**

A DSH plugin that exposes the `npm_release` tool. A single `action` parameter covers checks, packing, publishing, verification and environment reporting.
It does not replace npm; it covers the *publishing* part — version consistency, credential shape and permission boundaries, proxies, cache writability, the human 2FA step, and judging the result from the registry.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-2EA44F)](package.json)
![DSH Plugin](https://img.shields.io/badge/DSH-Plugin-3B82F6)

[Changelog](CHANGELOG.en.md) · [Security](SECURITY.en.md) · [中文](README.md) · [Contributing](CONTRIBUTING.md)

---

## Install

```powershell
npm ci
dsh plugin --profile desktop install .
```

Or pick this directory under **Settings → Plugins → Add plugin**. Then **restart DSH Desktop completely** (closing the window is not enough) — host-side tools load at startup.

---

## Current source

Use a recent Node 20+ release. Run `npm ci` before local installation and `npm test` for unit, loopback integration, icon and packaging checks. In DSH, open npm release settings to change language, tag, access or interactive mode and monitor or cancel tasks. Use `/npm-release status` for the most recent attempt for this package and version.

The npm_release actions are status, check, pack, publish, stage, verify and release. Paths resolve against the session cwd. Build first. Packaging and publishing disable lifecycle scripts. An optional trusted beforePack argument array runs before a real upload. The exact scanned archive is submitted. Use dry_run for previews. Set permissions.publish to false to disable uploads.

- Registry order is explicit argument, publishConfig, scope, plugin registry, npm configuration and official fallback. Known global installation mirrors are skipped. Project, user and global npmrc, environment expansion, Basic, client certificates and DSH credentialRef are supported. Bare environment tokens and credentialRef are bound to the configured registry.
- Use interactive with optional node-pty for browser authorization. For CI use [trusted publishing](https://docs.npmjs.com/trusted-publishers/) with auth_mode set to oidc, Node ≥ 22.14 and npm ≥ 11.5.1. Choose provenance or provenance_file. Approve staged packages manually with npm stage approve.
- The versions map or a matching version endpoint with integrity confirms visibility. For outcome-unknown or not-visible run verify before considering another upload. Receipts live under ~/.dsh/npm-release. Use retry_attempt only after confirming no upload occurred.
- Select workspaces or a workspace array and optionally include_workspace_root. Resume skips visible versions. versionStrategy supports independent and shared versions.
- Verify accepts tag, expected_integrity, download for SHA-512 and file diffs, smoke for offline installation without scripts, and load for trusted code with permissions.load and an expected digest. Plain verify reports signature and provenance metadata; set verify_signatures to verify registry signatures independently or verify_provenance to verify Sigstore/SLSA provenance.
- Release previews bump and changelog updates. Writes require dry_run false and permissions.release. Enable commit, git_tag, push and github_release explicitly in order. The last two require permissions.push and permissions.githubRelease. The push remote defaults to origin and can be changed with git_remote or config.gitRemote; GitHub Release uses gh.
- Loader options include cacheDir outside the package, stateDir, proxy, allowDirectFallback, tls, budgets, timeoutMs, verifyTimeoutMs and verifyIntervalMs.

### Authorization and reconciliation (1.1.0, 2026-12-27)

- Interactive publish returns a temporary loopback page and task_id during a challenge. Open it on the DSH host or use settings. Never share the link. Use status or cancel with task_id. Results expire after 15 minutes. Hosts providing a live authorization callback continue waiting synchronously.
- Verify checks up to three times by default. Set wait_ms to 180000 for a longer window or 0 for one round. Tag propagation is independent. Matching pending receipts update automatically. To adopt a CLI release, set adopt_external and provide expected_integrity or a matching local package.
- Use stage_list, or stage_view and stage_download with stage_id. Downloads go to stateDir/downloads. stage_reject only displays instructions for permanent deletion. Approval remains manual.
- Loader values override UI preferences. Configure networkTimeoutMs, authTimeoutMs, verifyRetryMs or a populated external smokeCacheDir as needed. Direct proxy fallback defaults to off. Only the documented npmrc subset is supported.
- Release blocks unsupported internal ranges and stale unselected dependents. It updates matching lockfile entries without installing. File write failures trigger best-effort recovery. Follow the recovery instructions after Git errors before attempting another release.
