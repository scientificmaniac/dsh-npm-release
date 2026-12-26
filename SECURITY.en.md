# Security

The plugin runs with the host user's privileges. Use trusted projects only. Inspect the registry, scope, version and files first. Project configuration may reference environment variables. Only selected npmrc authentication and TLS options are supported. Bare tokens and DSH credentialRef are bound to the configured registry. Never pass tokens or OTPs to the tool.

- Temporary npmrc, cache and archives live outside the package. They are removed on normal exit but may survive crashes. Original npmrc files are unchanged. Preferences and the latest receipt per registry, package and version default to ~/.dsh/npm-release. Explicit stage downloads persist.
- An interactive challenge may expose a random local loopback address. Anyone with local access and this link can see the current authorization prompt. Do not share it. Receipts exclude npm authorization URLs. Only a human may approve. Verify uncertain outcomes before another upload.
- Publishing disables lifecycle scripts. Configured beforePack and explicit load execute code without sandboxing. Offline installs disable scripts. Scanning cannot establish trust.
- Network requests may involve the registry, proxies, CI identity or provenance services, and explicitly enabled Git remotes. Keep TLS validation enabled. Remote operations cannot be rolled back automatically.
- Remove credentials, authorization links and personal data from bug reports.
