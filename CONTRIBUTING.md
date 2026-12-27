# Contributing / 贡献指南

本文件面向 `dsh-npm-release`（DeepSeek Harness 的 npm 发布插件）的贡献者：怎么准备环境、改代码、跑测试、同步文档、出新版本。

本文档的写法参考了一份同类插件的贡献指南，但**结构按本仓库实际情况改写**：本仓库没有多语言目录、没有发行工作流、没有 `dist/` 产物，这些不适用规则已删除；其中真正通用的规则（文档成对、纯文档改动不升版本、隐私不落盘、提交前缀）保留下来。

---

This document is for contributors to `dsh-npm-release` (an npm publishing plugin for DeepSeek Harness): how to set up, change code, run tests, keep docs in sync, and cut a release.

Its structure follows the actual repository rather than the template it was modeled on: there are no multilingual source directories, no release workflow and no `dist/` artifacts here. Only the rules that genuinely apply — paired documentation, no version bump for docs-only changes, privacy never on disk, and commit prefixes — are kept.

## 环境准备 / Setup

- **Node ≥ 20**（`package.json` 的 `engines.node`）。依赖由 package-lock.json 锁定，先运行 `npm ci`；交互式 PTY 与 Sigstore 来源证明分别依赖可选的 `node-pty` 和 `sigstore`，缺省安装会尽量安装可选依赖。
- 默认的 `npm test` 不需要登录 npm 或访问外网：单元测试用本地样本驱动分类器与纯函数，集成与功能测试只连接回环地址上的测试源并生成本地材料。`npm run test:live` 和手动 smoke 才会访问真实 npmjs。
- `test/smoke.mjs` 会连真实 registry 并读取本机 `.npmrc`，属于手动自检，不在 CI 中运行。
- 可选：装好 DSH Desktop 以便从 Host 侧调用 `npm_release` 工具。改动 Host 或设置页代码后要重载插件并**完全退出后重启 DSH Desktop**；只保存文件不代表正在运行的进程已更新。验收设置页时应在实际 DSH 窗口确认状态能加载、刷新与操作，而不只跑假 Host 测试。

```bash
git clone https://github.com/scientificmaniac/dsh-npm-release.git
cd dsh-npm-release
node --version      # 需 ≥ 20
npm test
```

## 仓库结构 / Layout

| 路径 | 职责 |
| --- | --- |
| `index.js` | Host 入口：注册 `npm_release` 工具、编排动作、暴露服务 |
| `client.js` | DSH 设置页 UI：发布设置、Token 管理、暂存管理、发布回执、状态轮询与实时任务 |
| `lib/service.js`、`lib/config.js` | 工具与设置页共用的服务、Loader/偏好合并、权限锁定与脱敏 |
| `lib/credentials.js`、`lib/npm-run.js` | 凭据形态诊断、账号 2FA 查询、npm 定位、隔离 userconfig、缓存与子进程环境 |
| `lib/proxy.js`、`lib/http.js` | 系统代理解析、真实 HTTPS 探测与直连回退 |
| `lib/check-runner.js`、`lib/leak-check.js`、`lib/package-check.js` | 发布前检查编排、内容泄露扫描与脱敏、版本/`files` 一致性和 `npm pack` 摘要 |
| `lib/publish-runner.js`、`lib/publish-worker.js`、`lib/pty-host.js` | 发布与暂存编排、后台 worker、PTY 宿主、冷却期、失败分诊与 registry 可见性等待 |
| `lib/interactive.js`、`lib/sessions.js`、`lib/host.js` | 本机授权入口、后台任务跟进/取消、会话与 Host 实时任务桥接 |
| `lib/token-store.js` | 设置页 Token 管理：按发布源在 DSH 凭据库中保存、测试、启停与解析凭据 |
| `lib/registry.js`、`lib/archive.js`、`lib/verify.js`、`lib/evidence.js` | registry 查询与输出分类、授权链接提取、归档摘要/差异、深度校验、签名与 Sigstore 来源证据 |
| `lib/attempts.js`、`lib/staged.js` | 回执记录/确认/对账与暂存清单、人工暂存决策 |
| `lib/release.js` | 版本提升、CHANGELOG/锁文件同步、提交/标签/推送与 GitHub Release 的预览和恢复 |
| `lib/render.js`、`lib/reason.js` | 面向模型的文本渲染与 `category → message → hint` 失败原因 |
| `locale/{zh,en}.json` | 市场展示名与描述 |
| `cordis.patch.yml`、`icon.svg` | DSH 装载补丁（`dsh.bundle.patch` 指向它）与插件图标 |
| `scripts/check.mjs`、`scripts/check-icon.mjs`、`scripts/probe-2fa.mjs` | 打包自检、图标自检、手动 2FA/凭据链路对照实验 |
| `test/unit.mjs`、`test/integration.mjs`、`test/features.test.mjs` | 单元断言、回环 registry 集成、真实 npm/Sigstore/ECDSA/DOM 等定向功能用例 |
| `test/live-evidence.mjs`、`test/smoke.mjs` | 手动联网证据验收与真实环境 smoke；均不属于默认测试 |
| `.github/workflows/ci.yml` | push main、PR 与手动触发时，在 Ubuntu/Windows × Node 20/22/24/26 上安装并运行 `npm test` |
| `RELEASE_NOTES/v<version>.md` | 每个版本的发行说明，供 tag 对应的 GitHub Release 使用 |
| `README.md` / `README.en.md`、`CHANGELOG.md` / `CHANGELOG.en.md`、`SECURITY.md` / `SECURITY.en.md` | 中英文成对的用法、更新日志与安全说明 |

## 本地验证 / Local checks

```bash
npm test                # 单元 + 回环集成 + 定向功能 + 图标自检 + 打包自检，不需要外网
npm run check           # 只跑打包自检（含真实 npm pack 清单）
npm run check:icon      # 只跑图标自检
npm run test:live       # 联网核对固定公开版本的归档、registry 签名与 Sigstore 来源证据
npm run probe           # 手动 2FA / 凭据链路对照实验，会访问 registry

node test/smoke.mjs status   # 真实环境自检（账号、2FA、代理、凭据形态）
node test/smoke.mjs check    # 对真实包跑发布前检查
node test/smoke.mjs verify   # 对真实包校验 registry
```

新增行为必须有测试；**只改文档时 `npm run check` 足够**，不需要升版本。

## 代码约定 / Conventions

- **纯 ESM、无构建步骤。** 不要引入打包器或转译。
- **逻辑放 `lib/`，`index.js` 只做编排。** 工具入口与将来的设置页共用同一份服务实现，不要在入口里复制逻辑。
- **面向模型的文本统一走 `lib/render.js`**，避免工具与其它入口说法不一致。
- **判定与渲染分离。** registry 状态这类结论用纯函数产出（见 `interpretPackageDoc`），这样才能被测试真正覆盖——把判定内联进网络函数，会导致删掉判定而测试全绿。
- **成功以 registry 为准。** npm 的退出码、`+ pkg@ver`、PUT 202 都只代表「已提交」；只有 registry 的 `versions` 真的出现该版本才算成功。超时返回 `not-visible`，**不要重发**。
- **凭据不落盘、不进配置。** token 只进隔离的临时 userconfig；诊断只给前缀与长度；用户的 `.npmrc` 一次也不改写。
- **报告本身不能成为泄露清单。** 泄露扫描的所有命中片段必须脱敏后再输出。
- **2FA 必须有人在环。** 不询问、不保存一次性验证码，不自动点击授权，不使用 bypass-2FA token。
- **注释解释「为什么」，不复述代码。** 本仓库的注释里记录的是真实事故的成因，不要删改成泛泛而谈。

## 测试分工 / What each test file covers

| 文件 | 覆盖 |
| --- | --- |
| 文件 | 覆盖 |
| --- | --- |
| `test/unit.mjs` | 凭据形态与 token scope、发布输出分类、授权链接提取与打码、registry 状态推导、泄露规则与脱敏、npm 入口定位、失效 token 等纯逻辑 |
| `test/integration.mjs` | 回环测试源驱动的检查、发布参数、回执、registry 轮询与差异对比等集成路径 |
| `test/features.test.mjs` | 定向回归：待定与摘要冲突、验证预算、回执对账、暂存决策、真实 ECDSA/Sigstore 证据三态、授权任务、Token 管理与 Host 路由校验、状态渲染等 |
| `test/live-evidence.mjs` | 手动联网验收：对 npmjs 固定公开版本实际下载归档并校验签名与 Sigstore/SLSA 证明 |
| `test/smoke.mjs` | 用最小假 ctx 驱动真实 `apply()` 的手动自检；会访问真实 registry 与本机凭据 |

默认测试不依赖外网或账号：需要 registry 文档的地方用本地回环服务或构造对象。CI 在 Ubuntu 与 Windows 的 Node 20 / 22 / 24 / 26 上运行 `npm test`，因此断言不能依赖单一平台的路径、shell、PTY 能力或 `process.platform` 当前值。`node-pty` 是可选依赖，CI 在它不可用时会报告交互式 PTY 覆盖被跳过；发布前应确认实际平台的交互路径已被覆盖，不能把跳过的用例当作通过。

## 文档要求 / Docs

- `README.md` 与 `README.en.md`、`CHANGELOG.md` 与 `CHANGELOG.en.md`、`SECURITY.md` 与 `SECURITY.en.md` 成对修改，行为描述不能分歧。中文文件为权威版本。
- 每个版本在 `CHANGELOG.md` 与 `CHANGELOG.en.md` 各加一节，标题为 `## [<version>] - YYYY-MM-DD`。
- 每个版本在 `RELEASE_NOTES/v<version>.md` 写一份发行说明。
- 涉及安全边界的变化（凭据处理、泄露扫描、2FA）同步更新两份 SECURITY 文件。
- **发布者的隐私是硬要求**：文档与测试中不得出现真实 IP、真实端口、本机绝对路径、真实邮箱、真实账号名或本机用户名。示例一律用占位写法，如 `127.0.0.1:<port>`、`C:\Users\<user>`、`you@example.com`。

## 版本与发行 / Versioning and release

- 遵循语义化版本：修 bug → patch，兼容新增 → minor，破坏性变更 → major。
- **纯文档改动不升版本、不发版**——版本号只在有代码或打包内容变化时前进。
- 发行前确认：`package.json` 与 `package-lock.json` 的根版本一致；两份 CHANGELOG 都有同一版本和日期；`RELEASE_NOTES/v<version>.md`、中英文 README/SECURITY 已同步；验收记录只写实际观察到的结果。不要把“本地全绿”写成“已发布”。
- 发行步骤（在干净的发布提交上执行；发布是外部副作用，须由维护者本人授权并完成 2FA）：

  ```bash
  # 1) 代码与文档完成，复查差异与空白错误
  git status --short
  git diff --check
  npm test
  npm run test:live        # 可选：需要外网；仅证据链路改动或版本验收需要

  # 2) 提交、打附注标签并推送；标签与 package.json 版本一致
  git add <本次文件>
  git commit -m "chore(release): <version>"
  git tag -a v<version> -m "<version>"
  git push origin main
  git push origin v<version>

  # 3) 仅向官方源发布；npmjs 默认需要维护者本人的网页/2FA 确认
  npm whoami --registry=https://registry.npmjs.org/
  npm publish --registry=https://registry.npmjs.org/ --access public

  # 4) 以 registry 回读为准，不以终端退出码或本地日志为准
  npm view dsh-npm-release@<version> version dist.integrity dist.tarball --registry=https://registry.npmjs.org/
  npm view dsh-npm-release dist-tags --json --registry=https://registry.npmjs.org/

  # 5) 为已推送的标签创建正式 GitHub Release（非草稿）；没有 gh 时用 GitHub 网页完成
  gh release create v<version> --verify-tag --title v<version> --notes-file RELEASE_NOTES/v<version>.md
  ```

- 本机 npm 默认源可能是镜像；发布命令显式指定官方源，绝不要把镜像当作发布目标。不要把 token、OTP 或口令写进命令参数、仓库文件或发行说明；需要登录时由本人在终端或浏览器完成。CI 发布可使用 npm Trusted Publishing（OIDC），不要把长期写权限 token 放进 Actions。
- 标签与 `package.json` 版本必须一致，且标签应指向实际发布的提交。已发布的版本不可覆盖，出问题只能发下一个补丁版本。
- npm 不允许覆盖已发布版本；unpublish 之后包名有 24 小时冷却期，期间无法重新发布。若 `npm publish` 超时、断线或结果未知，先核验 registry 与回执，不要立即重跑；确认版本已经可见后继续创建 GitHub Release，确认确实未上传且授权会话已结束才重新授权。
- 发布后用真实安装源或 `npm view` 核对版本、dist-tags、tarball 完整性，再把实际结果补记到验收记录与 GitHub Release 说明。文档补记是纯文档提交，不更换已发布的版本或已推送的发行标签。

## 提交与 PR / Commits and pull requests

- 一个 PR 只做一件事；不要顺手改无关文件、不要重排格式。
- 提交信息沿用仓库历史里的前缀：`feat:`、`fix:`、`chore:`、`docs:`；正文说明「为什么」。
- 不要提交 `.npmrc`、任何令牌、`.npm-cache/` 或本机路径。
- PR 描述里写清：改了什么、怎么验证（跑了哪几条命令、结果如何）。

## 行为准则 / Conduct

讨论对事不对人；评审意见只针对代码与文档。提交前自己跑一遍 `npm test`，并在 PR 里如实说明验证方式。
