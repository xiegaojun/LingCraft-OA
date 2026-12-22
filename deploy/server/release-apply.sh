#!/usr/bin/env bash
# LingCraft-OA 原子版本切换/发布执行脚本（脱离业务进程生命周期运行）。
# 契约见 docs/specs/v4/04-runtime-layout.md 第 6 节。
set -Eeuo pipefail

ENV_KEY=""
RELEASE_ID=""
TASK_ID=""
ACTION=""
MODE="switch"
OPERATOR="system"
PACKAGE_SHA256=""
ENV_FILE=""
HEALTH_TIMEOUT="${RELEASE_HEALTH_TIMEOUT_SECONDS:-90}"

usage() {
  cat >&2 <<'EOF'
用法: release-apply.sh --env <test|prod> --release-id <id> [--task-id <id>]
      [--action publish|promote|switch] [--mode deploy|switch|rollback] [--operator <name>]
      [--package-sha256 <64hex>] [--env-file <path>] [--health-timeout <sec>]
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --)
      shift
      ;;
    --env) ENV_KEY="${2:-}"; shift 2 ;;
    --release-id) RELEASE_ID="${2:-}"; shift 2 ;;
    --task-id) TASK_ID="${2:-}"; shift 2 ;;
    --action) ACTION="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --operator) OPERATOR="${2:-}"; shift 2 ;;
    --package-sha256) PACKAGE_SHA256="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --health-timeout) HEALTH_TIMEOUT="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[release-apply] 未知参数: $1" >&2; usage; exit 2 ;;
  esac
done

die() {
  echo "[release-apply] ERROR: $*" >&2
  return 1
}

# 严格白名单校验外部输入
case "$ENV_KEY" in
  test|prod) ;;
  *) echo "[release-apply] env 必须为 test|prod" >&2; exit 2 ;;
esac

case "$RELEASE_ID" in
  *..*|"") echo "[release-apply] releaseId 非法" >&2; exit 2 ;;
esac
if ! [[ "$RELEASE_ID" =~ ^[A-Za-z0-9._-]{8,80}$ ]]; then
  echo "[release-apply] releaseId 格式非法" >&2
  exit 2
fi

if [ -z "$TASK_ID" ]; then
  TASK_ID="task-$(date -u +%Y%m%d%H%M%S)-$$"
fi
case "$TASK_ID" in
  *..*|"") echo "[release-apply] taskId 非法" >&2; exit 2 ;;
esac
if ! [[ "$TASK_ID" =~ ^[A-Za-z0-9._-]{8,80}$ ]]; then
  echo "[release-apply] taskId 格式非法" >&2
  exit 2
fi

case "$MODE" in
  deploy|switch|rollback) ;;
  *) echo "[release-apply] mode 非法" >&2; exit 2 ;;
esac
if [ -z "$ACTION" ]; then
  if [ "$MODE" = "deploy" ]; then ACTION="publish"; else ACTION="switch"; fi
fi
case "$ACTION" in
  publish|promote|switch) ;;
  *) echo "[release-apply] action 非法" >&2; exit 2 ;;
esac
if [ "${#OPERATOR}" -gt 128 ]; then
  echo "[release-apply] operator 过长" >&2
  exit 2
fi
if [ -n "$PACKAGE_SHA256" ] && ! [[ "$PACKAGE_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "[release-apply] package-sha256 须为 64 位小写 hex" >&2
  exit 2
fi
if ! [[ "$HEALTH_TIMEOUT" =~ ^[1-9][0-9]{0,3}$ ]]; then
  echo "[release-apply] health-timeout 须为正整数秒" >&2
  exit 2
fi

BASE_ROOT="${RELEASE_BASE_DIR:-/opt/lingcraft}"
STATE_ROOT="${RELEASE_STATE_ROOT:-/var/lib/lingcraft}"
for root_var in "$BASE_ROOT" "$STATE_ROOT"; do
  if [[ ! "$root_var" =~ ^(/|[A-Za-z]:/) ]]; then
    echo "[release-apply] 根目录必须为绝对路径: $root_var" >&2
    exit 2
  fi
done

TEST_MODE="${RELEASE_TEST_MODE:-false}"
RELEASE_ENV_DIR="$BASE_ROOT/$ENV_KEY"
RELEASES_DIR="$RELEASE_ENV_DIR/releases"
RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"
CURRENT_LINK="$RELEASE_ENV_DIR/current"
WEB_STATIC_DIR="$RELEASE_ENV_DIR/web-static"
BACKUP_DIR="$RELEASE_ENV_DIR/backups"
STATE_DIR="$STATE_ROOT/$ENV_KEY"
TASK_FILE="$STATE_DIR/tasks/$TASK_ID.json"
EVENTS_FILE="$STATE_DIR/events.jsonl"

if [ -z "$ENV_FILE" ]; then
  ENV_FILE="/etc/lingcraft/${ENV_KEY}.env"
fi

to_node_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

START_EPOCH_MS="$(node -e 'process.stdout.write(String(Date.now()))')"
FROM_RELEASE_ID=""
SWITCH_DONE=0
ERROR_HANDLED=0
LAST_ERROR=""
BACKUP_FILE_PATH=""

# 只读解析 systemd EnvironmentFile 中的指定键（不 source、不执行 shell）
read_env_value() {
  local key="$1"
  ENV_FILE_PATH="$ENV_FILE" ENV_KEY_TO_READ="$key" node -e '
    const fs = require("fs");
    const file = process.env.ENV_FILE_PATH;
    const key = process.env.ENV_KEY_TO_READ;
    if (!fs.existsSync(file)) process.exit(0);
    for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx <= 0) continue;
      if (line.slice(0, idx).trim() !== key) continue;
      let v = line.slice(idx + 1).trim();
      if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) v = v.slice(1, -1);
      process.stdout.write(v);
      break;
    }
  '
}

# 原子更新任务 JSON（node 写临时文件后 rename）
update_task() {
  local step="$1" progress="$2" status="$3" message="${4:-}" finished="${5:-0}" set_error="${6:-0}" error_msg="${7:-}"
  TASK_FILE_PATH="$TASK_FILE" T_STEP="$step" T_PROGRESS="$progress" T_STATUS="$status" \
  T_LOG="$message" T_FINISHED="$finished" T_SET_ERROR="$set_error" T_ERROR="$error_msg" \
  T_BACKUP="$BACKUP_FILE_PATH" T_PACKAGE_SHA="$PACKAGE_SHA256" node -e '
    const fs = require("fs"), path = require("path");
    const file = process.env.TASK_FILE_PATH;
    let data = {};
    try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    if (process.env.T_STEP) data.step = process.env.T_STEP;
    if (process.env.T_PROGRESS !== "") data.progress = Number(process.env.T_PROGRESS);
    if (process.env.T_STATUS) data.status = process.env.T_STATUS;
    data.updatedAt = new Date().toISOString();
    if (Array.isArray(data.logs)) data.logs = data.logs.filter((x) => typeof x === "string");
    else data.logs = [];
    if (process.env.T_LOG) data.logs.push(`${data.updatedAt} ${process.env.T_LOG}`);
    data.logs = data.logs.slice(-100);
    if (process.env.T_FINISHED === "1") data.finishedAt = data.updatedAt;
    if (process.env.T_BACKUP) data.backupFile = process.env.T_BACKUP;
    if (process.env.T_SET_ERROR === "1") data.error = process.env.T_ERROR || "unknown error";
    if (process.env.T_PACKAGE_SHA) data.packageSha256 = process.env.T_PACKAGE_SHA;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, file);
  '
}

append_event() {
  local status="$1" note="$2" final_release_id="$3"
  EVENTS_FILE_PATH="$EVENTS_FILE" EV_ID="${TASK_ID}-${START_EPOCH_MS}-${status}" EV_TIME="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" \
  EV_ENV="$ENV_KEY" EV_ACTION="$ACTION" EV_RELEASE="$final_release_id" EV_PREV="$FROM_RELEASE_ID" \
  EV_OPERATOR="$OPERATOR" EV_STATUS="$status" EV_START="$START_EPOCH_MS" EV_BACKUP="$BACKUP_FILE_PATH" \
  EV_SHA="$PACKAGE_SHA256" EV_NOTE="$note" node -e '
    const fs = require("fs");
    const labels = { publish: "版本发布", promote: "跨机转推", switch: "版本切换" };
    const e = process.env;
    const event = {
      id: e.EV_ID,
      time: e.EV_TIME,
      envKey: e.EV_ENV,
      action: e.EV_ACTION,
      actionLabel: labels[e.EV_ACTION] || e.EV_ACTION,
      releaseId: e.EV_RELEASE || null,
      previousReleaseId: e.EV_PREV || null,
      operator: e.EV_OPERATOR,
      status: e.EV_STATUS,
      durationMs: Math.max(0, Date.now() - Number(e.EV_START)),
      backupFile: e.EV_BACKUP || null,
      packageSha256: e.EV_SHA || null,
    };
    if (e.EV_NOTE) event.note = e.EV_NOTE.slice(0, 500);
    fs.mkdirSync(require("path").dirname(e.EVENTS_FILE_PATH), { recursive: true });
    fs.appendFileSync(e.EVENTS_FILE_PATH, JSON.stringify(event) + "\n", "utf8");
  '
}

# 可移植原子切换 current 软链接（Linux 生产走 ln -s + mv -Tf；测试模式用 Node junction/rename 兼容 Windows）
switch_current_link() {
  local target_dir="$1"
  if [ "$TEST_MODE" = "true" ]; then
    node -e '
      const fs = require("fs"), path = require("path");
      const target = path.resolve(process.argv[1]);
      const link = path.resolve(process.argv[2]);
      const tmp = path.join(path.dirname(link), `.current-${process.pid}.tmp`);
      fs.rmSync(tmp, { force: true, recursive: true });
      fs.symlinkSync(target, tmp, process.platform === "win32" ? "junction" : "dir");
      const removeLinkOnly = (p) => {
        try { fs.unlinkSync(p); return; } catch (e) {
          if (e.code === "ENOENT") return;
          if (e.code === "EPERM" || e.code === "EISDIR") {
            try { fs.rmdirSync(p); return; } catch (e2) { if (e2.code === "ENOENT") return; throw e2; }
          }
          throw e;
        }
      };
      removeLinkOnly(link);
      fs.renameSync(tmp, link);
    ' "$target_dir" "$CURRENT_LINK"
  else
    local tmp_link="$RELEASE_ENV_DIR/.current-${TASK_ID}.tmp"
    rm -f "$tmp_link"
    ln -s "$target_dir" "$tmp_link"
    mv -Tf "$tmp_link" "$CURRENT_LINK"
  fi
}

sync_web_static() {
  local src_dir="$1"
  mkdir -p "$WEB_STATIC_DIR/assets"
  if [ -d "$src_dir/web/assets" ]; then
    cp -R "$src_dir/web/assets/." "$WEB_STATIC_DIR/assets/"
  fi
  cp "$src_dir/web/index.html" "$WEB_STATIC_DIR/.index.html.${TASK_ID}.tmp"
  mv -f "$WEB_STATIC_DIR/.index.html.${TASK_ID}.tmp" "$WEB_STATIC_DIR/index.html"
  cp "$src_dir/web/version.json" "$WEB_STATIC_DIR/.version.json.${TASK_ID}.tmp"
  mv -f "$WEB_STATIC_DIR/.version.json.${TASK_ID}.tmp" "$WEB_STATIC_DIR/version.json"
}

health_check_once() {
  if [ "$TEST_MODE" = "true" ]; then
    if [ "${RELEASE_TEST_FORCE_HEALTH_FAIL:-false}" = "true" ]; then return 1; fi
    node -e '
      const fs = require("fs"), path = require("path");
      const [link, targetDir, staticDir, releaseId] = process.argv.slice(1);
      try {
        if (fs.realpathSync(link) !== fs.realpathSync(targetDir)) process.exit(1);
        const htmlMatch = fs.readFileSync(path.join(link, "web", "index.html"), "utf8") ===
          fs.readFileSync(path.join(staticDir, "index.html"), "utf8");
        const ver = JSON.parse(fs.readFileSync(path.join(staticDir, "version.json"), "utf8"));
        process.exit(htmlMatch && ver.releaseId === releaseId ? 0 : 1);
      } catch { process.exit(1); }
    ' "$CURRENT_LINK" "$RELEASE_DIR" "$WEB_STATIC_DIR" "$RELEASE_ID"
    return $?
  fi
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT_VALUE}/api/auth/me" 2>/dev/null || true)"
  [ -n "$code" ] && [ "$code" != "000" ]
}

wait_healthy() {
  local elapsed=0
  while [ "$elapsed" -lt "$HEALTH_TIMEOUT" ]; do
    if health_check_once; then return 0; fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  return 1
}

on_error() {
  local code="${1:-1}"
  local msg="${2:-${LAST_ERROR:-命令执行失败（exit=$code）}}"
  if [ "$ERROR_HANDLED" = "1" ]; then return 0; fi
  ERROR_HANDLED=1
  trap - ERR
  echo "[release-apply] 任务失败: $msg" >&2

  local after_release="$RELEASE_ID"
  if [ "$SWITCH_DONE" = "1" ] && [ -n "$FROM_RELEASE_ID" ]; then
    local prev_dir="$RELEASES_DIR/$FROM_RELEASE_ID"
    if [ -d "$prev_dir" ]; then
      update_task "rollback" 92 "running" "开始自动回退到 $FROM_RELEASE_ID" 0 0 "" || true
      if switch_current_link "$prev_dir"; then
        sync_web_static "$prev_dir" || true
        SWITCH_DONE=0
        after_release="$FROM_RELEASE_ID"
        if [ "$TEST_MODE" != "true" ]; then
          systemctl restart "lingcraft-${ENV_KEY}.service" || true
          sleep 2
          health_check_once || true
        fi
      else
        echo "[release-apply] 回退切换 current 失败，请人工检查 $prev_dir" >&2
      fi
    fi
  fi

  LAST_ERROR="$msg"
  # 先落台账事件再写终态任务 JSON：前端一旦轮询到终态，overview 事件与回退结果必然已可见
  append_event "failed" "$msg" "$after_release" || true
  update_task "rollback" 100 "failed" "任务失败: $msg" 1 1 "$msg" || true
  exit "$code"
}
trap 'on_error "$?" "${LAST_ERROR:-命令执行失败}"' ERR

# 端口解析：进程环境 PORT > env 文件 PORT > 环境默认（test 7002 / prod 7001）
DEFAULT_PORT="7002"
if [ "$ENV_KEY" = "prod" ]; then DEFAULT_PORT="7001"; fi
PORT_VALUE="${PORT:-}"
if [ -z "$PORT_VALUE" ]; then PORT_VALUE="$(read_env_value PORT)"; fi
if [ -z "$PORT_VALUE" ]; then PORT_VALUE="$DEFAULT_PORT"; fi
if ! [[ "$PORT_VALUE" =~ ^[0-9]{1,5}$ ]]; then
  echo "[release-apply] PORT 非法" >&2
  exit 2
fi

mkdir -p "$RELEASES_DIR" "$STATE_DIR/tasks" "$BACKUP_DIR" "$WEB_STATIC_DIR/assets"

# 环境互斥锁 flock
if command -v flock >/dev/null 2>&1; then
  exec 9>"$STATE_DIR/switch.lock"
  if ! flock -w 60 9; then
    echo "[release-apply] 获取环境部署锁超时" >&2
    exit 1
  fi
fi

# 写初始任务 JSON（同时解析当前运行版本 fromReleaseId）
INIT_JSON="$(CURRENT_LINK_PATH="$CURRENT_LINK" TASK_FILE_PATH="$TASK_FILE" ENV_KEY="$ENV_KEY" ACTION="$ACTION" \
  TASK_ID="$TASK_ID" TARGET_ID="$RELEASE_ID" START_MS="$START_EPOCH_MS" node -e '
  const fs = require("fs"), path = require("path");
  let prev = null;
  try {
    const real = fs.realpathSync(process.env.CURRENT_LINK_PATH);
    if (path.basename(path.dirname(real)) === "releases") prev = path.basename(real);
  } catch {}
  const startedAt = new Date(Number(process.env.START_MS)).toISOString();
  process.stdout.write(JSON.stringify({
    taskId: process.env.TASK_ID,
    envKey: process.env.ENV_KEY,
    action: process.env.ACTION,
    status: "running",
    step: "init",
    progress: 0,
    logs: [`${startedAt} 开始执行 ${process.env.ACTION} -> ${process.env.TARGET_ID}`],
    fromReleaseId: prev,
    targetReleaseId: process.env.TARGET_ID,
    startedAt,
    updatedAt: startedAt,
    finishedAt: null,
    backupFile: null,
    error: null,
  }));
')"
TASK_FILE_PATH="$TASK_FILE" INIT_JSON="$INIT_JSON" node -e '
  const fs = require("fs");
  const file = process.env.TASK_FILE_PATH;
  fs.writeFileSync(file + "." + process.pid + ".tmp", process.env.INIT_JSON, "utf8");
  fs.renameSync(file + "." + process.pid + ".tmp", file);
'
FROM_RELEASE_ID="$(TASK_FILE_PATH="$TASK_FILE" node -e 'try{process.stdout.write(JSON.parse(require("fs").readFileSync(process.env.TASK_FILE_PATH,"utf8")).fromReleaseId||"")}catch{}')"
if [ -n "$FROM_RELEASE_ID" ]; then
  if ! [[ "$FROM_RELEASE_ID" =~ ^[A-Za-z0-9._-]{8,80}$ ]] || [[ "$FROM_RELEASE_ID" == *..* ]]; then
    FROM_RELEASE_ID=""
  fi
fi

# 1. 校验目标版本目录与元数据
if ! node -e '
  const fs = require("fs"), path = require("path");
  const [dir, relId] = process.argv.slice(1);
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) process.exit(1);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "release-meta.json"), "utf8"));
    if (meta.releaseId !== relId) process.exit(1);
    for (const rel of ["web/index.html", "web/version.json", "server"]) {
      const p = path.join(dir, rel);
      if (rel === "server" ? !fs.existsSync(p) : !fs.statSync(p).isFile()) {
        // 测试目录允许只提供 web 资源与 release-meta.json（无 server 目录时不做真实重启）
        if (rel !== "server") process.exit(1);
      }
    }
    process.exit(0);
  } catch { process.exit(1); }
' "$RELEASE_DIR" "$RELEASE_ID"; then
  LAST_ERROR="目标版本目录或元数据不合法: $RELEASE_ID"
  on_error 1 "$LAST_ERROR"
fi
update_task "init" 10 "running" "校验通过，原版本=${FROM_RELEASE_ID:-none}" 0 0 ""

# 2. 数据库备份（保留最近 20 份）
TS_COMPACT="$(date -u +%Y%m%d%H%M%S)"
BACKUP_FILE_PATH="$BACKUP_DIR/db-${ENV_KEY}-${TS_COMPACT}-${TASK_ID}.sql.gz"
if [ "$TEST_MODE" = "true" ]; then
  BACKUP_OUT="$BACKUP_FILE_PATH" node -e '
    const fs = require("fs"), zlib = require("zlib");
    const sql = `-- LingCraft-OA simulated backup (RELEASE_TEST_MODE)\n-- time: ${new Date().toISOString()}\nSELECT 1;\n`;
    fs.writeFileSync(process.env.BACKUP_OUT, zlib.gzipSync(sql));
  '
else
  MYSQL_HOST_V="${MYSQL_HOST:-$(read_env_value MYSQL_HOST)}"; MYSQL_HOST_V="${MYSQL_HOST_V:-127.0.0.1}"
  MYSQL_PORT_V="${MYSQL_PORT:-$(read_env_value MYSQL_PORT)}"; MYSQL_PORT_V="${MYSQL_PORT_V:-3306}"
  MYSQL_USER_V="${MYSQL_USER:-$(read_env_value MYSQL_USER)}"; MYSQL_USER_V="${MYSQL_USER_V:-root}"
  MYSQL_DB_V="${MYSQL_DATABASE:-$(read_env_value MYSQL_DATABASE)}"
  MYSQL_PWD_V="${MYSQL_PASSWORD:-$(read_env_value MYSQL_PASSWORD)}"
  if [[ ! "$MYSQL_PORT_V" =~ ^[0-9]{1,5}$ ]] || [[ ! "$MYSQL_USER_V" =~ ^[A-Za-z0-9_.@-]{1,64}$ ]]; then
    LAST_ERROR="数据库备份连接配置不合法"
    on_error 1 "$LAST_ERROR"
  fi
  if [[ ! "$MYSQL_DB_V" =~ ^[A-Za-z0-9_$-]{1,64}$ || "$MYSQL_DB_V" == -* ]]; then
    LAST_ERROR="MYSQL_DATABASE 未配置或格式非法"
    on_error 1 "$LAST_ERROR"
  fi
  TMP_BACKUP="${BACKUP_FILE_PATH}.tmp"
  DUMP_ARGS=(--host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --single-transaction --skip-lock-tables --column-statistics=0)
  if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump "${DUMP_ARGS[@]}" "$MYSQL_DB_V" | gzip -c > "$TMP_BACKUP" ); then
    DUMP_ARGS=(--host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --single-transaction --skip-lock-tables)
    if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump "${DUMP_ARGS[@]}" "$MYSQL_DB_V" | gzip -c > "$TMP_BACKUP" ); then
      rm -f "$TMP_BACKUP"
      LAST_ERROR="mysqldump 备份失败"
      on_error 1 "$LAST_ERROR"
    fi
  fi
  unset MYSQL_PWD_V MYSQL_PWD
  mv -f "$TMP_BACKUP" "$BACKUP_FILE_PATH"
fi
# 仅清理本脚本生成的匹配命名文件，保留最新 20 份
while IFS= read -r old_bak; do
  [ -n "$old_bak" ] && rm -f -- "$old_bak"
done < <(ls -1t "$BACKUP_DIR"/db-"$ENV_KEY"-*.sql.gz 2>/dev/null | tail -n +21 || true)
update_task "backup" 20 "running" "数据库备份完成: $BACKUP_FILE_PATH" 0 0 ""

# 3. 预生成 manifest 与权限准备（发布包才有 start-prod.mjs）
if [ -f "$RELEASE_DIR/server/scripts/start-prod.mjs" ]; then
  if ! node "$(to_node_path "$RELEASE_DIR/server/scripts/start-prod.mjs")" --base-dir "$(to_node_path "$RELEASE_DIR/server")" --gen-manifest; then
    LAST_ERROR="预生成生产 manifest 失败"
    on_error 1 "$LAST_ERROR"
  fi
  mkdir -p "$RELEASE_DIR/server/run"
  if [ "$TEST_MODE" != "true" ] && id lingcraft-app >/dev/null 2>&1; then
    chown -R lingcraft-app:lingcraft-app "$RELEASE_DIR/server/.egg" "$RELEASE_DIR/server/run" || true
  fi
fi
if [ "$TEST_MODE" != "true" ] && id lingcraft-app >/dev/null 2>&1; then
  chown -R lingcraft-app:lingcraft-app "$STATE_DIR" || true
  if [ -d "$RELEASE_DIR/server" ]; then
    chown -R lingcraft-app:lingcraft-app "$RELEASE_DIR/server/run" 2>/dev/null || true
  fi
fi
update_task "preflight" 35 "running" "运行目录与 manifest 预检完成" 0 0 ""

# 4. 原子切 current 与静态资源合并
switch_current_link "$RELEASE_DIR"
SWITCH_DONE=1
sync_web_static "$RELEASE_DIR"
update_task "switch" 50 "running" "current 与静态入口已切换到 $RELEASE_ID" 0 0 ""

# 5. 重启服务
if [ "$TEST_MODE" = "true" ]; then
  update_task "restart" 70 "running" "测试模式跳过 systemctl restart lingcraft-${ENV_KEY}.service" 0 0 ""
else
  if ! systemctl restart "lingcraft-${ENV_KEY}.service"; then
    LAST_ERROR="systemctl restart lingcraft-${ENV_KEY}.service 失败"
    on_error 1 "$LAST_ERROR"
  fi
  update_task "restart" 70 "running" "已重启服务 lingcraft-${ENV_KEY}.service" 0 0 ""
fi

# 6. 健康检查
if ! wait_healthy; then
  LAST_ERROR="健康检查超时未通过（${HEALTH_TIMEOUT}s）"
  on_error 1 "$LAST_ERROR"
fi
update_task "health" 85 "running" "健康检查通过" 0 0 ""

# 7. 终态写入（先提交台账事件，再写 success 终态任务文件作为提交标记）
append_event "success" "" "$RELEASE_ID"
update_task "done" 100 "success" "任务完成" 1 0 ""
echo "[release-apply] 成功: env=$ENV_KEY releaseId=$RELEASE_ID taskId=$TASK_ID"
exit 0
