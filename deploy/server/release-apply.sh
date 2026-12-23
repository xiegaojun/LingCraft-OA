#!/usr/bin/env bash
# LingCraft-OA 原子版本切换/发布执行脚本（由 root wrapper 在独立 systemd 单元内调用）。
# 契约见 docs/specs/v4/04-runtime-layout.md 第 6、10 节。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops-common.sh
source "$SCRIPT_DIR/ops-common.sh"

ENV_KEY=""
RELEASE_ID=""
TASK_ID=""
ACTION=""
MODE="switch"
OPERATOR="${LC_OPERATOR:-system}"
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
    --) shift ;;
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

case "$ENV_KEY" in
  test|prod) ;;
  *) echo "[release-apply] env 必须为 test|prod" >&2; exit 2 ;;
esac

if [[ ! "$RELEASE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$ ]] || [[ "$RELEASE_ID" == *..* ]]; then
  echo "[release-apply] releaseId 格式非法" >&2
  exit 2
fi

if [ -z "$TASK_ID" ]; then
  TASK_ID="task-$(date -u +%Y%m%d%H%M%S)-$$"
fi
if [[ ! "$TASK_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$ ]] || [[ "$TASK_ID" == *..* ]]; then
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
  if ! lc_op_assert_abs_root "$root_var"; then
    echo "[release-apply] 根目录必须为绝对路径: $root_var" >&2
    exit 2
  fi
done

MIN_FREE_BYTES="${RELEASE_MIN_FREE_BYTES:-3221225472}"
if ! [[ "$MIN_FREE_BYTES" =~ ^[0-9]+$ ]]; then
  echo "[release-apply] RELEASE_MIN_FREE_BYTES 须为非负整数" >&2
  exit 2
fi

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

to_node_path() { lc_op_to_node_path "$1"; }

START_EPOCH_MS="$(node -e 'process.stdout.write(String(Date.now()))')"
FROM_RELEASE_ID=""
ROLLED_BACK_TO=""
SWITCH_DONE=0
EXIT_HANDLED=0
LAST_ERROR=""
BACKUP_FILE_PATH=""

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
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o660 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o660); } catch {}
  '
}

append_event() {
  local status="$1" note="$2" failed_target="$3" rolled_back="$4"
  EVENTS_FILE_PATH="$EVENTS_FILE" EV_ID="${TASK_ID}-${START_EPOCH_MS}-${status}" \
  EV_ENV="$ENV_KEY" EV_ACTION="$ACTION" EV_RELEASE="$failed_target" EV_PREV="$FROM_RELEASE_ID" \
  EV_ROLLBACK="$rolled_back" EV_OPERATOR="$OPERATOR" EV_STATUS="$status" EV_START="$START_EPOCH_MS" \
  EV_BACKUP="$BACKUP_FILE_PATH" EV_SHA="$PACKAGE_SHA256" EV_NOTE="$note" node -e '
    const fs = require("fs");
    const e = process.env;
    const labels = { publish: "版本发布", promote: "跨机转推", switch: "版本切换" };
    const event = {
      id: e.EV_ID,
      time: new Date().toISOString(),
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
    if (e.EV_STATUS === "failed") {
      event.rolledBackToReleaseId = e.EV_ROLLBACK || null;
      event.error = (e.EV_NOTE || "unknown error").slice(0, 500);
    }
    if (e.EV_NOTE) event.note = e.EV_NOTE.slice(0, 500);
    fs.mkdirSync(require("path").dirname(e.EVENTS_FILE_PATH), { recursive: true });
    fs.appendFileSync(e.EVENTS_FILE_PATH, JSON.stringify(event) + "\n", { encoding: "utf8", mode: 0o660 });
    try { fs.chmodSync(e.EVENTS_FILE_PATH, 0o660); } catch {}
  '
}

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
    ' "$(to_node_path "$target_dir")" "$(to_node_path "$CURRENT_LINK")"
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
    ' "$(to_node_path "$CURRENT_LINK")" "$(to_node_path "$RELEASE_DIR")" "$(to_node_path "$WEB_STATIC_DIR")" "$RELEASE_ID"
    return $?
  fi
  # 必须 2xx 且明确返回 code=0 / data.db=true（401/404/502 一律不算通过）
  curl -fsS --max-time 5 "http://127.0.0.1:${PORT_VALUE}/api/health" 2>/dev/null | \
    node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const j=JSON.parse(s);process.exit(j.code===0&&j.data&&j.data.db===true?0:1)}catch{process.exit(1)}})'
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

# 把任务写成 failed（绝不覆盖已成功终态，保留原 logs 与已有字段）
mark_task_failed() {
  local msg="$1"
  TASK_FILE_PATH="$TASK_FILE" FAIL_MSG="$msg" T_TASK_ID="$TASK_ID" T_ENV="$ENV_KEY" T_ACTION="$ACTION" \
  T_TARGET="$RELEASE_ID" T_FROM="$FROM_RELEASE_ID" T_BACKUP="$BACKUP_FILE_PATH" node -e '
    const fs = require("fs"), path = require("path");
    const e = process.env;
    const file = e.TASK_FILE_PATH;
    let data = null;
    try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    if (data && data.status === "success") process.exit(0);
    data = data && typeof data === "object" ? data : {};
    const now = new Date().toISOString();
    const logs = Array.isArray(data.logs) ? data.logs.filter((x) => typeof x === "string") : [];
    logs.push(`${now} 任务失败: ${e.FAIL_MSG}`);
    data = Object.assign({
      taskId: e.T_TASK_ID,
      envKey: e.T_ENV,
      action: e.T_ACTION,
      fromReleaseId: e.T_FROM || null,
      targetReleaseId: e.T_TARGET,
      startedAt: now,
    }, data, {
      status: "failed",
      updatedAt: now,
      finishedAt: now,
      error: e.FAIL_MSG.slice(0, 1000),
      logs: logs.slice(-100),
    });
    if (data.progress === undefined || typeof data.progress !== "number") data.progress = 100;
    if (data.step === undefined) data.step = "init";
    if (e.T_BACKUP) data.backupFile = e.T_BACKUP;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o660 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o660); } catch {}
  '
}

# 统一 EXIT trap：覆盖 flock 超时、显式 exit 1、set -e 意外退出等所有非 0 路径
on_exit() {
  local code="${1:-0}"
  if [ "$code" = "0" ]; then return 0; fi
  if [ "$EXIT_HANDLED" = "1" ]; then return 0; fi
  EXIT_HANDLED=1
  trap - EXIT ERR

  local msg="${LAST_ERROR:-命令执行失败（exit=$code）}"
  echo "[release-apply] 任务失败: $msg" >&2

  local rolled_back_to=""
  if [ "$SWITCH_DONE" = "1" ] && [ -n "$FROM_RELEASE_ID" ]; then
    local prev_dir="$RELEASES_DIR/$FROM_RELEASE_ID"
    if [ -d "$prev_dir" ]; then
      update_task "rollback" 92 "running" "开始自动回退到 $FROM_RELEASE_ID" 0 0 "" || true
      if switch_current_link "$prev_dir"; then
        sync_web_static "$prev_dir" || true
        SWITCH_DONE=0
        rolled_back_to="$FROM_RELEASE_ID"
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
  ROLLED_BACK_TO="$rolled_back_to"

  if [ "${TASK_DIR_READY:-0}" = "1" ]; then
    # 先落台账事件再写终态任务 JSON；失败事件 releaseId 是失败的目标版本，rolledBackToReleaseId 是回退恢复版本
    append_event "failed" "$msg" "$RELEASE_ID" "$ROLLED_BACK_TO" || true
    mark_task_failed "$msg" || true
    if [ "$TEST_MODE" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
      chown root:lingcraft-app "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
      chmod 0660 "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
    fi
  fi
  exit "$code"
}
trap 'on_exit "$?"' EXIT
trap 'LAST_ERROR="${LAST_ERROR:-未捕获命令失败}"; exit 1' ERR

on_error() {
  local code="${1:-1}" msg="${2:-命令执行失败}"
  LAST_ERROR="$msg"
  exit "$code"
}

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
TASK_DIR_READY=1
chmod 2770 "$STATE_DIR" "$STATE_DIR/tasks" 2>/dev/null || true

# 1. 先写初始任务 JSON（确保任何后续退出都有任务文件可置 failed）
INIT_JSON="$(CURRENT_LINK_PATH="$CURRENT_LINK" TASK_FILE_PATH="$TASK_FILE" ENV_KEY="$ENV_KEY" ACTION="$ACTION" \
  TASK_ID="$TASK_ID" TARGET_ID="$RELEASE_ID" START_MS="$START_EPOCH_MS" OPERATOR="$OPERATOR" node -e '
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
    operator: process.env.OPERATOR,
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
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, process.env.INIT_JSON, { encoding: "utf8", mode: 0o660 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o660); } catch {}
'
FROM_RELEASE_ID="$(TASK_FILE_PATH="$TASK_FILE" node -e 'try{process.stdout.write(JSON.parse(require("fs").readFileSync(process.env.TASK_FILE_PATH,"utf8")).fromReleaseId||"")}catch{}')"
if [ -n "$FROM_RELEASE_ID" ]; then
  if ! [[ "$FROM_RELEASE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$ ]] || [[ "$FROM_RELEASE_ID" == *..* ]]; then
    FROM_RELEASE_ID=""
  fi
fi

# 2. 环境互斥锁 flock（获取失败走 EXIT trap 写 failed，不再遗留永久 pending）
if command -v flock >/dev/null 2>&1; then
  exec 9>"$STATE_DIR/switch.lock"
  if ! flock -w 60 9; then
    on_error 1 "获取环境部署锁超时（60s）"
  fi
fi

# 3. 校验目标版本目录与元数据
if ! node -e '
  const fs = require("fs"), path = require("path");
  const [dir, relId] = process.argv.slice(1);
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) process.exit(1);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "release-meta.json"), "utf8"));
    if (meta.releaseId !== relId) process.exit(1);
    for (const rel of ["web/index.html", "web/version.json"]) {
      if (!fs.statSync(path.join(dir, rel)).isFile()) process.exit(1);
    }
    process.exit(0);
  } catch { process.exit(1); }
' "$(to_node_path "$RELEASE_DIR")" "$RELEASE_ID"; then
  on_error 1 "目标版本目录或元数据不合法: $RELEASE_ID"
fi
update_task "init" 10 "running" "校验通过，原版本=${FROM_RELEASE_ID:-none}" 0 0 ""

# 4. 磁盘兜底检查（默认 3 GiB，可用 RELEASE_MIN_FREE_BYTES 覆盖）
FREE_BYTES="$(node -e '
  const fs = require("fs");
  const st = fs.statfsSync(process.argv[1]);
  process.stdout.write(String(Number(st.bavail) * Number(st.bsize)));
' "$(to_node_path "$BASE_ROOT")" 2>/dev/null || echo 0)"
if [[ ! "$FREE_BYTES" =~ ^[0-9]+$ ]] || [ "$FREE_BYTES" -lt "$MIN_FREE_BYTES" ]; then
  on_error 1 "磁盘剩余空间不足（可用 ${FREE_BYTES} 字节 < 阈值 ${MIN_FREE_BYTES} 字节）"
fi

# 5. 数据库备份（mysqldump utf8mb4 + hex-blob，保留最近 20 份）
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
    on_error 1 "数据库备份连接配置不合法"
  fi
  if [[ ! "$MYSQL_DB_V" =~ ^[A-Za-z0-9_]{1,64}$ ]] || [[ "$MYSQL_DB_V" == -* ]]; then
    on_error 1 "MYSQL_DATABASE 未配置或格式非法（仅允许字母数字下划线且不以 - 开头）"
  fi
  TMP_BACKUP="${BACKUP_FILE_PATH}.tmp"
  DUMP_ARGS=(--host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --single-transaction --skip-lock-tables --no-tablespaces --default-character-set=utf8mb4 --hex-blob)
  if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump "${DUMP_ARGS[@]}" --column-statistics=0 "$MYSQL_DB_V" | gzip -c > "$TMP_BACKUP" ); then
    if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump "${DUMP_ARGS[@]}" "$MYSQL_DB_V" | gzip -c > "$TMP_BACKUP" ); then
      rm -f "$TMP_BACKUP"
      unset MYSQL_PWD_V
      on_error 1 "mysqldump 备份失败"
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

# 6. 预生成生产 manifest、跨版本硬链接去重与权限准备
if [ -f "$RELEASE_DIR/server/scripts/start-prod.mjs" ]; then
  if ! node "$(to_node_path "$RELEASE_DIR/server/scripts/start-prod.mjs")" --base-dir "$(to_node_path "$RELEASE_DIR/server")" --gen-manifest-only; then
    on_error 1 "预生成生产 manifest 失败"
  fi
  mkdir -p "$RELEASE_DIR/server/run" "$RELEASE_DIR/server/logs"
fi
if [ -f "$SCRIPT_DIR/dedupe-release.mjs" ]; then
  if ! node "$(to_node_path "$SCRIPT_DIR/dedupe-release.mjs")" --env "$ENV_KEY" --release-id "$RELEASE_ID" --releases-dir "$(to_node_path "$RELEASES_DIR")"; then
    echo "[release-apply] WARN: 跨版本硬链接去重失败（不影响发布）" >&2
  fi
fi
if [ "$TEST_MODE" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
  # 版本代码统一 root:lingcraft-app 只读属主并保证业务组可进入所有目录，只有 .egg / run / logs 归业务账号可写
  chown -R root:lingcraft-app "$RELEASE_DIR" 2>/dev/null || true
  chmod -R u+rwX,go+rX "$RELEASE_DIR" 2>/dev/null || true
  if [ -d "$RELEASE_DIR/server" ]; then
    mkdir -p "$RELEASE_DIR/server/.egg" "$RELEASE_DIR/server/run" "$RELEASE_DIR/server/logs"
    chown -R lingcraft-app:lingcraft-app "$RELEASE_DIR/server/.egg" "$RELEASE_DIR/server/run" "$RELEASE_DIR/server/logs" 2>/dev/null || true
    chmod 0775 "$RELEASE_DIR/server/.egg" "$RELEASE_DIR/server/run" "$RELEASE_DIR/server/logs" 2>/dev/null || true
  fi
  # state 目录 root:lingcraft-app 共享组权限，后端可读 task/event，写入一律走 root wrapper
  chown -R root:lingcraft-app "$STATE_DIR" 2>/dev/null || true
  chmod 2770 "$STATE_DIR" "$STATE_DIR/tasks" 2>/dev/null || true
  find "$STATE_DIR" -maxdepth 2 -type f \( -name '*.json' -o -name 'events.jsonl' \) -exec chmod 0660 {} + 2>/dev/null || true
fi
update_task "preflight" 35 "running" "manifest 预生成、去重与权限预检完成" 0 0 ""

# 7. 原子切 current 与静态资源合并
switch_current_link "$RELEASE_DIR"
SWITCH_DONE=1
sync_web_static "$RELEASE_DIR"
update_task "switch" 50 "running" "current 与静态入口已切换到 $RELEASE_ID" 0 0 ""

# 8. 重启服务
if [ "$TEST_MODE" = "true" ]; then
  update_task "restart" 70 "running" "测试模式跳过 systemctl restart lingcraft-${ENV_KEY}.service" 0 0 ""
else
  if ! systemctl restart "lingcraft-${ENV_KEY}.service"; then
    on_error 1 "systemctl restart lingcraft-${ENV_KEY}.service 失败"
  fi
  update_task "restart" 70 "running" "已重启服务 lingcraft-${ENV_KEY}.service" 0 0 ""
fi

# 9. 健康检查（真实模式探测 /api/health 的 db:true）
if ! wait_healthy; then
  on_error 1 "健康检查超时未通过（${HEALTH_TIMEOUT}s）"
fi
update_task "health" 85 "running" "健康检查通过" 0 0 ""

# 10. 终态写入（先提交台账事件，再写 success 终态任务文件作为提交标记）
append_event "success" "" "$RELEASE_ID" ""
update_task "done" 100 "success" "任务完成" 1 0 ""
if [ "$TEST_MODE" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
  chown root:lingcraft-app "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
  chmod 0660 "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
fi
trap - EXIT ERR
echo "[release-apply] 成功: env=$ENV_KEY releaseId=$RELEASE_ID taskId=$TASK_ID"
exit 0
