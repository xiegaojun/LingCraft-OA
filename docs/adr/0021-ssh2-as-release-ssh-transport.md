# 发布与远程运维 SSH 通道底层改用 npm 包 ssh2

2026-12-29 决策（设计拷问确认）：将 `server/app/module/release/lib/ssh_executor.ts` 的底层实现从 `child_process.spawn` 调用系统 OpenSSH（Windows 固定 `C:\Windows\System32\OpenSSH\ssh.exe`，密码靠临时 `SSH_ASKPASS`、密钥写临时 `0600` 文件 + `icacls`）全量替换为 npm 包 `ssh2`，保持 `runSsh` / `runSshRaw` / `runSshNode` / `openSshStream` / `runRemoteWrapper` 现有导出签名与上层调用契约不变（exec、stdin 流、stdout/stderr 文件流、wrapper JSON stdin、远端 task JSON 轮询、备份流式下载、SSH 隧道均收口到同一连接模型）。版本策略为先锁定 `ssh2@1.17.0`（成熟版本）并在真实测试机做前置验证（上传、exec、SFTP、轮询），`2.0.0`（2026-12-18 发布的新 major）仅作为后续升级候选；若 1.17.0 在 Node 22/24 出现兼容问题再评估切换。主机密钥校验沿用 TOFU（首次接受、后续变更拒绝）：首次连接指纹持久化到 `SysDeployServer` 记录（跨开发机/测试实例一致、可审计），指纹变化时报错要求人工核对。上传形态保持整包 `tar.gz` 单文件，改经 SFTP 上传（获取进度事件、远端 stat 校验与失败重试/按偏移续传），不改为逐文件增量同步。为维持 ADR-0015「发布包内 `node_modules` 0 个 `.node` 原生二进制」约束，必须显式禁用 `ssh2` 的可选原生依赖（`cpu-features` / `nan`）及其 `install` 脚本，走纯 JS 实现。本轮只收敛决策与文档，前置验证与替换开发另起任务。

## Considered Options

- **维持系统 OpenSSH，仅微调（加进度日志、延长超时）（否决）**：Windows 下 askpass 临时脚本、非 ASCII 临时路径失败、`icacls` 收紧私钥等特判长期存在；每次操作新建 SSH 进程与握手，轮询每 2.5s 重连一次；无法获得 SFTP 进度与断点续传能力。
- **仅用 ssh2 做上传/下载，wrapper 调用与任务轮询保留系统 ssh（否决）**：双连接模型与双套凭据处理并存，维护成本更高；全量替换底层即可保持上层不变。
- **使用 `ssh2-sftp-client` / `node-ssh` 等上层封装（否决）**：本质仍是 `ssh2` 的薄封装，能力受限于 SFTP 与简单 exec，无法精细控制 exec 流、keepalive、连接复用与端口转发；多一层依赖与约束。
- **改用 rsync / scp 等外部二进制（否决）**：Windows 开发机默认无 rsync；`tar.gz` 整包无法增量；scp 仍有 askpass/临时文件问题；逐文件同步数万个 `node_modules` 文件在 Windows 上 stat 开销大，而服务器端已用文件级硬链接去重解决存储问题。
- **目标机常驻 HTTP(S) 上传接口或 registry 类方案（否决）**：需目标机新增常驻服务、鉴权与开放端口，打破当前「仅 SSH 运维」的安全模型，改动面大。
- **直接采用 `ssh2@2.0.0`（否决，暂缓）**：刚发布约 11 天的新 major，缺少长期实战验证；关键运维链路先锁 1.17.0。
- **主机指纹写入本地 `known_hosts` 文件或首次连接人工确认（否决）**：本地文件不随环境/实例共享，测试实例与开发机易不一致；人工确认无法在后台发布任务中完成；持久化到 `SysDeployServer` 可随服务器配置审计。
- **逐文件 SFTP 增量同步替代整包（否决）**：复杂度高（数万文件 stat/差异计算），收益低；当前包体积（生产依赖约 72.7MB 纯 JS）SFTP 整包上传可接受。
- **允许 `ssh2` 编译原生可选依赖以换取加解密性能（否决）**：会生成 `.node` 文件，直接违反 ADR-0015 打包校验约束并破坏跨环境自包含包的可移植性。

## Consequences

- 迁移落地前，`docs/specs/v4/04-runtime-layout.md` §12 第 4 条关于 Windows 原生 OpenSSH askpass/`icacls`/`LC_SSH_TEMP_DIR`/`SSH_BIN` 的排错守则仍适用于现状实现。
- 迁移落地后，上述 Windows askpass 临时脚本与私钥临时文件/ACL 特判可删除；凭据仅在内存中用于 `ssh2` 认证。
- `ssh2` 成为 `server` 生产依赖并随自包含发布包装入（约 +1MB 解包体积）；pnpm 配置需禁用其 `install` 脚本与可选原生依赖，否则打包器「0 个 `.node`」校验会失败并中断发布。
- `ssh_executor.ts` 需自行实现并持久化 `hostVerifier` 指纹校验、连接复用与 `keepaliveInterval`、超时与输出截断、EPIPE/对端提前关闭语义，并保证与现有 `allowNonZero`、stdin 流式、`stdoutFile` 落盘及 `sanitizeOutput` 脱敏行为一致。
- `ssh2` 为单一维护者项目（`mscdex`），发布节奏约每年一次；锁定版本并在升级前执行真实服务器冒烟验证（上传、exec、SFTP、轮询、备份下载）。
- 发布包上传超时（10 分钟）与远端安装脚本（SHA-256 校验、tar 路径安全、原子 rename）契约不变；SFTP 仅替换传输通道，不改变服务端安装与切换流程。
- 下一步另起任务：先做 `ssh2@1.17.0` 前置验证（含禁用原生依赖后的纯 JS 路径与真实测试机往返），验证通过后再替换 `ssh_executor.ts` 并补充相应测试。

## 实现备注（2026-12-29）

- 已完成迁移：`server/package.json` 精确依赖 `ssh2@1.17.0`，`pnpm-workspace.yaml` 通过 `allowBuilds`（`ssh2: false`、`cpu-features: false`、`nan: false`）与 `ignoredOptionalDependencies` 禁用原生可选依赖与 `install` 脚本，依赖树 0 个 `.node`。
- `ssh_executor.ts` 已改为 `ssh2.Client` 纯 JS 直连：同目标连接复用（keepalive 15s/3 次、readyTimeout 10s、空闲 60s 关闭、超时销毁通道并剔除连接）、`runSsh`/`runSshRaw`/`runSshNode`/`openSshStream` 契约不变；新增 `uploadSshFile` 经 SFTP 上传（进度回调、远端 stat 大小校验、按偏移续传、失败重试一次、超时清理）。
- 主机指纹采用 OpenSSH 风格 `SHA256:<base64 无填充>`：首次连接通过异步 `hostVerifier` 等待 `onHostKeyLearned` 持久化成功后放行认证（fail-closed），持久化到 `sys_deploy_server.host_key_fingerprint`（`VARCHAR(128) NULL`，启动时幂等补列；条件更新仅当为空时写入并回读确认）；指纹不匹配直接拒绝且不发送凭据；`PUT /api/release/servers/:id` 在 host/sshPort 变更时自动清空并支持 `clearHostKey: true` 显式重置。
- 上传链路（发布、跨远端转推、bootstrap）已切换 SFTP；原 §12 第 4 条 Windows OpenSSH askpass/`icacls`/`LC_SSH_TEMP_DIR`/`SSH_BIN` 排错说明已替换为 ssh2 连接与主机指纹 TOFU/重置说明；新增 `scripts/test/ssh2-executor.test.mjs` 黑盒测试覆盖 exec/SFTP/TOFU/复用/超时截断。
