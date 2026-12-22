# v4 发布运行布局与脚本契约（切片 1 基线，切片 2–4 共同遵守）

本文是票 #71 切片 1 落地、切片 2–4 直接复用的**唯一运行布局、环境变量、文件 Schema 与辅助脚本契约**。所有脚本、打包模块与后端发布/切换服务实现均以此为准；如需调整，先同步改本文与脚本。

## 1. 服务器目录布局（`<env>` 严格为 `test` 或 `prod`）

设 `BASE=${RELEASE_BASE_DIR:-/opt/lingcraft}`、`STATE=${RELEASE_STATE_ROOT:-/var/lib/lingcraft}`。

```text
/opt/lingcraft/                                  # 默认 RELEASE_BASE_DIR
├── ops/                                         # 默认 DEPLOY_OPS_DIR，安装 deploy/ 目录内容：
│   ├── server/{release-apply.sh,ssl-apply.sh,ssl-cert-meta.mjs}
│   ├── nginx/*.template
│   └── systemd/*.template
└── <env>/
    ├── releases/<releaseId>/                    # 不可变版本目录（每个版本独立完整）
    │   ├── web/                                 # 前端构建产物（index.html、assets/*、version.json 等）
    │   ├── server/                              # 后端可运行根（baseDir）
    │   │   ├── package.json  app.js  app/  config/
    │   │   ├── scripts/start-prod.mjs
    │   │   ├── node_modules/                    # 扁平真实目录（0 软链、0 devDependencies、纯 JS）
    │   │   ├── .egg/                            # 目标机本地生成，绝不随包分发，绝不跨版本共享
    │   │   └── run/                             # Egg runtime dump 目录（lingcraft-app 可写）
    │   ├── deploy/                              # 随包携带的运维脚本与模板副本
    │   └── release-meta.json
    ├── current -> releases/<releaseId>          # 当前运行版本软链接，指向版本根目录（非 server/）
    ├── web-static/                              # Nginx 静态根（root 指向这里，不指向 current/web）
    │   ├── assets/                              # 跨版本增量合并的哈希资源，绝不删除旧 hash 文件
    │   ├── index.html                           # 同目录临时文件 + mv -f 原子替换
    │   └── version.json                         # 同目录临时文件 + mv -f 原子替换，no-store
    └── backups/                                 # 数据库备份（db-<env>-<YYYYMMDDHHmmss>-<taskId>.sql.gz，保留最近 20 份）

/srv/lingcraft/<env>/uploads                     # FILE_STORAGE_DIR 持久上传目录（版本目录外）
/etc/nginx/ssl/<env>/{fullchain.pem,privkey.pem} # 证书与私钥，0600 root:root（版本目录外）
/etc/nginx/conf.d/lingcraft-<env>.conf           # 环境 Nginx server 配置
/etc/lingcraft/<env>.env                         # 环境配置文件，systemd EnvironmentFile，0640 root:lingcraft-app
/var/lib/lingcraft/<env>/                        # 默认 RELEASE_STATE_ROOT/<env>（版本目录外）
    ├── switch.lock                              # flock 互斥锁文件
    ├── tasks/<taskId>.json                      # 任务状态 JSON（原子写）
    ├── events.jsonl                             # 台账事件 JSONL（追加写，每行一个 JSON 对象）
    └── logs/                                    # Egg 日志目录（systemd Environment=HOME=<该目录>，Egg 默认写 $HOME/logs/<pkg>）
```

### `current` 原子切换规则

- Linux 生产：在 `${BASE}/<env>/` 内执行 `ln -s "$BASE/<env>/releases/<target>" ".current-<taskId>.tmp"`，随后 `mv -Tf ".current-<taskId>.tmp" current`（GNU `mv -Tf` 原子替换软链接，避免 `ln -sfn` 先删后建的非原子窗口）。脚本中切换前先把 `current` 目标绝对路径 `realpath` 比对确保无路径穿越。
- 测试模式（`RELEASE_TEST_MODE=true`）：使用 Node `fs.symlinkSync(target, tmp, platform==='win32'?'junction':'dir')` 创建临时链接，Windows 下替换已有 junction 前先删除旧链接再 `renameSync`；Linux 测试同样走 Node 临时软链 + rename。
- `start-prod.mjs` 对 `--base-dir` 调用 `fs.realpathSync` 归一真实路径：通过 `current` 软链启动时，Egg manifest、模块 `baseDir` 都落在真实 `releases/<id>/server` 下，不会混用不同版本的 `.egg` 或路径缓存。

## 2. 环境变量约定

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LC_RUNTIME_ENV` | 本地 `development` | 平台运行环境角色：`development \| test \| production`。与 Egg `appInfo.env` 完全分离 |
| `EGG_SERVER_ENV` | `prod`（`start-prod.mjs` 强制兜底） | Egg 环境名，生产始终 `prod` 以加载 `config.prod.ts` |
| `NODE_ENV` | `production`（`start-prod.mjs` 兜底） | Node 环境 |
| `PORT` | 读 env 文件；测试默认 `7002`、生产默认 `7001` | 后端 HTTP 监听端口（`config.default.ts` 读取，绑定 `127.0.0.1`） |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE` | env 文件 | 数据库连接；`release-apply.sh` 从 env 文件解析给 `mysqldump` 的 `MYSQL_PWD`，绝不把密码写命令行或日志 |
| `JWT_SECRET` | env 文件 | JWT 密钥（各环境独立强随机） |
| `FILE_STORAGE_DIR` | `/srv/lingcraft/<env>/uploads` | 上传文件持久目录（版本目录外） |
| `RELEASE_BASE_DIR` | `/opt/lingcraft` | 版本、current、web-static、backups 根目录；测试可指向临时目录 |
| `RELEASE_STATE_ROOT` | `/var/lib/lingcraft` | `tasks/`、`events.jsonl`、`switch.lock` 根目录；测试可指向临时目录 |
| `RELEASE_TEST_MODE` | `false` | 为 `true` 时跳过真实 `systemctl`、`mysqldump`、`nginx -t`、`certbot`、`nginx reload` 与 HTTP 健康探测，改走本地文件/配置验证与模拟 `.sql.gz` 备份；**生产必须 `false`** |
| `DEPLOY_SECRET_KEY` | 部署 env 注入 | 加密 SSH 凭据的对称密钥（SHA-256 派生 32 字节 AES-256-GCM key），绝不进 Git |
| `DEPLOY_OPS_DIR` | `/opt/lingcraft/ops` | 固定运维脚本安装目录；后端 sudo/systemd-run/sudoers 只引用该目录下 `server/` 脚本固定路径 |
| `NODE_OPTIONS` | `--max-old-space-size=384` | systemd 模板设置，限制 1.6GiB 小内存机器单进程堆上限 |
| `EGG_TS_ENABLE` | `false`（`start-prod.mjs` 设置） | 发布包只含编译后 `.js`，关闭 Egg TS 查找以加速并避免误匹配残留 `.ts` |
| `HOME` | `/var/lib/lingcraft/<env>`（systemd 设置） | Egg 生产默认 `appInfo.root = HOME`，日志写 `$HOME/logs/<pkg>`，确保在版本目录外且运行账号可写 |

### `/etc/lingcraft/<env>.env` 解析规则

文件为 systemd `EnvironmentFile` 兼容的 `KEY=VALUE` 行（允许 `#` 注释、空行、成对单/双引号值）。`release-apply.sh` 用 Node 只读解析该文件提取 `MYSQL_*` 与 `PORT`，**不使用 shell `source`**，避免把配置内容当脚本执行；密码只注入子进程 `MYSQL_PWD` 环境变量。

## 3. 版本元数据与 Hash / 大小口径

### `<pkg>/web/version.json`（同时由打包器写入仓库构建后 `web/dist/version.json`）

```json
{
  "releaseId": "20261223-153045-a586011",
  "version": "0.1.0",
  "gitSha": "a586011",
  "dirty": false,
  "buildTime": "2026-12-23T07:30:45.000Z",
  "remark": "备注"
}
```

`version.json` **不写整包 sha256**（tar 包 hash 在压缩完成后才知道，包内无法自引用）。

### `<pkg>/release-meta.json`（位于解压后的版本根目录）

字段：`releaseId`、`version`、`gitSha`、`dirty`、`buildTime`、`remark`、`sha256`、`sizeBytes`、`createdBy?`。

- `release-meta.json.sha256`：解压目录**内容清单摘要**——对除 `release-meta.json` 自身以外全部文件，取 POSIX 相对路径排序后拼接 `` `${relPath}\t${fileSha256Hex}\n` ``，对该字符串做 SHA-256。`release-apply.sh` 校验元数据字段齐全时不重算全量依赖 hash（避免切换时数秒卡顿），远端 SHA-256 归档校验由发布/上传步骤在解压前完成。
- `release-meta.json.sizeBytes`：上述参与计算的解压文件总字节数（不是 tar.gz 大小）。
- 打包函数 `buildRelease()` 返回值 `{ releaseId, releaseDir, tarballPath, sizeBytes, sha256, meta, workDir, cleanup }` 中的 **`sizeBytes` 与 `sha256` 是 `.tar.gz` 归档文件的字节数与 SHA-256**；`meta` 与包内 `release-meta.json` 完全一致。

## 4. 任务 JSON 与台账事件 Schema

所有写盘 JSON 都经 `node -e` 脚本读取/序列化并采用「写同目录临时文件再 rename」原子替换；用户文本（operator、error 等）通过环境变量或 argv 传入，绝不拼进 shell `eval` 或 JS 源码字符串。

### `tasks/<taskId>.json`

```json
{
  "taskId": "task-01J...",
  "envKey": "test",
  "action": "publish",
  "status": "running",
  "step": "switch",
  "progress": 50,
  "logs": ["2026-12-23T07:31:00.000Z [init] ..."],
  "fromReleaseId": "20261220-101010-oldver",
  "targetReleaseId": "20261223-153045-a586011",
  "startedAt": "2026-12-23T07:30:58.000Z",
  "updatedAt": "2026-12-23T07:31:05.000Z",
  "finishedAt": null,
  "backupFile": "/opt/lingcraft/test/backups/db-test-20261223073100-task-01J.sql.gz",
  "error": null,
  "packageSha256": null
}
```

- `action`：`'publish' | 'promote' | 'switch'`。
- `status`：`'pending' | 'running' | 'success' | 'failed'`（helper 执行期间为 `running`，终态 `success`/`failed`）。
- `step`：字符串代码，取值依次为 `init`、`backup`、`preflight`、`switch`、`restart`、`health`、`done`（失败回退阶段为 `rollback`）。
- `progress`：整数 `0–100`；`logs` 保留最近 100 行；`finishedAt` 终态 ISO 时间或 `null`；`backupFile` 成功创建备份后的路径或 `null`；`error` 失败信息字符串或 `null`；`packageSha256` 为调用方传入的 tar 归档 SHA-256（未传则为 `null`）。
- `fromReleaseId` 在 `init` 阶段读取原 `current` 目标版本目录名确定（无原版本时为 `null`）。

### `events.jsonl`（每次终态追加一行 JSON）

```json
{
  "id": "task-01J...-1700000000000",
  "time": "2026-12-23T07:31:40.000Z",
  "envKey": "test",
  "action": "switch",
  "actionLabel": "版本切换",
  "releaseId": "20261223-153045-a586011",
  "previousReleaseId": "20261220-101010-oldver",
  "operator": "admin",
  "status": "success",
  "durationMs": 42000,
  "backupFile": "/opt/lingcraft/test/backups/db-test-20261223073100-task-01J.sql.gz",
  "packageSha256": null
}
```

- `action` 允许 `'publish' | 'promote' | 'switch' | 'delete' | 'ssl' | 'db-restore'`（`release-apply.sh` 写前三者；后端写 delete/ssl/db-restore 时同样遵循本 Schema）。
- `releaseId`：本次切换到的版本（`delete` 事件可为 `null`）；`previousReleaseId`：切换前版本或 `null`；`delete` 事件用可选 `releaseIds: string[]` 记录被删版本列表。
- `actionLabel`：中文展示名（`版本发布` / `跨机转推` / `版本切换`）；`status`：`'success' | 'failed'`；`durationMs`：整数毫秒；失败事件用可选 `note` 记录失败原因（成功也可写备注）。历史事件**永不因后续删除版本包而修改或删除**。

## 5. 自包含打包契约

- 模块：`server/scripts/release-packager.mjs`（同目录 `release-packager.d.mts` 提供 TS 类型声明；后端 TS 可直接 `import { buildRelease } from '../../scripts/release-packager.mjs'`）。
- CLI：`node scripts/release/build-release.mjs --out-dir <dir> [--release-id <id>] [--remark <text>] [--skip-build]`（`pnpm --filter @lingcraft/server run release:build` 是等价入口）。
- 函数签名：`buildRelease({ projectRoot, workDir?, releaseId?, remark?, build?, outDir?, createdBy? })`：
  - `workDir` 默认 `fs.mkdtemp(<projectRoot>/node_modules/.cache/lc-release-...)`（避开 Windows 非 ASCII 用户名 `os.tmpdir()` 下 `fs.cpSync` EIO / patch rename EPERM 问题；也可显式传 `workDir`），所有中间目录（`pkg/`、`stage-install/`）与临时归档都在 `workDir` 内；返回 `cleanup()` 删除整个 `workDir`（幂等）。
  - 默认 `build !== false` 执行 `VITE_APP_RELEASE_ID=<releaseId> pnpm build`；`build:false` 复用现有 `web/dist` 与 `server/dist`（仍会重写 `<pkg>/web/version.json`）。
  - 后端编译产物复制后，把 `server/app` 与 `server/config` 下所有非 `.ts` 文件（含 15 个 tegg 模块 `package.json`）按相对路径补齐；**绝不拷入** `.egg`、`uploads`、`logs`、`run`、`.env` 或任何 `.ts` 源码。
  - 生产依赖在 `<workDir>/stage-install/` 安装：写 `.npmrc`（`node-linker=hoisted`），并在 `pnpm-workspace.yaml` **追加 `nodeLinker: hoisted`**（pnpm v11 不读 `.npmrc` 的 `node-linker`，必须写 workspace yaml！）；拷入根 `package.json`、`pnpm-lock.yaml`、`patches/`、`server/package.json`、`web/package.json`。执行 `pnpm install --prod --frozen-lockfile --filter @lingcraft/server --ignore-scripts`。
  - hoisted 安装会把 lockfile 内部分 peer/其他包也 hoist 到 `<stage>/node_modules`，因此打包器用 `pnpm --filter @lingcraft/server list --prod --json --depth Infinity` 算出服务端精确生产包名集合（含 `@scope/pkg`），对 `<stage>/node_modules` 做白名单剪枝（移除 `vue`、`typescript`、`vitest` 等不在集合内的包及 `.bin`/`.pnpm`/元数据），再以 `fs.cpSync(..., { recursive: true, dereference: true })` 拷贝为 `<pkg>/server/node_modules` 真实目录，并递归校验**不存在任何 symlink**、不存在 `vitest`/`typescript`/`@eggjs/bin`/`egg-bin`、leoric patch 标记 `allowPublicKeyRetrieval` 存在。包内 Node 原生 `.node` 二进制为 0（实测后端纯 JS）。
  - 归档用纯 JS `tar` 包 `tar.create({ gzip: true, file, cwd: pkgDir, portable: true }, ['web', 'server', 'deploy', 'release-meta.json'])`：解压根直接得到 `web/`、`server/`、`deploy/`、`release-meta.json`，**无外层 `pkg/` 目录**。
  - 若指定 `outDir`：CLI/函数把 `<releaseId>.tar.gz` 复制到 `<outDir>/<releaseId>.tar.gz` 并在成功复制后清理内部 `workDir`（开发机不留归档库；调用方需保留解压目录时可自行解压到指定位置）。不传 `outDir` 时产物留在 `workDir` 由调用方通过 `cleanup()` 清理。

### `start-prod.mjs` 契约（包内 `server/scripts/start-prod.mjs`）

- 参数：`--base-dir <dir>`（默认：`scriptDir/..` 含 `app.js` 则取该目录，否则 `process.cwd()`，统一 `fs.realpathSync` 为绝对路径）、`--force-manifest`（强制重建生产 manifest）、`--gen-manifest`（仅生成 manifest 子进程模式：内部使用，也可供部署预生成调用，生成后独立退出码 0）。
- 流程：
  1. 设置 `NODE_ENV=production`、`EGG_SERVER_ENV=prod`（若未设置）、`EGG_TS_ENABLE=false`。
  2. 校验 `<baseDir>/.egg/manifest.json`：`ManifestStore.load(baseDir, 'prod', scope)` 校验版本/环境/lockfile/config 指纹通过，且 manifest JSON 文本不包含指向其他 `releases/<otherId>` 或包外绝对路径，才复用；否则用子进程（`process.execPath [script, '--gen-manifest', '--base-dir', baseDir]`，`stdio: 'inherit'`，120s 超时 kill）执行 `egg.start({ baseDir, framework: 'egg', env: 'prod', mode: 'single', metadataOnly: true })` -> `app.loader.generateManifest()` -> `ManifestStore.write(baseDir, manifest)`（`ManifestStore` 通过 `createRequire` 从 `egg` 包位置解析 `@eggjs/core` 取得，兼容 pnpm 与 hoisted 布局）后 `process.exit(0)`。子进程非 0 退出则父进程报错退出（码 1），**绝不启动 HTTP 监听**。
  3. 单进程启动：`start({ baseDir, framework: 'egg', env: 'prod', mode: 'single' })`（egg 的 `start` 即 `startEgg`，不 fork 子进程，内部含 1 个 in-process agent + 1 个 application），随后创建 `http.createServer(app.callback())` 并 `app.emit('server', server)` 挂载 Egg 的服务器事件与优雅关闭逻辑，`server.listen(PORT, '127.0.0.1')`。**只有一个 OS 业务进程**，符合 700M 内存保护限制。
  4. 监听 `SIGTERM`/`SIGINT`：先停止接收新连接并 `server.close()`，再 `await app.close()` 释放 ORM 连接池/logger，10s 兜底强退 `process.exit(0)`。不使用 `--daemon`，适配 systemd `Type=simple` 前台托管。

## 6. `release-apply.sh` 调用契约

路径：`deploy/server/release-apply.sh`（安装后为 `${DEPLOY_OPS_DIR}/server/release-apply.sh`）。要求 `set -euo pipefail`，bash 3.2+/4+/5+ 均可运行。

### 参数（全部 `--flag value` 形式）

| 参数 | 必填 | 校验 / 默认 |
| --- | --- | --- |
| `--env` | 是 | 严格 `test` 或 `prod` |
| `--release-id` | 是 | `^[A-Za-z0-9._-]{8,80}$` 且含 `..` 一律拒绝（`case *..*`） |
| `--task-id` | 否 | 同 `releaseId` 白名单规则；缺省生成 `task-<YYYYMMDDHHmmss>-<pid>`（长度 <80） |
| `--action` | 否 | `publish \| promote \| switch`，默认 `switch`（若传 `--mode deploy` 且未传 action 则 `publish`） |
| `--mode` | 否 | `deploy \| switch \| rollback`（语义兼容参数；脚本均要求 `releases/<releaseId>` 已存在） |
| `--operator` | 否 | 默认 `system`，最长 128 字符；通过 env 传给 node 写 JSON |
| `--package-sha256` | 否 | `^[0-9a-f]{64}$`（归档 tar.gz SHA-256，写入 task/event） |
| `--env-file` | 否 | 默认 `/etc/lingcraft/<env>.env`（可不存在，不存在时用进程环境变量） |
| `--health-timeout` | 否 | 正整数秒，默认 90（也可用 env `RELEASE_HEALTH_TIMEOUT_SECONDS`） |

后端调用示例（远端 SSH 或本机 `systemd-run`）：

```bash
RELEASE_BASE_DIR=/opt/lingcraft RELEASE_STATE_ROOT=/var/lib/lingcraft \
sudo -n /opt/lingcraft/ops/server/release-apply.sh \
  --env test --release-id 20261223-153045-a586011 --task-id task-abc12345 \
  --action switch --operator admin --package-sha256 <64hex>
```

### 执行步骤与进度

1. **flock 与初始化**（`init`，5）：`flock -w 60 9` 打开 `${STATE}/<env>/switch.lock`（无 flock 且 `RELEASE_TEST_MODE=true` 时降级跳过）；写初始任务 JSON（`status: running`, `step: init`, `progress: 0`）；确认 `${BASE}/<env>/releases/<releaseId>` 为真实目录（非软链逃逸）、`release-meta.json` 存在且其 `releaseId` 与目标一致、`web/index.html` 与 `web/version.json` 存在；解析 `fromReleaseId`。
2. **数据库备份**（`backup`，20）：目录 `${BASE}/<env>/backups`；文件名 `db-<env>-<YYYYMMDDHHmmss>-<taskId>.sql.gz`。真实模式：`MYSQL_PWD` 环境变量传密码，参数数组执行 `mysqldump --host=... --port=... --user=... --single-transaction --skip-lock-tables --column-statistics=0 <db>` 管道 `gzip`（失败若因 `--column-statistics` 不支持则去掉该参数重试一次，`set -o pipefail` 保证失败可捕获）；测试模式：Node `zlib.gzipSync` 写带 `-- LingCraft-OA simulated backup` 头注释的合法 gzip SQL 文件。完成后只保留最近 20 份匹配 `db-<env>-*.sql.gz` 的文件（不碰目录中其他文件）。
3. **预生成与权限准备**（`preflight`，35）：仅当存在 `server/scripts/start-prod.mjs` 时执行 `node ... --base-dir <release>/server --gen-manifest`（只生成 `.egg` 并退出，不监听端口）；`mkdir -p server/run`；非测试模式若存在 `lingcraft-app` 用户则 `chown -R lingcraft-app:lingcraft-app` 该版本 `server/.egg`、`server/run` 与 `${STATE}/<env>`。
4. **原子切链与静态更新**（`switch`，50）：原子切 `current` 到新 release；把 `releases/<id>/web/assets/`（若存在）递归增量 `cp -R` 合并进 `web-static/assets/`（绝不删除旧文件）；把 `web/index.html` 与 `web/version.json` 复制到 `web-static/` 同目录 `.tmp-<taskId>` 文件再 `mv -f` 原子替换。
5. **重启服务**（`restart`，70）：真实模式 `systemctl restart lingcraft-<env>.service`；测试模式记录跳过日志。
6. **健康检查**（`health`，85）：测试模式检查 `current` realpath 等于目标 release、`web-static/index.html` 与 `web-static/version.json` 内容匹配目标（若设 `RELEASE_TEST_FORCE_HEALTH_FAIL=true` 则强制失败供测试回滚分支）；真实模式循环（每秒一次直到超时）请求 `http://127.0.0.1:<port>/api/auth/me`，拿到非 `000` 的 HTTP 状态码（200/401 等均表示服务已监听响应）即通过。
7. **完成**（`done`，100）：任务 JSON 置 `status: success, finishedAt` 并写 `logs`，追加一行 `status: success` 事件到 `events.jsonl`。

### 失败自动回退

`trap ERR` 捕获步骤 4 之后（或切换已发生）的任何失败：先把 `step` 更新为 `rollback`，若 `fromReleaseId` 非空且目录存在，则把 `current` 切回 `releases/<fromReleaseId>`、用旧版本 `web/index.html`/`version.json`/`assets` 原子恢复 `web-static`（assets 仍只合并不删旧）、真实模式再次 `systemctl restart lingcraft-<env>.service`（并做短健康探测尽力确认恢复）；最后任务 JSON 写 `status: failed, finishedAt, error`、向 `events.jsonl` 追加 `status: failed`（`note` 写错误摘要，`releaseId` 为实际回退后版本或目标版本）并以非 0 退出。若失败发生在切换之前，同样写 `status: failed` 任务与失败事件、不改动 `current`。

## 7. Nginx / systemd 模板与 `ssl-apply.sh`

### 模板占位符（后端替换前必须先校验值，禁止拼入未校验输入）

- `lingcraft-env-http.conf.template` 与 `lingcraft-env.conf.template`（同一 HTTP 初始模板，兼容两种引用名）：
  `__DOMAIN__`（严格 FQDN）、`__PORT__`（整数端口）、`__WEB_ROOT__`（固定为 `${RELEASE_BASE_DIR:-/opt/lingcraft}/<env>/web-static`）、`__ENV_KEY__`。
  `listen 80`；`client_max_body_size 50m`；ACME `location ^~ /.well-known/acme-challenge/`（root `/var/www/letsencrypt`）；`location = /version.json` 用 `alias __WEB_ROOT__/version.json;` + `default_type application/json` + `Cache-Control: "no-store, no-cache, must-revalidate"` always；`location /assets/` `Cache-Control: "public, max-age=31536000, immutable"` always；`location = /index.html` 与 `location /` `Cache-Control: "no-cache, no-store, must-revalidate"` always；SPA `try_files $uri $uri/ /index.html`；`/api/` 与 `/files/` `proxy_pass http://127.0.0.1:__PORT__;`（**无末尾 `/`**，保留完整 URI）+ Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto + `proxy_read_timeout 120s`。
- `lingcraft-env-ssl.conf.template`：
  80 server（ACME 路径放行，其余 `return 301 https://$host$request_uri;`）+ 443 server（`listen 443 ssl http2;`，`ssl_certificate __SSL_CERT__; ssl_certificate_key __SSL_KEY__;`，TLSv1.2/TLSv1.3），根路径与反代/缓存 location 同 HTTP 模板。手动证书模式 `__SSL_CERT__=/etc/nginx/ssl/<env>/fullchain.pem`、`__SSL_KEY__=/etc/nginx/ssl/<env>/privkey.pem`；certbot 模式指向 `/etc/letsencrypt/live/<domain>/fullchain.pem` 与 `privkey.pem`。
- `lingcraft-env.service.template`：`__ENV_KEY__` 占位；`Type=simple`、`User=lingcraft-app`、`Group=lingcraft-app`、`WorkingDirectory=/opt/lingcraft/__ENV_KEY__/current/server`、`EnvironmentFile=/etc/lingcraft/__ENV_KEY__.env`、`Environment=HOME=/var/lib/lingcraft/__ENV_KEY__` 与 `NODE_OPTIONS=--max-old-space-size=384`、`ExecStart=/usr/bin/node /opt/lingcraft/__ENV_KEY__/current/server/scripts/start-prod.mjs --base-dir /opt/lingcraft/__ENV_KEY__/current/server`、`Restart=on-failure`、`RestartSec=3`、`MemoryMax=700M`、`NoNewPrivileges=true`，`After=network-online.target mysql.service`。`release-apply.sh` 在切链前已预生成 `.egg` 并授权 `run/`/日志目录给 `lingcraft-app`，因此运行期只写自身 `.egg`/`run`/外部日志目录即可。
- 本机触发约定：后端收到本机切换请求后写初始任务文件，再用受限 sudo 调起 `systemd-run --unit=lingcraft-switch-<env>-<taskId> --collect /opt/lingcraft/ops/server/release-apply.sh ...`（sudoers 仅允许 `release-apply.sh`、`ssl-apply.sh` 固定绝对路径），立即返回 `taskId`；后端重启自己前任务已由独立 systemd 单元执行。前端轮询任务接口直到 `success`/`failed`（重启断连静默重试）。

### `ssl-apply.sh` 调用契约

路径：`deploy/server/ssl-apply.sh`。参数：

- `--env <test|prod>`（必填）、`--domain <FQDN>`（必填，严格正则 `^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$`，禁任何空白/分号/花括号/斜杠）。
- `--mode <manual|certbot>`（必填）。
- manual 模式必填 `--cert-file <临时证书路径>`、`--key-file <临时私钥路径>`；每个文件大小 1B–131072B，扩展名不限但内容必须是 PEM。
- certbot 模式可选 `--email <email>`：首次申请执行 `certbot certonly --webroot -w /var/www/letsencrypt -d <domain> --non-interactive --agree-tos` +（有 email 传 `-m <email>`，否则 `--register-unsafely-without-email`，本文档明确采用这一策略）；若 `/etc/letsencrypt/live/<domain>/fullchain.pem` 已存在则执行 `certbot renew --cert-name <domain> --non-interactive` 续期。证书路径直接引用 letsencrypt live 路径（续期软链自动更新，无需复制 PEM）。
- 通用可选：`--port <int>`（默认读 env 文件 `PORT` 或 test 7002 / prod 7001）、`--env-file <path>`（默认 `/etc/lingcraft/<env>.env`）。
- 测试/安装路径覆盖 env：`SSL_BASE_DIR`（默认 `/etc/nginx/ssl`）、`NGINX_CONF_DIR`（默认 `/etc/nginx/conf.d`）、`LETSENCRYPT_LIVE_DIR`（默认 `/etc/letsencrypt/live`，测试用）、`LETSENCRYPT_WEBROOT`（默认 `/var/www/letsencrypt`）、`RELEASE_BASE_DIR`（用于 `__WEB_ROOT__` 与读取默认 env 文件端口）。测试模式（`RELEASE_TEST_MODE=true`）下还会校验证书/私钥匹配等真实 openssl 检查（manual 模式照常真实校验），但跳过 `nginx -t`/`systemctl`/`certbot` 与 `curl`，保留完整文件写入/渲染/回滚逻辑供本地测试断言。

manual openssl 校验步骤（全部通过才动线上文件）：

1. `openssl x509 -in cert -noout -checkend 86400`（至少剩余 24 小时）。
2. `openssl x509 -in cert -noout -checkhost <domain>` 并检查输出包含 `does match`（注意 OpenSSL 1.1.1 不匹配时退出码也为 0，stdout 为 `does NOT match`，绝不能只看退出码；OpenSSL 1.1.1t 不支持 `-verify_hostname`）。
3. 公钥匹配（用 DER SPKI 的 SHA-256 比较，避免 PEM 换行差异）：`openssl x509 -in cert -noout -pubkey | openssl pkey -pubin -outform DER | sha256sum` 与 `openssl pkey -in key -pubout | openssl pkey -pubin -outform DER | sha256sum`（注意：私钥提取公钥必须用 `pkey -in key -pubout` 而非 `-pubin`，`-pubin` 只接受公钥输入）。

应用与回滚：

- 先备份现有 `$NGINX_CONF_DIR/lingcraft-<env>.conf`（若存在）与 `$SSL_BASE_DIR/<env>`（若存在）到临时备份目录。
- 原子写入 `$SSL_BASE_DIR/<env>/fullchain.pem` 与 `privkey.pem`（先写同目录隐藏临时文件，`chmod 0600`、非测试 `chown root:root`，再 `mv -f`）。
- 用 Node 替换模板占位符写临时 Nginx conf 并 `mv -f` 到 `$NGINX_CONF_DIR/lingcraft-<env>.conf`；断言无残留 `__XXX__` 占位符。
- 真实模式：`nginx -t`（失败立即恢复备份 conf 与证书目录并再跑 `nginx -t`）→ `systemctl reload nginx` → `curl -k -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve <domain>:443:127.0.0.1 https://<domain>/`，HTTP 码属于 `200|204|301|302|307|308|401|403|404` 视为 HTTPS 已响应；任一失败恢复备份并 reload 后非 0 退出。
- 成功时：清理输入临时明文证书/私钥副本（`--cert-file`/`--key-file` 视为后端创建的专用临时副本），删除临时备份目录，stdout 输出一行 JSON：`{"ok":true,"envKey":...,"mode":...,"domain":...,"sslCert":...,"meta":{...}}`（`meta` 来自 `ssl-cert-meta.mjs` 解析结果；certbot 测试模式无本地 PEM 时 `meta: null`）。**私钥内容永不打印到 stdout/stderr/日志，也永不写入数据库**。

### `ssl-cert-meta.mjs`

纯 Node 内置 `crypto.X509Certificate` 实现，跨平台无外部依赖：

- ESM 导出：`parseCertificatePem(pem: string | Buffer, now?: Date): CertMeta` 与 `readCertificateMeta(certPath: string, now?: Date): CertMeta`。
- CLI：`node ssl-cert-meta.mjs <cert.pem>` -> stdout 输出格式化 JSON。
- `CertMeta` 字段：`{ subject, issuer, validFrom, validTo, expireAt, daysLeft, fingerprint256, fingerprint, serialNumber, updatedAt }`；其中 `expireAt = validToDate.toISOString()`，`daysLeft = Math.ceil((validToMs - nowMs)/86400000)`（已过期为负数），`fingerprint256` 与 `fingerprint` 均为 `cert.fingerprint256`（`AA:BB:...` 大写冒号分隔）。后端可把它持久化到 `sys_deploy_env.certMeta`（只存元数据，绝不存私钥）。

## 8. 切片 2「发布管理」只读/配置接口契约与执行模式（切片 3/4 共同遵守）

### 8.1 权限与环境角色（`PermissionService` 共享入口）

- `assertReleaseMenuPermission(user)`：`assertMenuCode(user, 'release-manage')`（admin 绕过菜单码）。
- `assertReleaseButtonPermission(user, action)`：`action ∈ publish | switchVersion | deleteVersion | manageSsl | configServer`，内部走 `assertBuiltinAppButtonPermission(user, 'release-manage', action)`（非 admin 同时校验菜单权限与 `menu:<menuId>:<action>`；admin 绕过按钮码）。
- `assertReleaseRuntimeRole(user, allowedRoles, message?)`：硬校验 `LC_RUNTIME_ENV` 在 `allowedRoles` 内，**admin 不豁免**，不满足抛 403。
- `/api/auth/login` 的 `user` 与 `GET /api/auth/me` 均含 `runtimeEnv: 'development'|'test'|'production'`。
- `GET /api/release/aggregate-versions`：菜单权限 + 仅 `development` 角色（本机角色即使 admin 也 403）。

### 8.2 本机/远端读取模式判定（`ReleaseRegistryService.isLocalTarget`）

满足任一条件即**本机文件系统模式**（直接读写本机 `RELEASE_BASE_DIR` / `RELEASE_STATE_ROOT`）：
1. `runtimeEnv !== 'development'` 且请求 `envKey` 等于本机环境（`production`→`prod`、`test`→`test`）；
2. `sys_deploy_env.serverId` 为 `NULL`（未绑定 SSH 远端目标，开发环境本地目录联调/测试模式）。

其余（`development` 角色且 `sys_deploy_env.serverId` 非空）为 **SSH 远端模式**：通过 `lib/ssh_executor.ts` 在本机 spawn OpenSSH 客户端（`shell: false`），向远端固定 `bash -s` 脚本（stdin 传入固定脚本，`shq` 转义白名单 argv 参数 `envKey` / `taskId`）调用远端 `node --input-type=commonjs -e` 只读采集脚本读取同样目录结构、`df -B1 --output=size,avail`、内存与 `systemctl is-active`，stdout 单行紧凑 JSON 返回后端组装。

`overview` 与聚合接口中**单环境 SSH 失败或目录读取异常统一降级为 HTTP 200 + `{ code: 0, data: { envKey, reachable: false, message, currentReleaseId: null, previousReleaseId: null, versions: [], events: [], serverStats: null, serviceStatus: 'unreachable', backups: [], domain, sslMode, backendPort, certMeta } }`**，不整页 500。`tasks/:taskId` 本机/远端 task JSON 与本地 `sys_deploy_job` 均无匹配时返回 404。

### 8.3 表与加密

- `sys_deploy_server`：`id, name(64), host(255), ssh_port(默认22), username(默认lingcraft-deploy), auth_type(password|key，默认key), secret_enc(TEXT nullable), remark(255，默认''), created_at, updated_at`。
  - `secret_enc`：AES-256-GCM，key = `sha256(DEPLOY_SECRET_KEY || JWT_SECRET).digest()`，12 字节随机 IV，格式 `base64url(iv).base64url(tag).base64url(cipher)`（3 段点分隔）。`DEPLOY_SECRET_KEY` 留空时用 `JWT_SECRET` 并仅 warn 一次。
  - **任何接口响应 DTO 绝不包含 `secretEnc` / 密码 / 私钥原文**，只返回 `hasSecret` 与 `secretStatus`（`'已设置' | '未设置'`）。
- `sys_deploy_env`：`env_key('test'|'prod'，唯一), server_id(nullable), domain, backend_port(test 7002/prod 7001), ssl_mode('certbot'|'manual'), cert_meta(JSON nullable，绝不存私钥), maintenance_mode(bool), created_at, updated_at`。启动幂等种子两行，默认域名 `test.lingcraft.xiegaojun.cn` / `lingcraft.xiegaojun.cn`。
- `sys_deploy_job`：`id, task_id(80，唯一), env_key(16), action(32), release_id(80 nullable), target_release_id(80 nullable), status(20), step(64 nullable), progress(int 默认0), log_text(TEXT nullable，仅留最近约200行), error(1024 nullable), operator(64 nullable), created_at, updated_at, finished_at(nullable)`。切片 3 写接口创建与更新台账；切片 2 只读任务查询合并该表与 `<stateRoot>/<env>/tasks/<taskId>.json`（文件字段优先于 DB 字段，附加 `job` 字段为 DB 台账摘要）。

### 8.4 接口路径、请求与响应 `data` 结构

统一响应信封 `{ code, message, data }`（成功 `code=0`）。所有路径均需 `release-manage` 菜单权限。

- `GET /api/release/context`：`{ runtimeEnv, currentEnvKey: 'prod'|'test'|null, envs: [EnvSummary, EnvSummary] }`（固定 test、prod 顺序）。
  `EnvSummary = { envKey, serverId: number|null, domain, backendPort, sslMode, certMeta: object|null, maintenanceMode, updatedAt }`。
- `GET /api/release/servers`：`ServerDto[]`（数组，非分页）：
  `ServerDto = { id, name, host, sshPort, username, authType: 'password'|'key', hasSecret, secretStatus: '已设置'|'未设置', remark, createdAt, updatedAt }`。
- `POST /api/release/servers`（`configServer` + 仅 `development`）：body `{ name, host, sshPort?, username?, authType?, secret?, remark? }`。
  - 校验：`name` trim 后 1–64；`host` 匹配 `^[A-Za-z0-9][A-Za-z0-9.:-]{0,254}$`（首字符字母数字、非 `-`，禁空白/分号/引号）；`sshPort` 整数 1–65535；`username` 匹配 `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`；`authType` `password|key`；`secret` ≤32KB。
- `PUT /api/release/servers/:id`（`configServer` + 仅 `development`）：部分更新；`secret` 未传或空串保留原凭据，非空重新加密；`clearSecret: true` 清除凭据。
- `DELETE /api/release/servers/:id`（`configServer` + 仅 `development`）：若被 `sys_deploy_env.serverId` 引用返回 400「请先解除环境目标绑定」，否则删除并 `data: null`。
- `POST /api/release/servers/:id/test-ssh`（`configServer` + 仅 `development`）：固定只读脚本 `printf 'ok\n'`，成功 `{ ok: true, message: 'SSH 连接成功', latencyMs }`；失败抛 502（stderr 已脱敏，不含密码/私钥）。
- `PUT /api/release/envs/:envKey`（`envKey` 仅 `test|prod`）：
  - 含 `serverId`/`backendPort`：`configServer` + 仅 `development`；`serverId` 为 null 或已存在的 `sys_deploy_server.id`；`backendPort` 整数 1–65535 且不得与另一环境端口相同（冲突 400）。
  - 含 `domain`/`sslMode`：`manageSsl`；`development` 可改 test/prod，`test`/`production` 本机角色只能改本机 envKey（跨环境 403）。`domain` 为 `''` 或严格 FQDN（`^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$`，≤253，禁端口/下划线/空白/斜杠/分号）；`sslMode` `certbot|manual`。
  - 两组同时提交时对两组权限分别校验，任一失败整批拒绝不写库。成功返回 `EnvSummary`。**本接口只保存非敏感字段，不在切片 2 触发远端证书应用；切片 3 另提供 SSL apply/renew/precheck 接口。**
- `GET /api/release/overview?env=test|prod`（`env` 非法 400；本机角色跨环境 403；缺省开发角色 `test`、本机角色本机 envKey）：`data`：

```ts
{
  envKey: 'test' | 'prod',
  reachable: boolean,
  message?: string,                    // reachable=false 时的错误摘要
  currentReleaseId: string | null,     // current 软链 realpath basename
  previousReleaseId: string | null,    // state.json.previousReleaseId 优先，否则最近成功 publish/promote/switch 事件的 previousReleaseId
  versions: Array<{
    id: string,
    meta: Record<string, unknown> | null,      // release-meta.json
    version: Record<string, unknown> | null,   // web/version.json
    remark: string | null,
    gitSha: string | null,
    buildTime: string | null,
    sha256: string | null,                    // meta.sha256（内容清单 hash）
    sizeBytes: number,                        // 目录实际字节数（30s + meta mtime 缓存）
    isCurrent: boolean,
    isPrevious: boolean,
    packageDeleted: boolean,                  // true = 已物理删除占位行（不在磁盘上，由 delete 事件台账保留）
    status: 'running' | 'available' | 'deleted',
    updatedAt: string | null,
  }>,                                  // 在盘版本按 id 倒序在前，已删除占位项追加在后
  events: Array<Record<string, unknown> & { packageDeleted: boolean }>, // events.jsonl 按 time 倒序最多 200 条（坏行跳过）；事件 releaseId 不在磁盘时 packageDeleted=true
  serverStats: {
    diskTotalBytes: number | null,
    diskFreeBytes: number | null,
    diskUsedBytes: number | null,
    memTotalBytes: number,
    memFreeBytes: number,
    memUsedBytes: number,
    loadavg: number[],
  } | null,                            // 本机 df 不可用时 disk* 为 null（前端显示「—」，不伪造数值）
  serviceStatus: string,               // releaseTestMode 时 'test-mode'，否则 systemctl is-active 或 active/inactive；离线为 'unreachable'
  backups: Array<{ file: string, sizeBytes: number, createdAt: string, mtime: string }>, // backups 下 *.sql / *.sql.gz，mtime 倒序
  domain: string,
  sslMode: 'certbot' | 'manual',
  backendPort: number,
  certMeta: Record<string, unknown> | null,   // sys_deploy_env.cert_meta（证书元数据）
}
```

- `GET /api/release/aggregate-versions`（仅 `development` 角色）：并发读取 test/prod 后合并 `versions` 并集（按 id 倒序）：
  `{ testReachable: boolean, prodReachable: boolean, versions: Array<{ id, meta: object|null, inTest: boolean, inProd: boolean, currentInTest: boolean, currentInProd: boolean, packageDeletedOnTest: boolean, packageDeletedOnProd: boolean }> }`。
  其中 `inTest`/`inProd` 表示该环境磁盘上存在可用包（未物理删除）；`packageDeletedOnTest`/`OnProd` 仅在该环境台账已知但包已删除占位时为 true。
- `GET /api/release/tasks/:taskId?env=test|prod`：`taskId` 须匹配 `^[A-Za-z0-9._-]{1,80}$` 且不含 `..`（否则 400 防路径穿越）；环境范围规则同 `overview`。合并返回 `{ taskId, envKey?, action?, status?, step?, progress?, logs?, error?, finishedAt?, ...taskJsonFields, job: JobSummary|null }`；DB 与目标 task 文件均不存在返回 404。
