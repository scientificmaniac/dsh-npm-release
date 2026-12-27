# 更新日志

本插件的所有重要改动记录在这里。格式参照 [Keep a Changelog](https://keepachangelog.com/)，
版本号遵循 [Semantic Versioning](https://semver.org/)。

## [1.3.1] - 2026-12-27

### 修正

- **Token 测试显示发布就绪。** “测试连接”在 whoami 成功后尽力读取 `/-/npm/v1/tokens?perPage=100`，仅按掩码匹配当前 Token，只向页面返回 `bypass_2fa`、包写入权限、吊销/过期、到期时间与包范围，并判定 `ready`、`needs-2fa`、`blocked` 或 `unknown`。Token 列表也会在后台刷新各启用项的属性；读不到属性时降级为仅显示身份通过，不阻止保存。非交互发布需要使用开启 `bypass_2fa` 的 Token，`ready` 仍不保证包范围覆盖目标包。
- **人工 2FA 挑战后的自动重试。** 非交互发布因 Token 未开启 `bypass_2fa` 被 npm 挑战时，`needs-authorization` 回执不再被下一次发布直接复用。换用当前发布源中已开启 `bypass_2fa`、具备包写入权限且未吊销/过期的 Token 后再次 `publish`，插件会先核对就绪状态，再自动以上一次的 `retry_attempt` 重试并在结果中标记 `recoveredFrom`；Token 尚未就绪时返回原回执与修复提示。自动重试仅适用于 `needs-authorization`，`not-visible`、`outcome-unknown` 等状态仍须人工核验后处理。同步更新中英文提示。
- **发布等待时间。** 普通发布的版本可见性默认等待由 6 分钟调整为 15 分钟（`900000` ms），`verify` 返回的续查建议默认为 `wait_ms=600000`（工具上限）；`followTimeoutMs` 仍为 30 分钟，避免 registry 处理数分钟时过早报告 `not-visible`。
- **GitHub Release 改用 REST API。** 新增 `lib/github-release.js`，创建后回查非草稿状态，已存在的非草稿直接复用；Token 依次读取 `GITHUB_TOKEN`、`GH_TOKEN` 与 `git credential fill`，草稿或鉴权失败会明确报错且不泄露 Token。`release` 的 GitHub Release 步骤及恢复提示不再依赖 `gh` CLI。

### 测试

- 功能测试由 27 个增至 33 个，新增 Token 掩码匹配与就绪判定、Token 属性只读白名单、GitHub Release REST 创建与回查、已有 Release 复用与错误处理、GitHub Token 来源、`authorizationRecovery` 自动重试边界等用例；更新 whoami 测试以覆盖 Token 属性读取失败时的降级。
- 本地 Windows / Node.js 26：`npm test` 通过，包含单元断言、23 个回环集成用例、33 个定向功能用例、图标与真实打包自检。

### 验证

- 本地 `npm run check` 通过；`npm pack` 清单为 40 个文件、约 152.0 kB。
- 正式发布后核对：`npm view dsh-npm-release@1.3.1` 确认版本可见，`dist.integrity` 与上传包一致（`sha512-zvpJhJoL…vnOb+d9bS/hVw==`，shasum `4b1d9f12…`），`latest` 已指向 `1.3.1`；GitHub Actions 在提交 `6848068` 上 CI 通过（run `52104695547`），`v1.3.1` Release 已创建且为非草稿。

## [1.3.0] - 2026-12-27

### 新增

- **设置页 Token 管理。** 设置页新增“Token 管理”标签，显示当前绑定的发布源，可添加、测试、启用、停用、替换与移除 npm 发布 Token。每个发布源同时只启用一枚，下一次操作生效；替换后保留启用状态并分配新 ID，使旧页面上的测试、切换和移除操作失效；移除需要匹配的确认串。Token 只保存在 DSH 凭据库中按发布源区分的独立记录里，页面无法读取已保存的密钥，也不写入普通偏好、浏览器持久存储或原有 npmrc。
- **只读身份测试。** 测试连接通过绑定源的 `/-/whoami` 查询账号，草稿不保存，保存操作不触网，也不转发源站响应正文；身份通过不代表拥有某个包的写入权限。仅接受开启严格 TLS 校验的 HTTPS 非镜像发布源。
- **凭据解析优先级。** 启用的 DSH Token 仅用于完全匹配的受信 HTTPS 发布源（含端口和路径），优先于 npmrc 和环境变量；Loader 的 `credentialRef` 与 OIDC 仍然优先。托管 Token 要求严格 TLS，项目 npmrc 不能为其注入根证书、关闭 TLS 或冒用客户端证书。

### 变更

- Host 新增同源、仅限 owner 的 `/npm-release/token` 路由，拒绝跨站请求、任意发布源、弱 TLS、镜像以及 Loader 已锁定凭据或 OIDC 的情况。失败时不返回源站原始错误或密钥。
- 设置页请求改用 `mode: 'same-origin'` 与 `redirect: 'error'`；新增 Token 列表与表单的响应式样式。

### 测试

- 新增 3 组定向用例（功能测试共 27 个），覆盖凭据记录的保存、切换、停用、替换、移除与解析优先级，拒绝未授权、跨站、任意源、弱 TLS、镜像和 Loader 覆盖，以及只读 whoami 测试不保存草稿、不泄露响应正文。
- 本地 Windows / Node.js 26：`npm test` 通过，包含单元断言、23 个回环集成用例、27 个定向功能用例、图标与真实打包自检。

### 验证

- 本地 Windows / Node.js 26：`npm test` 与 `npm run check` 通过；`npm pack` 清单为 39 个文件、约 142.3 kB。
- 正式发布后核对：`npm view dsh-npm-release@1.3.0` 确认版本可见，摘要与上传包一致（`sha512-dD9t8aku…`，shasum `11d2036c…`），`latest` 已指向 `1.3.0`；GitHub Actions 在提交 `dc84867` 上 CI 通过，`v1.3.0` Release 已创建且为非草稿。

## [1.2.1] - 2026-12-27

### 修正

- Linux 下的交互式后台任务改用抽象命名空间套接字传输本机控制消息，不再把套接字文件拼进状态目录。此前自定义状态目录较长时，路径会超过系统上限，任务启动报 `EINVAL`；状态、日志和回执仍全部保存在原目录，任务权限校验和过期清理规则不变。Windows 命名管道及其他系统保持不变。
- 补强回归测试对发布任务先后顺序的断言，消除同一毫秒内创建任务时偶发的排序失败；24 组新增路径用例覆盖真实伪终端授权、断线重连与取消。[完整变更](CHANGELOG.en.md)

### 验证

- 本地 Windows / Node.js 26：`npm test` 与 `npm run check` 通过，隔离集成、功能测试与安装包自检均通过。
- GitHub Actions：在 Ubuntu、Windows 上分别覆盖 Node.js 20、22、24、26，包含有 `node-pty` 的真实交互路径。

## [1.2.0] - 2026-12-27

### 新增

- **真实来源证明与签名验收。** 新增可选依赖 `sigstore ^4.1.1`；`verify_provenance` 通过 `sigstore.createVerifier({ tlogThreshold: 1, retry: 0, timeout: 10000, tufForceCache })` 校验透明日志、证书链与 SLSA 证明的 PURL/摘要/predicate，`verify_signatures` 继续用 Node crypto 校验 registry 的 ECDSA P-256 签名。证据明确区分 `verified`、`unavailable`、`invalid`；不可用和无效都会让 `verify.ok=false`，阻止 smoke/load 与回执确认，不再混为下载失败或成功。支持 `registryKeys` 固定公钥与 `sigstoreOffline` 强制已预热 TUF 缓存。
- **真实可见性与主动对账。** 注册表 HTTP 202 作为处理中 `not-visible`；通过同源单版本端点补全新增版本的摘要，版本可见后再等待目标 tag 传播。`reconcileAttempt` 让 `status` 与设置页按同源、有效期、完整 SHA-512 和 tag 对账 pending 回执；可设 `autoReconcile: false`。回执新增暂存/等待本人授权/授权超时/拒绝等状态，决策回执可查。
- **可跟进、可取消的授权。** 普通工具调用遇到 npm 网页 2FA 时先返回带 `task_id` 的本机临时入口，不把 npm 授权 URL 放进工具历史、回执或模型输出；原 PTY 进程继续持有锁等待。`status` / `cancel` 可跟进后台的发布与暂存任务，并合并进程退出后仍存活的进程状态；旧入口在授权会话结束后失效。新增 `authorization-timeout` 状态与可恢复提示。
- **更安全的发布与恢复。** 上传后 registry 摘要缺失或与上传包不一致时不再报成功，回执保持未确认。release 增加 `resume_head`、显式提交 SHA 的非强推原子推送、推送后复核远端分支/tag/GitHub Release 非草稿状态，并拒绝从错误父提交或变化的标签恢复。
- **设置页暂存决策。** 仅在显式 `permissions.stageManage: true`、发布权限未关闭、严格 HTTPS 非镜像源、带匹配确认串并回读核对名称/版本/tag/摘要后，本人可在设置页批准或拒绝暂存；决策写入回执，模型工具仍不提供自动删除。
- **可操作的设置页与后台授权任务。** 设置页分为发布设置、暂存管理、发布回执：状态可手动刷新，页面可见时自动轮询；实时任务显示阶段与进度并可取消；回执可按包名、版本或标签搜索并按状态筛选。普通工具调用启动的后台交互任务就绪后只短暂等待实时回调（有回调默认约 8 秒，无回调约 2 秒），随后返回 `task_id` 与本机入口。入口页先在回环地址等待 npm 授权请求，再显示需要本人点击确认的外部链接，不自动打开或跳转；进入验证或退出后入口失效，已完成任务可查询 15 分钟。设置页只允许修改未被 Loader 锁定的偏好字段。

### 变更

- `verify` 未确认版本默认等待由 3 轮 / 180000 ms 调整为 **360000 ms**（约每 5 秒查询）；`follow: true` 可跟随至 `followTimeoutMs`，默认 **1800000 ms（30 分钟）**，默认间隔 10 秒且不少于 2 秒。已确认回执或仅本地比对且包名不同的快捷场景不等待；`wait_ms: 0` 只查一次。待定结果渲染续查调用，不表示失败或已发布。
- 配置、权限和偏好边界写清：Loader 明确值锁定并覆盖页面偏好；页面仅可保存 `locale`、`interactive`、`tag`、`access`。新增 `followTimeoutMs`、`verifyRetryMs`、`autoReconcile`、`sigstoreOffline`、`registryKeys` 等配置说明；中英文 README 同步 1.2.0 的检查、验证、暂存、发布与恢复行为。
- **兼容新版 DSH 应用鉴权。** Host 接口只接受 DSH 为当前请求传入且仍有效的对端身份，不再误用旧请求判定，解决真实 DSH 设置页显示“无法读取发布状态（HTTP 403）”的问题。未认证或未授权请求仍被 DSH 拒绝；设置页区分拒绝访问、接口缺失、请求超时与无法连接，并继续限制为当前用户可访问的本机设置界面。

### 修正

- **PTY 授权链接识别兼容分块与终端控制序列。** 真实 npm 输出可能经过 ConPTY 光标定位、回车或分块边界；识别逻辑只接受官方 npmjs 的 `/auth/cli/<token>`、`/login?next=…` 及同源 registry 的 `/auth/cli/<token>`，拒绝打码、残缺与无关 URL。原始 URL 仍不进入工具历史、回执或模型输出；及时返回 `task_id` 后，后台继续持有 PTY 与任务锁。
- `status` 的版本行只输出版本，不再夹带内部调试标记。

### 测试

- 新增并扩充 `test/features.test.mjs` 的 24 个定向用例，并接入 `npm test`：覆盖 202 待定与标签传播、单版本端点补全/冲突快退、验证预算、回执确认与对账、暂存决策、真实 ECDSA 签名与证据三态、pending/证据失败渲染、交互任务查询/取消、真实 node-pty 授权链接识别与脱敏、新版 DSH Host Peer 鉴权、偏好白名单、任务生命周期及状态版本行。
- 新增 `npm run test:live`（`test/live-evidence.mjs`）：联网对 npmjs 的固定公开版本执行真实归档下载、registry 签名和 Sigstore/SLSA 证明验收；默认离线测试不依赖外网。新增验收脚本不进入 npm 发布包。

### 验收说明

- 发布前本地复跑（2026-12-27，Node 26.13.0 / npm 11.20.0）：单元断言 231 项通过、回环集成 23 个用例通过、定向功能 24 个用例通过、图标与真实打包自检通过；`npm pack` 清单为 38 个文件、约 132.0 kB。默认套件使用回环测试源与本地测试材料，不替代真实发布。
- 正式发布需要账号持有人在 npmjs 完成网页/2FA 确认，不能由模型代填 OTP 或代点授权。此前真实交互尝试曾在约 4 分钟后超时并返回 `outcome-unknown`，当时 registry 无 `1.2.0`、`latest` 为 `1.1.2`；该历史记录不代表本次发布结果。`1.2.0` 是否可用、最终 dist-tags、tarball 完整性与 GitHub Release 状态以 npm registry、GitHub 仓库及发布回执为准；不要把本地绿灯当作已发布。

## [1.1.2] - 2026-12-27

### 修正

- **真实 npm 在 CI 环境下提前退出，交互授权无法完成。** 1.1.1 解决了授权链接提取后，
  GitHub Actions 的 Node 20 仍失败：`npm-run` 强制设置 `npm_config_browser=false`，
  而 npm-profile 等待浏览器确认的 retry 定时器是 unref 的；没有 readline 提示挂住事件循环时，
  npm 会在授权完成前打印 `Exit handler never called!` 并以 0 退出。现在不再覆盖
  `npm_config_browser`，保留 PTY 的交互提示来维持事件循环；插件不发送 Enter，不会自动打开浏览器，
  确认后的 AbortSignal 会关闭提示并正常退出。用 Node 20.20.2 + npm 10.8.2 在
  `CI=true` / `GITHUB_ACTIONS=true` 下复现并通过。
- 该问题在 1.1.0 与 1.1.1 的 Windows `/ Linux Node 20` CI 中均存在；1.1.0/1.1.1 的已发布 tarball
  不修改，请使用 1.1.2 或更新版本。

## [1.1.1] - 2026-12-27

### 修正

- **Windows + Node 20/22 的实时授权链接提取失败。** ConPTY 会在 URL 后立即注入
  `ESC ] 0 ; <可执行文件路径> BEL` 窗口标题，旧版 `stripVTControlCharacters`
  在 Node 20/22 上不清除 OSC，标题粘住链接，`onAuthRequired` 永远不触发；窗口标题里的
  本机路径还可能进入未脱敏文本。现在 `publish-runner` 先剥离 OSC（BEL/ST 与 C1 形式）
  再做 VT 清洗、链接提取和脱敏。这是 1.1.0 的发布后 CI 在 Windows Node 20/22/24 上暴露的问题。

### 测试

- 新增 OSC 标题、ST 终止、无控制序列三类单测，防止实时链接再次被终端序列破坏。
- 「超时后确认可见」集成测试的命令超时仍为 450ms，但 registry 确认窗口由 140ms 放宽到 3000ms，
  消除 CI 负载下首个查询尚未返回就超时的假失败。

## [1.1.0] - 2026-12-27

- 支持工作区、版本预览、交互式人工授权、OIDC、来源证明参数和暂存管理。
- 在包外打包并发布扫描过的同一归档，增强入口、体积和敏感内容检查。
- 增加并发锁、待定回执、取消、双端点核验、外部发布对账和离线安装判定。
- 设置页显示历史与 Loader 锁定项。使用锁文件安装依赖，交互模式依赖可选的 node-pty。

## [1.0.2] - 2026-11-19

这一版只做一件事：**把 1.0.1 修复本身引入的问题修掉**，并补上真正保护它们的测试。

1.0.1 准备发布期间又发现两处新缺陷，都是「修复动作制造出来的」：

- **失效 token 被报成「不影响发布」，`check` 全绿但发布必然 401。**
  在网页上删除包之后，`.npmrc` 里的 token 一并失效。`npm token list` 返回
  `E401 Unable to authenticate, your authentication token seems to be invalid`，
  而旧代码把 401 一律归成「没有读 token 列表的权限，但不影响发布」——这条说辞
  只在**带凭据被拒 403** 时成立。于是 `check` 返回 `ok: true`，`publish` 直接 401。
  现在区分两者：带凭据拿到 401 判为 `token-invalid`（error，阻断发布），
  两处检查查到的同一结论只报一次。
- **授权链接打码识别不全，把无效链接当真链接交出去。**
  1.0.1 修的是 `/auth/cli/***`，但 `npm login` 那条
  `login?next=/login/cli/***` 逃过了判定：URL 提取模式用 `[^\s"'<>]+` 把含 `***`
  的整串吃掉，返回一个「真链接」，于是插件让用户拿着无效 URL 去浏览器，
  还在说「在浏览器里打开它」——比原来的「没取到链接」更糟。
  现在判据改为「提取出的 URL 里含 `***` 就是打码」，与文案形态无关，打码链接不再交出。

### 修正（审查发现，均为 1.0.1 引入）

- **AWS 密钥原样输出。** `mask()` 只认 `npm_`/`ghp_`/`sk-`/`github_pat_` 前缀，
  漏了规则里已能匹配的 `AKIA`，于是走兜底原样返回——一个专门修泄露的插件又造了一处泄露。
- **POSIX 主目录大量漏报。** 正则要求路径后必须紧跟 `/` 或行尾，
  于是 `cd /home/<name> && ls` 这种「用户名后跟空格」的写法全部漏报（error 级规则）。
  改为 `(?![\w.<>])`：既能放过占位写法，又能命中后跟空格、逗号、子路径的真实形态。
- **小写 `c:\users\` 只报警告。** Windows 规则缺 `i` 标志，小写形态拿不到 error 级判定。
- **含空格的绝对路径被截断。** `E:\\projects\\my-secret\\src` 只匹配到 `E:\ai`，
  报告里看不出是哪个项目，告警失去可操作性。
- **回环地址的真实端口原样进报告。** 报告会写进会话历史与日志，现在端口隐去为 `<port>`。
- **`unpublish` 判定没有任何测试保护。** 实测把 `STATE_UNPUBLISHED` 的判定整个删掉，
  全部测试仍然通过——因为测试只会把手写的 `state:'unpublished'` 喂给渲染层，
  从未验证「registry 文档 → 状态」这一步。现在把判定抽成纯函数 `interpretPackageDoc`
  并直接断言它的输出；同一变异会让 3 项测试失败。
- **24 小时冷却期被当成权限拒绝。** 包名被 unpublish 后，npm 强制等满 24 小时才允许
  重新发布任何版本，报的是 `403 ... cannot be republished until 24 hours have passed`。
  这句话里同时有 403 和 «Forbidden»，旧分类逻辑把它归成 `forbidden`，
  于是 `publish` 给出「分三种原因查 token scope」的分诊——把人送去查一个根本不存在的问题。
  现在单独识别为 `republish-cooldown`，并说明「不是凭据、权限或网络问题，重试无效，等满 24 小时」。
- **`facts.leak` 算了却不显示。** 报告里看不到「扫描了多少个待发布文件」，
  无法判断这项检查是真跑了还是被静默跳过。现在会输出扫描规模。

### 测试

全套 **215 项**通过。新增用例覆盖上述每个缺陷，并用变异测试验证断言强度：
- 废掉 `interpretPackageDoc` 的 unpublish 判定 → 3 项失败
- 从 `mask()` 去掉 `AKIA` 分支 → 1 项失败（失败信息里就是原样泄露的密钥）

## [1.0.1] - 2026-11-19

这一版全部来自 **v1.0.0 的第一次真实发布**：用插件发它自己。六个缺陷都是在那一刻暴露的，
其中一个让 `check` 在动 npm 之前就崩掉，另一个拦住了发布并把原因指错了方向，
还有一个**把本机信息发到了公开 registry**。

### 新增：第十项检查 —— 内容泄露扫描

这一项是事后补的，代价很真实：`1.0.0` 与 `1.0.1` 上线之后才发现，README 的示例输出里
带着主目录、项目绝对路径、代理端口、账号名与邮箱域名。**前面九项检查一条都没覆盖它**，
而 npm 不允许覆盖已发布版本——泄露一旦发出去，只能 unpublish 或提版本重发。

`lib/leak-check.js` 以**真实打包清单**为输入（不是递归扫目录），所以既不会漏掉被 npm
默认包含的 README/package.json，也不会被不会进包的 `.env`、测试数据淹没。规则分两级：

- `error`：Windows/POSIX 主目录、邮箱、npm 凭据、GitHub/OpenAI/AWS 令牌。
- `warn`：回环地址与端口、内网地址、本机绝对路径。

报告里所有命中片段一律**脱敏**（`C:\Users\<user>`、`s******@sample-mail.net`、`npm_********`），
否则工具输出本身又会变成一份泄露清单。占位写法（`C:\Users\<user>`、`127.0.0.1:<port>`、
`${HOME}`、`C:\Users\...`）会被放过——否则这条规则会逼着人把文档写成不含路径的样子。

**同时修掉了它自己的失效路径**：`publish` 原本为了省几秒传 `skip: ['pack']`，
而泄露扫描依赖打包清单，于是恰好在**真正要发布的那条路径上静默跳过**。
现在 `publish` 不再跳过 pack。

### 修正

- **`spawn EINVAL`：`check` 在真实发布里直接崩掉。**
  症状只有一句 `Error: spawn EINVAL`，看不出是哪个命令、什么原因。根因是 npm 入口定位：
  DSH Desktop 的 Host 进程用自带运行时（`…/dsh-runtimes/…/node/bin/node.exe`，目录里**没有 npm**），
  且它不由 npm 启动（`npm_execpath` 为空）。四条推断全部落空后，旧代码退到兜底的 `npm.cmd`，
  而 Node 从 18.20 / 20.12 起（CVE-2024-27980）在 `shell: false` 下**同步拒绝**执行 `.cmd`。
  现在补了「扫 `PATH` 找真实 `npm-cli.js` 并配对 `node.exe`」这一层（实测来源变为 `path-scan`），
  最后才退到 `cmd /d /c npm` 并标注「退出码经过一层壳」。可用
  `DSH_NPM_RELEASE_NPM_CLI` / `DSH_NPM_RELEASE_NODE` 钉死位置。
- **spawn 失败不再冒泡。** 同步 `EINVAL` 与异步 `ENOENT` 原先分别被抛成异常、
  和伪装成「命令跑了但没输出」。现在两条路径都翻成带解释的 `spawnError` 结果。
- **token 包级 scope 误报，把可发布的包拦在 npm 之前。**
  旧逻辑从 `npm token list` 里挑任意一条「有写权限但不覆盖目标包」的 token 就判 error。
  本机同时存在一条只授权了某个包（scope 仅该包）的 token 与一条全包 token，于是发布全新的
  `dsh-npm-release` 被判成「现在发布必然失败」，理由是另一条 token 不包含它。
  但列表接口把 token 原文**打码**了，无法反推 `.npmrc` 里用的是哪一条。
  现在只有「每一条可写 token 都不含目标包」才算必然 403，否则放行并说明存在覆盖项。
- **授权链接被 npm 打码成 `***` 时给错了下一步。**
  非 TTY（插件的 `stdio: pipe`）下 npm 把 `auth/cli/***` 的标识符渲染成星号，
  旧实现返回 `undefined`，工具于是说「没有取到授权链接」并暗示重发即可，
  而重发永远只会得到 `***`。现在单独识别为 `redacted: true`，
  直接给出正确的下一步：去真终端执行（那里有 TTY）。
- **`0.0.0-stage` 占位符会被误读成「包名被抢注」。**
  发布被接受六秒后，registry 上出现唯一版本 `0.0.0-stage`、`latest` 指向它，
  描述是 `Temporary package placeholder for staged publishing`。这看起来完全是
  「别人先占了这个名字」，实际是 npm 为正在传播的发布预建的 stub。
  新增 `isPlaceholderVersion` / `realVersions`，`verify` 与 `check` 都会说明
  「我的发布在路上，不是被抢注」，并明确不要重发。
- **unpublish 之后的状态被读错。** 实测 unpublish 三个版本后，`GET /<name>`
  **仍返回 200**，但 `versions` 与 `dist-tags` 被抽空，只剩 `time.unpublished`。
  旧实现据此判成 `visible` + 0 个版本，于是「包还在」与「首次发布」两种说法都能被误读。
  新增 `STATE_UNPUBLISHED`：包名仍被占用（别人抢不到），但没有任何可安装版本，
  重新发布不需要改名。

### 新增

- `realVersions` / `placeholderOnly`：`versions` 里剔除占位符后再判断「发布了没有」。
- 12 组 / 20 条新单元测试，覆盖上述三个缺陷，含真实 `npm --version` 调用与
  混合 token 组合、打码授权日志样本、占位符 registry 文档。

### 已确认的事实

- 本次真实发布链路：`PUT 202` → npm 提示「正在处理」→ `+ dsh-npm-release@1.0.0`，
  但 `verify` 当时仍报 `not-visible`，约两分钟后 `versions` 才出现 `1.0.0`、`latest` 转向它。
  **这正是插件不以命令退出码判定成功的原因**：若当时宣布成功，就会出现一个 registry 上
  还不存在的「成功」。
- 发布后 `verify` 比对 integrity 与 registry 完全一致；本地改动后再比对则如实报告「不一致」。

## [1.0.0] - 2026-11-18

### 新增

- `npm_release` 工具，五个动作：`check` / `pack` / `publish` / `verify` / `status`。
- 九项发布前检查：版本与元数据、凭据形态、token 包级 scope、注册源、代理可用性、
  缓存可写性、打包内容（双向）、registry 占用、账号 2FA 模式。
- 发布输出按十种形态分类，区分出五种「不是失败」：web auth 的 401、`/-/v1/done` 轮询、
  PUT 202、`+ pkg@ver`、`ETARGET` 传播未完成。
- 发布成功判定改为 registry 的 `versions` 是否真的出现该版本；超时返回 `not-visible` 而非 `failed`。
- 2FA 授权链接识别覆盖三代文案（`login?next=/login/cli/`、`auth/cli/`、`Open this URL`）。
- 代理探测改为真实 HTTPS 请求并带重试，不探端口（端口在听会假阳性）。
- 发布使用隔离的临时 userconfig，不改写用户的 `~/.npmrc`。
- npm 缓存默认放在工作区内，避开沙箱下的 `EPERM / _cacache`。
- `verify` 会用本地打包的 integrity（sha512）与 registry 对照，而不是拿 SHA1 对照 SHA256。

### 修正

- **凭据继承（重要）。** 隔离 userconfig 的代价是连同用户 `.npmrc` 里的 `_authToken`
  一起隔离掉；早期版本只隔离不继承，导致所有需要凭据的请求裸奔返回 401，
  进而把「没带凭据」误判成「token 没有读用户资料的权限」，并错误地宣称「2FA 查不到」。
  现在按目标 registry 继承那一行凭据，并把「没带凭据」与「凭据被拒」分开报告。
- **2FA 可查。** 带上凭据后 `/-/npm/v1/user` 返回 200，响应含 `tfa.mode`。
  实测账号为 `auth-and-writes`，即发布需要 2FA。`status` 与 `check` 都会如实报告。
- **代理回退。** 同一分钟内代理端口会成功、失败、再成功，因此查询类请求在代理失败时
  自动回退直连，并报告实际走成的路径。

> `spawn EINVAL`、token 包级 scope 误报、授权链接打码等缺陷都是 **v1.0.0 首次真实发布**时
> 才暴露的，细节记录在 1.0.1 与 1.0.2 里，不在这里重复。

### 说明

- 插件不代替人完成 2FA，也不保存长期 token。
- 只支持 HTTP 代理；SOCKS 会明确报错而不是静默直连。
