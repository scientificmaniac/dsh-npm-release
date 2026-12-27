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

Use Node 20.17 or newer. Run `npm ci --include=optional` before local installation. Optional `node-pty` enables interactive PTY publishing and optional `sigstore` enables provenance verification. Ordinary publishing and registry-signature-only checks do not need sigstore. Run `npm test` for unit, loopback integration, feature tests, icon and packaging checks, and `npm run test:live` for an explicit networked check of real registry and Sigstore evidence for a pinned public release.

DSH **npm release** has four tabs for Settings, Tokens, Staging and Receipts. Change language, tag, access or interactive mode, refresh status manually while the visible page polls automatically, monitor or cancel tasks, search receipts by package, version or tag and filter them by status. When the permissions below are granted and the security conditions hold, review and approve staged releases there. Use `/npm-release status` for the most recent attempt for this package and version.

### Manage publishing tokens

1. Open **Tokens**, check the bound registry and enter a short name. Paste the secret only into the password field. The default registry is `https://registry.npmjs.org`. Set a private registry through Loader.
2. **Test token** checks the account with [npm whoami](https://docs.npmjs.com/cli/v11/commands/npm-whoami/) without saving the draft or uploading a package. Check [token permissions](https://docs.npmjs.com/about-access-tokens/) separately for package write access.
3. **Save and enable** selects a token for the next operation. Additional tokens stay inactive while one is enabled. You can test, enable, disable, replace or remove individual entries. Replacement preserves active status. Disabling or removing the active entry restores normal credential lookup. Removing a local record does not revoke the remote token.

This requires DSH credential records. Loader `credentialRef` and OIDC take precedence. The active token takes priority over npmrc and environment variables only for the exact configured HTTPS registry, including port and path. Keep strict TLS enabled and provide custom CAs as absolute paths in Loader `tls.cafile`.

### Configuration and behavior

The npm_release actions are status, check, pack, publish, stage, verify and release. Paths resolve against the session cwd. Build first. Packaging and publishing disable lifecycle scripts. An optional trusted beforePack argument array runs before a real upload. The exact scanned archive is submitted. Use dry_run for previews. Set permissions.publish to false to disable uploads.

- Registry order is explicit argument, publishConfig, scope, plugin registry, npm configuration and official fallback. Known global installation mirrors are skipped. Project, user and global npmrc, environment expansion, Basic, client certificates and DSH credentialRef are supported. Bare environment tokens and credentialRef are bound to the configured registry.
- Use interactive with optional node-pty for browser authorization. For CI use [trusted publishing](https://docs.npmjs.com/trusted-publishers/) with auth_mode set to oidc, Node ≥ 22.14 and npm ≥ 11.5.1. Choose provenance or provenance_file. For verify_provenance, install optional sigstore 4.x. verify_signatures uses Node crypto for the registry ECDSA P-256 signature and needs no sigstore.
- The versions map or a same-origin version endpoint with a matching integrity confirms visibility. A target tag may propagate separately and is required for receipt confirmation. For outcome-unknown, not-visible, needs-authorization or authorization-timeout, verify before considering another upload. Receipts live under `~/.dsh/npm-release` (override with stateDir) and contain no token or authorization URL. Use retry_attempt only after a human confirms the original attempt did not upload.
- Select workspaces or a workspace array and optionally include_workspace_root. Resume skips visible versions. versionStrategy supports independent and shared versions.
- Verify accepts tag, expected_integrity, download for SHA-512 and file diffs, smoke for offline installation without scripts, and load for trusted code with permissions.load and an expected digest. Plain verify reports signature and provenance metadata; verify_signatures and verify_provenance opt into actual verification.
- Release previews bump and changelog updates. Writes require dry_run false and permissions.release. Enable commit, git_tag, push and github_release explicitly in order. The last two require permissions.push and permissions.githubRelease. The push remote defaults to origin and can be changed with git_remote or config.gitRemote; GitHub Release uses gh.
- Loader options include cacheDir and smokeCacheDir outside the package, stateDir, proxy, allowDirectFallback, tls, budgets, timeoutMs, authTimeoutMs, verifyTimeoutMs, verifyIntervalMs, followTimeoutMs, autoReconcile, sigstoreOffline, registryKeys and permissions. Explicit Loader values override saved UI preferences. Preferences store only locale, interactive, tag and access. DSH stores plugin tokens separately.

### Authorization, reconciliation and evidence (1.2.0, 2026-12-27)

- Interactive publish and staging return a temporary loopback entry and `task_id` when npm presents a web challenge in ordinary tool calls. The npm authorization URL itself stays in the live UI and is not written to tool history, receipts or model output. Once the background task is ready, the tool waits only briefly for a live callback (about 8 seconds with a callback, 2 seconds without one); it no longer blocks the tool call for the whole authorization timeout. Host callbacks and the settings page keep receiving progress. Open the local entry on the machine running DSH and authorize there, or use the settings page to follow progress and cancel. The entry page first waits on a loopback address for npm's authorization request, refreshing only itself every 2 seconds; once the address arrives it shows a link to npm and never opens or follows it automatically. The original PTY task keeps its lock and continues waiting; follow it with status or cancel and a task_id. Completed task output is retained for 15 minutes. Entering verification or exiting invalidates the entry and old task. An authorization timeout is reported as `authorization-timeout`; when the outcome is uncertain, verify first and do not publish or authorize again.
- An unconfirmed verify waits up to **360000 ms by default**, polling about every 5 seconds. Override with wait_ms (tool maximum 600000 ms) or verifyRetryMs; 0 performs one lookup. follow:true requires an exact version, cannot be combined with wait_ms, and uses followTimeoutMs (default 1800000 ms, 30 minutes), with a default interval of 10 seconds and a floor of 2 seconds. A confirmed published receipt, or a local-only comparison whose manifest names another package, uses a zero wait. When not yet confirmed, `pending: true` is not a failure or proof of publication; the rendered result includes a follow-up verify call. Version visibility and target tag propagation are reported independently.
- HTTP 202 from the registry means processing (not-visible/processing), not unknown. The versions map and a same-origin version endpoint are cross-checked by name, version and SHA-512; conflicting digests are treated as unknown. Authentication rejection, conflicts and repeated unknown responses stop polling early. status and settings polling actively reconcile pending receipts, confirming published only when the version is visible, the receipt tag matches and the digest is exact. Set autoReconcile:false to disable automatic reconciliation. To adopt an external CLI release without a receipt, use adopt_external:true with a trusted expected_integrity or a matching local build.
- Evidence has three explicit outcomes: verified, unavailable and invalid. unavailable covers a missing optional dependency or evidence, TUF/network failures and unusable responses; invalid means evidence was present but signature, certificate or subject/predicate binding failed. Both failures set verify ok:false, block smoke/load and prevent receipt confirmation. sigstoreOffline:true forces the existing TUF cache and is intended for warmed caches. The live acceptance script checks both registry signatures and Sigstore provenance against real npmjs data.
- Use stage_list, or stage_view and stage_download with stage_id. Downloads go to stateDir/downloads without overwriting existing files. stage_reject prepares manual instructions for permanent deletion; it does not delete automatically. The settings page can approve or reject only when permissions.stageManage is explicitly true and publishing is not disabled, over strict HTTPS to a non-mirror registry, with the registry and confirmation phrase matching and a verified read-back of name, version, tag and digest. A successful decision records not-visible or rejected on the matching staged receipt.
- Direct proxy fallback defaults to off. Only the documented npmrc subset is supported. Offline smoke failures caused by missing dependencies count as failures. Receipts and status responses omit tokens and raw authorization links.
- After upload, a missing or mismatched registry digest keeps the receipt unconfirmed rather than reporting success. release can resume from an already created commit with resume_head for tagging, push or GitHub Release without bumping again. Push is atomic with the explicit commit SHA and tag and verifies the remote branch, tag and a non-draft GitHub Release; it does not blindly re-push. Unsupported internal ranges and stale unselected dependents block release. Lockfile entries are updated without reinstalling. File-write failures trigger best-effort recovery; after Git failures check local and remote state before attempting another release.
