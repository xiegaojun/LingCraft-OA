#!/usr/bin/env bash
# LingCraft-OA 数据库灾难恢复执行脚本（由 db-restore-run.sh root wrapper 在独立单元内启动）。
# 真实模式：先 systemctl stop 业务后端进入硬停写窗口 -> 安全快照 -> 导入 -> systemctl start -> /api/health 验证。
# 契约见 docs/specs/v4/04-runtime-layout.md 第 9、10 节。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops-common.sh
source "$SCRIPT_DIR/ops-common.sh"

ENV_KEY=""
BACKUP_NAME=""
TASK_ID=""
OPERATOR="${LC_OPERATOR:-system}"
ENV_FILE=""

usage() {
  echo "用法: db-restore.sh --env <test|prod> --file <备份文件名> [--task-id <id>] [--operator <name>] [--env-file <path>]" >&2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_KEY="${2:-}"; shift 2 ;;
    --file) BACKUP_NAME="${2:-}"; shift 2 ;;
    --task-id) TASK_ID="${2:-}"; shift 2 ;;
    --operator) OPERATOR="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[db-restore] 未知参数: $1" >&2; usage; exit 2 ;;
  esac
done

case "$ENV_KEY" in test|prod) ;; *) echo "[db-restore] env 非法" >&2; exit 2 ;; esac
if ! [[ "$BACKUP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$ ]] || [[ "$BACKUP_NAME" == *..* ]] || [ "${#BACKUP_NAME}" -gt 200 ]; then
  echo "[db-restore] 备份文件名非法" >&2; exit 2
fi
if [ -z "$TASK_ID" ]; then TASK_ID="task-$(date -u +%Y%m%d%H%M%S)-$$"; fi
if ! [[ "$TASK_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$ ]] || [[ "$TASK_ID" == *..* ]]; then
  echo "[db-restore] taskId 非法" >&2; exit 2
fi
if [ "${#OPERATOR}" -gt 128 ]; then echo "[db-restore] operator 过长" >&2; exit 2; fi

BASE_ROOT="${RELEASE_BASE_DIR:-/opt/lingcraft}"
STATE_ROOT="${RELEASE_STATE_ROOT:-/var/lib/lingcraft}"
for root_var in "$BASE_ROOT" "$STATE_ROOT"; do
  if ! lc_op_assert_abs_root "$root_var"; then echo "[db-restore] 根目录必须为绝对路径" >&2; exit 2; fi
done

TEST_MODE="${RELEASE_TEST_MODE:-false}"
BACKUP_DIR="$BASE_ROOT/$ENV_KEY/backups"
BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"
STATE_DIR="$STATE_ROOT/$ENV_KEY"
TASK_FILE="$STATE_DIR/tasks/$TASK_ID.json"
EVENTS_FILE="$STATE_DIR/events.jsonl"
MAINTENANCE_FILE="$STATE_DIR/maintenance.json"
HEALTH_TIMEOUT="${RELEASE_HEALTH_TIMEOUT_SECONDS:-60}"
if [ -z "$ENV_FILE" ]; then ENV_FILE="/etc/lingcraft/${ENV_KEY}.env"; fi

START_MS="$(node -e 'process.stdout.write(String(Date.now()))')"
SNAPSHOT_PATH=""
EXIT_HANDLED=0
LAST_ERROR=""
SERVICE_STOPPED=0
PRE_HEALTH="unknown"
POST_HEALTH="unknown"
TASK_DIR_READY=0

write_task() {
  local status="$1" step="$2" progress="$3" error_msg="$4" log_msg="${5:-}"
  TASK_FILE="$TASK_FILE" ENV_KEY="$ENV_KEY" TASK_ID="$TASK_ID" T_STATUS="$status" T_STEP="$step" T_PROGRESS="$progress" \
  T_ERR="$error_msg" T_LOG="$log_msg" START_MS="$START_MS" node -e '
    const fs = require("fs"), path = require("path");
    const e = process.env;
    let d = {};
    try { d = JSON.parse(fs.readFileSync(e.TASK_FILE, "utf8")); } catch {}
    if (d.status === "success") process.exit(0);
    const now = new Date().toISOString();
    const logs = Array.isArray(d.logs) ? d.logs.filter((x) => typeof x === "string") : [];
    if (e.T_LOG) logs.push(`${now} ${e.T_LOG}`);
    else if (e.T_STEP) logs.push(`${now} 步骤=${e.T_STEP} 状态=${e.T_STATUS}`);
    d = Object.assign({ taskId: e.TASK_ID, envKey: e.ENV_KEY, action: "db-restore", targetReleaseId: null, startedAt: now }, d, {
      action: "db-restore",
      status: e.T_STATUS,
      step: e.T_STEP,
      progress: Number(e.T_PROGRESS),
      updatedAt: now,
      finishedAt: e.T_STATUS === "success" || e.T_STATUS === "failed" ? now : null,
      error: e.T_ERR || null,
      logs: logs.slice(-100),
    });
    fs.mkdirSync(path.dirname(e.TASK_FILE), { recursive: true });
    const tmp = e.TASK_FILE + ".tmp." + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { encoding: "utf8", mode: 0o660 });
    fs.renameSync(tmp, e.TASK_FILE);
    try { fs.chmodSync(e.TASK_FILE, 0o660); } catch {}
  '
}

write_event() {
  local status="$1" note="$2"
  EVENTS_FILE="$EVENTS_FILE" ENV_KEY="$ENV_KEY" TASK_ID="$TASK_ID" EV_STATUS="$status" EV_NOTE="$note" \
  EV_BACKUP="$SNAPSHOT_PATH" EV_SOURCE="$BACKUP_PATH" EV_SOURCE_NAME="$BACKUP_NAME" EV_PRE_HEALTH="$PRE_HEALTH" \
  EV_POST_HEALTH="$POST_HEALTH" START_MS="$START_MS" OPERATOR="$OPERATOR" node -e '
    const fs = require("fs"), path = require("path");
    const e = process.env;
    const now = new Date().toISOString();
    const ev = {
      id: `${e.TASK_ID}-restore-${Date.now()}`,
      time: now,
      envKey: e.ENV_KEY,
      action: "db-restore",
      actionLabel: "数据库恢复",
      releaseId: null,
      previousReleaseId: null,
      operator: e.OPERATOR,
      status: e.EV_STATUS,
      durationMs: Math.max(0, Date.now() - Number(e.START_MS)),
      backupFile: e.EV_BACKUP || null,
      sourceBackupFile: e.EV_SOURCE,
      sourceBackupName: e.EV_SOURCE_NAME,
      preHealth: e.EV_PRE_HEALTH,
      postHealth: e.EV_POST_HEALTH,
    };
    if (e.EV_NOTE) ev.note = e.EV_NOTE.slice(0, 500);
    fs.mkdirSync(path.dirname(e.EVENTS_FILE), { recursive: true });
    fs.appendFileSync(e.EVENTS_FILE, JSON.stringify(ev) + "\n", { encoding: "utf8", mode: 0o660 });
    try { fs.chmodSync(e.EVENTS_FILE, 0o660); } catch {}
  '
}

probe_health() {
  if [ "$TEST_MODE" = "true" ]; then return 0; fi
  curl -fsS --max-time 5 "http://127.0.0.1:${PORT_VALUE:-7001}/api/health" 2>/dev/null | \
    node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const j=JSON.parse(s);process.exit(j.code===0&&j.data&&j.data.db===true?0:1)}catch{process.exit(1)}})'
}

wait_healthy() {
  local elapsed=0
  while [ "$elapsed" -lt "$HEALTH_TIMEOUT" ]; do
    if probe_health; then return 0; fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  return 1
}

clear_maintenance_flag() {
  rm -f -- "$MAINTENANCE_FILE" 2>/dev/null || true
}

on_exit() {
  local code="${1:-0}"
  if [ "$code" = "0" ]; then return 0; fi
  if [ "$EXIT_HANDLED" = "1" ]; then return 0; fi
  EXIT_HANDLED=1
  trap - EXIT ERR
  local msg="${LAST_ERROR:-数据库恢复失败（exit=$code）}"

  # 任何中途失败都必须把业务后端重新拉起，绝不把系统留在停服状态
  if [ "$SERVICE_STOPPED" = "1" ] && [ "$TEST_MODE" != "true" ]; then
    if systemctl start "lingcraft-${ENV_KEY}.service" 2>/dev/null; then
      SERVICE_STOPPED=0
      if wait_healthy; then POST_HEALTH="recovered"; else POST_HEALTH="unhealthy-after-restart"; fi
    else
      POST_HEALTH="restart-failed";
    fi
  elif [ "$TEST_MODE" != "true" ]; then
    if probe_health; then POST_HEALTH="${POST_HEALTH:-healthy}"; else POST_HEALTH="unhealthy"; fi
  else
    POST_HEALTH="simulated"
  fi
  clear_maintenance_flag

  if [ "$TASK_DIR_READY" = "1" ]; then
    write_event "failed" "$msg" || true
    write_task "failed" "restore" 100 "$msg" "恢复失败: $msg" || true
    if [ "$TEST_MODE" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
      chown root:lingcraft-app "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
      chmod 0660 "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
    fi
  fi
  exit "$code"
}
trap 'on_exit "$?"' EXIT
trap 'LAST_ERROR="${LAST_ERROR:-数据库恢复命令执行失败}"; exit 1' ERR

mkdir -p "$STATE_DIR/tasks" "$BACKUP_DIR"
TASK_DIR_READY=1
chmod 2770 "$STATE_DIR" "$STATE_DIR/tasks" 2>/dev/null || true

# 环境互斥锁（与发布/切换互斥）
if command -v flock >/dev/null 2>&1; then
  exec 9>"$STATE_DIR/switch.lock"
  if ! flock -w 60 9; then LAST_ERROR="获取环境部署锁超时（60s）"; exit 1; fi
fi

if ! node -e '
  const fs = require("fs"), path = require("path");
  const [dir, file] = process.argv.slice(1);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink()) process.exit(1);
    if (path.dirname(fs.realpathSync(file)) !== fs.realpathSync(dir)) process.exit(1);
  } catch { process.exit(1); }
' "$(lc_op_to_node_path "$BACKUP_DIR")" "$(lc_op_to_node_path "$BACKUP_PATH")"; then
  LAST_ERROR="备份文件不存在或路径越界"
  exit 1
fi

if [ "$TEST_MODE" = "true" ]; then
  PRE_HEALTH="simulated-ok"
  write_task "running" "precheck" 5 "" "测试模式预检通过"
  SNAPSHOT_PATH="$BACKUP_DIR/db-${ENV_KEY}-$(date -u +%Y%m%d%H%M%S)-pre-${TASK_ID}.sql.gz"
  SNAPSHOT_PATH="$SNAPSHOT_PATH" SOURCE_SQL="$BACKUP_PATH" node -e '
    const fs = require("fs"), zlib = require("zlib");
    const header = `-- LingCraft-OA pre-restore safety snapshot (simulated)\n`;
    const sourceInfo = `-- source backup size: ${fs.statSync(process.env.SOURCE_SQL).size}\nSELECT 1;\n`;
    fs.writeFileSync(process.env.SNAPSHOT_PATH, zlib.gzipSync(header + sourceInfo));
  '
  write_task "running" "restore" 50 "" "测试模式模拟导入备份（不连接真实数据库）"
  POST_HEALTH="simulated-ok"
  write_event "success" "测试模式模拟恢复完成（未连接/清空任何数据库），恢复前安全快照已生成"
  write_task "success" "done" 100 "" "任务完成"
  trap - EXIT ERR
  echo "[db-restore] 测试模式恢复成功 taskId=$TASK_ID"
  exit 0
fi

read_env_value() {
  local key="$1"
  ENV_FILE_PATH="$ENV_FILE" ENV_KEY_TO_READ="$key" node -e '
    const fs = require("fs");
    const file = process.env.ENV_FILE_PATH, key = process.env.ENV_KEY_TO_READ;
    if (!fs.existsSync(file)) process.exit(0);
    for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx > 0 && line.slice(0, idx).trim() === key) {
        let v = line.slice(idx + 1).trim();
        if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) v = v.slice(1, -1);
        process.stdout.write(v); break;
      }
    }
  '
}

MYSQL_HOST_V="${MYSQL_HOST:-$(read_env_value MYSQL_HOST)}"; MYSQL_HOST_V="${MYSQL_HOST_V:-127.0.0.1}"
MYSQL_PORT_V="${MYSQL_PORT:-$(read_env_value MYSQL_PORT)}"; MYSQL_PORT_V="${MYSQL_PORT_V:-3306}"
MYSQL_USER_V="${MYSQL_USER:-$(read_env_value MYSQL_USER)}"; MYSQL_USER_V="${MYSQL_USER_V:-root}"
MYSQL_DB_V="${MYSQL_DATABASE:-$(read_env_value MYSQL_DATABASE)}"
MYSQL_PWD_V="${MYSQL_PASSWORD:-$(read_env_value MYSQL_PASSWORD)}"
if [[ ! "$MYSQL_PORT_V" =~ ^[0-9]{1,5}$ ]] || ! [[ "$MYSQL_USER_V" =~ ^[A-Za-z0-9_.@-]{1,64}$ ]] || \
   [[ ! "$MYSQL_DB_V" =~ ^[A-Za-z0-9_]{1,64}$ ]] || [[ "$MYSQL_DB_V" == -* ]]; then
  LAST_ERROR="数据库连接配置或 MYSQL_DATABASE 非法（库名仅允许字母数字下划线）"
  exit 1
fi
DEFAULT_PORT="7002"; [ "$ENV_KEY" = "prod" ] && DEFAULT_PORT="7001"
PORT_VALUE="${PORT:-$(read_env_value PORT)}"; PORT_VALUE="${PORT_VALUE:-$DEFAULT_PORT}"
if ! [[ "$PORT_VALUE" =~ ^[0-9]{1,5}$ ]]; then PORT_VALUE="$DEFAULT_PORT"; fi

write_task "running" "precheck" 5 "" "连接配置与备份文件预检通过"
if probe_health; then PRE_HEALTH="healthy"; else PRE_HEALTH="unhealthy-or-stopped"; fi

# 1. 停止业务后端，进入硬停写窗口
write_task "running" "maintenance" 12 "" "停止业务服务 lingcraft-${ENV_KEY}.service 进入维护窗口"
if ! systemctl stop "lingcraft-${ENV_KEY}.service"; then
  LAST_ERROR="systemctl stop lingcraft-${ENV_KEY}.service 失败"
  exit 1
fi
SERVICE_STOPPED=1
MAINT_FILE="$MAINTENANCE_FILE" TASK_ID="$TASK_ID" node -e '
  const fs = require("fs");
  const data = JSON.stringify({ active: true, taskId: process.env.TASK_ID, since: new Date().toISOString() });
  fs.writeFileSync(process.env.MAINT_FILE, data, { encoding: "utf8", mode: 0o660 });
'
write_task "running" "maintenance" 15 "" "业务服务已停止（硬停写窗口）"

# 2. 恢复前安全快照（停服后进行，快照一致且无新业务写入）
SNAPSHOT_PATH="$BACKUP_DIR/db-${ENV_KEY}-$(date -u +%Y%m%d%H%M%S)-pre-${TASK_ID}.sql.gz"
write_task "running" "backup" 20 "" "开始导出恢复前安全快照"
DUMP_ARGS=(--host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --single-transaction --skip-lock-tables --no-tablespaces --default-character-set=utf8mb4 --hex-blob)
if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump "${DUMP_ARGS[@]}" --column-statistics=0 "$MYSQL_DB_V" | gzip -c > "$SNAPSHOT_PATH.tmp" ); then
  if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump "${DUMP_ARGS[@]}" "$MYSQL_DB_V" | gzip -c > "$SNAPSHOT_PATH.tmp" ); then
    rm -f -- "$SNAPSHOT_PATH.tmp"
    LAST_ERROR="恢复前安全快照 mysqldump 失败，已中止恢复"
    exit 1
  fi
fi
mv -f "$SNAPSHOT_PATH.tmp" "$SNAPSHOT_PATH"
chmod 0660 "$SNAPSHOT_PATH" 2>/dev/null || true
write_task "running" "backup" 30 "" "恢复前安全快照完成: $SNAPSHOT_PATH"

# 3. 停写窗口导入备份
write_task "running" "restore" 50 "" "开始导入备份 $BACKUP_NAME"
if [[ "$BACKUP_PATH" == *.gz ]]; then
  ( set -o pipefail; gzip -dc -- "$BACKUP_PATH" | MYSQL_PWD="$MYSQL_PWD_V" mysql --host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --default-character-set=utf8mb4 "$MYSQL_DB_V" )
else
  MYSQL_PWD="$MYSQL_PWD_V" mysql --host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --default-character-set=utf8mb4 "$MYSQL_DB_V" < "$BACKUP_PATH"
fi
unset MYSQL_PWD_V
write_task "running" "restore" 70 "" "备份导入完成"

# 4. 重启业务后端并验证 /api/health
if ! systemctl start "lingcraft-${ENV_KEY}.service"; then
  LAST_ERROR="导入后启动 lingcraft-${ENV_KEY}.service 失败"
  exit 1
fi
SERVICE_STOPPED=0
clear_maintenance_flag
write_task "running" "restart" 78 "" "业务服务已重新启动"

write_task "running" "health" 85 "" "开始 /api/health 数据库健康检查"
if ! wait_healthy; then
  POST_HEALTH="unhealthy"
  LAST_ERROR="恢复后 /api/health 健康检查超时未通过（${HEALTH_TIMEOUT}s）"
  exit 1
fi
POST_HEALTH="healthy"
write_event "success" "数据库恢复完成且 /api/health 通过；恢复前安全快照已留存"
write_task "success" "done" 100 "" "任务完成"
if getent group lingcraft-app >/dev/null 2>&1; then
  chown root:lingcraft-app "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
  chmod 0660 "$TASK_FILE" "$EVENTS_FILE" 2>/dev/null || true
fi
trap - EXIT ERR
echo "[db-restore] 恢复成功 taskId=$TASK_ID"
exit 0
