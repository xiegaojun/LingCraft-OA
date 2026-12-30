# 子票 5：阿里云 Ubuntu 环境引导、双环境上线、组织人员导入与端到端发布/切换验收

Part of v4 总 Spec（`docs/specs/v4/00-spec.md` 第 1–7、14 条）。本票依赖子票 1–4 合并并通过本地构建与相关测试后，由编排者直接执行（服务器变更真实环境，需谨慎、先备份、逐项验证）。凭据通过环境变量/临时 SSH_ASKPASS 脚本传递，**绝不写入仓库、文档、日志、命令输出或 GitHub issue 正文**。

> 历史记录说明：本文「临时 `SSH_ASKPASS` 脚本」为当时一次性部署操作的历史描述，现行 SSH 通道已由 ADR-0021 改为 `ssh2@1.17.0` 纯 JS 直连（凭据仅内存使用、不落临时脚本/私钥文件，主机指纹 TOFU 持久化到服务器配置），现行操作与排错以 ADR-0021 及 `04-runtime-layout.md` §8.2/§12 为准。

## 已实测目标环境基线

- 服务器 `139.224.240.11`：Ubuntu 24.04.2 LTS x86_64，内核 6.8，2 vCPU，内存 1.6 GiB，已有 4.0 GiB Swap（当前使用 0），40GB 系统盘已用约 6.5G、可用约 31G。
- 初始状态：监听仅 22（sshd）与本机 systemd-resolve 53；`openssl`、`ufw`（inactive）、`systemctl` 存在；无 Node/npm/pnpm/MySQL/Nginx/Docker/Certbot；`/opt`、`/srv` 为空。
- 域名 DNS 已实测：`lingcraft.xiegaojun.cn` 与 `test.lingcraft.xiegaojun.cn` A 记录均解析到 `139.224.240.11`。
- 网络注意：若阿里云安全组未放行 80/443，在 Nginx 监听后从外网测试仍不通时需用户在阿里云控制台开放；先尝试，失败给出精确指引，不擅自停掉其他安全项。

## 实施步骤

1. **服务器基础环境安装（root 引导一次）**：
   - `apt-get update`，DEBIAN_FRONTEND=noninteractive 安装：`mysql-server`（Ubuntu 24.04 官方源 MySQL 8.0 系列）、`nginx`、`certbot`、`python3-certbot-nginx`、curl、rsync、ca-certificates、gnupg、ufw、openssl、git（按需）。
   - 安装 Node 22 LTS（x64 官方二进制 tar.xz 或 NodeSource，选国内可达稳定的源；实测 `node -v` >= 22.18），corepack 启用 pnpm（固定与仓库兼容的版本，用于部署辅助，不在服务器跑项目 build/install）。
   - 创建低权限系统用户：运行用户 `lingcraft-app`（运行两个业务后端，禁止登录 shell）与部署用户 `lingcraft-deploy`（SSH 登录 + sudoers 白名单脚本），生成 `lingcraft-deploy` 的 SSH 密钥对（私钥只在开发机受控位置加密保存或供本次验证使用，公钥写入 `/home/lingcraft-deploy/.ssh/authorized_keys` 权限 700/600）。
   - 建立目录与权限：`/opt/lingcraft/{test,prod}/{releases,backups}`、`/srv/lingcraft/{test,prod}/uploads`、`/var/lib/lingcraft/{test,prod}/tasks`、`/etc/nginx/ssl/{test,prod}`，属主按 helper 脚本要求设置（上传目录归 `lingcraft-app` 可写）；编写并安装版本内 `deploy/server/` 的 helper 脚本与 `/etc/sudoers.d/lingcraft-release`（权限 0440，`visudo -c` 校验通过才启用），仅允许 `lingcraft-deploy`（以及本机业务后端经专用 helper 包装用户触发时）执行固定路径脚本。
2. **MySQL 低内存调优与安全隔离**：
   - 配置 `/etc/mysql/mysql.conf.d/zz-lingcraft.cnf`：`bind-address=127.0.0.1`、`character-set-server=utf8mb4`、`collation-server=utf8mb4_unicode_ci`、`innodb_buffer_pool_size=128M`、`innodb_log_buffer_size=16M`、`max_connections=50`、`table_open_cache=400`、`thread_cache_size=8`、`performance_schema=OFF`、`skip-log-bin`；重启 MySQL 验证 `mysqladmin ping` 与版本/排序规则。
   - 建独立数据库与最小权限账号（密码强随机生成，存于 `/etc/lingcraft/test.env` 与 `/etc/lingcraft/prod.env`，权限 0600 root 或受限读取，注意 `lingcraft-app` 需能读 EnvironmentFile 时设置组权限 0640）：测试库如 `lingcraft_test`、生产库 `lingcraft_prod`，各建独立 DB 用户并只 `GRANT` 对应库权限。`utf8mb4` / `utf8mb4_unicode_ci`。
3. **环境隔离 env 文件、JWT、部署密钥**：
   - 生成 `/etc/lingcraft/test.env` 与 `/etc/lingcraft/prod.env`：各自独立 `PORT`（7002/7001）、`MYSQL_HOST=127.0.0.1`/`PORT`/`USER`/`PASSWORD`/`DATABASE`、各自强随机 `JWT_SECRET`（初始迁移若沿用快照 admin 以外用户密码哈希即可，JWT secret 各环境独立）、`FILE_STORAGE_DIR=/srv/lingcraft/<env>/uploads`、`LC_RUNTIME_ENV=test|production`（注意映射值规范：`development` / `test` / `production`，与代码严格一致）、各自 `DEPLOY_SECRET_KEY`、`RELEASE_BASE_DIR=/opt/lingcraft`、`RELEASE_STATE_ROOT=/var/lib/lingcraft`、`NODE_OPTIONS=--max-old-space-size=384`、`EGG_SERVER_ENV=prod`。配置 `vm.swappiness=10` 持久化（sysctl.d）。
4. **初始组织与人员主数据导入（两库各一份）**：
   - 先在本地开发机把本地开发库备份（`mysqldump`）并导出**部门 + 部门负责人 + 用户 + 用户部门关系**四部分主数据快照（保留原 ID、username/name/phone/email/idCard/status/deptIds/primaryDeptId/password_hash；不导本地 3 个测试表单/视图/业务记录/测试附件）。
   - 对每个目标环境：先用首个自包含发布包启动一次后端，让 `willReady` 与模型同步把元数据表与内置菜单/固定按钮种子建好（含 `release-manage`），停服务；灌入清洗并转换时间格式（ISO/`DATETIME`）且 collation 为 `utf8mb4_unicode_ci` 的组织人员数据（在已加固 PK/自增/索引结构下导入，`SET FOREIGN_KEY_CHECKS` 不用于掩盖冲突，导入后校验行数：部门数、用户数、`sys_user_dept` 关系数与主部门一致性；`sys_user` 的 `AUTO_INCREMENT` 大于 max(id)；`admin` 账号的密码哈希替换为对应环境独立强随机密码的 bcrypt 哈希，其余 1.19 万导入用户保持原密码哈希可直接用原密码登录；保证至少存在「总部」根部门，若导入自带部门树已含根节点按其结构；内置菜单/角色种子如被覆盖则重新跑启动种子幂等补齐 `release-manage` 等内置菜单，随后重启后端确认健康）。
   - 将每个环境的 `admin` 初始强随机密码仅保存在服务器受控位置（或只展示一次在最终给用户的消息中），私下告知用户并建议首登修改；绝不写入 GitHub 评论或文档。
5. **首个自包含版本部署与 systemd/Nginx 上线**：
   - 本地用已实现的打包脚本产出首个版本包，分别推送到 test 与 prod 的 `releases/<releaseId>`，生成正式 manifest（在 Linux 目标机本地生成，路径为 Linux 路径），配置 `/etc/lingcraft/<env>.env`、安装 `lingcraft-test.service`/`lingcraft-prod.service` 并启动，`systemctl enable` 开机自启，验证 `127.0.0.1:7001` 与 `7002` 均 active。
   - 配置两个 Nginx server 块（HTTP 80 先配 `server_name`、静态根、SPA fallback、`index.html`/`version.json` no-store、`/assets/` immutable、`/api`/`/files` 反代对应端口、`client_max_body_size 50m`），`nginx -t` 后启动/重载 Nginx。
   - 从外部（本机）测试 `http://lingcraft.xiegaojun.cn` 与 `http://test.lingcraft.xiegaojun.cn` 是否 200：若通，立即用 `certbot --nginx`（或 webroot）为非交互申请两个域名证书（自动续期 timer 确认开启）并启用 HTTPS 跳转（配置 Certbot 管理的 SSL 路径，同时保证我们 `ssl-apply.sh` 与 Nginx 模板对证书路径约定兼容）；若 80 被云安全组拦截导致 ACME 失败，先用自签/临时证书把 443 配通并明确告知用户去阿里云安全组放行 80/443 后再一键跑 Certbot（不伪造已验证 HTTPS）。
   - 配置 UFW：先 `ufw allow 22/tcp`（并确认当前 SSH 会话不断），再 `ufw allow 80/tcp`、`ufw allow 443/tcp`，`ufw --force enable`，确认 3306 与 7001/7002 公网不可达。
   - 安装并配置开发机本地运行实例（或引导源实例）的环境角色为 `development`，将其「发布管理 → 服务器与证书」中 test/prod 的 SSH 目标、`lingcraft-deploy` 密钥、域名、后端端口预配置好（测试该实例可通过 SSH 免密连到服务器部署账号并读取真实台账）。
6. **端到端验收清单（全部有实测证据）**：
   - 外部浏览器访问两个域名 HTTPS 正常（证书有效、SAN 匹配域名、HTTP 自动跳 HTTPS）；登录 `admin`（强随机密码）成功，看到第 14 个内置菜单「发布管理」。
   - 部门树显示导入的部门总数、用户数正确；用户列表分页秒开，搜索/按部门筛选 P95 达标；表单/选人控件下拉 DOM 有界。
   - 发布管理在测试/生产本机打开只能做本机切换、物理删除、SSL 配置（不显示发布新包与 SSH 配置）；开发环境角色的实例打新包发布到 test 成功（历史保留两版，台账记录 publish）。
   - 在测试环境用「切换到该版本」回退到上一版本再切回新版，验证 `current` 变化、`version.json` 变化、在另一已打开的测试环境浏览器页面上 ≤35 秒出现「新版本发布，请刷新」浮条且点击刷新拿到新版本。
   - 发布到生产走「测试已有版本包原样转推/部署」，验证生产当前版本与 SHA-256 一致；生产做一次回滚验证成功（注意 Q18：回退不回滚数据库）。
   - 服务器内存/Swap/磁盘稳定，双环境同时请求无 OOM 重启；记录重启次数为 0 与资源占用数据。
7. **收尾安全**：
   - 确认本机任务用的临时 `SSH_ASKPASS` 文件全部删除，仓库内无密码/私钥文件（`git status` 与 grep 校验），未 push Git、未动 `main`。
   - 提醒用户在阿里云控制台确认 22 来源限制建议与轮换此前在对话中明文发过的 root 密码（密码修改由用户确认后执行）。
