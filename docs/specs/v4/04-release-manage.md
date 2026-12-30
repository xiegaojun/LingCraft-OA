# 子票 4：生产运行基座与「发布管理」内置应用

Part of v4 总 Spec（`docs/specs/v4/00-spec.md` 第 2–7 条）。必读：`GLOSSARY.md`（发布与部署段、内置应用、按钮权限）、ADR-0001、ADR-0011、ADR-0014、ADR-0015、ADR-0016、`docs/design/v4-release-manage/index.html`（可直接用浏览器打开参考交互与视觉）及 `screenshots/01~08` 截图。严格按已通过用户验收的设计稿实现 UI。

> 历史设计说明：本文件中关于 SSH 传输的历史设计要求（系统 OpenSSH、`SSH_ASKPASS` 临时脚本、`scp`/`sftp` 可执行文件传参、`StrictHostKeyChecking=accept-new` 等）已被 ADR-0021 取代。现行实现为 `ssh2@1.17.0` 纯 JS 直连 + SFTP 上传 + 主机密钥 TOFU 指纹持久化到 `sys_deploy_server.host_key_fingerprint`，接口/运行与排错口径以 `04-runtime-layout.md` §8.2/§12 与 ADR-0021 为准。

本票体量大，按 4 个纵向切片在同一 worktree 顺序推进，每片独立 commit 并跑对应测试变绿后再进入下一片；不要触碰无关业务模块。

## 切片 1：生产运行基座、自包含打包脚本与全局「新版本发布，请刷新」提示

1. **可用的后端生产启动**：
   - 当前 `server/package.json` 的 `"start": "eggctl start ..."` 不可用（`eggctl` 未安装）；改为可工作的生产启动方式，新增 `server/scripts/start-prod.mjs`（使用 `egg` 包导出的 `start` 或 `@eggjs/cluster` 单 worker 启动，显式 `env: 'prod'`、单进程模式、`workers: 1`，支持环境变量 `PORT`、`EGG_SERVER_ENV=prod`），`server/package.json` 的 `start` 改为 `node scripts/start-prod.mjs`。
   - `tsc -p tsconfig.build.json` 输出 `server/dist`（`app.js`、`app/`、`config/`）。补齐后端运行时所需非 TS 资产（所有 `server/app/module/**/package.json` tegg 模块声明，以及 `app/`、`config/` 下非 `.ts` 运行资源）到对应产物目录；确保不携带开发机 `.egg` 缓存（含 Windows 绝对路径）。生成面向生产 manifest 的方案必须实测（例如启动前由 `start-prod.mjs` 在目标机本地 `.egg` 目录生成 manifest 或让 Egg/tegg 正常 boot 扫描，排除 `.egg` 打包但保证首次启动可靠），并在本地用编译产物 + 测试库环境变量实际启动验证登录 API 可用（验证完清理临时库表/进程，绝不碰开发库数据）。`config.default.ts` 的 `hostname` 保持 `127.0.0.1`（Nginx 同源反代），生产环境通过 `/etc/lingcraft/<env>.env` 注入 `PORT`、`MYSQL_*`、`JWT_SECRET`、`FILE_STORAGE_DIR`、`LC_RUNTIME_ENV`、`DEPLOY_SECRET_KEY` 等；`FILE_STORAGE_DIR` 必须支持绝对路径（已支持）。
2. **自包含发布包构建脚本**（放根 `scripts/release/build-release.mjs` 或 `server/scripts/` 合适位置，供 CLI 与后端发布服务共同调用）：
   - 参数/输入：项目根路径、输出目录（默认 OS 临时或配置的构建暂存目录，不要留在 Git 跟踪路径）、可选 `releaseId`（默认 `YYYYMMDD-HHmmss-<gitShortSha>`）、备注等。返回产物目录、tar.gz 路径、大小、SHA-256、版本元数据。
   - 构建内容：`web/dist`（Vite 构建时通过 `define` 注入 `__APP_RELEASE_ID__` 常量，并把 `version.json` `{ releaseId, version, gitSha, dirty, buildTime }` 输出到 `web/dist/version.json`；`web/src` 有 TS 声明文件声明 `__APP_RELEASE_ID__`）+ `<pkg>/server/`（编译 JS 目录 `app.js`/`app/`/`config/` + 模块 `package.json` 与非 TS 资源 + 服务端 `package.json`）+ `<pkg>/server/node_modules`（在干净的暂存目录按仓库 `pnpm-lock.yaml` 执行 `pnpm install --prod --frozen-lockfile` 预装纯生产依赖，实测验证 `vitest`/`typescript`/`@eggjs/bin`/`egg-bin` 等 devDependencies 不在产物里，tegg 模块 `package.json` 齐全，整个包内**不含** `.egg`、日志、上传目录、源码 `.ts` 测试文件或 `.env`）。
   - 同时生成 `version.json` 与根 `release-meta.json`（releaseId、gitSha、dirty、builtAt、备注、文件清单 hash/总 sha256、包大小）；压缩为 `.tar.gz`（用 npm `tar` 包或系统 tar，跨平台可靠优先用纯 JS 依赖并更新 lockfile）。
   - 本地实际跑一次脚本产出包（体积与耗时记录到报告），验证包目录结构可在临时目录用 `node scripts/start-prod.mjs`（包内包含 `server/scripts/start-prod.mjs`）独立拉起并通过 HTTP 登录冒烟（用隔离测试库与临时上传目录）。
3. **服务端部署辅助脚本模板**（入库到 `deploy/server/`，由打包脚本一并放入包内或发布服务上传到目标机）：
   - `release-apply.sh`（执行原子切换任务，供远端 SSH 或本机 `systemd-run` 调用）：参数含环境 `test|prod`、目标 releaseId、任务 ID、模式（deploy 新上传目录 / switch 切已有目录 / rollback 自动回退内部用），从 `/etc/lingcraft/<env>.env` 或环境专属 env 文件读取配置；流程：flock 环境互斥锁 → 校验 `releases/<id>` 存在且元数据齐全 → `mysqldump` 备份到 `/opt/lingcraft/<env>/backups/`（按配置保留最近 20 份，严格参数化）→ 原子更新 `current` 软链接与静态 `index.html`/共享累加 `assets/`（注意：静态带哈希 assets 增量复制合并到 `<env>/web-assets/` 之类共享目录，只替换原子 `index.html`，防旧页面懒加载 404）→ `systemctl restart lingcraft-<env>.service` → 轮询 `http://127.0.0.1:<port>/` 或登录/健康检查直到成功（超时如 90s）→ 失败自动切回操作前 releaseId 并重启验证 → 把步骤进度、状态、日志与最终结果原子写入 `/var/lib/lingcraft/<env>/tasks/<taskId>.json` 并向 `/var/lib/lingcraft/<env>/events.jsonl` 追加一条 JSON 事件（含时间、动作类型 publish/switch、前后 releaseId、发起人、耗时、状态、DB 备份路径、失败原因）。脚本所有外部输入严格白名单校验（releaseId 正则 `^[A-Za-z0-9._-]{8,80}$`、taskId 安全字符），防 shell 注入。
   - `ssl-apply.sh`（证书/域名/Nginx 安全应用）：支持 certbot 模式（调 `certbot` 申请/续期并配置 Nginx 或输出证书路径）与 manual 模式（接收上传后的临时文件路径，openssl 校验证书/私钥公钥匹配、SAN/CN 覆盖域名、有效期未过期 → 备份旧 Nginx conf 与旧证书 → 原子写入 `/etc/nginx/ssl/<env>/` 权限 0600 root → 更新对应域名 Nginx server 块 `server_name`、证书路径与反代/缓存规则 → `nginx -t` 通过才 `systemctl reload nginx`，失败恢复备份配置并 reload）。证书私钥绝不写业务 DB，不回显到日志。
   - Nginx server 模板（放 `deploy/nginx/`）：`listen 80`/`443 ssl http2`（初始证书前 80 可访问用于 ACME 与挑战跳转）；`root` 指向环境当前静态入口；`location = /index.html` 或 HTML fallback 响应 `Cache-Control: no-cache, no-store, must-revalidate`；`location /assets/` 设 `Cache-Control: public, max-age=31536000, immutable`（从共享累加目录读取，保证新旧 hash 并存）；`location = /version.json` 设 `Cache-Control: no-store, no-cache, must-revalidate` 返回当前静态根下 `version.json`；`location /api/` 与 `location /files/` 反代到 `http://127.0.0.1:<envPort>`（带 Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto 头，`client_max_body_size 50m`，`/files` 保持反代后端以尊重软删鉴权，不直接 alias 物理目录）；SPA `try_files $uri $uri/ /index.html`。
   - systemd 模板（放 `deploy/systemd/`）：`lingcraft-test.service` / `lingcraft-prod.service`（`Type=simple`，`User=lingcraft-app` 或专用运行账号，`WorkingDirectory` 指向 `current` 下的 server 目录或启动脚本，`EnvironmentFile=/etc/lingcraft/<env>.env`，`ExecStart=/usr/bin/node .../start-prod.mjs`，`Restart=on-failure`，`MemoryMax` 保护如 700M，Node `--max-old-space-size=384` 经 `NODE_OPTIONS`）。
   - 本机切换安全触发器说明与封装：测试/生产后端收到本机「切换版本」请求时，后端写任务文件后用受限 sudo 调起 `systemd-run --unit=lingcraft-switch-<env>-<taskId> ... release-apply.sh ...`（sudoers 只允许执行固定 helper 脚本路径与固定子命令参数），立即返回 `taskId`；后端不自己改软链重启自己。提供服务端读取 `/var/lib/lingcraft/<env>/tasks/<taskId>.json` 的轮询接口，重启断连期间前端静默重试。
4. **前端全局版本提示条（切片 1 即可落地通用壳）**：
   - 新增组件（如 `web/src/components/desktop/VersionUpdateBar.vue`）挂在登录后桌面壳 `DesktopView.vue`：记录页面加载时的 `__APP_RELEASE_ID__`（开发 vite dev 模式 releaseId 为 `dev`，未生成 `version.json` 或请求 404/HTML 时静默跳过检测不报错），每 30s + `visibilitychange`/`focus` 时 `fetch('/version.json', { cache: 'no-store' })`，比对远端 `releaseId` 与当前页内嵌 ID；不同则显示在界面下方正中的浮条（位于 52px 任务栏上方，z-index 高于普通窗口内容、低于模态遮罩，样式对齐设计稿：琥珀细描边哑光实体卡、循环箭头图标、加粗标题严格为「新版本发布，请刷新」、小字「当前页面仍是旧版本代码 · 刷新前请确认当前表单已保存」、琥珀主按钮「刷新」、关闭图标）。
   - 点击「刷新」不弹二次确认，用 `URL` 构造把当前地址 searchParams `_v` 设为新 releaseId 后 `window.location.assign(url)`（整页跳转重载绕过旧 HTML）；token 在 localStorage 保持登录。关闭图标收起当前提示，10 分钟后若版本仍未刷新且页面聚焦/定时器再次检测到不一致则重新出现；组件卸载清理 timer/listener。
   - Seam B 测试：用 Playwright `page.route('**/version.json*', ...)` 拦截静态文件（这不是 mock 内部业务模块，仅模拟服务器静态版本文件变化）返回不同 `releaseId`，验证底部浮条出现、文案精确匹配、点击刷新后 URL 带上 `_v` 且重新加载，把拦截响应改回一致后浮条不再出现；请求失败（abort/404）不弹错。

## 切片 2：「发布管理」内置菜单、固定按钮、环境角色守卫、服务器配置加密存储与本机/远端台账读取 API

1. **第 14 个内置菜单与固定按钮**：
   - `SysMenu.ts` `BUILTIN_MENUS` 增加 `{ name: '发布管理', code: 'release-manage', contentType: 'builtin', sort: 50, iconType: 'element' 或 'text' 按现有合法值（选 element-icons 白名单内图标或文字图标） }`，确保启动幂等种子创建、不可删除。`MenuContent.vue` 增加 `release-manage` 分支渲染新页面组件（先建基础占位但随后切片补全完整页），前端 `types/api.ts`、`utils/menu.ts` 等内置 code 联合类型同步。
   - `fixed_buttons.ts` 为 `release-manage` 增加 5 个固定按钮：`publish`（发布，label 发布）、`switchVersion`（版本切换，label 版本切换/回退）、`deleteVersion`（物理删除版本包，label 物理删除）、`manageSsl`（SSL 配置，label SSL 配置）、`configServer`（服务器配置，label 服务器配置），action 联合类型同步；检查 `builtin_buttons.ts` 首次创建同步授权逻辑，确保新菜单有菜单权限的角色获得固定按钮权限（admin 按既有超管规则绕过按钮码）。
   - **更新全仓所有硬编码「13 个内置菜单」的 Seam A/E2E 断言与种子测试期望数组为 14**（参考 `server/test/bootstrap/*`、`server/test/menus/*`、`server/test/roles/*`、`server/test/buttons/*`、`e2e/tests/form.spec.ts` 桌面图标计数等，先 Grep `13` 相关上下文逐一核对，别误改普通数字 13）。
   - 权限保护后端 Controller：每个接口先校验 `PermissionService.assertMenuCode(user, 'release-manage')`（admin 绕过菜单码）及对应固定按钮权限码（用 `PermissionService` 共享断言入口，不手写字符串比较），再加 `LC_RUNTIME_ENV` 环境角色硬校验（从 `process.env.LC_RUNTIME_ENV` 读取，默认本地 `development`，合法值仅 `development|test|production`，非法启动报错或回退默认时明确日志；环境角色限制对 admin 同样生效）。`/api/auth/me` 或登录响应附带 `runtimeEnv`（及 releaseManage 权限已有 `buttonCodes`），前端据此显隐。
2. **运行环境角色配置项**：`server/config/config.default.ts` 增加 `runtimeEnv: process.env.LC_RUNTIME_ENV || 'development'` 与 `releaseBaseDir: process.env.RELEASE_BASE_DIR || '/opt/lingcraft'`（在 Windows 本地开发/测试可配置为 OS 临时目录）、`releaseStateRoot: process.env.RELEASE_STATE_ROOT || '/var/lib/lingcraft'`、`deploySecretKey: process.env.DEPLOY_SECRET_KEY || ''` 等，写入 `config.prod.ts` 环境变量读取规范与 README 环境变量表。
3. **服务器与环境配置加密存储**：
   - 新增 Leoric 模型表（随 `realm.sync()` 自动建表，放合适新 tegg 模块 `server/app/module/release/` 并含 `package.json` `{ "eggModule": { "name": "release" } }`）：
     - 部署服务器表（如 `sys_deploy_server`）：`id`、名称 `name`、SSH 主机 `host`、SSH 端口 `sshPort`（默认 22）、连接账号 `username`（引导可用 root，常规用 `lingcraft-deploy`）、认证类型 `authType`（`password|key`）、加密凭据 `secretEnc`（AES-256-GCM 加密：key 由 `DEPLOY_SECRET_KEY` 经 SHA-256 派生 32 字节；若本地未配 `DEPLOY_SECRET_KEY`，用 `JWT_SECRET` 派生并在文档注明生产必配独立 `DEPLOY_SECRET_KEY`；格式 `iv.tag.cipher` base64，接口**永不返回 `secretEnc`**，只返回 `hasSecret: true`，更新时不传 secret 保持原值）、部署目录前缀/备注、时间戳。
     - 环境目标配置表（如 `sys_deploy_env`）：`envKey` 唯一（`test`/`prod` 两行，种子默认创建 test/prod 记录，默认 domain 可初始为空或由部署配置写入）、`serverId` 关联、`domain`、`backendPort`（默认 test 7002/prod 7001）、`sslMode`（`certbot|manual`）、证书元数据 `certMeta` JSON（issuer、expireAt、daysLeft、fingerprint、updatedAt，不存私钥！）、`maintenanceMode` 布尔、时间戳。环境目标初始化允许默认值，后端 API 修改 SSH/端口/绑定服务器受 `configServer` + `runtimeRole==='development'` 限制；修改 `domain`/`sslMode` 走 SSL 应用接口受 `manageSsl` 权限（本地角色只能改本机 `envKey===runtimeEnv`，开发角色可改 test/prod）。
   - 安全校验：禁止把任意未登记 host 拼进命令（防 SSRF/命令注入）；SSH 参数全部通过数组参数传给 `ssh`/`scp`/`sftp` 可执行文件（`child_process.spawn(cmd, args, { shell: false })`），绝不把用户输入拼进 shell 字符串。密码认证通过临时 `SSH_ASKPASS` 脚本文件（权限 0600，脚本只读环境变量 `LC_SSH_PASS`，密码仅存在于子进程 env 与内存）+ `SSH_ASKPASS_REQUIRE=force` + `DISPLAY` 非交互执行，执行完立即删除临时脚本，密码不写磁盘日志/不落命令行参数；密钥认证写服务器配置的私钥到受控临时文件 0600（用完删除）或用预存密钥路径，`BatchMode=yes` + `StrictHostKeyChecking=accept-new`。提供 `POST /api/release/servers/:id/test-ssh` 测试连接。
4. **版本列表与部署台账读取（事实在各服务器）**：
   - 提供只读接口：
     - `GET /api/release/overview?env=test|prod`：返回该环境当前运行版本（远端读 `current` 软链目标 releaseId + 该目录 `release-meta.json`/`version.json`，本机直接读文件系统）、各版本包列表（遍历 `<releaseBase>/<env>/releases/` 目录 + 元数据、是否 current、是否上一版本、目录大小 `du` 或文件统计、SHA-256 短指纹、包状态 `deleted` 由台账推导）、部署台账事件列表（读 `<releaseState>/<env>/events.jsonl` 最近 N 条倒序，包已删的标 `packageDeleted: true`）、服务器磁盘/内存/服务状态（`df -P`、`free -b`、`systemctl is-active`）与数据库最近备份列表（读备份目录文件名/大小/mtime）。
     - 开发环境角色下另有聚合接口（如 `GET /api/release/aggregate-versions`）：通过 SSH 分别读取 test 与 prod 服务器的本机版本目录/台账，返回每个版本包「测试机是否有 / 生产机是否有 / 哪个环境当前在用」并集视图供跨机转推选择。若某台远端暂时 SSH 不可达，返回该环境 `reachable:false` 与错误说明，另一台仍正常展示（不整页 500）。
     - 本地读取路径（当 `runtimeEnv` 为 test 或 prod 且请求查询本环境时，或开发环境本机模拟目录时）直接读本地 `releaseBaseDir`/`releaseStateRoot`；开发环境角色查询 test/prod 远端时走 SSH 执行只读采集脚本（脚本固定路径部署，或安全内联固定字符串命令不接受任意参数拼接）。
   - 任务状态查询接口：`GET /api/release/tasks/:taskId?env=test|prod`（读远端或本地 `/var/lib/lingcraft/<env>/tasks/<taskId>.json`，不存在 404，返回步骤、进度、状态、日志尾部、结果与错误字段）。
   - 切片 2 用 Seam A 覆盖：菜单/按钮权限码（无菜单 403、无按钮 403、环境角色非 development 调服务器配置接口 403 且 admin 也 403）、配置加解密往返与接口不回传密文/明文、临时 `RELEASE_BASE_DIR`/`RELEASE_STATE_ROOT` 目录下构造若干版本目录与 `events.jsonl` 后 `overview` 返回正确的 current/大小/已删除标记与磁盘信息、台账任务文件读取。

## 切片 3：发布/转推、版本切换、物理删除、SSL 与备份/恢复后端编排

1. **发布新版本（仅开发角色 + `publish`）**：
   - `POST /api/release/publish`：body `{ envKey: 'test'|'prod', remark?, packagePath?: 可选 }`（正常从开发本地触发构建）。创建 `sys_deploy_job`（或落盘任务记录 + DB 记录，统一返回 `taskId`）后立即异步在后台执行（不阻塞 HTTP 响应），服务端按环境加互斥锁（同环境同时只允许一个进行中任务，冲突返回 409）：
     a) 调切片 1 自包含打包脚本本地构建（全局构建互斥防并行跑 `pnpm build`），记录每个阶段进度与日志到任务存储（任务日志可落 `<releaseState>/jobs/<taskId>.log` 或 DB MEDIUMTEXT 定期追加，防超请求体，任务查询接口返回最近日志尾部与步骤数组）；
     b) 本地构建完计算包 SHA-256，经 OpenSSH `scp`/`sftp` 上传到目标机临时上传区（如 `/tmp/lingcraft-upload-<taskId>.tar.gz` 或 `/opt/lingcraft/<env>/incoming/` 可写目录），SSH 执行固定远端部署脚本：校验 SHA-256 → 解压到 `releases/<releaseId>`（原子先解到临时目录再 rename）→ 删除中转 tar.gz（开发机也删临时构建目录，不留归档库）→ 触发与切换相同的备份/切链/重启/健康检查流程（由远端 helper 脚本执行，远端任务文件记录进度，开发端后台任务轮询远端 task 状态回写到本地任务记录供前端轮询，也可前端直接带 env 查询远端 task）→ 若失败远端 helper 自动切回原版本并在台账记录 failed。
2. **跨机转推已有版本包（仅开发角色 + `publish`）**：
   - `POST /api/release/promote`：body `{ sourceEnv: 'test'|'prod', targetEnv: 'test'|'prod', releaseId }`（source≠target）。源服务器须存在该未删除版本包。实现不依赖开发机归档库：可通过 SSH 让源服务器生成该 release 目录的 tar.gz 流（`ssh ... tar -czf - -C releases <id>`）经开发后端管道直接流给目标服务器的 `tar -xzf -` 或暂存目标机 `/tmp/<taskId>.tar.gz`（注意跨平台 Windows 中转实现：先下载到开发机 OS 临时文件再上传目标机，完成后立即删除临时文件即可——业务上不在开发机留存归档库，瞬时临时文件即传即删可接受，文档写清），再在目标机走与部署一致的备份/切链/健康检查与台账记录。
3. **版本切换 / 回退（三环境角色均可，受 `switchVersion` 权限）**：
   - `POST /api/release/switch`：body `{ envKey, releaseId, confirmNoDbRollback: boolean }`（`confirmNoDbRollback !== true` 返回 400 要求确认数据库不回滚）。权限与环境角色规则：开发角色可操作 test/prod 任一；test/prod 本机角色**只能操作本机 `envKey === runtimeEnv`**（跨环境返回 403）。候选包必须存在于目标机本地 `releases/` 且未标记物理删除。
   - 执行：开发角色走 SSH 在目标机通过 `systemd-run` 或 `nohup` 脱离 SSH 会话启动固定 `release-apply.sh`（systemd-run 优先，保证即使 SSH 会话断开重启也不影响脚本）；本机角色直接在本地写初始任务文件后通过受限 sudo `systemd-run` 调起本机 `release-apply.sh`（测试环境可通过 `RELEASE_TEST_MODE=true` 配置跳过真实 `systemd-run`/`systemctl`/`mysqldump`，用真实的文件软链切换与台账写入逻辑 + 可控模拟健康检查，保证 Seam A/B 在 Windows 本机可完整验证 API、权限、并发锁、文件切换、回退分支与台账！生产环境 `RELEASE_TEST_MODE` 必须 false）。立即返回 `{ taskId }`；前端轮询任务接口直到 success/failed。
4. **物理删除版本包（三环境均可，受 `deleteVersion` 权限）**：
   - `POST /api/release/versions/delete`（或 DELETE 接口）：body `{ envKey, releaseIds: string[] }`。本机角色只能操作本环境，开发角色可操作 test/prod；每个 `releaseId` 严格正则校验（禁止 `..`、斜杠、符号链接）。目标机上删除前逐个检查：非 `current` 当前运行版本（含对目标软链接 `realpath` 比对）、非进行中任务锁定版本；若有违规整批拒绝（或逐项返回拒绝原因，本票定：**任一所选包含当前运行版本或非法路径则整批 400 不删**，更安全易测，提示具体版本）。全部校验通过后才物理 `rm -rf` 真实目录（脚本内 `realpath` 确认直接位于对应 `releases/` 下且不是软链），向 `events.jsonl` 追加 `delete` 事件（记录删除的版本 id 列表、操作人、时间、释放空间估算），**绝不触碰数据库、uploads、SSL、backups 目录**。历史 `overview` 合并台账将已删包标为 `packageDeleted: true` 或从可用包列表剔除但仍可在「含已删除台账」里显示历史。
5. **SSL 配置与证书上传应用（三环境均可，受 `manageSsl` 权限；本机角色只能本环境）**：
   - `POST /api/release/ssl`（JSON body：域名、模式、manual 模式证书与私钥文本内容或上传文件内容字符串，限大小如证书 ≤64KB/私钥 ≤64KB）：后端先校验域名合法格式（防 Nginx 配置注入，域名仅允许 `[a-zA-Z0-9.-]` 且每段合法）与 PEM 基本形态（禁换行外可疑 Nginx 指令文本拼入；写证书文件而非拼进配置内容），上传到目标机临时文件（权限 0600）后调 `ssl-apply.sh`（远端经 SSH 执行 sudo 固定脚本；本机经受限 sudo 调本机脚本；测试 `RELEASE_TEST_MODE` 下用真实本地文件写入到临时目录 + 证书解析/生成自签测试夹具校验逻辑，不调用真 nginx）。成功后把非敏感证书元数据（issuer、到期日、剩余天数、指纹、sslMode、domain）保存到 `sys_deploy_env`（**绝不保存私钥**），返回更新后的元数据。`POST /api/release/ssl/renew`（certbot 续期）与 `GET /api/release/ssl/precheck`（证书/Nginx/环境预检与 DNS A 记录查询比对目标 host：Node `dns.promises.resolve4(domain)` 检查是否含目标公网 IP，返回解析结果供 UI 提醒）。本机临时上传的明文 PEM 用完立即清理。
6. **环境预检/初始化、数据库备份列表与恢复**：
   - 环境预检接口（SSH 执行固定只读检查脚本返回 Node/pnpm 或 node、mysql、nginx、systemd 服务、目录权限、磁盘剩余、内存、安全组外网端口不可本机查但返回监听端口）供 UI 展示。
   - 备份列表已在 overview；下载备份接口（流式返回 gzip 文件，鉴权 `manageSsl` 或专用权限复用 `configServer`/`manageSsl` 清晰注明——按菜单权限 + 相应按钮校验）与物理删除备份接口；「从备份恢复数据库」独立接口 `POST /api/release/db/restore`：**仅开发环境角色 + `configServer` 权限**，body 必须包含 `backupFile`（严格白名单文件名正则）与 `confirmDomain`（必须等于该环境当前配置 `domain`，否则 400），备份恢复前先对当前库做一次安全快照，恢复过程由 helper 脚本在维护/停写窗口执行并健康检查。Seam A 测权限/环境角色/confirmDomain 错误拒绝与路径白名单，不对测试基线库做破坏性真恢复（测试模式验证文件与台账状态）。
7. Seam A 覆盖切片 3：在 `RELEASE_TEST_MODE=true` + 临时 `RELEASE_BASE_DIR`/`RELEASE_STATE_ROOT` 下用真实版本目录（含小 dummy `version.json`/meta、可执行 symlink）测：发布/切换/删除的状态流转、同环境并发互斥 409、跨环境角色操作他人环境 403（即使 admin）、`confirmNoDbRollback` 缺失 400、删当前版本整批 400 且目录仍在、删非当前版本后目录消失且 `events.jsonl` 追加 delete 事件、`../` 路径拒绝、台账合并显示 `packageDeleted`、SSL 域名校验与非法字符拒绝、私钥不落 `sys_deploy_env`、DB 恢复域名确认不符 400。

## 切片 4：「发布管理」前端界面（按已验收设计稿实现）与 Seam B

1. 按 `docs/design/v4-release-manage/` 高保真设计稿与 `--lc-*` 令牌实现 `web/src/views/release/ReleaseManageView.vue`（必要时拆子组件放 `web/src/views/release/components/`）：哑光实体卡片、1px 描边、琥珀主按钮配 `--lc-ink` 文字、树/表格 hover 用令牌，不硬编码 hex 色值（确保票 1 的新令牌棘轮通过；若票 1 尚未合并，遵守只用 `--lc-*` 令牌原则）。
2. 功能与设计稿一致：
   - 开发视角：页签「测试环境」「生产环境」「服务器与证书」；测试/生产本机视角：页签「本机版本（测试/生产环境）」「SSL 证书配置」。顶部角色胶囊显示 `当前实例：开发环境 / 测试环境 / 生产环境`（从 `/api/auth/me` 的 `runtimeEnv` 取）。
   - 每个环境页：当前运行版本卡片（releaseId、备注、git sha/branch、构建/上线时间、域名、SHA-256 短指纹、systemd/运行状态 badge，开发角色显示「构建并发布新版本」「部署已有版本包（跨机转推）」两按钮，本机角色显示「切换到指定版本」引导按钮）；4 个 KPI 卡（磁盘用量与 <3GB 警示、内存与 Swap、后端端口与独立库、最近数据库备份）；版本列表（搜索版本号/git/备注、状态筛选、复选框——当前运行版本与已删除包禁用勾选，行内状态 badge「运行中」「可切换」「上一回退版本」「包已物理删除」+「dirty」标记，显示部署方式/时间/操作人、完整包/去重增量大小、操作：行内「切换到该版本」「物理删除」「台账」，当前行显示「当前运行中」且物理删除禁用；工具栏「已选 N 项」「批量物理删除」禁用态与磁盘剩余提示）。
   - 弹窗/抽屉与原型一致：
     - 发布弹窗：分段切换「本地打新包发布 / 部署已有版本包」，新包模式选目标环境卡（测试/生产，生产带「谨慎」标签）+ 备注输入 + 6 项预检说明 + 数据库不覆盖警告；已有包模式从聚合版本列表选另一台服务器存在而目标未运行的包并提示 SHA-256 一致转推不重新编译。点开始后切到进度弹窗视图（步骤列表、进度条、轮询 `GET /api/release/tasks/:taskId` 实时日志、可「后台继续收起」并在页面上方/角落提供重新打开进行中任务入口）。
     - 切换确认弹窗：当前版本 → 目标版本对比卡、切换前备份/独立任务/健康检查/失败回滚 4 项说明、数据库不回滚红/琥珀警告与必勾选确认框（未勾确认禁用确认按钮）。
     - 物理删除弹窗：待删包列表（上一回退版本黄色 tag 提醒）、预计释放空间与硬链接说明、当前运行版本已锁定说明、确认勾选（未勾禁用）、危险色「永久物理删除」；成功后刷新版本列表与台账。
     - 台账抽屉：当前/所选部署事件详情、时间线各阶段、备份路径、日志（查看历史事件时展示事件元数据 + 若有关联 taskId 拉取任务详情）。
   - 服务器与证书页：测试/生产子切换（本机角色固定本环境且无切换器、无 SSH 连接卡与初始化按钮）；SSL 卡支持「Certbot 自动证书 / 手动上传证书」切换，手动模式支持文件选择读取 `.crt/.pem`/`.key` 文本或粘贴（文件 input `type=file` accept `.crt,.pem,.key,.txt` + 只读回显文件名/大小，提交时传内容字符串给后端），展示当前证书元数据（颁发者/到期日与天数/指纹/模式）与 DNS 检测结果（域名未指向目标 IP 时 amber 提示）；预检卡展示节点/MySQL/Nginx/systemd/持久上传目录/内存调优状态；数据库备份表支持下载、物理删除与「从备份恢复」（开发角色 + 权限可见，弹窗要求输入域名确认）。
3. Seam B（真实后端测试库 + 测试环境配置 `RELEASE_TEST_MODE=true` 和临时 `RELEASE_BASE_DIR`/`RELEASE_STATE_ROOT`；后端测试启动配置支持这些环境变量，测试 setup 通过辅助接口或预置临时目录夹具准备版本数据，遵循不 mock 内部模块/接口的原则）：
   - 管理员可见「发布管理」图标并打开窗口；开发角色下可打开测试/生产版本列表看到预置版本、当前版本禁用删除勾选。
   - 版本切换：选择非当前版本 → 弹确认窗（未勾确认禁用按钮，勾选后确认）→ 真实后端测试模式完成切换并写台账 → 当前运行版本变为目标版本，且底部出现「新版本发布，请刷新」提示（测试可通过后端在测试模式下同步更新一个本地可访问的版本状态文件或 mock `version.json` 静态响应配合）。
   - 物理删除：选 2 个非当前版本删除 → 确认后从列表可切换集合消失、台账历史仍在；尝试当前版本由 API 直接返回 400（Seam A 已覆盖）。
   - SSL 页切换手动上传证书模式、文件选择/输入回显、非法域名或 SAN 不匹配在后端真实返回错误时展示错误提示。
   - 非 `publish`/`switchVersion` 按钮权限用户（创建角色仅授 `release-manage` 菜单权限）打开后看不到发布按钮与切换/删除/配置按钮，直接调用后端对应 API 返回 403（可用 Seam A 覆盖 API 403，Seam B 断言 UI 隐藏）。

## 文档同步

同步更新 `README.md`（新增第 14 内置应用「发布管理」、固定按钮与环境角色矩阵、生产构建/启动命令、自包含打包与部署目录结构、`LC_RUNTIME_ENV`/`DEPLOY_SECRET_KEY`/`RELEASE_BASE_DIR` 等环境变量、Nginx 缓存头与 `/version.json` 契约）、`GLOSSARY.md`（实现后的内置应用固定按钮说明如需）、相关 ADR 实施备注。`implementation-status.md` 的合并记录由编排者统一回填。
