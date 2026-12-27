# dsh-npm-release

**把 npm 打包与发布里的常见失误，做成默认行为。**

一个 DSH 插件：暴露 `npm_release` 工具，用一个 `action` 参数覆盖检查、打包、发布、校验与环境报告。
它不替代 npm，补的是**发布这一段**——版本一致性、凭据形态与权限边界、代理、缓存、2FA 人工环节，以及发布后的判定。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-2EA44F)](package.json)
![DSH Plugin](https://img.shields.io/badge/DSH-Plugin-3B82F6)

[更新日志](CHANGELOG.md) · [安全说明](SECURITY.md) · [English](README.en.md) · [贡献指南](CONTRIBUTING.md)

---

## 安装

```powershell
npm ci
dsh plugin --profile desktop install .
```

或在 **设置 → 插件 → 添加插件** 里选这个目录。装完**重启 DSH Desktop**（要完全退出进程，关窗口不够），Host 侧工具在启动时加载。

---

## 当前源码的用法

Node 建议使用 20.17 或更高版本。源码安装先运行 `npm ci --include=optional`。可选的 `node-pty` 用于交互式 PTY 发布，`sigstore` 用于来源证明校验。普通发布与仅校验 registry 签名不需要它们。

在 DSH 的 **设置 → npm 发布** 中可切换发布设置、Token 管理、暂存管理和发布回执。可配置语言、默认 tag、访问级别及交互模式，查看任务、授权或取消，按包名、版本、标签和状态查找回执。页面可见时自动轮询任务，暂存列表由用户手动查询。快捷命令为 `/npm-release status`。

| npm_release 动作 | 行为 |
|---|---|
| status | 显示源、代理探测、凭据来源、2FA 与当前包版本的上次尝试 |
| check | 检查元数据、入口、体积、泄露、Git、凭据、目标源连通性和版本。可选 `check_remote` |
| pack | 在包外预览 npm 清单，不执行生命周期脚本 |
| publish | 打包、扫描并提交同一份 tgz，随后查 registry。先试 `dry_run: true` |
| stage | 调用 npm stage publish。人工核对后按结果运行 npm stage approve，再 verify |
| verify | 核对版本、tag、回执和本地包。可指定 `expected_integrity`、`download` 比较 SHA-512 和逐文件哈希；可用 `verify_signatures`、`verify_provenance` 分别验收真实签名和来源证明 |
| release | 默认预览版本提升和 CHANGELOG。实际写入需 `dry_run: false` 和 `permissions.release` |

```json
{"action":"publish","workspaces":true,"tag":"next","dry_run":true}
{"action":"verify","tag":"next","download":true,"smoke":true}
{"action":"release","bump":"prerelease","preid":"rc"}
```

包目录默认取会话 cwd。批量可用 `workspace` 名称或路径数组及 `include_workspace_root`，按依赖排序。失败后用 `resume: true` 跳过已可见版本。以 registry 版本清单或身份与摘要可核对的单版本接口为准。遇到 `outcome-unknown`、`not-visible`、`needs-authorization` 或 `authorization-timeout` 先核验，不要重发。只有在人工确认原尝试确实没有上传后，才可指定原 `retry_attempt`。唯一例外是发布因缺少 `bypass_2fa` 被 npm 挑战而结束的 `needs-authorization`：先把当前发布源启用的 Token 换成已开启 `bypass_2fa` 且具备包写入权限的 Token，再次调用 `publish` 时，插件会先核对 Token 就绪（`ready`），确认后自动以上一次 `retry_attempt` 重试并在结果中标记 `recoveredFrom`；若 Token 仍未就绪则返回原回执并提示，不重复上传。回执按源、包名和版本保存在 `~/.dsh/npm-release`（可用 `stateDir` 覆盖），不含 token 和授权 URL。进程退出后可复查结果，不能恢复已经结束的终端。

### 管理 npm 发布 Token

1. 打开 **Token 管理**，确认绑定的发布源。默认使用 `https://registry.npmjs.org`，私有源由 Loader 的 `registry` 指定。输入便于识别的名称，密钥只填入密码框。
2. 点击 **测试连接**，通过 [npm whoami](https://docs.npmjs.com/cli/v11/commands/npm-whoami/) 查询账号，并尽力读取该 Token 的发布属性：仅按掩码匹配当前 Token，只读返回 `bypass_2fa`、包写入权限、吊销/过期与包范围（`ready` 要求 `bypass_2fa: true`、具备写权限且未吊销/过期；`needs-2fa`、`blocked`、`unknown` 会给出原因）。属性读不到时仅显示身份通过，不阻止保存；非交互发布需要开启 `bypass_2fa` 的 Token，否则可能被 2FA 挑战拦截，可换用此类 Token 或改用交互模式。测试草稿不会保存或上传包。`ready` 也不代表包范围一定覆盖目标包，仍要确认 [Token 的包范围和写入权限](https://docs.npmjs.com/about-access-tokens/)。
3. 点击 **保存并启用**。已有启用项时，新增 Token 默认备用，可单独测试后再启用。每个源同时启用一枚，下一次操作生效。**替换**保留启用状态。**停用**或**移除**当前项后恢复原凭据查找顺序。移除只清理本地记录，远端吊销需在发布源完成。

需要支持凭据记录的 DSH 宿主。Loader 的 `credentialRef` 或 OIDC 优先。启用项只用于完全匹配的可信 HTTPS 发布源（含端口和路径），优先于 npmrc 与环境变量。请保持严格 TLS 校验，自定义 CA 请通过 Loader 的 `tls.cafile` 配置绝对路径。页面无法修改发布权限。

### 配置和边界

- 目标源依次取调用参数、publishConfig、scope、插件 registry、npm 配置、官方源。已知全局安装镜像默认跳过。tag 和 access 优先取调用参数、publishConfig，再取插件配置。支持项目、用户、全局 npmrc 及环境变量展开、Basic、客户端证书。裸 NODE_AUTH_TOKEN、NPM_TOKEN 和 DSH credentialRef 绑定插件配置的源，默认官方源。
- `interactive: true` 在 PTY 中等待本人浏览器确认。不要向模型提供 OTP。CI 可选 `auth_mode: "oidc"` 禁用静态凭据，按 [npm 文档](https://docs.npmjs.com/trusted-publishers/) 配置信任。需要 Node ≥ 22.14、npm ≥ 11.5.1。可选 `provenance` 或 `provenance_file`，两者互斥。verify 默认展示证明和签名元数据；传 `verify_signatures` 可独立验证 registry 签名，传 `verify_provenance` 需安装可选的 `sigstore`，校验真实透明日志、证书链与 SLSA 来源证明。
- Loader 支持 timeoutMs、authTimeoutMs、verifyTimeoutMs、verifyRetryMs、verifyIntervalMs、followTimeoutMs、autoReconcile、sigstoreOffline、registryKeys、cacheDir（包外）、stateDir、smokeCacheDir（包外）、proxy（HTTP、HTTPS、SOCKS 或 off）、allowDirectFallback、tls（cafile、certfile、keyfile、strictSSL）、budgets（size、unpackedSize、file、fileCount，大小单位为字节）、permissions、versionStrategy（independent 或 shared）。
- 先构建产物。插件默认禁用打包和发布脚本。仅在受信项目配置 `beforePack` 命令数组。发布默认完整检查，`skip` 仅影响 check。显式 `skip_check` 会关闭发布前检查。
- `permissions.publish: false` 关闭发布与暂存。release 的 commit、git_tag、push、github_release 需逐项开启，推送与 GitHub Release 另需 permissions.push 和 permissions.githubRelease。推送目标默认 origin，可用 `git_remote` 或 `config.gitRemote` 改为其它 github.com 远端；GitHub Release 通过 GitHub REST API 创建并回查，不依赖 gh CLI。Token 优先读 `GITHUB_TOKEN`、其次 `GH_TOKEN`，都没有时用 `git credential fill` 获取；已存在的非草稿 Release 直接复用，草稿或鉴权失败会明确报错且不泄露 Token。
- 下载限制在同源同路径下，最大 64 MiB。smoke 为禁用脚本的离线安装，依赖不可用时会失败。load 执行第三方代码，需要 permissions.load 和预期哈希。
- `npm test` 运行单元、回环测试源集成、新增功能定向测试、图标与真实打包自检。`npm run test:live` 联网对 npmjs 上固定版本的真实归档执行签名与 Sigstore 来源证明验收，默认测试不依赖外网。

### 授权、对账与证据（1.2.0，2026-12-27）

- **交互式授权**：直接发布和暂存遇到网页 2FA 时，普通工具调用先返回短时本机入口及 `task_id`，不会把 npm 授权 URL 写入工具历史、回执或模型输出。后台任务就绪后只短暂等待实时回调（有回调默认约 8 秒，无回调约 2 秒），不会占住工具调用直到整个授权超时；Host 的实时回调与设置页仍会继续收到进度。请在运行 DSH 的电脑上打开本机入口并本人确认，也可在设置页查看实时进度与取消。入口页先在回环地址等待 npm 给出授权请求，期间每 2 秒刷新本机页面；拿到地址后才显示跳转到 npm 的链接，不自动打开或跳转。原 PTY 任务继续持有锁并等待；用 `status` / `cancel` 携带任务 ID 跟进，结果保留 15 分钟。任务进入验证或退出后，入口与旧任务失效。授权会话超时为 `authorization-timeout`；结果未知时先核验，不要重复发布或授权。
- **验证等待与待定**：未确认版本默认最多等待 `900000` ms（15 分钟，约每 5 秒查询），可用 `wait_ms`（上限 600000 ms）或 `verifyRetryMs` 调整，0 只查一次。`follow: true` 需显式版本且不能同时给 `wait_ms`，默认预算 `followTimeoutMs = 1800000`（30 分钟），默认间隔 10 秒、最少 2 秒。已有 `published` 回执或仅本地比对且包名不同的快捷场景不等待。未确认时 `pending: true`，输出续查调用，不表示失败或已发布。版本可见与目标 tag 已传播分开判定。
- **registry 与回执对账**：HTTP 202 表示源仍在处理（`not-visible` / `processing`），不是未知或失败。版本清单与单版本端点按名称、版本和 SHA-512 核对，摘要冲突判未知；401/403/冲突/连续未知快速收敛。`status` 与设置页轮询会主动核验待定回执，仅当版本可见、tag 匹配且摘要严格一致时确认 `published`；`autoReconcile: false` 可关闭自动对账。外部 CLI 发布可传 `adopt_external: true` 与可信的 `expected_integrity`（或同版本本地摘要）建立回执。
- **来源证据**：`verify_signatures` 用 Node crypto 校验 registry 对 `name@version:integrity` 的 ECDSA P-256 签名；`verify_provenance` 使用可选的 `sigstore` 4.x 校验透明日志、证书与 in-toto SLSA 证明的 subject/predicate/摘要。每条证据明确返回 `verified`、`unavailable`（缺依赖、缺证据、TUF/网络/响应不可用）或 `invalid`（存在但验签或绑定失败）。两种失败均使 `ok: false`，且阻止后续 smoke/load 与回执确认。`sigstoreOffline: true` 仅使用已有 TUF 缓存并强制缓存模式，首次仍需联网预热。`npm run test:live` 是本机可复跑的联网真实验收。
- **暂存审阅**：`stage_list` 查询暂存项，使用 `stage_id` 调用 `stage_view`、`stage_download` 或 `stage_reject`。下载到 stateDir/downloads，不覆盖已有文件。模型调用的 `stage_reject` 只显示人工删除命令；设置页只有在显式配置 `permissions.stageManage: true`（且未禁用发布权限）、严格 HTTPS 非镜像源、请求确认串匹配并回读校验名称/版本/tag/摘要后才允许本人批准或拒绝，并把 `staged` 决策更新为 `not-visible` 或 `rejected`。
- **偏好与安全边界**：Loader 的显式配置优先。普通偏好仅保存 locale、interactive、tag、access。Token 单独交由 DSH 凭据库保存，页面不能更改权限、目标源或其他 DSH 凭据。代理失败默认不直连。仅支持文中列出的 npmrc 子集。离线 smoke 缺依赖会计入失败。回执不包含 Token 或授权链接。
- **发布与 release**：上传后若 registry 摘要缺失或与上传包不一致，回执保持未确认，不报成功。release 支持 `resume_head` 从已创建的提交继续打 tag、推送或创建 GitHub Release；推送为显式提交 SHA 与 tag 的原子推送并复核远端分支、tag、GitHub Release 非草稿状态，不盲目重推。遇到不兼容的未选中引用或特殊内部依赖范围会阻断写入；它同步 manifest 及现有锁文件条目，不会重新安装。写文件阶段出错尝试恢复，Git 步骤失败后按输出核对本地与远端状态，勿重复提升版本。
