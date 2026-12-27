# Changelog

All notable changes to this plugin are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/) and versioning follows [Semantic Versioning](https://semver.org/).

This is the English counterpart of [CHANGELOG.md](CHANGELOG.md); the Chinese file is authoritative when wording differs.

## [1.3.1] - 2026-12-27

### Fixed

- **The token test shows publishing readiness.** After whoami succeeds, **Test token** makes a best-effort read of `/-/npm/v1/tokens?perPage=100`, matches only the current token by its mask, and returns only `bypass_2fa`, package write permission, revocation/expiry, expiry time and package scopes to the page, classifying the token as `ready`, `needs-2fa`, `blocked` or `unknown`. The token list also refreshes attributes of saved entries in the background; when attributes cannot be read, the result falls back to identity-only without blocking saving. Non-interactive publishing needs a token with `bypass_2fa` enabled, and `ready` still does not guarantee that its package scopes cover the target package.
- **Automatic retry after a human 2FA challenge.** When a non-interactive publish is challenged because the token lacks `bypass_2fa`, the next publish no longer simply reuses the `needs-authorization` receipt. After replacing the active token for that registry with one that has `bypass_2fa` enabled, package write access and is neither revoked nor expired, calling `publish` again checks readiness and then automatically retries with the previous `retry_attempt`, marking the result with `recoveredFrom`. If the token is not ready, the previous receipt and guidance are returned. Automatic retry applies only to `needs-authorization`; `not-visible`, `outcome-unknown` and other states still require manual verification. Chinese and English guidance was updated.
- **Publish waiting time.** The default version-visibility wait for an ordinary publish increased from 6 to 15 minutes (`900000` ms), and the follow-up call suggested by `verify` defaults to `wait_ms=600000` (the tool maximum). `followTimeoutMs` remains 30 minutes. This avoids reporting `not-visible` too early when the registry takes several minutes to process an upload.
- **GitHub Release uses the REST API.** Added `lib/github-release.js`; it reads back the created Release to confirm it is not a draft and reuses an existing non-draft Release. The token is read from `GITHUB_TOKEN`, then `GH_TOKEN`, then `git credential fill`; draft or authentication errors are clear and never leak the token. The GitHub Release step of `release` and its recovery guidance no longer depend on the `gh` CLI.

### Tests

- Feature tests increased from 27 to 33. New cases cover token mask matching and readiness assessment, the read-only whitelist for token attributes, GitHub Release REST creation and read-back, reuse and error handling for an existing Release, GitHub token sources, and `authorizationRecovery` automatic-retry boundaries. The whoami test now covers fallback when token attributes cannot be read.
- Local Windows / Node.js 26: `npm test` passes, including unit assertions, 23 loopback integration cases, 33 targeted feature cases, icon and real packaging checks.

### Verification

- Local `npm run check` passes; the `npm pack` manifest has 40 files, about 152.0 kB.
- Post-publication checks: `npm view dsh-npm-release@1.3.1` confirms the version is visible with a `dist.integrity` matching the uploaded tarball (`sha512-zvpJhJoL…vnOb+d9bS/hVw==`, shasum `4b1d9f12…`), and `latest` points to `1.3.1`; GitHub Actions CI passed on commit `6848068` (run `52104695547`), and the `v1.3.1` Release is published (non-draft).

## [1.3.0] - 2026-12-27

### Added

- **Token management in the settings page.** The settings page gains a Tokens tab that shows the bound registry and lets you add, test, enable, disable, replace and remove npm publishing tokens. One token is active per registry at a time and takes effect on the next operation; replacing keeps the active state and assigns a new ID so stale page actions for testing, switching or removing fail; removing requires a matching confirmation phrase. Tokens are stored only in a separate DSH credential record per registry; the page cannot read saved secrets, and they are never written to ordinary preferences, persistent browser storage or the original npmrc.
- **Read-only identity test.** Testing a token queries `/-/whoami` on the bound registry without saving the draft; saving does not contact the registry, and the registry response body is never forwarded. A verified identity does not prove write access to a package. Only HTTPS non-mirror registries with strict TLS verification are accepted.
- **Credential resolution order.** An active DSH token applies only to the exact trusted HTTPS registry (including port and path) and takes priority over npmrc and environment variables; Loader `credentialRef` and OIDC still take precedence. Managed tokens require strict TLS: project npmrc cannot inject a custom CA, disable TLS or supply client certificates for them.

### Changed

- The Host adds a same-origin, owner-only `/npm-release/token` route. It rejects cross-site requests, arbitrary registries, weak TLS, mirrors, and Loader-locked credentials or OIDC. Failures never return raw registry errors or secrets.
- Settings page requests use `mode: 'same-origin'` and `redirect: 'error'`; added responsive styles for the token list and form.

### Tests

- Added 3 targeted cases (27 feature tests total) covering credential record save, switch, disable, replace, remove and resolution order; rejection of unauthorized, cross-site, arbitrary-registry, weak-TLS, mirror and Loader overrides; and read-only whoami tests that neither save drafts nor leak response bodies.
- Local Windows / Node.js 26: `npm test` passes (unit assertions, 23 loopback integration cases, 27 targeted feature cases, icon and real packaging checks).

### Verification

- Local Windows / Node.js 26: `npm test` and `npm run check` pass; the `npm pack` manifest has 39 files, about 142.3 kB.
- Post-publication checks: `npm view dsh-npm-release@1.3.0` confirms the version is visible with an integrity matching the uploaded tarball (`sha512-dD9t8aku…`, shasum `11d2036c…`) and `latest` points to `1.3.0`; GitHub Actions CI passed on commit `dc84867` and the `v1.3.0` Release is published (non-draft).

## [1.2.1] - 2026-12-27

### Fixed

- Interactive background jobs on Linux now carry local control messages over an abstract-namespace socket instead of placing the socket file inside the state directory. Long custom state directories previously made the path exceed the system limit and caused `EINVAL` at startup. State, logs, and receipts still live in the original directory; task authorization and stale-socket cleanup rules are unchanged. Windows named pipes and other platforms are unchanged.
- Strengthened ordering assertions in the publish-task regression test so tasks created within the same millisecond cannot fail sporadically. The 24 new-path cases cover real pseudo-terminal authorization, reconnects, and cancellation. [Full details](CHANGELOG.md)

### Verification

- Local Windows / Node.js 26: `npm test` and `npm run check` pass, including isolated integration, feature tests, and packed-install checks.
- GitHub Actions: Ubuntu and Windows, each on Node.js 20, 22, 24, and 26, including the real interactive path when `node-pty` is available.

## [1.2.0] - 2026-12-27

### Added

- **Real provenance and signature checks.** Added optional `sigstore ^4.1.1`. `verify_provenance` uses `sigstore.createVerifier({ tlogThreshold: 1, retry: 0, timeout: 10000, tufForceCache })` to verify transparency logs, certificate chains and the SLSA predicate, PURL and digest; `verify_signatures` keeps using Node crypto for the registry ECDSA P-256 signature. Evidence now reports `verified`, `unavailable` or `invalid`. Both failure kinds make `verify.ok=false`, block smoke/load and receipt confirmation, and are no longer reported as download failures or success. Added pinned `registryKeys` and `sigstoreOffline` for a warmed TUF cache.
- **Accurate visibility and active reconciliation.** Registry HTTP 202 is treated as processing (`not-visible`); a same-origin version endpoint fills in metadata for a newly visible version, and receipt confirmation waits until the target tag propagates. `reconcileAttempt` lets status and the settings page reconcile pending receipts only for the matching registry, with a valid full SHA-512 and tag. Set `autoReconcile: false` to disable it. Receipt states now include staged, awaiting human authorization, authorization timeout and rejected.
- **Authorization that can be followed or cancelled.** Ordinary tool calls encountering npm web 2FA return a local temporary entry and `task_id`; raw npm authorization URLs are excluded from tool history, receipts and model output while the PTY task keeps its lock and waits. status/cancel follow background publish and stage tasks and include surviving detached workers. Old entries stop working when the browser session ends. Added recoverable `authorization-timeout` rendering.
- **Safer publishing and recovery.** A missing or mismatched registry digest no longer reports success; the receipt stays unconfirmed. release adds `resume_head`, atomic non-force push of the explicit commit SHA and tag, post-push verification of the remote branch, tag and a non-draft GitHub Release, and rejection of a wrong parent or changed tag.
- **Staged decisions in settings.** An operator can approve or reject only with explicit `permissions.stageManage: true`, publishing not disabled, strict HTTPS to a non-mirror, the matching confirmation phrase and verified read-back of name, version, tag and digest. Decisions update receipts; model tools still never delete staged releases.
- **Actionable settings and background authorization tasks.** The settings page has Settings, Staging and Receipts tabs. Status can be refreshed manually and polls automatically while visible; active tasks show their phase and progress and can be cancelled; receipts can be searched by package, version or tag and filtered by status. Once a background interactive task started by an ordinary tool call is ready, the call waits only briefly for a live callback (about 8 seconds with a callback, 2 seconds without one), then returns `task_id` and a local entry. That page first waits on a loopback address for npm's authorization request, then shows an external link that a human must click and approve; it never opens or follows the link automatically. Entering verification or exiting invalidates the entry, and completed tasks remain queryable for 15 minutes. The page may change only preferences that are not locked by Loader configuration.

### Changed

- Unconfirmed verify now waits **360000 ms** by default (about every 5 seconds) instead of 3 rounds / 180000 ms. `follow: true` follows up to `followTimeoutMs`, default **1800000 ms (30 minutes)**, polling every 10 seconds by default with a 2-second floor. Confirmed receipts and local-only comparisons against a different package name use a zero wait; `wait_ms: 0` requests one lookup. Pending results include a follow-up call and do not mean failure or publication.
- Loader values are locked over saved page preferences; only `locale`, `interactive`, `tag` and `access` can be persisted from the page. Chinese and English READMEs document `followTimeoutMs`, `verifyRetryMs`, `autoReconcile`, `sigstoreOffline`, `registryKeys`, the new states and the 1.2.0 publish, stage and recovery behavior.
- **Compatible with current DSH application authentication.** The Host API now accepts only the live peer identity that DSH supplies for the current request instead of misreading an older request object, fixing the real settings page error “Cannot read release status (HTTP 403)”. DSH still rejects unauthenticated or unauthorized requests. The page distinguishes access denial, a missing API, timeouts and unreachable DSH, and remains limited to the local settings surface available to the signed-in user.

### Fixed

- **PTY authorization-link detection across chunks and terminal control sequences.** Real npm output may pass through ConPTY cursor positioning, carriage returns or chunk boundaries. Detection accepts only npmjs `/auth/cli/<token>`, `/login?next=…` and same-origin registry `/auth/cli/<token>` links, rejecting masked, partial or unrelated URLs. Raw URLs still never enter tool history, receipts or model output; after returning `task_id` promptly, the background task keeps its PTY and task lock.
- The version row emitted by `status` now contains only the version, without leftover internal debug markers.

### Tests

- Added and expanded to 24 targeted cases in `test/features.test.mjs`, wired into `npm test`: 202 pending and tag propagation, same-origin endpoint completion and conflict fast-fail, verification budgets, receipt confirmation/reconciliation, staged decisions, real ECDSA signatures and the three evidence states, pending/failure rendering, interactive status/cancel, real node-pty authorization-link detection and redaction, current DSH Host peer authentication, preference allow-list, task lifecycle and the status version row.
- Added optional networked `npm run test:live` (`test/live-evidence.mjs`) for a pinned real npmjs archive covering download, registry signature and Sigstore/SLSA provenance. The default offline suite needs no external network, and acceptance scripts are excluded from the published npm package.

### Verification status

- Local pre-release rerun on 2026-12-27 with Node 26.13.0 / npm 11.20.0: 231 unit assertions passed, 23 loopback integration cases passed, 24 targeted feature cases passed, and icon and real packaging self-checks passed. The `npm pack` manifest contains 38 files and about 132.0 kB. The default suite uses loopback registries and local fixtures; it does not substitute for a real release.
- A real release requires the account holder to approve npm web 2FA; neither the model nor the plugin fills in OTPs or clicks authorization for them. An earlier real interactive attempt timed out after about four minutes with `outcome-unknown`; at that time the registry had no `1.2.0` and `latest` was `1.1.2`. That history is not the result of this release. Whether `1.2.0` is available, the final dist-tags, tarball integrity and GitHub Release status are determined by the npm registry, GitHub repository and release receipts. A green local suite is not proof of publication.

## [1.1.2] - 2026-12-27

### Fixed

- **Real npm exited early under CI environments, so interactive authorization could not finish.** After 1.1.1 restored URL extraction, GitHub Actions on Node 20 still failed: `npm-run` forced `npm_config_browser=false`, while npm-profile waits for browser confirmation using an unref'd retry timer. With no readline prompt keeping the event loop alive, npm printed `Exit handler never called!` and exited 0 before authorization completed. `npm_config_browser` is no longer overridden; the PTY prompt keeps the loop alive. The plugin never sends Enter, so it does not open a browser itself, and the AbortSignal closes the prompt after confirmation. Reproduced and fixed on Node 20.20.2 with npm 10.8.2 under `CI=true` / `GITHUB_ACTIONS=true`.
- This affected the published 1.1.0 and 1.1.1 tarballs on Windows/Linux Node 20 CI; those versions are immutable. Use 1.1.2 or newer.

## [1.1.1] - 2026-12-27

### Fixed

- **Live authorization links were lost on Windows with Node 20/22.** ConPTY inserts an OSC window-title sequence (`ESC ] 0 ; <executable path> BEL`) immediately after the URL. `stripVTControlCharacters` on Node 20/22 does not remove OSC, so the title was glued to the link, `onAuthRequired` never fired, and the local executable path could reach unredacted text. `publish-runner` now strips OSC (BEL/ST and C1 forms) before VT cleanup, URL extraction and redaction. This was exposed by the post-release CI for 1.1.0 on Windows Node 20/22/24.

### Tests

- Added unit coverage for BEL/ST-terminated OSC and plain text. Widened only the registry confirmation window of the timeout test from 140ms to 3000ms (the command timeout remains 450ms) so CI scheduling cannot turn the first poll into a false failure.

## [1.1.0] - 2026-12-27

- Added workspaces, release previews, interactive authorization, OIDC, provenance flags and staging helpers.
- Pack outside the project and publish the scanned archive. Check entry points, sizes and sensitive content.
- Added locks, receipts, cancellation, two-endpoint verification, external reconciliation and offline smoke results.
- Settings display recent receipts and Loader overrides. Interactive mode requires optional node-pty.

## [1.0.2] - 2026-11-19

This release fixes problems introduced by the fixes in v1.0.1 itself, and adds tests that actually catch regressions.

### Fixed

- **An invalid token was reported as "does not affect publishing".** After a package was deleted, the token was revoked too; `npm token list` returned `E401`, but the old code filed it as "no permission to read the token list, publishing still works". Result: `check` was green and `publish` got 401. A 401 with credentials attached is now a blocking finding that asks you to log in again.
- **Redacted authorization links were not fully recognized.** v1.0.1 handled `/auth/cli/***` but missed `login?next=/login/cli/***`: that URL was handed to the user as if real. The rule is now "a URL containing `***` is redacted", regardless of wording, so redacted links are never handed out.
- **The leak report could leak itself.** AWS keys (`AKIA…`) were not covered by the redaction prefixes and were written verbatim into reports; loopback ports were also printed as-is. Both are now redacted.
- **POSIX home paths were widely missed.** The regex required `/` or end-of-line after the username, so `/home/<name>` followed by a space, comma, `&&` or a subpath produced no hit (an error-level rule). It now allows those forms while still letting documented placeholders pass.
- **The `unpublish` state had no real test coverage.** Deleting the whole decision left every test passing. The decision is now a pure function with direct assertions; the same mutation makes three tests fail.
- **The 24-hour cooldown was treated as a permission error.** Republishing an unpublished package returns 403; the old code sent users to inspect token scopes. It is now recognized as a cooldown: "not a credential problem, wait 24 hours".
- **The leak check no longer blocks its own rule text.** Example paths in the checker's comments produced a steady `error`, blocking the plugin from publishing itself. Rule files are now excluded, with a test that a same-named file elsewhere is not excluded.
- **Tests are cross-platform.** The `describeSpawnError` assertion now injects the platform explicitly, and two powerless real-network calls were removed. CI passes on Node 20, 22 and 24.

### Tests

227 unit tests pass. Mutation tests: removing the `unpublish` decision fails 3 tests; removing the `AKIA` redaction fails 1 test.

## [1.0.1] - 2026-11-19

All of this release came from the first real publish of v1.0.0 — the plugin publishing itself. Six defects surfaced: one made `check` crash before npm was even called, one blocked publishing with the wrong reason, and one **put local machine information on a public registry**.

### Added: the tenth check — content leak scanning

Added after the fact at a real cost: versions `1.0.0` and `1.0.1` shipped with a README example containing a home directory, absolute project path, proxy port, account name and email domain. None of the first nine checks covered it, and npm does not allow overwriting published versions — all three had to be unpublished.

`lib/leak-check.js` uses the **real pack list** rather than a recursive scan, so it neither misses README/package.json (included by npm by default) nor drowns in `.env` and test data that will not ship. Two levels:

- `error`: Windows/POSIX home paths, emails, npm credentials, GitHub/OpenAI/AWS tokens.
- `warn`: loopback addresses and ports, private IPs, absolute paths.

Every hit is **redacted** in the report (`C:\Users\<user>`, `s******@sample-mail.net`, `npm_********`) so the output does not become another leak list. Documented placeholders are allowed through.

Its own failure path was fixed too: `publish` used `skip: ['pack']`, and the leak scan depends on the pack list — so it was silently skipped on the very path that publishes. `publish` no longer skips pack.

### Fixed

- **`spawn EINVAL` crashed `check`.** The DSH host process uses its own runtime without npm and is not started by npm, so all four inference paths failed and the old fallback spawned `npm.cmd`; Node 18.20 / 20.12 (CVE-2024-27980) rejects `.cmd` under `shell: false` synchronously. A `PATH` scan for a real `npm-cli.js` was added, falling back to `cmd /d /c npm`.
- **spawn failures no longer bubble up.** Synchronous `EINVAL` and asynchronous `ENOENT` both become an explained `spawnError` result.
- **Token scope false positive blocked publishing.** An arbitrary writable token that did not cover the target was treated as an error. Since the list redacts values, the machine's actual token cannot be inferred; only "no writable token covers the package" blocks now.
- **Redacted authorization links gave the wrong next step.** Outside a TTY npm renders `auth/cli/***`; the old code returned `undefined`, said "no link captured" and implied retrying would help — retrying never did.
- **`0.0.0-stage` looked like name hijacking.** Six seconds after `PUT 202`, the registry showed only `0.0.0-stage` with `latest` pointing at it. It is a stub npm pre-creates for an in-flight publish. `isPlaceholderVersion` / `realVersions` now explain "your publish is on its way, do not retry".
- **`unpublish` state was misread.** After unpublishing, `GET /<name>` still returns 200 with `versions` and `dist-tags` emptied. `STATE_UNPUBLISHED` now reports: content removed, name still occupied, no rename needed.

### Added

- `realVersions` / `placeholderOnly`: drop placeholders before deciding "published or not".
- New unit tests for the above defects, including a real `npm --version` call, mixed token sets, redacted log samples and placeholder registry documents.

### Confirmed facts

- Real publish chain: `PUT 202` → "being processed" → `+ dsh-npm-release@1.0.0`, while `verify` still reported `not-visible`; about two minutes later the version appeared. This is exactly why success is judged from the registry, not the command exit code.
- After publishing, `verify` compared integrity with the registry and matched; after a local edit it honestly reported a mismatch.

## [1.0.0] - 2026-11-18

### Added

- The `npm_release` tool with five actions: `check` / `pack` / `publish` / `verify` / `status`.
- Nine pre-publish checks: version and metadata, credential shape, token package scope, registry, proxy, cache writability, pack contents (both directions), registry occupancy, account 2FA mode.
- Publish output classified into ten shapes, distinguishing five "not a failure" cases: web-auth 401, `/-/v1/done` polling, PUT 202, `+ pkg@ver`, ETARGET not propagated.
- Success judged from the registry's `versions`; timeout returns `not-visible` rather than `failed`.
- Authorization link recognition covers three generations of wording.
- Proxy probing uses a real HTTPS request with retry rather than a port check (which gives false positives).
- Publishing uses an isolated temporary userconfig and never rewrites your `~/.npmrc`.
- npm cache defaults inside the workspace to avoid `EPERM / _cacache` under a sandbox.
- `verify` compares locally packed integrity (sha512) with the registry instead of comparing SHA1 with SHA256.

### Fixed

- **Credential inheritance.** Isolating the userconfig also isolated `_authToken`; requests went out unauthenticated and 401s were misread as "token lacks permission to read profile", leading to the wrong "2FA cannot be queried" conclusion. The target registry's token is now inherited explicitly.
- **2FA is queryable.** With credentials, `/-/npm/v1/user` returns 200 with `tfa.mode`.
- **Proxy fallback.** The port can succeed, fail and succeed within a minute; query requests fall back to direct and report the path that worked.

> Defects such as `spawn EINVAL`, the token-scope false positive and redacted-link handling were discovered at the first real publish of v1.0.0 and are detailed in 1.0.1 and 1.0.2.

### Notes

- The plugin never completes 2FA for you and never stores a long-lived token.
- HTTP proxies only; SOCKS fails explicitly rather than silently going direct.
