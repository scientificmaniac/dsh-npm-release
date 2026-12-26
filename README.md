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

Node 建议使用 20.17 或更高版本。源码安装先运行 `npm ci`。普通发布无需 PTY，交互发布依赖可选的 `node-pty`。在 DSH 设置 → npm 发布中设置语言、默认 tag、访问级别及交互模式，查看当前任务、授权链接和取消按钮。快捷命令为 `/npm-release status`。

| npm_release 动作 | 行为 |
|---|---|
| status | 显示源、代理探测、凭据来源、2FA 与当前包版本的上次尝试 |
| check | 检查元数据、入口、体积、泄露、Git、凭据、目标源连通性和版本。可选 `check_remote` |
| pack | 在包外预览 npm 清单，不执行生命周期脚本 |
| publish | 打包、扫描并提交同一份 tgz，随后查 registry。先试 `dry_run: true` |
| stage | 调用 npm stage publish。人工核对后按结果运行 npm stage approve，再 verify |
| verify | 核对版本、tag、回执和本地包。可指定 `expected_integrity`、`download` 比较 SHA-512 和逐文件哈希 |
| release | 默认预览版本提升和 CHANGELOG。实际写入需 `dry_run: false` 和 `permissions.release` |

```json
{"action":"publish","workspaces":true,"tag":"next","dry_run":true}
{"action":"verify","tag":"next","download":true,"smoke":true}
{"action":"release","bump":"prerelease","preid":"rc"}
```

包目录默认取会话 cwd。批量可用 `workspace` 名称或路径数组及 `include_workspace_root`，按依赖排序。失败后用 `resume: true` 跳过已可见版本。以 registry 版本清单或身份与摘要可核对的单版本接口为准。遇到 `outcome-unknown` 或 `not-visible` 先 verify，不要重发。确认确未上传后才可指定原 `retry_attempt`。回执按源、包名和版本保存在 `~/.dsh/npm-release`，不含 token 和授权 URL。进程退出后可复查结果，不能恢复已经结束的终端。

### 配置和边界

- 目标源依次取调用参数、publishConfig、scope、插件 registry、npm 配置、官方源。已知全局安装镜像默认跳过。tag 和 access 优先取调用参数、publishConfig，再取插件配置。支持项目、用户、全局 npmrc 及环境变量展开、Basic、客户端证书。裸 NODE_AUTH_TOKEN、NPM_TOKEN 和 DSH credentialRef 绑定插件配置的源，默认官方源。
- `interactive: true` 在 PTY 中等待本人浏览器确认。不要向模型提供 OTP。CI 可选 `auth_mode: "oidc"` 禁用静态凭据，按 [npm 文档](https://docs.npmjs.com/trusted-publishers/) 配置信任。需要 Node ≥ 22.14、npm ≥ 11.5.1。可选 `provenance` 或 `provenance_file`，两者互斥。verify 默认展示证明和签名元数据；传 `verify_signatures` 可独立验证 registry 签名，传 `verify_provenance` 可校验 Sigstore/SLSA 来源证明。
- Loader 支持 timeoutMs、verifyTimeoutMs、verifyIntervalMs、cacheDir（包外）、stateDir、proxy（HTTP、HTTPS、SOCKS 或 off）、allowDirectFallback、tls（cafile、certfile、keyfile、strictSSL）、budgets（size、unpackedSize、file、fileCount，大小单位为字节）、versionStrategy（independent 或 shared）。
- 先构建产物。插件默认禁用打包和发布脚本。仅在受信项目配置 `beforePack` 命令数组。发布默认完整检查，`skip` 仅影响 check。显式 `skip_check` 会关闭发布前检查。
- `permissions.publish: false` 关闭发布与暂存。release 的 commit、git_tag、push、github_release 需逐项开启，推送与 GitHub Release 另需 permissions.push 和 permissions.githubRelease。推送目标默认 origin，可用 `git_remote` 或 `config.gitRemote` 改为其它 github.com 远端；GitHub Release 使用 gh。
- 下载限制在同源同路径下，最大 64 MiB。smoke 为禁用脚本的离线安装，依赖不可用时会失败。load 执行第三方代码，需要 permissions.load 和预期哈希。
- `npm test` 运行单元、回环测试源集成、图标与真实打包自检。

### 授权与对账（1.1.0，2026-12-27）

- 交互发布遇到网页 2FA 时，普通工具调用先返回短时本机入口和 `task_id`，请在运行 DSH 的电脑上打开并本人确认。也可在设置页确认。原进程继续等待，使用 `status` 或 `cancel` 携带任务 ID 查询或取消。完成后结果保留 15 分钟。Host 注入实时授权回调时沿用同步等待。切勿分享入口或重复提交。
- `verify` 默认最多查 3 轮。设置 `wait_ms: 180000` 可等待 3 分钟，0 表示只查询一轮。版本已可见与 tag 已更新分别呈现。匹配的待定回执自动更新。外部 CLI 发布如无回执，可传 `adopt_external: true` 和可信的 `expected_integrity` 或使用本地同版打包摘要。
- `stage_list` 查询暂存项。使用 `stage_id` 调用 `stage_view`、`stage_download` 或 `stage_reject`。下载到 stateDir/downloads，不覆盖已有文件。拒绝仅提供人工命令，永久删除前务必核对。
- Loader 明确值优先于网页偏好。可配置 networkTimeoutMs、authTimeoutMs、verifyRetryMs 和已预热的包外 smokeCacheDir。代理失败默认不直连。仅支持文中列出的 npmrc 子集。离线依赖缺失会计入失败。
- release 遇到不兼容的未选中引用或特殊内部依赖范围会阻断写入。它同步 manifest 及现有锁文件对应条目，不会重新安装。写文件阶段出错尝试恢复，Git 步骤失败后请按输出核对 HEAD、tag 和远端状态，勿重复提升版本。
