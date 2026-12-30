# v4 发布运行布局与脚本契约（切片 1 基线，切片 2–4 共同遵守）

本文是票 #71 切片 1 落地、切片 2–4 直接复用的**唯一运行布局、环境变量、文件 Schema 与辅助脚本契约**。所有脚本、打包模块与后端发布/切换服务实现均以此为准；如需调整，先同步改本文与脚本。

## 1. 服务器目录布局（`<env>` 严格为 `test` 或 `prod`）

设 `BASE=${RELEASE_BASE_DIR:-/opt/lingcraft}`、`STATE=${RELEASE_STATE_ROOT:-/var/lib/lingcraft}`。

```text
/opt/lingcraft/                                  # 默认 RELEASE_BASE_DIR
├── ops/                                         # 默认 DEPLOY_OPS_DIR，安装 deploy/ 目录内容：
│   ├── server/{release-apply.sh,ssl-apply.sh,ssl-cert-meta.mjs,db-restore.sh}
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

### `<pkg>/web/version.json`（构建时由 Vite 插件写入 `web/dist/version.json`，打包器只读并合并进包内副本；评审后修订见 §10.9）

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

字段：`releaseId`、`version`、`gitSha`、`gitBranch`（打包时 `git rev-parse --abbrev-ref HEAD` 分支名，失败回退 `'unknown'`）、`dirty`、`buildTime`、`remark`、`sha256`、`sizeBytes`、`createdBy?`。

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
7. **完成**（`done`，100）：先追加一行 `status: success` 事件到 `events.jsonl` 提交台账，再把任务 JSON 置 `status: success, finishedAt`（终态任务文件是提交标记：前端一旦轮询到 `success`，台账事件与切换结果必定已落盘；失败分支同样先写 failed 事件再写 failed 任务文件）。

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

其余（`development` 角色且 `sys_deploy_env.serverId` 非空）为 **SSH 远端模式**：`lib/ssh_executor.ts` 使用 npm 包 `ssh2@1.17.0` 纯 JS 客户端（禁用 `cpu-features`/`nan` 可选原生依赖，打包后 0 个 `.node`）直连，密码/私钥仅在内存中用于认证，不调用本机 OpenSSH、不落临时私钥/askpass 脚本；同一目标（host + port + username + 认证方式 + 凭据摘要 + 期望指纹）复用单条 SSH 连接（keepalive 15s / 最多 3 次、握手 readyTimeout 10s、空闲 60s 自动关闭，连接 error/close 时剔除），同一连接可承载多条 exec / SFTP 通道。主机密钥在 KEX 阶段按 TOFU 校验（OpenSSH 风格 `SHA256:<base64 无填充>`，对 host key blob 做 SHA-256）：首次连接先 await `onHostKeyLearned` 将指纹持久化到 `sys_deploy_server.host_key_fingerprint`（持久化失败即拒绝连接、绝不发送凭据），后续连接必须与已存指纹一致，不匹配时拒绝并提示人工核对/重置。向远端固定 `bash -s` 脚本（stdin 传入固定脚本，`shq` 转义白名单 argv 参数 `envKey` / `taskId`）调用远端 `node --input-type=commonjs` 只读采集脚本读取同样目录结构、`df -B1 --output=size,avail`、内存与 `systemctl is-active`，stdout 单行紧凑 JSON 返回后端组装；发布包/初始化部署包上传改经 SFTP（进度回调、远端 stat 大小校验、远端已有部分按偏移续传、失败重试一次），不再使用 `cat >` 管道整包流。

`overview` 与聚合接口中**单环境 SSH 失败或目录读取异常统一降级为 HTTP 200 + `{ code: 0, data: { envKey, reachable: false, message, currentReleaseId: null, previousReleaseId: null, versions: [], events: [], serverStats: null, serviceStatus: 'unreachable', backups: [], domain, sslMode, backendPort, certMeta } }`**，不整页 500。`tasks/:taskId` 本机/远端 task JSON 与本地 `sys_deploy_job` 均无匹配时返回 404。

### 8.3 表与加密

- `sys_deploy_server`：`id, name(64), host(255), ssh_port(默认22), username(默认lingcraft-deploy), auth_type(password|key，默认key), secret_enc(TEXT nullable), host_key_fingerprint(VARCHAR(128) nullable，ADR-0021 主机密钥 TOFU 指纹，空表示尚未学习), remark(255，默认''), created_at, updated_at`。
  - `secret_enc`：AES-256-GCM，key = `sha256(DEPLOY_SECRET_KEY || JWT_SECRET).digest()`，12 字节随机 IV，格式 `base64url(iv).base64url(tag).base64url(cipher)`（3 段点分隔）。`DEPLOY_SECRET_KEY` 留空时用 `JWT_SECRET` 并仅 warn 一次。
  - **任何接口响应 DTO 绝不包含 `secretEnc` / 密码 / 私钥原文**，只返回 `hasSecret` 与 `secretStatus`（`'已设置' | '未设置'`）。
  - `host_key_fingerprint` 为公开主机指纹（OpenSSH 风格 `SHA256:<base64 无填充>`）：`ServerDto` 暴露 `hostKeyFingerprint`（未学习时为 `null`）；首次连接学习成功后由条件更新（仅当库中指纹为空且 host/ssh_port 未变）写入并回读确认，并发已写成不同指纹则拒绝连接。`PUT /api/release/servers/:id` 在 `host` 或 `sshPort` 实际变更时自动清空指纹，并支持 `clearHostKey: true` 显式重置（服务器合法重装换 key 后人工恢复）。旧库启动时由 `app_bootstrap` 幂等补列 `host_key_fingerprint VARCHAR(128) NULL`。
- `sys_deploy_env`：`env_key('test'|'prod'，唯一), server_id(nullable), domain, backend_port(test 7002/prod 7001), ssl_mode('certbot'|'manual'), cert_meta(JSON nullable，绝不存私钥), maintenance_mode(bool), created_at, updated_at`。启动幂等种子两行，默认域名 `test.lingcraft.xiegaojun.cn` / `lingcraft.xiegaojun.cn`。
- `sys_deploy_job`：`id, task_id(80，唯一), env_key(16), action(32), release_id(80 nullable), target_release_id(80 nullable), status(20), step(64 nullable), progress(int 默认0), log_text(TEXT nullable，仅留最近约200行), error(1024 nullable), operator(64 nullable), created_at, updated_at, finished_at(nullable)`。切片 3 写接口创建与更新台账；切片 2 只读任务查询合并该表与 `<stateRoot>/<env>/tasks/<taskId>.json`（文件字段优先于 DB 字段，附加 `job` 字段为 DB 台账摘要）。

### 8.4 接口路径、请求与响应 `data` 结构

统一响应信封 `{ code, message, data }`（成功 `code=0`）。所有路径均需 `release-manage` 菜单权限。

- `GET /api/release/context`：`{ runtimeEnv, currentEnvKey: 'prod'|'test'|null, envs: [EnvSummary, EnvSummary] }`（固定 test、prod 顺序）。
  `EnvSummary = { envKey, serverId: number|null, domain, backendPort, sslMode, certMeta: object|null, maintenanceMode, updatedAt }`。
- `GET /api/release/servers`（**菜单权限 + `configServer` 按钮权限 + 仅 `development` 运行角色**，否则 403）：`ServerDto[]`（数组，非分页）：
  `ServerDto = { id, name, host, sshPort, username, authType: 'password'|'key', hasSecret, secretStatus: '已设置'|'未设置', hostKeyFingerprint: string|null, remark, createdAt, updatedAt }`。
- `POST /api/release/servers`（`configServer` + 仅 `development`）：body `{ name, host, sshPort?, username?, authType?, secret?, remark? }`。
  - 校验：`name` trim 后 1–64；`host` 匹配 `^[A-Za-z0-9][A-Za-z0-9.:-]{0,254}$`（首字符字母数字、非 `-`，禁空白/分号/引号）；`sshPort` 整数 1–65535；`username` 匹配 `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`；`authType` `password|key`；`secret` ≤32KB。
- `PUT /api/release/servers/:id`（`configServer` + 仅 `development`）：部分更新；`secret` 未传或空串保留原凭据，非空重新加密；`clearSecret: true` 清除凭据；`host` 或 `sshPort` 实际变更时自动清空 `hostKeyFingerprint`，`clearHostKey: true` 显式重置主机指纹。
- `DELETE /api/release/servers/:id`（`configServer` + 仅 `development`）：若被 `sys_deploy_env.serverId` 引用返回 400「请先解除环境目标绑定」，否则删除并 `data: null`。
- `POST /api/release/servers/:id/test-ssh`（`configServer` + 仅 `development`）：固定只读脚本 `printf 'ok\n'`，成功 `{ ok: true, message: 'SSH 连接成功', latencyMs }`；失败抛 502（stderr 已脱敏，不含密码/私钥）。
- `PUT /api/release/envs/:envKey`（`envKey` 仅 `test|prod`；评审后修订为**仅连接字段接口**）：
  - 请求体只要包含 `domain` 或 `sslMode` 键（即使同时传 `serverId: null`），在菜单权限校验之后**立即返回 400**「域名与证书模式须通过 SSL 应用接口校验并应用到服务器后生效，请调用 /api/release/ssl/apply」，不写库。
  - 仅允许提交 `serverId` / `backendPort`（含未知字段或两者皆无返回 400）：要求 `configServer` + 仅 `development`（否则 403）；`serverId` 为 null 或已存在的 `sys_deploy_server.id`；`backendPort` 整数 1–65535 且不得与另一环境端口相同（冲突 400）。
  - 成功返回 `EnvSummary`。域名与证书模式只能通过 `/api/release/ssl/apply`（或 `/ssl/renew`）校验并应用到服务器后生效。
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
    sizeBytes: number,                        // 目录逻辑字节数（30s + meta mtime 缓存）
    exclusiveBytes: number,                   // 按 (dev,ino) 跨版本引用计数得到的独占字节（30s TTL 缓存；已删除占位为 0）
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
    swapTotalBytes: number | null,      // Linux /proc/meminfo SwapTotal，非 Linux 或读取失败为 null
    swapFreeBytes: number | null,       // Linux /proc/meminfo SwapFree，非 Linux 或读取失败为 null
  } | null,                            // 本机 df 不可用时 disk* 为 null（前端显示「—」，不伪造数值）
  serviceStatus: string,               // systemctl is-active 真实 stdout（如 'active'/'inactive'/'failed'）；测试模式无真实读数时 'test-mode'；读数为 null/空串时 'unknown'；不可达时 'unreachable'（绝不从软链推断）
  backups: Array<{ file: string, sizeBytes: number, createdAt: string, mtime: string }>, // backups 下 *.sql / *.sql.gz，mtime 倒序
  domain: string,                      // 优先 <stateRoot>/<env>/ssl-meta.json 的 domain，其次 sys_deploy_env
  sslMode: 'certbot' | 'manual',       // 优先 ssl-meta.json，其次 sys_deploy_env
  backendPort: number,
  certMeta: Record<string, unknown> | null,   // 优先 ssl-meta.json 元数据，其次 sys_deploy_env.cert_meta
  dbName: string | null,               // 顶层非敏感库名：本机 MYSQL_DATABASE 或 /etc/lingcraft/<env>.env 校验后的库名（不含账号密码）
}
```

- `GET /api/release/aggregate-versions`（仅 `development` 角色）：并发读取 test/prod 后合并 `versions` 并集（按 id 倒序）：
  `{ testReachable: boolean, prodReachable: boolean, versions: Array<{ id, meta: object|null, inTest: boolean, inProd: boolean, currentInTest: boolean, currentInProd: boolean, packageDeletedOnTest: boolean, packageDeletedOnProd: boolean }> }`。
  其中 `inTest`/`inProd` 表示该环境磁盘上存在可用包（未物理删除）；`packageDeletedOnTest`/`OnProd` 仅在该环境台账已知但包已删除占位时为 true。
- `GET /api/release/tasks/:taskId?env=test|prod`：`taskId` 须匹配 `TASK_ID_PATTERN = ^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$`（长度 8–80、首字符字母数字，否则 400 防路径穿越）；环境范围规则同 `overview`。合并返回 `{ taskId, envKey?, action?, status?, step?, progress?, logs?, error?, finishedAt?, ...taskJsonFields, job: JobSummary|null }`；磁盘 task JSON 字段覆盖顶层同名 DB 字段，并在读取时同步 `sys_deploy_job`（**不把已是 `success` 的 DB 行回退为 failed/running**）；DB 与目标 task 文件均不存在返回 404。

## 9. 切片 3 写接口契约（切片 4 前端逐字段对接）

### 9.1 通用约定

- 路径前缀 `/api/release`，所有接口先校验 `release-manage` 菜单权限（`assertReleaseMenuPermission`），再按下表校验固定按钮权限（`assertReleaseButtonPermission`）与环境角色/范围硬校验（admin 不豁免环境角色限制）。
- 统一响应信封 `{ code, message, data }`，成功 `code=0`（HTTP 200）。同步参数错误返回 HTTP 400 / `code=400`；权限或环境角色拒绝 403；环境已有进行中任务 409；任务或备份不存在 404；内部未预期错误 500（不外泄堆栈）。
- **`releaseId` / `taskId` 统一正则**：`^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$`（`TASK_ID_PATTERN`，长度 8–80，首字符字母数字）且不得包含 `..`、`/`、`\`。与 `release-apply.sh` 及各 root wrapper 参数白名单一致。
- **本机角色范围**：`runtimeEnv === 'test'` 只能操作 `envKey === 'test'`，`runtimeEnv === 'production'` 只能操作 `envKey === 'prod'`，跨环境一律 **403**。唯一例外（ADR-0017「推送生产」）：`test` 角色持有 `publish` 按钮权限时可调用 `POST /promote`，且仅允许 `sourceEnv: 'test', targetEnv: 'prod'`；并可读取 `GET /tasks/:taskId?env=prod`（仅限本实例 `sys_deploy_job` 中存在同 `taskId`、`envKey: 'prod'`、`action: 'promote'` 记录的任务，其余生产任务与生产概览/版本列表/台账/备份/写操作仍 403）。`development` 可操作 test/prod（发布/恢复/预检额外限定仅 `development`）。
- **本机目标 vs 远端 SSH 目标**：沿用第 8.2 节 `isLocalTarget`——本机角色且 `envKey` 为本机环境，或 `sys_deploy_env.serverId` 为 NULL 时为**本地文件系统目标**；`development` 角色且 `serverId != null` 为 **SSH 远端目标**。
- **异步任务接口约定**：`/switch`、`/publish`、`/promote`、`/db/restore` 完成同步参数校验、目标包存在性检查与互斥锁登记后立即返回 `data: { taskId: string }`，不在 HTTP 请求内等待构建或切换完成。前端轮询 `GET /api/release/tasks/:taskId?env=<目标envKey>`（建议显式传 `env`；省略 `env` 时后端会按本地 `sys_deploy_job` 反查目标环境，本机角色仍受本机范围 403 限制；测试角色推送生产产生的 `promote` 任务按 `env=prod` 轮询属上述 ADR-0017 例外）。建议每 1.5–2s 轮询，`status === 'success' | 'failed'` 停止；目标机重启断连期间静默重试。
- `GET /tasks/:taskId` 返回合并对象：`{ taskId, envKey, action, status, step, progress, logs: string[], error: string|null, fromReleaseId?, targetReleaseId?, startedAt?, updatedAt?, finishedAt?, backupFile?, packageSha256?, job: JobSummary|null }`。磁盘/远端 `tasks/<taskId>.json` 字段覆盖本地 DB 行同名字段，并在读取时顺带回写 `sys_deploy_job`（不回退已为 `success` 的 DB 行）；任务 JSON 到达终态时后端同时释放内存互斥锁。`action` 取值 `'publish' | 'promote' | 'switch' | 'db-restore' | 'bootstrap'`；`status` 为 `'pending' | 'running' | 'success' | 'failed'`；`progress` 为 0–100 整数；`logs` 为字符串数组（构建阶段后端写中文进度行，切换脚本写带时间戳步骤行）。

### 9.2 接口总表与请求/响应 `data`

| 方法与路径 | 菜单之外所需固定按钮 | 环境角色 / 范围 | 请求参数 | 成功 `data` |
| --- | --- | --- | --- | --- |
| `POST /api/release/switch` | `switchVersion` | development 可 test/prod；test/production 仅本机 envKey | JSON `{ envKey, releaseId, confirmNoDbRollback: true }` | `{ taskId }` |
| `POST /api/release/publish` | `publish` | **仅 `development`**（admin 不豁免） | JSON `{ envKey, remark?: string }`（remark trim 后 ≤120，默认 `''`） | `{ taskId }` |
| `POST /api/release/promote` | `publish` | development 可 test/prod；**test 仅允许 `sourceEnv: 'test', targetEnv: 'prod'`**（ADR-0017）；production 403 | JSON `{ sourceEnv: 'test'|'prod', targetEnv: 'test'|'prod', releaseId, confirmNoDbRollback: true }` | `{ taskId }` |
| `POST /api/release/versions/delete` | `deleteVersion` | development 可 test/prod；test/production 仅本机 envKey | JSON `{ envKey, releaseIds: string[] }`（1–100 个，不可重复） | `{ deletedCount: number, envKey }` |
| `POST /api/release/ssl/apply` | `manageSsl` | development 可 test/prod；test/production 仅本机 envKey（本机角色**允许**调本接口） | JSON `{ envKey, mode: 'certbot'|'manual', domain, certPem?, keyPem? }` | `{ ok: true, certMeta, domain, sslMode, dnsCheck }` |
| `GET /api/release/ssl/dns-check` | 无（仅需菜单权限） | development 可查 test/prod；test/production 仅本机 envKey | query `?env=test|prod`（必填） | `{ domain, expectedHost: string|null, expectedIps: string[], resolvedIps: string[], matched: boolean, error?: string }` |
| `POST /api/release/ssl/renew` | `manageSsl` | development 可 test/prod；test/production 仅本机 envKey | JSON `{ envKey, domain? }`（domain 缺省用环境已配置域名） | `{ ok: true, certMeta }`（测试模式由 wrapper 返回 400） |
| `GET /api/release/ssl/precheck` | 无（仅需菜单权限） | development 可查 test/prod；test/production 仅本机 envKey | query `?env=test|prod`（必填） | `{ dnsCheck, certMeta: object|null, items }` |
| `POST /api/release/precheck` | `development` 角色需 `configServer`；test/production 角色无需按钮码 | development 可 test/prod（且需 `configServer`）；test/production 仅本机 envKey（跨环境 403，admin 不豁免） | JSON `{ envKey }` | `{ ok: boolean, envKey, items: Array<{ key: string, label: string, ok: boolean, detail: string, level: 'ok'|'warn'|'fail' }> }` |
| `POST /api/release/bootstrap` | `configServer` | **仅 `development`**（admin 不豁免） | JSON `{ envKey, serverId? }` | `{ taskId }`（`sys_deploy_job.action = 'bootstrap'`） |
| `GET /api/release/backups/download` | `manageSsl`（固定选定，不与 `configServer` 共用） | development 可 test/prod；test/production 仅本机 envKey | query `?env=test|prod&file=<备份文件名>` | 二进制文件流（非 JSON 信封）：`Content-Type: application/gzip`（`.sql` 为 `application/octet-stream`），`Content-Disposition: attachment; filename="<name>"` |
| `POST /api/release/backups/delete` | `manageSsl`（同上固定按钮） | development 可 test/prod；test/production 仅本机 envKey | JSON `{ envKey, files: string[] }`（1–100 个，不可重复） | `{ deletedCount: number }` |
| `POST /api/release/db/restore` | `configServer` | **仅 `development`** | JSON `{ envKey, backupFile, confirmDomain }` | `{ taskId }` |

### 9.3 各接口同步校验与错误语义

1. **`switch`**：
   - `confirmNoDbRollback !== true`（含未传、false）400「请确认数据库不随版本自动回滚」。
   - 目标 `releases/<releaseId>` 必须真实存在且不是符号链接（远端经 SSH 检查）；不存在 400「目标版本包不存在或已被删除」。已在 `current` 的版本允许重复切换（幂等重部署）。
   - 互斥冲突 409「该环境已有正在执行的发布/切换任务」。异步执行由 `release-apply.sh` 完成备份→切链→健康检查→失败自动回退，事件 `action: 'switch'`。`confirmNoDbRollback` 只确认程序版本回退不回滚数据库，不会执行任何数据库回滚。
2. **`publish`**：
   - 统一本地自动构建：请求体含非空 `packagePath`（或非字符串非 null）同步返回 **400**「当前版本发布统一使用本地自动构建，不支持外部 packagePath 参数」。
   - 远端目标要求已绑定存在的 `serverId`、已配置 `domain` 与合法 `backendPort`，且远端 `<opsDir>/local-switch.sh` 已存在（缺失 400，提示先做服务器初始化）。本地 `serverId=null` 目标直接部署到本机 `RELEASE_BASE_DIR`。
   - **磁盘阈值预检（加锁与建任务之前同步执行）**：目标 `releases/` 剩余空间须 ≥ `config.release.minFreeBytes`（默认 `3 GiB = 3221225472`，环境变量 `RELEASE_MIN_FREE_BYTES` 覆盖，每次请求动态读取）；本地用 `fs.statfsSync` 最近已存在目录、远端经 SSH statfs 获取，低于阈值或无法读取时同步 **400**「目标服务器磁盘剩余空间不足 3GB 或无法确认…」（错误含当前可用量与最低要求），不登记任务、不占锁。
   - 同一时刻只允许一个本地 `pnpm build`：已有本地构建任务时立即 409「已有正在进行的本地构建任务」。同一目标环境已有进行中任务时 409。
   - 任务步骤：`buildRelease` **不在后端模块顶层 import**，只在开发角色后台任务内通过 `await import(pathToFileURL(path.join(projectRoot, 'server', 'scripts', 'release-packager.mjs')).href)` 动态加载；`projectRoot` 由 `findSourceProjectRoot()` 查找（必须同时含 `pnpm-workspace.yaml` 与 `server/scripts/release-packager.mjs`，**绝不回退到编译后生产包路径**）；`workDir` 为 `<projectRoot>/node_modules/.cache/lc-deploy-jobs/<taskId>`。
   - 本地目标：把 `built.releaseDir` 复制到 `releases/.tmp-<taskId>` 后原子 rename 为 `releases/<releaseId>`（同名不可变目录已存在则任务 failed，不覆盖）；随后调用 `local-switch.sh` wrapper `{ action: 'publish', releaseId, taskId, operator }` 完成备份/切链/重启/健康检查/回退。
   - 远端目标：tar.gz 经 SFTP 上传到 `<releaseBase>/incoming/<taskId>.tar.gz`（`uploadSshFile`：SFTP 进度回调映射 60→70 节流上报、上传后 stat 校验远端大小、已有部分包按偏移续传、失败重试一次），远端固定 Node 脚本校验 SHA-256 与归档安全后解到 `releases/.tmp-<taskId>` 再 rename（脚本内清理 incoming tar，后端 `finally` 另以部署账号 `runSshRaw` 执行 `rm -f -- <incoming>` 兜底，`allowNonZero: true` 不判失败），再调远端 `local-switch.sh`。
   - 无论成功或失败，`finally` 均执行 `built?.cleanup?.()`（异常吞掉）并删除任务 `workDir`（父目录为空时一并删除），**开发机不残留 `.tar.gz` 归档库**。`remark` 超长、envKey 非法同步 400，不建后台任务。
3. **`promote`**（含 ADR-0017 测试环境推送生产）：
   - `sourceEnv === targetEnv` 400；`confirmNoDbRollback !== true` 400；源环境无此未删包 400；目标环境互斥冲突 409。
   - 环境角色：`development` 按原规则转推；`test` 仅允许 `sourceEnv: 'test', targetEnv: 'prod'`，其它组合 403「测试环境实例仅允许将本机版本包推送到生产环境」；`production` 403（控制器与服务层双重校验，admin 不豁免）。
   - 不重新编译，不改写源 `release-meta.json`。目标已存在同名包时跳过传输直接以 `action: 'promote'` 走目标切换流程。`development` 且两端均本地时 `fs.cpSync(..., { dereference: true })` 复制目录到 `.tmp-<taskId>` 后 rename。**`test` 角色同机推送**（源 test → 目标 prod 均为本机目标）由同步 root wrapper `promote-install.sh --env prod`（stdin `{ sourceEnv: 'test', releaseId, operator }`，见 §10.11）校验源目录并排除 `server/.egg`、`server/logs`、`server/run` 后原子安装到 `prod/releases/<id>`，随后调用 `local-switch.sh --env prod` 执行既有的生产库备份/切链/重启/健康检查/失败自动回滚与台账记录（任务 `action: 'promote'`，台账标签沿用「跨机转推」）。两端远端且为同一物理服务器（同 `serverId` 或同 host:sshPort）时远端直接 `fs.cpSync`；不同远端服务器时源机 `tar -czf - -C <srcReleaseDir> .` 拉流到开发机任务专用临时目录再经 SFTP 上传目标机（`uploadSshFile` 进度回调 40→55 + 上传后 stat 大小校验），远端脚本校验 tar SHA-256 一致后解压，并在 `finally` 立即删除开发机临时 tar 与远端 `.incoming` 包（开发机只存在瞬时中转文件，绝不建归档库）。台账/事件 `action: 'promote'`。
4. **`versions/delete`**（评审后统一走 `version-delete.sh` wrapper + 环境互斥锁）：
   - 非数组/空数组/>100/重复/非法 id 400；本机目标后端先做轻量检查（目录存在、非软链、`realpath` 在 `releases/` 内、非 `current` 版本）→ 400「部分版本目录不存在」或「当前运行版本 xxx 不可删除」。
   - **与发布/切换共享 `acquireEnvTaskLock` 环境互斥锁**（冲突 409，`finally` 释放）。后端**绝不**在 Node 进程内 `fs.rmSync` 版本目录，也不拼远端删除脚本。
   - 本机测试模式 `bash version-delete.sh --env <envKey>`、本机真实 `sudo -n <opsDir>/version-delete.sh --env <envKey>`、远端 `sudo -n <opsDir>/version-delete.sh --env <envKey>`（SSH stdin 传 JSON `{ releaseIds, operator }`），同步等待 60s。wrapper 内部 `flock -n`（冲突退出码 3 / status 409）、正则/软链/current/realpath/30 分钟内进行中任务（匹配 `releaseId` 或 `targetReleaseId` → 409）保护、追加 `events.jsonl` `action: 'delete'` 事件。
   - 后端成功返回 `{ deletedCount, envKey }`；wrapper 非 0 或 `{ ok:false }` 按 `body.status`（409/400）否则退出码（3→409、2→400）映射为对应 HTTP 错误。`overview` 会把已删项合并进 `versions` 为 `{ packageDeleted: true, status: 'deleted', exclusiveBytes: 0, isCurrent: false }`。
5. **`ssl/apply` 与 `ssl/dns-check`**：
   - `domain` 严格匹配纯域名正则 `^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$`（≤253 字符，无端口/协议/下划线/空白/分号），非法 400。
   - `mode === 'manual'`：`certPem`、`keyPem` 必填字符串且各 ≤128KB（131072 字符），含 PEM 标记。后端先用 Node `crypto` 校验：`new crypto.X509Certificate(leaf)`（失败 400「证书格式无效」）；`x509.publicKey` 与 `crypto.createPublicKey(keyPem)` 的 SPKI DER `Buffer.compare === 0`（不一致 400「证书与私钥不匹配」）；`x509.checkHost(domain)` 为真（否则 400「证书不包含当前绑定域名 SAN/CN」）；剩余有效期须满足 `validToMs - Date.now() >= 86_400_000`（不足 24 小时或已过期 400，文案含 `24`）。
   - 所有模式统一调用 `ssl-run.sh` wrapper（stdin `{ mode: 'manual'|'certbot', domain, certPem?, keyPem? }`，本机测试 `bash` + SSL 临时目录 env、本机真实 `sudo -n`、远端 SSH `sudo -n`），后端**不再直接调 `ssl-apply.sh`**，也不向远端写临时 PEM 目录（临时文件由 wrapper 0700 mktemp + trap 清理）。
   - `certMeta` 字段：`{ subject, issuer, validFrom, validTo, expireAt (ISO), daysLeft, fingerprint256, fingerprint, serialNumber, updatedAt (ISO), mode, ... }`。**绝不保存或返回 `keyPem`/`certPem`/`secretEnc`**。成功后以 wrapper 落盘的 `<stateRoot>/<env>/ssl-meta.json` 为准更新 `sys_deploy_env.domain`、`sslMode`（`manual|certbot`）和 `certMeta` 非敏感缓存（不手工伪造 meta 字段），并向 `events.jsonl` 追加 `action: 'ssl'`、`status: 'success'` 事件（wrapper/helper 写入），返回 `{ ok: true, certMeta, domain, sslMode, dnsCheck }`。
   - `releaseTestMode=true` 且本机目标：`ssl-run.sh` 调 `ssl-apply.sh` 测试分支，证书与私钥写入 `<SSL_BASE_DIR>/<env>/fullchain.pem` 与 `privkey.pem`（测试默认 `SSL_BASE_DIR=<releaseStateRoot>/.test-ssl`），并写 `<releaseStateRoot>/<env>/ssl-meta.json`，不执行真实 nginx/certbot/reload；manual 有效期 ≥24h 仍由后端与 openssl 双重校验。
   - wrapper 失败时不更新 `sys_deploy_env` 成功缓存，按 wrapper `status` / 退出码返回 400/409/500（SSL 服务默认失败回退 HTTP 状态 400）。
   - SSL 应用与续期均占用环境互斥锁（与进行中的发布/切换互斥），冲突 409。
   - `ssl/dns-check`：`dns.promises.resolve4(domain)` 设 5s 超时，ENOTFOUND/超时返回 `resolvedIps: []` 与 `error` 字段而不抛 500。`expectedHost` 为 `sys_deploy_env.serverId` 对应 `sys_deploy_server.host`（未绑定服务器时为 `null`）；`expectedIps` 为 `expectedHost` 解析结果并并入 `<stateRoot>/host-public-ip`（或 `<stateRoot>/<env>/host-public-ip`）文件非空 IP；`matched = expectedIps.length > 0 && expectedIps.some(ip => resolvedIps.includes(ip))`。
6. **`precheck`**：菜单权限必检；`LC_RUNTIME_ENV === 'development'` 时额外要求 `configServer` + development 角色；`test`/`production` 角色只校验菜单权限 + `assertEnvOperationScope(envKey)`（跨环境 403，admin 不豁免）。本机采集 `collectLocalPrecheckItems`（真实临时目录可写性、Node 版本、`statfs` 磁盘剩余 ≥ `minFreeBytes`、内存、端口配置、持久目录位于版本目录外等）；远端通过 SSH 执行固定只读 `REMOTE_PRECHECK_NODE` 脚本。测试模式下 systemd / ops 脚本缺失等项 `level` 为 `'warn'`、`detail` 含 `'测试模式未探测真实 systemd 服务'`，不影响 `ok`；`items` 中无 `level === 'fail'` 时 `ok: true`。
7. **备份下载/删除**：
   - `file` / `files[]` 文件名正则 `^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$` 且不含 `..`、路径分隔符（长度 ≤200）。路径穿越 400；下载不存在 404。
   - 删除备份先整批校验全部文件名合法、存在、非软链且 realpath 在 `backups/` 内，然后才 `unlink`，绝不触碰 `releases/`。
8. **`db/restore`**：
   - 仅 `development` + `configServer`（test/production 角色 admin 也 403）。
   - `backupFile` 过白名单且必须存在于该环境 `backups/`；`sys_deploy_env.domain` 为空 400「环境域名尚未配置」；`confirmDomain` 非空字符串且严格等于当前 `domain`（否则 400「确认域名不匹配」）。
   - 走环境互斥锁异步执行，任务 `action: 'db-restore'`。调用新增 helper `deploy/server/db-restore.sh`（安装路径 `${DEPLOY_OPS_DIR}/server/db-restore.sh`）：
     - `RELEASE_TEST_MODE=true`：生成恢复前模拟安全快照 `backups/db-<env>-<ts>-pre-<taskId>.sql.gz`（合法 gzip SQL），追加 `events.jsonl` 的 `action: 'db-restore'`、`status: 'success'` 事件与任务 success JSON，**不连接、不 DROP、不清空任何数据库**。
     - 真实模式：读取 `/etc/lingcraft/<env>.env`（Node 逐行解析，不 source），先 `mysqldump | gzip` 做真实安全快照（失败立即中止），再在维护窗口用 `mysql` 参数数组 + `MYSQL_PWD` 导入指定 `.sql`/`.sql.gz` 备份，最后健康检查 `/api/health`；后端只调用 `db-restore-run.sh` wrapper（stdin `{ backupFile, taskId, operator }`），由其内部以 `systemd-run` 或 detached 子进程执行 `db-restore.sh`，后端**绝不直接 spawn `sudo systemd-run`**。本切片不在后端自动开启/关闭 `maintenanceMode` 字段，前端可在恢复前后提示维护窗口状态。
9. **`ssl/renew`**：`manageSsl` + `assertEnvOperationScope(envKey)`；取 body.domain（非空时校验 FQDN）或环境已配 `domain`；占用环境互斥锁调 `ssl-run.sh` `mode: 'renew'`（本机测试同样走 wrapper，wrapper 在测试模式返回 `{ ok:false, status:400, error:'测试模式不执行真实 Certbot 续期' }` → HTTP 400）。成功更新 `sys_deploy_env` 非敏感缓存并返回 `{ ok: true, certMeta }`。
10. **`ssl/precheck`**：菜单权限 + `assertEnvOperationScope(envKey)`；返回 `{ dnsCheck, certMeta, items }`（`certMeta` 本机优先 `ssl-meta.json`，其次 DB 缓存；`items` 复用 `precheck` 采集结果）。
11. **`bootstrap`**：菜单权限 + `configServer` + development 角色。body `{ envKey, serverId? }`：取 body.serverId（正整数）或环境行 `serverId`，仍缺失或对应服务器不存在时 400「请先配置目标服务器 SSH 连接」。校验后占用环境互斥锁，预写 `action: 'bootstrap'` 的 task JSON 与 `sys_deploy_job`（`action = 'bootstrap'`），后台异步执行并返回 `{ taskId }`：
    - 测试模式：**不执行任何远端 apt/安装**，本机只读运行 `bash <projectRoot>/deploy/server/bootstrap-host.sh --check`（30s 超时，解析只读摘要 JSON），随后直接把本地 task JSON 置为 `status: 'success', step: 'done', progress: 100`（`summary.testMode: true, simulated: true`），释放锁；不做 SSH 连接。
    - 真实模式：把仓库 `deploy/` 打成 tar.gz（`<projectRoot>/node_modules/.cache/lc-bootstrap/<taskId>/`）上传到远端 `/tmp/lc-bootstrap-<taskId>.tar.gz`，解压至 `/tmp/lc-bootstrap-<taskId>` 后（非 root SSH 用户前加 `sudo -n`）以 `LC_DEPLOY_SOURCE_DIR=<远端解压目录>` 运行 `bash <远端解压目录>/server/bootstrap-host.sh`，解析最后一行 JSON 摘要更新 task 与 `sys_deploy_job` 终态，`finally` 清理远端临时目录/归档与本机 work 目录并释放锁。

### 9.4 执行器、互斥与 #72 初始化契约（修订：wrapper-only 统一执行模型）

> 本节旧版「后端直接 `sudo -n systemd-run` / 直接调 `release-apply.sh`、`ssl-apply.sh`、`db-restore.sh` / 通配符 sudoers / `ops/server/` 子目录」**全部废止**，一律按 **§10** 扁平布局 `/opt/lingcraft/ops/<wrapper>` 与四个 root wrapper 执行。

- **唯一调用入口**：后端所有 switch / publish / promote 版本切换、版本删除、SSL 应用与续期、数据库恢复分别且只能调用 `local-switch.sh`、`version-delete.sh`、`ssl-run.sh`、`db-restore-run.sh`（测试角色推送生产的版本包安装另经 `promote-install.sh --env prod`，见 §10.11）。后端代码中不出现直接 `spawn('sudo', ['-n', 'systemd-run', ...])`，不出现对版本目录的 `fs.rmSync`，不出现远端版本删除 `node -e` 脚本。
- **本机 wrapper 调用**：`releaseTestMode=true` 用 `spawn('bash', [resolveLocalWrapperScript(wrapper), '--env', envKey], { shell: false, env })`（env 带 `RELEASE_BASE_DIR`、`RELEASE_STATE_ROOT`、`RELEASE_TEST_MODE: 'true'`、`RELEASE_HEALTH_TIMEOUT_SECONDS: '5'`；`ssl-run.sh` 另默认 `SSL_BASE_DIR=<stateRoot>/.test-ssl`、`NGINX_CONF_DIR=<stateRoot>/.test-nginx`、`LETSENCRYPT_LIVE_DIR=<stateRoot>/.test-le`）；`releaseTestMode=false` 用 `sudo -n <deployOpsDir>/<wrapper> --env <envKey>`。业务参数只经 stdin JSON 传入。
- **远端 wrapper 调用**：SSH 远端固定命令 `sudo -n <opsDir>/<wrapper> --env <test|prod>`（`opsDir` 路径经 `shq` 转义，`envKey` 仅字面量 `test`/`prod`），JSON 写 stdin；wrapper 非 0 退出也正常收集 stdout/stderr 后按 JSON 错误映射，不当作 SSH 通道异常。
- **同步 wrapper**：`version-delete.sh`（后端等待 60s）、`ssl-run.sh`（后端等待 180s）与 `promote-install.sh`（后端等待 300s）同步等到 wrapper 退出并解析 stdout 最后一行 JSON。
- **异步 wrapper**：`local-switch.sh` 与 `db-restore-run.sh` 后端先预写本地 `pending` task JSON，再调用 wrapper（超时 120s）；wrapper 非 0 退出或返回 `{ ok: false }` 时按 `body.status`（409/400/500）或退出码（3→409、2→400）抛 `ApiError` 并走本地失败收敛，**绝不盲目轮询**。wrapper 成功后轮询**本地** `<stateRoot>/<env>/tasks/<taskId>.json`（`pollLocalTaskToTerminal`）到终态：单次读取/JSON 解析瞬时错误 try/catch 跳过，每 2–3s 一次；`switch` 截止 15 分钟，`publish`/`promote`/`db-restore` 截止 30 分钟；截止时后端把本地任务标为 `failed` 并释放环境锁。
- **远端异步轮询 `pollRemoteTask`（C5/C3 修订）**：
  - 每次通过 SSH 只读 `tasks/<taskId>.json`；SSH 失败、超时、非 0 退出、stdout 为空、JSON 解析失败全部 try/catch 视为**瞬时抖动**，绝不中途抛出，**绝不把远端 task JSON 写成 failed**，绝不改写远端任务文件。
  - 连续失败期间约每 15s（首次失败立即写一次）向本地 `sys_deploy_job.logText` 追加日志 `等待目标服务器任务状态响应（网络/重启恢复中）…`，每 2.5s 重试；恢复读到合法 JSON 且 `status ∈ {'success','failed'}` 时同步本地台账并返回（远端 `failed` 由后端把本地台账标 failed，本地 task JSON 不覆盖远端）。
  - 到达截止时间（`switch` 15 分钟、`publish`/`promote`/`db-restore` 30 分钟）仅更新本地 `sys_deploy_job`（若当前状态不是 `success`）为 `failed`，`error` 固定为 `REMOTE_TIMEOUT_ERROR = '等待远端终态超时，目标机任务可能仍在运行，请登录服务器核实'`，释放内存环境锁，返回 `{ taskId, status: 'failed', error: REMOTE_TIMEOUT_ERROR }`，**不触碰远端 task 文件**。
- **三层互斥**：后端内存 `Map<envKey, taskId>` + 本地 `tasks/*.json` 中 `status ∈ {pending,running}` 且 `updatedAt`（或 mtime）距今不超过 30 分钟的文件扫描（陈旧任务不阻塞）+ 脚本自身 `flock switch.lock`。`publish/promote/switch/db-restore/ssl/versions-delete/bootstrap` 共享环境互斥锁（`deleteVersions` 在 `finally` 释放）；本地 `publish` 另加全局构建锁防并行 `pnpm build` / pnpm store 冲突。互斥检查与内存锁登记之间无 `await`，防 TOCTOU。任务到终态或接口异常退出时释放锁。

---

## 10. 评审后统一运维脚本、stdin JSON 与 sudoers 契约（R1 落地；R2/R3 实现依据）

> **优先级声明**：本节是评审修复后的**最新**运维脚本契约。凡与第 6、7、9.4 节旧安装子路径（`ops/server/...`）、旧通配符 sudoers、旧 `systemd-run` 直调 sudo 授权、旧失败事件 `releaseId` 语义不一致之处，**一律以本节为准**。

### 10.1 统一设计原则

1. **零通配符 sudoers**：`sudo` 执行的 wrapper 命令行**只接受固定两个参数 `--env <test|prod>`**（五个 root wrapper 的 `argv` 长度必须恰好为 3：`[script, '--env', env]`，否则立即 stdout 输出 `{ ok: false, status: 400, error }` 并以退出码 `2` 结束）。sudoers 中写死完整命令字面量，不含任何 `*`。
2. **业务参数只走 stdin JSON**：wrapper 把 stdin 原样读入临时文件后用 Node `JSON.parse` 严格校验字段、正则、长度与枚举；**绝不**把业务字符串拼进 shell 命令、`eval` 或 `node -e` 源码。`operator` 仅作为数据字段透传（长度 ≤128 字符，默认取 `LC_OPERATOR` 环境变量或 `'system'`）。
3. **脱离业务/SSH 会话执行**：真实模式下 `local-switch.sh` 与 `db-restore-run.sh` 内部以 root 身份直接调用 `/usr/bin/systemd-run`（不再需要业务账号持有 `systemd-run` 或 `systemctl` sudo 权限）；`wrapper` 本身已是 root（由 `sudo` 或远端 `root` 执行），内部调 `systemctl` 无需再 `sudo`。
4. **互斥与权限闭环**：
   - 切换/发布脚本 `release-apply.sh`、数据库恢复 `db-restore.sh` 用 `flock` 对 `<state>/<env>/switch.lock` 加独占锁（`flock -w 60`）。
   - `version-delete.sh` 用 `flock -n` 对同一 `switch.lock` 加非阻塞锁（冲突退出码 `3`、stdout `status: 409`）。
   - 状态目录 `<RELEASE_STATE_ROOT>/<env>` 与 `tasks/` 目录属主 `root:lingcraft-app`、权限 `2770`（setgid 继承组）；`tasks/*.json`、`events.jsonl`、`ssl-meta.json` 权限 `0660` 组 `lingcraft-app`。`lingcraft-app` 与 `lingcraft-deploy` 都在 `lingcraft-app` 组内，因此**两个账号直接读 task/event/ssl-meta 文件都不需要 sudo**；所有写 state 操作均由 root wrapper/helper 完成。Linux 下进程需重新登录 SSH 会话或重启 `lingcraft-app` 服务以刷新新增 supplementary group 组成员关系。
5. **路径常量与测试覆盖变量**（各 wrapper 与底层脚本一致）：
   - `RELEASE_BASE_DIR` 默认 `/opt/lingcraft`
   - `RELEASE_STATE_ROOT` 默认 `/var/lib/lingcraft`
   - `RELEASE_MIN_FREE_BYTES` 默认 `3221225472`（3 GiB）
   - `RELEASE_TEST_MODE` 默认 `false`（仅本地开发测试传 `'true'`；生产 wrapper systemd-run 单元内强制 `false`）
   - `SSL_BASE_DIR` 默认 `/etc/nginx/ssl`（仅 `ssl-apply.sh`/`ssl-run.sh` 继承环境使用；sudoers 路径不含这些变量）
   - 上述自定义根路径参数必须是不含空白字符的绝对路径（wrapper 用 `--property=Environment=KEY=VALUE` 传给 systemd-run）。

### 10.2 ops 安装布局（扁平，直接位于 `/opt/lingcraft/ops/`）

由 `bootstrap-host.sh` 安装为 `root:root`、`.sh` 权限 `0755`、`.mjs`/`.d.mts` 权限 `0644`：

```text
/opt/lingcraft/ops/
├── ops-common.sh                  # 被同目录 .sh source 的公共函数库（不作为 sudo 命令）
├── local-switch.sh                # root wrapper（sudoers 白名单）
├── version-delete.sh              # root wrapper（sudoers 白名单）
├── ssl-run.sh                     # root wrapper（sudoers 白名单）
├── db-restore-run.sh              # root wrapper（sudoers 白名单）
├── promote-install.sh             # root wrapper（sudoers 白名单，仅 --env prod / lingcraft-app，测试推送生产安装，§10.11）
├── release-apply.sh               # 由 local-switch.sh 在 systemd 单元/测试子进程中调用（不进 sudoers）
├── db-restore.sh                  # 由 db-restore-run.sh 调用（不进 sudoers）
├── ssl-apply.sh                   # 由 ssl-run.sh 调用（不进 sudoers）
├── dedupe-release.mjs             # 硬链接去重与独占空间统计（可被 root 脚本或后端 CLI 调用）
├── ssl-cert-meta.mjs              # 证书元数据纯 JS 解析库
├── nginx/lingcraft-env-*.template # 拷自 deploy/nginx/*.template
└── systemd/lingcraft-env.service.template
```

路径解析规则：
- `local-switch.sh` 调用同目录 `$(dirname "$0")/release-apply.sh`；`db-restore-run.sh` 调同目录 `db-restore.sh`；`ssl-run.sh` 调同目录 `ssl-apply.sh`。
- `ssl-apply.sh` 默认模板查找顺序：`$SSL_TEMPLATE_FILE`（若显式设置）→ `$SCRIPT_DIR/nginx/lingcraft-env-ssl.conf.template`（生产 `ops/nginx/`）→ `$SCRIPT_DIR/../nginx/lingcraft-env-ssl.conf.template`（仓库 `deploy/server` 本地运行）。
- 开发机仓库内对应源码位置为 `deploy/server/<同名文件>`；测试模式后端可直接在仓库路径下 `spawn('bash', [repoScript, '--env', envKey], { shell: false })`。

### 10.3 后端调用方式（R2 对接契约）

#### A. 本机真实模式（`releaseTestMode === false`，后端以 `lingcraft-app` 运行）

```ts
// 以 local-switch 为例；envKey 后端必须先自行校验为 'test' | 'prod'（wrapper 还会再校验）
const child = spawn('sudo', ['-n', '/opt/lingcraft/ops/local-switch.sh', '--env', envKey], {
  shell: false,
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stdin.end(JSON.stringify(payload)); // payload 只含 schema 字段，UTF-8 JSON 字符串
```

- 本机需等待 **wrapper 自身退出**（很快返回，不等后台任务完成），并解析 **stdout 最后一行 JSON**。
- `local-switch` 与 `db-restore-run` 立即返回后，后端轮询 `<state>/<env>/tasks/<taskId>.json` 直到 `status ∈ {'success','failed'}`（建议 1.5–2s，断连/重启静默重试，总超时建议 ≥10 分钟）。
- 若 wrapper 非 0 退出或 stdout `{ ok: false }`：优先用 `body.status`（`400` 参数非法 / `409` 冲突 / `500` 服务器或执行错误）映射 HTTP 错误码，message 取 `body.error`（后端展示前可截断到 500 字）。

#### B. 远端真实模式（SSH 登录用户为 `lingcraft-deploy`）

- 远端命令字符串是**固定模板**（只把已校验的 `env` 替换为 `test` 或 `prod` 字面量，不拼任何用户输入）：
  `sudo -n /opt/lingcraft/ops/<wrapperName> --env test`（或 `--env prod`）。
- 把 `JSON.stringify(payload)` 写入 **SSH exec 通道的 stdin** 然后 `end()`；stdout/stderr 分开收集；读取 exit code 与 stdout 最后一行 JSON，错误映射同本机。
- 后端 SSH 用户**不能也不需要**直接 sudo 调 `release-apply.sh`、`ssl-apply.sh`、`systemd-run` 或 `systemctl`（旧 9.4 节授权已废止）。
- 远端上传与解压新版本包（无需 root 部分）：
  - 上传的 `.tar.gz` 中转文件写到 `/opt/lingcraft/incoming/`（属主 `lingcraft-deploy:lingcraft-deploy` `0770`），或由 SSH 上传到部署账号自己有写权限的目录。
  - 解压暂存目录放在 `<base>/<env>/releases/.tmp-<taskId>`（`releases/` 属主 `lingcraft-deploy:lingcraft-app` `2750`，`lingcraft-deploy` 可直接在其下创建/重命名目录），校验归档 SHA-256 与包内结构后原子 rename 为 `releases/<releaseId>`，再调用 `local-switch.sh`。上传中转 tar 由上传者自己 `rm` 或切换完成后清理。
  - 远端只读轮询 `tasks/*.json`、`events.jsonl`、`ssl-meta.json`：直接读文件（`lingcraft-deploy` 属于 `lingcraft-app` 组可读 `0660` 文件、`2770` 目录），或跑只读 `node -e` 脚本。

#### C. 测试模式（`RELEASE_TEST_MODE === true`）

- **不经过 `sudo`**：后端直接 `spawn('bash', [wrapperScriptPath, '--env', envKey], { shell: false, env: { ...process.env, RELEASE_TEST_MODE: 'true', RELEASE_BASE_DIR, RELEASE_STATE_ROOT, RELEASE_HEALTH_TIMEOUT_SECONDS: '5' } })` 并把 payload JSON 写入 `child.stdin` 后 `end()`（`ssl-run.sh` 额外注入 `SSL_BASE_DIR`/`NGINX_CONF_DIR`/`LETSENCRYPT_LIVE_DIR` 默认指向 `<stateRoot>/.test-*`）。
- `local-switch.sh` 与 `db-restore-run.sh` 在测试模式下用 Node `spawn('bash', [...], { detached: true, stdio: ['ignore', logFd, logFd] })` + `unref()` 启动后台子进程执行底层脚本（日志写 `<state>/<env>/logs/<taskId>.wrapper.log`），wrapper 立即 stdout 输出 JSON 并退出。后端继续轮询 task JSON 到终态。测试断言后须确认无未完成后台任务残留（测试基类可等待本测试触发的 taskId 到终态）。
- `version-delete.sh` 与 `ssl-run.sh` 在测试模式下**同步执行完毕**才退出（`ssl-run.sh` 调 `ssl-apply.sh`，测试模式跳过真实 `certbot`/`nginx`/`systemctl`，但**仍真实用 openssl 校验 PEM、公私钥匹配、SAN/CN 与有效期 ≥24h**，并写证书文件与 `ssl-meta.json`）。

### 10.4 四个 root wrapper 精确 schema 与返回

#### 1. `local-switch.sh --env <test|prod>`

stdin JSON：
```json
{ "action": "publish", "releaseId": "20261223-153045-abcdef0", "taskId": "task-01JABCDEFGH", "operator": "admin" }
```
- `action`：可选 `'publish' | 'promote' | 'switch'`，默认 `'switch'`。
- `releaseId`、`taskId`：必填，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$` 且不含 `..`。
- `operator`：可选字符串 ≤128 字符。

stdout JSON：
- 测试模式：`{ "ok": true, "taskId", "releaseId", "mode": "detached-spawn", "unit": null }`
- 真实模式：`{ "ok": true, "taskId", "releaseId", "mode": "systemd-run", "unit": "lingcraft-<env>-<taskId>" }`
- 真实模式实际执行：`systemd-run --unit=lingcraft-<env>-<taskId> --collect --property=Environment=RELEASE_BASE_DIR=... --property=Environment=RELEASE_STATE_ROOT=... --property=Environment=RELEASE_MIN_FREE_BYTES=... --property=Environment=RELEASE_TEST_MODE=false [--property=Environment=RELEASE_HEALTH_TIMEOUT_SECONDS=...] <ops>/release-apply.sh --env <env> --release-id <id> --task-id <taskId> --action <action> --operator <operator>`（每个参数都是独立 argv 元素，不经 shell）。后端应在调用前预写 `status: 'pending'` 的任务 JSON；`release-apply.sh` 启动后原子覆盖为 `running` 并填 `fromReleaseId`。
- 失败 stdout：`{ "ok": false, "status": 400|500, "error": "<原因>" }`，退出码非 0（参数错误为 2）。

#### 2. `version-delete.sh --env <test|prod>`

stdin JSON：
```json
{ "releaseIds": ["20261220-101010-aaaaaaa", "20261221-101010-bbbbbbb"], "operator": "admin" }
```
- `releaseIds`：必填非空数组，长度 1–100，元素唯一且各匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$` 且不含 `..`。
- `operator`：可选字符串 ≤128 字符。

执行与拒绝规则（**所有预检在删任何目录前完成**）：
1. `flock -n` 获取 `<state>/<env>/switch.lock` 独占锁（Linux 有 flock 时；冲突立即返回）。
2. 每个目标 `releases/<id>` 必须存在、`lstat` 是目录且非符号链接、`realpath` 的父目录等于 `releases/` 的 `realpath`、不等于 `current` 的 `realpath`（含 current basename 判断）。
3. 扫描 `tasks/*.json`：若某任务 `status ∈ {'pending','running'}` 且 `updatedAt`（或文件 mtime 兜底）距今 <30 分钟，且其 `releaseId` 或 `targetReleaseId` 命中待删列表 → 拒绝。
4. **台账可写性预检**：在 `<state>/<env>/` 创建并删除探针临时文件；若 `events.jsonl` 已存在则检查写权限位（`mode & 0o222`）非 0、`accessSync(W_OK)` 且 `openSync(..., 'a')` 成功。任一失败在删除前退出。
5. 全部通过后逐个用 Node 同步 `lstat`/`readdir`/`unlink`/`rmdir` 删除（不跟随软链接，再次断言 `path.dirname(path.resolve(dir)) === path.resolve(releasesDir)` 且删后目录不存在），累计逻辑文件大小 `freedBytes`。成功后一次性 append 一条 `events.jsonl` 事件（同一 root 进程写台账，绝无跨账号权限丢失）。

stdout / 退出码：
- 成功（exit `0`）：`{ "ok": true, "deletedCount": <number>, "freedBytes": <number>, "releaseIds": [...] }`
- 锁冲突（exit `3`）：`{ "ok": false, "status": 409, "error": "..." }`
- 参数/目标/current/软链/越界校验失败（exit `1`）：`{ "ok": false, "status": 400, "error": "..." }`
- 进行中任务引用（exit `1`）：`{ "ok": false, "status": 409, "error": "..." }`
- 台账不可写（exit `4`）：`{ "ok": false, "status": 500, "error": "...台账不可写..." }`
- 删除中途磁盘失败（exit `5`）：`{ "ok": false, "status": 500, "error": "..." }`（此时已尽力追加 `status: 'failed'`、`releaseIds` 为已删子集的事件）
- CLI 参数不对（非 `--env test|prod` 两参数）：exit `2`。

成功追加的台账事件字段：
`{ id, time, envKey, action: 'delete', actionLabel: '物理删除', releaseId: null, releaseIds: string[], operator, status: 'success', durationMs, freedBytes }`。

#### 3. `ssl-run.sh --env <test|prod>`

stdin JSON：
```json
{ "mode": "manual", "domain": "oa.example.com", "certPem": "-----BEGIN CERTIFICATE-----...", "keyPem": "-----BEGIN PRIVATE KEY-----...", "email": "ops@example.com" }
```
- `mode`：必填 `'manual' | 'certbot' | 'renew'`（`renew` 用于已有 Certbot 证书续期，无需 `certPem`/`keyPem`；`RELEASE_TEST_MODE=true` 时 `renew` 直接返回 `{ ok: false, status: 400, error: '测试模式不执行真实 Certbot 续期' }` 并以退出码 1 结束）。
- `domain`：必填，匹配 `^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$` 且不含 `..`。
- `manual` 模式：`certPem` 必填（≤131072 字符，含 `BEGIN CERTIFICATE`；未传时若提供字符串 `certOnlyPath` 则从该服务器本地文件读取证书），`keyPem` 必填（≤131072 字符，无加密 PEM，含 `PRIVATE KEY`）。
- `certbot` 模式：`email` 可选（须为合法邮箱正则；缺省则 `certbot` 用 `--register-unsafely-without-email`）。
- wrapper 建 `mktemp -d` 目录 `0700`，`input.json`/PEM 文件权限 `0600`，退出 `trap` 强制 `rm -rf` 清理整个临时目录（明文私钥绝不长期残留）。

stdout JSON：
- 成功（exit `0`）：`{ ok: true, envKey, domain, mode, sslMode, meta, sslMeta, sslMetaPath, warning?, note? }`。其中 `meta`/`sslMeta` 均来自非敏感证书元数据（`sslMeta` 与落盘文件结构一致），**绝不返回私钥或证书 PEM 原文**。失败（exit 非 0）：`{ ok: false, status: 400|500, error: "<摘要>", exitCode? }`。
- SSL 成功后服务器本地事实文件：**`<RELEASE_STATE_ROOT>/<env>/ssl-meta.json`**（原子 tmp+rename 写，权限 `0660` 组 `lingcraft-app`）。字段精确为：
  `{ domain, mode, sslMode, subject, issuer, validFrom, validTo, expireAt, daysLeft, fingerprint, fingerprint256, serialNumber, updatedAt }`。
  本机/远端 overview 读取证书域名与元数据应优先读服务器上这个文件（远端通过 SSH 只读该文件），而不是只读开发机 DB。
- `ssl-apply.sh` 行为（由 `ssl-run.sh` 调用，后端不直接 sudo）：
  - manual：`openssl x509 -checkend 86400`（剩余 ≥24h）、`-checkhost` 输出文本含 `does match`（OpenSSL 1.1.1 退出码恒 0 的坑已处理）、证书公钥 SPKI DER SHA-256 与私钥公钥一致。证书写 `/etc/nginx/ssl/<env>/{fullchain.pem,privkey.pem}`（0600，目录 0700）。Nginx 配置先备份旧文件，写 `<NGINX_CONF_DIR>/lingcraft-<env>.conf`（默认 `/etc/nginx/conf.d/`）后 `nginx -t`，失败/healthcheck 失败自动恢复旧配置并 reload。
  - 真实模式 HTTPS 校验**不使用 `-k`**：先 `curl -sS --max-time 15 --resolve <domain>:443:127.0.0.1 https://<domain>/`（走系统 CA 验证书+域名）要求 HTTP 200/204/301/302/307/308；manual 自签/私有 CA 再用 `--cacert <刚写入的 fullchain.pem>` 重验一次。外网 `https://<domain>/`（不带 `-k`）用 10s 探测，不通不判失败但返回 `warning`/`note` 写明原因。
  - `certbot` 模式：使用 **webroot**（不依赖 `python3-certbot-nginx`），webroot 目录默认 `<RELEASE_BASE_DIR>/<env>/web-static`（可用 `LETSENCRYPT_WEBROOT` 覆盖；Nginx HTTP/SSL 模板 `/.well-known/acme-challenge/` 的 `root` 已同步改为 `__WEB_ROOT__`）。首次签发 `certbot certonly --webroot -w <webroot> -d <domain> --non-interactive --agree-tos [-m email | --register-unsafely-without-email] --deploy-hook "systemctl reload nginx"`；已存在 `/etc/letsencrypt/live/<domain>/fullchain.pem` 时执行 `certbot renew --cert-name <domain> --non-interactive --deploy-hook "systemctl reload nginx"`。Nginx SSL 模板指向 `/etc/letsencrypt/live/<domain>/{fullchain.pem,privkey.pem}`，续期由 `certbot.timer` 执行。

#### 4. `db-restore-run.sh --env <test|prod>`

stdin JSON：
```json
{ "backupFile": "db-prod-20261223153000-task-01J.sql.gz", "taskId": "task-01JRESTORE1", "operator": "admin" }
```
- `backupFile`：必填字符串，长度 ≤200，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$` 且不含 `..`（不含路径分隔符）。`db-restore.sh` 还会做 `lstat` 非软链文件且 `realpath` 父目录等于 `<base>/<env>/backups` 的 `realpath` 校验。
- `taskId`：必填，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$` 且不含 `..`。`operator` 可选字符串 ≤128。

stdout JSON：
- 测试模式：`{ ok: true, taskId, backupFile, mode: 'detached-spawn', unit: null }`
- 真实模式：`{ ok: true, taskId, backupFile, mode: 'systemd-run', unit: 'lingcraft-restore-<taskId>' }`（内部 `systemd-run --unit=lingcraft-restore-<taskId> --collect --property=Environment=RELEASE_BASE_DIR=... --property=Environment=RELEASE_STATE_ROOT=... --property=Environment=RELEASE_TEST_MODE=false ... <ops>/db-restore.sh ...`）。

`db-restore.sh` 真实流程（独立 unit 内 root 执行）：
1. 校验 `/etc/lingcraft/<env>.env` 解析出的 `MYSQL_DATABASE` 匹配 `^[A-Za-z0-9_]{1,64}$`（且不以 `-` 开头，不拼 shell，`mysql`/`mysqldump` 参数数组 + `MYSQL_PWD` env 传密码）。
2. 探测一次 `/api/health` 记为 `preHealth`，执行 `systemctl stop lingcraft-<env>.service`（硬停写窗口，业务进程退出，杜绝导入期间业务写入与 ORM 连接池脏缓存），写 `maintenance.json`（`{ active: true, taskId, since }`）并把 task step 置为 `maintenance`。
3. 安全快照：`mysqldump --single-transaction --skip-lock-tables --default-character-set=utf8mb4 --hex-blob`（首试加 `--column-statistics=0` 兼容老版本，失败回退不带该参数）管道 `gzip -c` 写 `<base>/<env>/backups/db-<env>-<ts>-pre-<taskId>.sql.gz.tmp` 后 `mv` 为正式快照文件（权限 0660）。快照失败立即中止，trap 重新拉起业务服务。
4. 停写导入：`.sql.gz` 用 `gzip -dc -- <backup> | mysql ... --default-character-set=utf8mb4 <db>`（pipefail），`.sql` 用 `< <backup>` 重定向给 `mysql --default-character-set=utf8mb4`。
5. `systemctl start lingcraft-<env>.service`、删除 `maintenance.json`，然后轮询 `http://127.0.0.1:<PORT>/api/health`（默认超时 `RELEASE_HEALTH_TIMEOUT_SECONDS` 60s），必须 `code===0 && data.db===true` 才判成功。
6. **失败保护**：`EXIT` trap 捕获任何非 0 退出；若业务服务仍处于脚本停止状态（`SERVICE_STOPPED=1`）则立即 `systemctl start` 并再探测健康（记 `postHealth: 'recovered' | 'unhealthy-after-restart' | 'restart-failed'`），清理 maintenance 文件，追加 failed 事件并原子写 `status: 'failed'` 任务 JSON。
- `db-restore` 台账事件字段：`{ id, time, envKey, action: 'db-restore', actionLabel: '数据库恢复', releaseId: null, previousReleaseId: null, operator, status: 'success'|'failed', durationMs, backupFile: <安全快照路径>, sourceBackupFile: <源备份完整路径>, sourceBackupName: <源备份文件名>, preHealth, postHealth, note? }`。

### 10.5 底层 `release-apply.sh` 契约修订（仍保留原 CLI）

- 直接 CLI（供 `local-switch.sh` 或测试直接 `bash` 调用）：
  `--env <test|prod> --release-id <id> [--task-id <id>] [--action publish|promote|switch] [--mode deploy|switch|rollback] [--operator <name>] [--package-sha256 <64hex>] [--env-file <path>] [--health-timeout <sec>]`。
  `OPERATOR` 默认读取环境变量 `LC_OPERATOR`（默认 `'system'`）。
- `releaseId` / `taskId` 统一正则收紧为 `^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$` 且不含 `..`。
- **任务绝不永久 pending**：先创建 `tasks/` 目录并写初始 `running` 任务 JSON，然后才执行 `flock -w 60` 获取 `switch.lock`。脚本使用 `trap ... EXIT` 兜底所有非 0 退出（含 flock 超时、显式 `exit 1`、任何 `set -e` 命令失败）：若现有 task JSON 不是 `status: 'success'`（绝不覆写成功终态），原子改写为 `status: 'failed'`、保留原 `logs` 并追加失败原因行、写入 `error`（非空）与 `finishedAt`（ISO），同时先 append 一条 `status: 'failed'` 台账事件。
- 真实模式部署/切换前依次执行：
  1. 目标 `release-meta.json.releaseId` 与 `web/index.html`、`web/version.json` 校验；
  2. **磁盘兜底检查**：Node `fs.statfsSync` 计算 `bavail * bsize`，小于 `RELEASE_MIN_FREE_BYTES`（默认 3 GiB）立即失败（错误文案含「磁盘剩余空间不足」）；
  3. `mysqldump` 自动备份（`--default-character-set=utf8mb4 --hex-blob` + `--column-statistics=0` 回退；`MYSQL_DATABASE` 仅允许 `^[A-Za-z0-9_]{1,64}$`），只按 `db-<env>-*.sql.gz` 前缀清理保留最新 20 份；
  4. 若存在 `server/scripts/start-prod.mjs`，执行 `node <release>/server/scripts/start-prod.mjs --base-dir <release>/server --gen-manifest-only` **预生成 manifest**（只生成 `<server>/.egg/manifest.json` 后退出，不监听端口）；
  5. 调用同目录 `dedupe-release.mjs --env <env> --release-id <id> --releases-dir <releasesDir>` 做跨版本硬链接去重（失败仅 stderr WARN 不中断发布）；
  6. 真实模式权限收尾：版本代码统一 `chown -R root:root`（只读/只执行），只有 `server/.egg`、`server/run`、`server/logs` 归 `lingcraft-app:lingcraft-app`（`0775`）；`$STATE_DIR` 收敛为 `root:lingcraft-app` 目录 `2770`、JSON/JSONL 文件 `0660`。因此切换和删除版本都不受跨账号属主交叉影响。
- **失败事件语义（C5 修正）**：
  - `releaseId` = **尝试但失败的目标版本 id**（不再是回滚后的旧版本）；
  - `previousReleaseId` = 操作前运行版本（`fromReleaseId`，可为 `null`）；
  - `rolledBackToReleaseId` = 实际回退恢复到的版本 id（若已切链且成功切回旧版本则等于 `previousReleaseId`，否则为 `null`）；
  - `status: 'failed'`、`error` 与 `note` 均为失败原因。
  - 成功事件不变：`releaseId` 为目标版本、`previousReleaseId` 为原版本、`status: 'success'`。前端展示「上线版本」只看 `status === 'success'` 事件的 `releaseId`；对失败事件展示目标失败与已回退提示。
- `release-meta.json` 在切换/回退中均不修改。

### 10.6 任务 `step` 编码全集（供前端 R3 对齐展示）

所有 task JSON 公共字段：`{ taskId, envKey, action, status: 'pending'|'running'|'success'|'failed', step, progress: number, logs: string[], error: string|null, fromReleaseId, targetReleaseId, startedAt, updatedAt, finishedAt, backupFile?, packageSha256? }`（`version-delete` 同步返回无后台任务文件；SSL 由后端按同步请求维护事件/任务）。

| 脚本 | `step` 值（及 progress） | 说明 |
| --- | --- | --- |
| `release-apply.sh` | `init`（0/10） | 写初始任务与目标/磁盘预检 |
| | `backup`（20） | 数据库备份完成 |
| | `preflight`（35） | manifest 预生成、去重与权限预检完成 |
| | `switch`（50） | current 与 web-static 已切换 |
| | `restart`（70） | 重启业务 systemd 服务（测试模式跳过真实重启但写该 step） |
| | `health`（85） | `/api/health` 检查通过 |
| | `rollback`（92） | 失败触发自动回退时写 `running`（若失败发生在切链前，终态 failed 保留最后所在 step） |
| | `done`（100） | 终态 `status: 'success'` 时固定 `step: 'done'`、`progress: 100` |
| `db-restore.sh` | `precheck`（5） | 参数/备份文件预检 |
| | `maintenance`（12/15，仅真实模式） | 停写窗口与 `systemctl stop` |
| | `backup`（20/30，仅真实模式） | 恢复前安全快照 |
| | `restore`（50；真实导入后还有 70） | 导入备份（测试模式也写 `restore` 50） |
| | `restart`（78，仅真实模式） | 恢复后 `systemctl start` |
| | `health`（85，仅真实模式） | `/api/health` 健康检查中 |
| | `done`（100） | 终态 `status: 'success'`、`progress: 100` |
| `db-restore.sh` 失败时 | `restore`（progress 100） | `status: 'failed'`、`error` 非空（trap 统一用 `restore` step 落 failed 终态） |

前端只应依赖 `status` 判终态（`success`/`failed`），`step` 仅用于中文步骤文案展示，未知 `step` 回退显示 `logs` 最后一行。

### 10.7 目录与属主权限矩阵（`bootstrap-host.sh` 与脚本共同保证）

| 路径 | 属主:组 | 权限 | 说明 |
| --- | --- | --- | --- |
| `/opt/lingcraft`、`/opt/lingcraft/<env>` | `root:root` | `0755` | `<env>` 根部署账号可进入不可直接写根 |
| `/opt/lingcraft/ops`（含 `.sh`） | `root:root` | 目录/`*.sh` `0755`，`*.mjs` `0644` | 后端绝不改写 root 脚本 |
| `/opt/lingcraft/ops/nginx`、`ops/systemd` 模板 | `root:root` | 目录 `0755`、文件 `0644` | 模板集中位置 |
| `/opt/lingcraft/incoming` | `lingcraft-deploy:lingcraft-deploy` | `0770` | 远端上传 tar.gz 中转目录 |
| `/opt/lingcraft/<env>/releases` | `lingcraft-deploy:lingcraft-app` | `2750`（setgid） | 部署账号可在其下 mkdir/解压 `.tmp-*` 并 rename 版本目录 |
| `<release>/` 代码目录与文件 | 切换后 `root:root`（切换前可属 `lingcraft-deploy`） | 目录 `0755`（或原可执行位） | 切换前 root helper 统一规范化 |
| `<release>/server/.egg`、`run`、`logs` | `lingcraft-app:lingcraft-app` | `0775`（递归可写） | 预生成 manifest 后收敛，运行账号只需写这三处 |
| `/opt/lingcraft/<env>/backups` | `root:lingcraft-app` | `2770` | 备份文件 `0660` 组 `lingcraft-app`（root wrapper 创建） |
| `/opt/lingcraft/<env>/web-static`（含 `assets`） | `root:lingcraft-app` | `0755` | root `release-apply.sh` 原子写 index/version |
| `/srv/lingcraft/<env>/uploads` | `lingcraft-app:lingcraft-app` | `0750` | 持久上传目录（`FILE_STORAGE_DIR`） |
| `/var/lib/lingcraft/<env>`、`tasks/` | `root:lingcraft-app` | `2770` | task/event 文件 `0660` 组 `lingcraft-app` |
| `/etc/lingcraft` 与 `<env>.env` | `root:lingcraft-app` | 目录 `0750`、env `0640` | 由 `ensure-env-databases.sh` / root 写入 |
| `/etc/nginx/ssl/<env>` 与证书私钥 | `root:root` | 目录 `0700`、文件 `0600` | 仅 root `ssl-apply.sh` 写 |
| `/etc/sudoers.d/lingcraft-release` | `root:root` | `0440` | `visudo -cf` 校验临时文件通过后才 `install` |
| `/var/lib/lingcraft/host-public-ip` | `root:root` | `0644`（`/var/lib/lingcraft` 本身 `0755`） | `PUBLIC_IP` 纯 IPv4 文本（含换行），供本机 DNS 检查 expected IP |

远端/本机 overview 读取上述 `tasks/*.json`、`events.jsonl`、`ssl-meta.json` 时：**本机后端 `lingcraft-app` 与远端 SSH `lingcraft-deploy` 均在 `lingcraft-app` 组内可直接读**。

### 10.8 精确 `sudoers-lingcraft`（`/etc/sudoers.d/lingcraft-release`）

文件位于 `deploy/server/sudoers-lingcraft`，除注释外**完全不含 `*`**，同时授权 `lingcraft-app` 与 `lingcraft-deploy`（其中 `promote-install.sh` 仅授予 `lingcraft-app`）：

```sudoers
Cmnd_Alias LC_OPS_LOCAL_SWITCH = /opt/lingcraft/ops/local-switch.sh --env test, /opt/lingcraft/ops/local-switch.sh --env prod
Cmnd_Alias LC_OPS_VERSION_DELETE = /opt/lingcraft/ops/version-delete.sh --env test, /opt/lingcraft/ops/version-delete.sh --env prod
Cmnd_Alias LC_OPS_SSL_RUN = /opt/lingcraft/ops/ssl-run.sh --env test, /opt/lingcraft/ops/ssl-run.sh --env prod
Cmnd_Alias LC_OPS_DB_RESTORE_RUN = /opt/lingcraft/ops/db-restore-run.sh --env test, /opt/lingcraft/ops/db-restore-run.sh --env prod
Cmnd_Alias LC_OPS_PROMOTE_INSTALL = /opt/lingcraft/ops/promote-install.sh --env prod

lingcraft-app ALL=(root) NOPASSWD: LC_OPS_LOCAL_SWITCH, LC_OPS_VERSION_DELETE, LC_OPS_SSL_RUN, LC_OPS_DB_RESTORE_RUN, LC_OPS_PROMOTE_INSTALL
lingcraft-deploy ALL=(root) NOPASSWD: LC_OPS_LOCAL_SWITCH, LC_OPS_VERSION_DELETE, LC_OPS_SSL_RUN, LC_OPS_DB_RESTORE_RUN
```

两个账号均无 `systemctl`、`systemd-run`、`nginx`、`certbot`、`mysql`、`rm` 的 sudo 权限；`test-ssh` 或只读检查直接 SSH 执行只读命令/脚本，不需要 sudo。

### 10.9 健康探活、跨版本去重、打包器与启动脚本修订

1. **公开探活接口 `GET /api/health`**：已加入 `config.default.ts` 的 `auth.publicPaths`（精确路径 `/api/health`，无需 Bearer token）。用 ORM `rawQuery` 执行参数化 `SELECT 1 AS ok`：成功返回 HTTP `200` `{ code: 0, message: 'ok', data: { status: 'ok', db: true } }`；DB 异常抛错由统一 errorHandler 返回 HTTP `500`。脚本真实健康检查一律用 `curl -fsS`（非 2xx 直接失败）+ Node 解析 JSON 要求 `code === 0 && data.db === true`（`401` 不再算通过）。测试模式仍走本地文件链接/静态资源一致性模拟检查。
2. **跨版本硬链接去重与独占统计 `dedupe-release.mjs`**（纯 Node ESM，配 `dedupe-release.d.mts`）：
   - CLI 去重：`node dedupe-release.mjs --env <test|prod> --release-id <id> [--releases-dir <abs>]`（不传 `--releases-dir` 时用 `${RELEASE_BASE_DIR:-/opt/lingcraft}/<env>/releases`；参数白名单仅 `--env`、`--release-id`、`--releases-dir`、`--stats`，其它参数报错 exit 1）。stdout `{ ok: true, releaseId, scannedFiles, linkedFiles, savedBytes }`。
   - 遍历规则：跳过 `.egg`、`logs`、`run`、`web-static` 目录名、所有符号链接文件与符号链接目录，只处理普通文件（且只对 size > 0 文件去重）。与 `releases/` 下**其它真实非软链版本目录**中同 size 文件比对 SHA-256，hash 相同且 `(dev, ino)` 不同则在目标文件同目录 `linkSync` 临时硬链接后 `renameSync` 原子替换目标目录项。单文件异常跳过不抛出。
   - CLI 统计：`node dedupe-release.mjs --stats --env <test|prod> [--releases-dir <abs>]`（或只传 `--releases-dir <abs>`），stdout `{ ok: true, releasesRoot, releaseCount, byRelease: [...], totals }`。
   - 代码函数（R2 `overview` 可直接 import 或 CLI 调用）：
     - `dedupeReleaseFiles(releasesRoot: string, releaseId: string): { releaseId, scannedFiles, linkedFiles, savedBytes }`
     - `computeReleaseDiskStats(releasesRoot: string)` 返回 `{ releasesRoot, releaseCount, byRelease: Array<{ releaseId, exclusiveBytes, sharedBytes, logicalBytes, inodeCount }>, totals: { exclusiveBytesSum, physicalUniqueBytes } }`。
     - 统计口径（按 inode 跨版本引用计数）：先对每版本内出现过的 `(dev,ino)` 去重并汇总其大小，全局记录每个 inode 被多少个留存版本引用。某版本内某 inode 引用版本数 `=== 1` 时其大小计入该版本 `exclusiveBytes`（**独占文件字节，不含与他版本共享的硬链接文件**），否则计入 `sharedBytes`；`logicalBytes = exclusiveBytes + sharedBytes`；`physicalUniqueBytes` 为所有留存版本唯一 inode 大小的总和（即真实物理占用逻辑字节）。同一版本内两个硬链接指向同一 inode 只计一次大小。R2 `overview` 的每个版本 `exclusiveBytes` 可取 `byRelease` 对应项。
3. **`start-prod.mjs`**：
   - 支持 `--gen-manifest-only`（`--gen-manifest` 仍保留为等价别名）：调用 Egg `metadataOnly: true` 生成并写入 `<server>/.egg/manifest.json` 后 `app.close()` 并 `process.exit(0)`，**不启动 HTTP 监听**（日志无 `listening on`）。
   - 停机顺序修复：`server.close(cb)` 注册后立即调用 `server.closeAllConnections?.()` 再 `await serverClosed`，随后 `await app.close()` 释放 ORM 连接池。优雅完成 `process.exit(0)`；任何异常或超过 9s 强退定时器触发均 `process.exit(1)`（非 0）。
4. **打包器 `release-packager.mjs` 与 `version.json`（C1 / C17）**：
   - `release-packager.mjs` **只在开发机源仓库运行**，绝不拷入生产包（打包器仅把 `server/scripts/start-prod.mjs` 拷入 `<pkg>/server/scripts/` 并显式断言包内不存在 `release-packager.mjs`；根 `scripts/` 也不入包）。
   - `'tar'`（根 devDependency）已改为仅在真正创建 tar.gz 的 `makeTarball()` 内 `await import('tar')` 动态加载，模块被 import 本身绝不触发 `ERR_MODULE_NOT_FOUND`。
   - **R2 必读 `ReleaseActionService.ts` 改法**：必须删除文件顶层 `import { buildRelease } ... from '../../../../scripts/release-packager.mjs'`，改为在开发角色本地构建任务函数内部动态加载源码路径（`projectRoot` 为开发机源仓库根，**不可**用编译后相对于 `dist` 包内的路径）：
     ```ts
     import { pathToFileURL } from 'node:url';
     const packagerUrl = pathToFileURL(path.join(projectRoot, 'server', 'scripts', 'release-packager.mjs')).href;
     const { buildRelease } = (await import(/* @vite-ignore */ packagerUrl)) as typeof import('../../../../scripts/release-packager.mjs');
     ```
     `projectRoot` 在开发机源仓库须指向仓库根（可沿用现有 `findProjectRoot()` 逻辑，但不要回退到生产包内路径）。
   - Vite 新增插件 `emitVersionJson`（`generateBundle`）：每次 `vite build` 自动在 `web/dist/version.json` 生成 `{ releaseId, buildTime }`，其中 `releaseId` 与注入前端的 `define.__APP_RELEASE_ID__` **共用同一常量**（`process.env.VITE_APP_RELEASE_ID || 'dev'`）。
   - `buildRelease({ build: false })`（`--skip-build`）：
     - 先读取 `web/dist/version.json` 的 `releaseId` 作为本次包唯一合法 `releaseId`；若调用方同时传了 `options.releaseId` 且与之不同，**立即抛错**（message 含「--skip-build 产物内嵌 releaseId」），绝不覆写制造前端内嵌版本与 `version.json` 不一致。
     - `build: true` 时用本次 `releaseId` 设 `VITE_APP_RELEASE_ID` 执行 `pnpm build`，并校验构建后 `web/dist/version.json.releaseId` 与目标一致。
     - 包内 `<pkg>/web/version.json` 以 `dist/version.json` 为基础合并 `{ version, gitSha, dirty, buildTime, remark }`（**不改 `releaseId`**）；**不再改写仓库源码树的 `web/dist/version.json`**。
     - 打包器清理 staging 目录统一使用导出的 `removePathSync()`（同步 `lstat`/`unlink`/`rmdir` 递归，避免部分 Windows + Node 24 环境 `fs.rmSync` 静默失败导致 devDependencies 未剪枝或 workDir 残留）。

### 10.10 主机初始化与数据库初始化脚本（`bootstrap-host.sh` / `ensure-env-databases.sh`）

1. **`deploy/server/bootstrap-host.sh`**（root 在 Ubuntu 24.04 执行，`set -Eeuo pipefail` 非交互 `DEBIAN_FRONTEND=noninteractive`）：
   - `--check`（唯一可选参数）：只读检查并 stdout 输出单个 JSON（`{ ok, node:{ok,version}, mysql:{installed}, nginx:{installed}, certbot:{installed}, sudoers:{exists,valid}, opsScripts:[{name,exists}], hostPublicIpFile:{path,exists}, directories:[{path,exists}] }`），**不执行 apt、不改任何文件**，不要求 root。其它参数 exit 2。
   - 正式执行（要求 `id -u == 0`）：每步幂等，输出结尾一行 JSON 摘要（组件版本与路径，无秘密）。可读取环境变量：
     - `PUBLIC_IP`：IPv4 格式，写主机事实文件 **`${RELEASE_STATE_ROOT:-/var/lib/lingcraft}/host-public-ip`**（默认 `/var/lib/lingcraft/host-public-ip`，`0644 root:root`），供本机 `dns-check` 读取 expected IP（后端 `expectedIps` 可把该文件第一行非空值并入候选）。
     - `DEPLOY_SSH_PUBLIC_KEY`（单行 OpenSSH `ssh-*`/`ecdsa-*` 公钥）或 `DEPLOY_SSH_PUBLIC_KEY_FILE`：追加去重写 `/home/lingcraft-deploy/.ssh/authorized_keys`（目录 0700、文件 0600、属主 `lingcraft-deploy`）。
     - `RELEASE_BASE_DIR`（默认 `/opt/lingcraft`）、`RELEASE_STATE_ROOT`（默认 `/var/lib/lingcraft`）、`OPS_DIR`（默认 `/opt/lingcraft/ops`；非默认时 sudoers 内路径同步 sed 替换后仍过 `visudo -cf`）、`NODE_VERSION`（默认 `22.18.0`）、`NODE_MIRROR`（默认 `https://npmmirror.com/mirrors/node`，失败回退 `https://nodejs.org/dist`）、`LC_DEPLOY_SOURCE_DIR`（源 `deploy/` 目录覆盖，默认取脚本所在 `../`）。
   - 安装组件：`mysql-server nginx curl rsync openssl ca-certificates certbot`（webroot 模式无需 `python3-certbot-nginx`）、`xz-utils gzip`；Node 22.18+ 不满足时下载官方/mirror tar.xz 解压 `/usr/local/lib/nodejs` 并建立 `/usr/local/bin/node` 与 **`/usr/bin/node`** 软链（systemd 模板 `ExecStart=/usr/bin/node` 可用）。启用 MySQL；写 `/etc/mysql/mysql.conf.d/zz-lingcraft.cnf`（`[mysqld]` 低内存参数）并重启 ping；`sysctl.d/99-lingcraft.conf` 设 `vm.swappiness=10`。
   - 创建系统组/用户 `lingcraft-app`、`lingcraft-deploy`（含 `usermod -aG lingcraft-app lingcraft-deploy`），建 §10.7 目录矩阵；把 §10.2 ops 脚本与 `nginx/`、`systemd/` 模板装入 `/opt/lingcraft/ops`；渲染 `/etc/systemd/system/lingcraft-{test,prod}.service`（替换 `__ENV_KEY__`）并 `systemctl daemon-reload`、`systemctl enable`（**不立即 start**，等首次发布后再由 `release-apply.sh` restart）；`sudoers` 经 `visudo -cf` 后 0440 安装；`nginx -t` 后 reload；`certbot.timer` enable。
2. **`deploy/server/ensure-env-databases.sh`**（root 执行，供 #72 / 初始化步骤幂等调用）：
   - 命令行仅 `--env <test|prod>`（其余 exit 2）；stdin JSON：
     `{ "password": "<16-128位字母数字或_+=->", "dbName"?: "lingcraft_test"|"lingcraft_prod", "dbUser"?: "<默认同库名>", "rotatePassword"?: false, "mysqlRootPassword"?: "<可选root密码，默认用本机socket免密>" }`
   - `password` 必须匹配 `^[A-Za-z0-9_+=-]{16,128}$`（限制安全字符集杜绝 SQL 注入）；库名 `^[A-Za-z0-9_]{1,64}$`、用户名 `^[A-Za-z0-9_]{1,32}$`。默认库名 `lingcraft_test`（`--env test`）或 `lingcraft_prod`（`--env prod`）。
   - 幂等：创建 utf8mb4_unicode_ci 数据库、 `'user'@'localhost'` 与 `'user'@'127.0.0.1'` 用户并仅 GRANT 该库的 DML/常规 DDL（`SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES, LOCK TABLES`）。若用户已存在且 `rotatePassword !== true` 则**不 ALTER 密码**（若 env 文件已有 `MYSQL_PASSWORD` 则沿用以保证一致），仅当 `rotatePassword === true` 或新建时写入新密码。
   - 通过 mysql **stdin 传 SQL**（不拼 `-e` argv 泄露密码），密码通过 `MYSQL_PWD` env 传给 mysqladmin/mysql 子进程；**stdout/stderr 绝不打印任何密码**。把 `MYSQL_HOST=127.0.0.1`、`MYSQL_PORT=3306`、`MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD`、`FILE_STORAGE_DIR=/srv/lingcraft/<env>/uploads` 原子合并进 `/etc/lingcraft/<env>.env`（`root:lingcraft-app` `0640`，保留原有 `PORT`/`JWT_SECRET` 等键）。
   - 成功 stdout：`{ "ok": true, "envKey", "database", "user", "envFile", "passwordRotated": boolean }`（exit `0`）；失败 stdout `{ "ok": false, "status": 400|500, "error": "<不含密码原因>" }` 且 exit 非 0。

### 10.11 测试环境推送生产版本包安装 wrapper（`promote-install.sh --env prod`，ADR-0017）

- **用途**：测试环境角色（`LC_RUNTIME_ENV=test`）将本机测试服务器留存的版本包原样安装到同机生产环境 `releases/`；只用于同机部署（测试与生产在同一台服务器，各自独立目录/库/端口/服务）。`lingcraft-app` 对生产 `releases/` 只读，因此安装动作必须由本 root wrapper 执行。
- **命令行**：严格 `--env <test|prod>`（`lc_op_parse_env_only`，其余参数 exit 2）；sudoers 只放行 `/opt/lingcraft/ops/promote-install.sh --env prod` 且仅授予 `lingcraft-app`（零通配符，见 §10.8）。
- **stdin JSON**：`{ "sourceEnv": "test", "releaseId": "<id>", "operator"?: "<name>" }`；`sourceEnv` 必须为 `test` 且与 `--env` 不同，否则 400（仅允许 `test → prod`）；`releaseId` 匹配统一正则且不含 `..`。
- **幂等与校验**：目标 `releases/<releaseId>` 若已存在且为 `releases/` 直下真实目录，直接 stdout `{ ok: true, alreadyExists: true, releaseId, sourceEnv, targetEnv }`；否则校验源目录 `lstat` 为真实目录（拒绝软链接）、`realpath` 父目录等于源 `releases/` 的 `realpath`、`release-meta.json.releaseId` 匹配，且 `web/index.html` 与 `web/version.json` 存在。
- **安装方式**：复制到 `<base>/prod/releases/.tmp-install-<releaseId>-<pid>`（`dereference: true`，排除 `server/.egg`、`server/logs`、`server/run`），再次确认目标不存在后原子 `rename` 为 `releases/<releaseId>`（权限 `2750`）；失败清理临时目录并 500。不触碰数据库、备份、SSL、上传目录与台账；去重与权限收敛由随后 `local-switch.sh --env prod` 调起的 `release-apply.sh` preflight 统一完成。
- **stdout**：成功 `{ ok: true, alreadyExists: boolean, releaseId, sourceEnv, targetEnv }`；失败 `{ ok: false, status: 400|500, error }` 且退出码非 0。
- **bootstrap**：`bootstrap-host.sh` 的 ops 安装清单与 `--check` 的 `opsScripts` 汇总包含 `promote-install.sh`；更新后需重新执行服务器初始化（bootstrap）才会在目标服务器生效。

---

## 11. 给前端 R3 的同步点（评审修复 R2 落地后的接口契约变更汇总）

前端 R3 在实现发布管理控制台时必须按以下最新口径对接（与旧版冲突处以本节为准）：

1. **域名与证书模式不再走 `PUT /envs/:envKey`**：
   - `PUT /api/release/envs/:envKey` 现在只接受 `serverId` / `backendPort`（需 `configServer` + `development` 角色）；只要 body 含 `domain` 或 `sslMode` 键就同步返回 **400**「域名与证书模式须通过 SSL 应用接口校验并应用到服务器后生效，请调用 /api/release/ssl/apply」（`serverId:null` 与 `domain` 混传也是 400）。
   - 域名/证书模式的保存与应用统一调用 `POST /api/release/ssl/apply`；manual 模式证书剩余有效期必须 **≥24 小时**（不足返回 400），私钥与证书不匹配或 SAN 不含域名同样 400。
2. **服务器列表权限收紧**：`GET /api/release/servers` 现在要求菜单权限 + `configServer` 按钮权限 + `development` 运行角色；非 development 角色或无 `configServer` 按钮权限时返回 403，前端在本机角色/无权限用户下不要无条件拉取该列表（或捕获 403 降级隐藏绑定选择器）。
3. **`overview` 返回字段新增与口径变化**：
   - `versions[]` 新增 `exclusiveBytes: number`（跨版本硬链接去重后的独占字节，不含共享部分）；`sizeBytes` 仍为逻辑大小。已物理删除占位版本 `exclusiveBytes === 0`、`sizeBytes` 可能为 0、`packageDeleted: true`。前端展示“占用空间”时区分逻辑大小与独占大小。
   - `serverStats` 新增 `swapTotalBytes: number | null` 与 `swapFreeBytes: number | null`（非 Linux 或读取失败为 `null`，前端对 `null` 显示「—」）。
   - 顶层新增 `dbName: string | null`（非敏感数据库名；注意在 `data.dbName`，不在 `serverStats` 内）。
   - `serviceStatus` 不再固定是 `'active'` 或 `'test-mode'`：可能为 `systemctl is-active` 原样输出（如 `'active'`、`'inactive'`、`'failed'`、`'activating'`）、`'test-mode'`（测试模式无真实读数）、`'unknown'`（读数为 null/空）或 `'unreachable'`（环境不可达），前端按非 `'active'` 即非健康态做中性/告警展示，不要从软链状态推断服务状态。
   - `domain` / `sslMode` / `certMeta` 以目标机 `<stateRoot>/<env>/ssl-meta.json` 为优先数据源，可能与 DB 缓存存在短暂差异；SSL apply 成功后重新拉取 overview 即可拿到最新值。
4. **`POST /publish` 参数与同步 400**：
   - 不再支持 `packagePath`：传非空 `packagePath` 同步返回 **400**「当前版本发布统一使用本地自动构建，不支持外部 packagePath 参数」，前端表单只提交 `{ envKey, remark? }`。
   - 新增目标机磁盘空间预检：低于阈值（默认 3 GiB，环境变量 `RELEASE_MIN_FREE_BYTES` 可配）或无法确认剩余空间时，在创建任务前同步返回 **400**「目标服务器磁盘剩余空间不足 3GB 或无法确认…」。前端不会收到 `taskId`，应直接 toast 该错误并刷新 overview 磁盘数据，不要进入任务轮询。
5. **预检接口 `/precheck` 权限分角色变化**：`LC_RUNTIME_ENV === 'development'` 时仍需 `configServer` + development 角色；在 `test`/`production` 运行角色下只需要菜单权限 + 本机环境范围（本机环境可查，跨环境 403）。测试模式下 systemd / ops 脚本项返回 `level: 'warn'` 且 `detail === '测试模式未探测真实 systemd 服务'`，`ok` 只由是否存在 `level === 'fail'` 决定（warn 不阻断发布预检通过）。
6. **新增 SSL 接口**：
   - `POST /api/release/ssl/renew`（`manageSsl` + 环境范围）：body `{ envKey, domain? }`（domain 省略时用环境当前域名），成功 `{ ok: true, certMeta }`；**测试模式固定返回 400**「测试模式不执行真实 Certbot 续期」，前端可在测试模式禁用或提示该按钮。
   - `GET /api/release/ssl/precheck?env=test|prod`（菜单权限 + 环境范围）：返回 `{ dnsCheck, certMeta, items }`；`dnsCheck.expectedIps` 可能并入 `<stateRoot>/host-public-ip` 文件中的公网 IP，跨环境访问返回 403。
7. **新增服务器初始化接口 `POST /api/release/bootstrap`**：
   - 权限 `configServer` + `development` 角色，body `{ envKey, serverId? }`。`serverId` 未传且环境未绑定 `serverId`（或服务器记录不存在）时同步 **400**「请先配置目标服务器 SSH 连接」——前端应先引导绑定 SSH 服务器。
   - 成功立即返回 `{ taskId }`，`action` 为 `'bootstrap'`。前端复用任务轮询 UI（`GET /tasks/:taskId?env=...`）轮询到 `success`/`failed`；测试模式后端模拟检查到 `success`（不执行 apt），真实模式在目标机安装 MySQL/Nginx/Certbot/ops 脚本与 sudoers（耗时可达数分钟，属 30 分钟异步任务超时范畴）。
8. **任务查询与轮询口径（C4/C12）**：
   - `taskId` 合法正则收紧为 `^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$`（8–80 位、首字符字母数字），前后端统一使用同一常量口径；`action` 新增 `'bootstrap'`。
   - `GET /tasks/:taskId` 始终**磁盘/远端 task JSON 字段优先**于 DB，且不会把已 `success` 的台账回退为 failed；前端应以返回体的顶层 `status`/`step`/`progress`/`logs` 为准，`job` 仅作台账摘要参考。
   - 远端任务在目标机重启或 SSH 短暂断连期间**不会**立即变成 failed（后端在本地日志中写入 `等待目标服务器任务状态响应（网络/重启恢复中）…` 并每 2.5s 重试）。前端在轮询网络请求自身偶发失败时也应继续重试直至超时。
   - 只有到达远端轮询截止时间（switch 15 分钟，publish/promote/db-restore 30 分钟）仍无法确认终态时，本地台账才置为 `failed` 且 `error` 为固定文案 `'等待远端终态超时，目标机任务可能仍在运行，请登录服务器核实'`。前端遇到该错误文案时应提示用户先登录目标服务器核实实际运行状态，**不要直接诱导重试发布/切换**。
9. **版本删除行为**：`POST /versions/delete` 与发布/切换共享环境互斥锁，冲突返回 409「该环境已有正在执行的发布/切换任务」或 wrapper 的进行中任务冲突（409，例如所选版本被 30 分钟内活跃任务引用）；响应仍为 `{ deletedCount, envKey }`。前端在发布/切换进行中禁用删除按钮并处理 409 提示。
10. **运行角色与测试模式护栏**：生产角色（`LC_RUNTIME_ENV=production`）非测试运行器下配置 `RELEASE_TEST_MODE=true` 会在 config 阶段直接抛错拒绝启动；后端 `minFreeBytes` 每次请求动态读取 `app.config.release.minFreeBytes`。

---

## 12. Windows 开发机远程运维守则

本守则适用于在 Windows 开发机上进行自包含打包发布、跨机提升、远端 wrapper 调用、SSL 证书运维与临时验收隧道搭建。SSH 连接、wrapper 与布局契约见 §10。

1. **远端脚本经 stdin 或临时文件传输，参数与路径按目标机环境解析**：
   - 含正则/反斜杠的远端 Node 脚本一律调用 `server/app/module/release/lib/ssh_executor.ts` 的 `runSshNode`（内部走 SSH stdin；附带 `input` 数据时写远端 0600 `.cjs` 临时文件并在 `process.argv` 预置参数），业务侧只传固定 wrapper 命令（`sudo -n <wrapper> --env test|prod`），业务 JSON 走 stdin。
   - 目标机上的解包、拷贝与 `releases/<id>` 路径一律使用目标机配置 `remoteReleaseBaseDir`（环境变量 `REMOTE_RELEASE_BASE_DIR`，默认 `/opt/lingcraft`）与 `remoteReleaseStateRoot`（`REMOTE_RELEASE_STATE_ROOT`，默认 `/var/lib/lingcraft`）；本机 `releaseBaseDir` / `releaseStateRoot` 只用于本机磁盘操作。
2. **本机打包与归档目录放在仓库或纯 ASCII 路径下**：
   - 打包器默认中间工作目录位于 `<projectRoot>/node_modules/.cache/lc-release-*`（避开含中文用户名的系统 `%TEMP%`，如 `C:\Users\<中文名>\AppData\Local\Temp`）；手工构造临时构建/复制目录时也放在 `D:/workbench/...` 这类纯 ASCII 路径下。
   - 每次正式打包前打包器会自动清空 `server/dist`、执行 `pnpm typecheck` 与 `pnpm build` 并写入源码摘要戳；只有在确认源码自上次构建后零改动时才使用 `--skip-build`（打包器会核对摘要戳，改动过源码会直接拒绝）。
3. **本机临时脚本写成 `.mjs` 文件再执行，避免命令行内联正则**：
   - 含正则、反斜杠或多行逻辑的临时 Node 脚本，用文件写入工具写成纯 ASCII 路径下的 `.mjs` 文件，再运行 `node <绝对路径>`；不在 bash 双引号里用 `node -e "..."` 拼接正则表达式（bash/MSYS 多层转义会吃掉反斜杠）。
   - 本地 `tar` 命令传 `cwd` 与 `path.basename(...)`（或 `-C <dir> <name>`），`-f` 参数传纯文件名，避免 `D:` 被 tar 当成远程主机名（`Cannot connect to D:`）。
4. **SSH 连接与主机指纹 TOFU（`ssh_executor.ts` 基于 ssh2 纯 JS 实现）**：
   - 发布与远程运维通道由 `ssh2@1.17.0` 纯 JS 客户端直连（已禁用 `cpu-features`/`nan` 原生可选依赖），不再调用系统 OpenSSH：无需配置 `SSH_BIN` / `LC_SSH_TEMP_DIR`，也不再生成 askpass 临时脚本或临时私钥文件、不需要 `icacls` 收紧 ACL；密码/私钥只在内存中用于认证。连接按目标复用（同一连接承载多条 exec/SFTP 通道），keepalive 15s×3、握手 readyTimeout 10s、空闲 60s 自动关闭；单通道超时/错误仅销毁该通道并退役连接（从连接池移除，等待其他在途通道结束后再销毁整条连接），连接级错误/keepalive 超时才立即销毁整条连接。
   - 主机密钥采用 TOFU：首次连接会把主机指纹（`SHA256:<base64 无填充>`）写入 `sys_deploy_server.host_key_fingerprint`（旧库启动时自动幂等补列），后续连接必须与库中指纹一致；指纹不匹配时不会发送任何凭据。报错「SSH 主机密钥指纹不匹配：期望 … 实际 …」时，先登录服务器用 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`（或对应 key 类型）核对实际指纹确与报错中的「实际」一致；确认是服务器合法重装换 key 后，在「发布管理 → 服务器配置」编辑服务器弹窗中核对已展示的「已信任主机指纹（TOFU）」并点击「重置主机指纹」确认重置（或更新 `host`/`sshPort` 自动清空，或调用 `PUT /api/release/servers/:id` 传 `clearHostKey: true`），下次连接重新学习；若无法核对一致则按中间人风险处理，不要重置。
   - 服务器日常发布连接应使用低权限账号 `lingcraft-deploy` + 密钥认证（非 root + 密码）；本地开发若出现 `root@... Permission denied` 或认证失败，先在「发布管理 → 服务器配置」确认账号/认证方式/凭据是否正确，再测试 SSH。
5. **临时隧道与本地预览进程精确登记、用后精确回收**：
   - 本地验收用的 SSH 端口转发（如把本地 443/18443 映射到远端 443/18443）和临时本地管理实例（如临时端口 7020）在启动时记录 PID 与监听端口。
   - 用完按记录的 PID 精确停止对应进程树，再用 `netstat -ano` 确认对应端口无残留监听；本机用户原有的开发服务（如 5173、7001 上的 `pnpm dev`）不动。需要域名 + 真实证书验收且域名尚未备案时，使用带 `--host-resolver-rules=MAP <domain> 127.0.0.1` 的浏览器配合本地转发走原生 TLS 校验，不改服务器证书或 Nginx 绕过备案拦截配置。
6. **公网域名访问遵守 ICP 备案规则**：
   - 中国大陆 ECS 绑定未备案域名时，80 端口会被机房侧拦截（`Server: Beaver` 403），443 端口 TLS 握手按 SNI 被重置。遇到该现象先核实备案状态，引导用户在阿里云完成 ICP 备案；应用侧证书签发/续期使用 lego 的 **TLS-ALPN-01**（443 端口，命令必须带 `--email` 与 `--accept-tos`），不依赖 80 端口 HTTP-01。
