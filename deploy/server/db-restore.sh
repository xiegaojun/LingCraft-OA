#!/usr/bin/env bash
# LingCraft-OA 数据库灾难恢复辅助脚本（独立任务执行，绝不由业务后端进程内直接 DROP）。
# 契约见 docs/specs/v4/04-runtime-layout.md 第 9 节。
set -Eeuo pipefail

ENV_KEY=""
BACKUP_NAME=""
TASK_ID=""
OPERATOR="system"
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
if ! [[ "$BACKUP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$ ]] || [[ "$BACKUP_NAME" == *..* ]]; then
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
  if [[ ! "$root_var" =~ ^(/|[A-Za-z]:/) ]]; then echo "[db-restore] 根目录必须为绝对路径" >&2; exit 2; fi
done

TEST_MODE="${RELEASE_TEST_MODE:-false}"
BACKUP_DIR="$BASE_ROOT/$ENV_KEY/backups"
BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"
STATE_DIR="$STATE_ROOT/$ENV_KEY"
TASK_FILE="$STATE_DIR/tasks/$TASK_ID.json"
EVENTS_FILE="$STATE_DIR/events.jsonl"
if [ -z "$ENV_FILE" ]; then ENV_FILE="/etc/lingcraft/${ENV_KEY}.env"; fi

START_MS="$(node -e 'process.stdout.write(String(Date.now()))')"
SNAPSHOT_PATH=""
ERROR_HANDLED=0

write_task() {
  local status="$1" step="$2" progress="$3" error_msg="$4"
  TASK_FILE="$TASK_FILE" ENV_KEY="$ENV_KEY" TASK_ID="$TASK_ID" T_STATUS="$status" T_STEP="$step" T_PROGRESS="$progress" \
  T_ERR="$error_msg" START_MS="$START_MS" node -e '
    const fs = require("fs"), path = require("path");
    const e = process.env;
    let d = {};
    try { d = JSON.parse(fs.readFileSync(e.TASK_FILE, "utf8")); } catch {}
    const now = new Date().toISOString();
    const logs = Array.isArray(d.logs) ? d.logs : [];
    if (e.T_STEP) logs.push(`${now} 步骤=${e.T_STEP} 状态=${e.T_STATUS}`);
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
    fs.writeFileSync(e.TASK_FILE + "." + process.pid + ".tmp", JSON.stringify(d, null, 2), "utf8");
    fs.renameSync(e.TASK_FILE + "." + process.pid + ".tmp", e.TASK_FILE);
  '
}

write_event() {
  local status="$1" note="$2"
  EVENTS_FILE="$EVENTS_FILE" ENV_KEY="$ENV_KEY" TASK_ID="$TASK_ID" EV_STATUS="$status" EV_NOTE="$note" \
  EV_BACKUP="$SNAPSHOT_PATH" EV_SOURCE="$BACKUP_PATH" START_MS="$START_MS" OPERATOR="$OPERATOR" node -e '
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
    };
    if (e.EV_NOTE) ev.note = e.EV_NOTE.slice(0, 500);
    fs.mkdirSync(path.dirname(e.EVENTS_FILE), { recursive: true });
    fs.appendFileSync(e.EVENTS_FILE, JSON.stringify(ev) + "\n", "utf8");
  '
}

on_error() {
  local code="${1:-1}"
  if [ "$ERROR_HANDLED" = "1" ]; then exit "$code"; fi
  ERROR_HANDLED=1
  trap - ERR
  local msg="数据库恢复失败（exit=$code）"
  write_event "failed" "$msg" || true
  write_task "failed" "restore" 100 "$msg" || true
  exit "$code"
}
trap 'on_error "$?"' ERR

mkdir -p "$STATE_DIR/tasks" "$BACKUP_DIR"
if ! node -e '
  const fs = require("fs"), path = require("path");
  const [dir, file] = process.argv.slice(1);
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink()) process.exit(1);
  if (path.dirname(fs.realpathSync(file)) !== fs.realpathSync(dir)) process.exit(1);
' "$BACKUP_DIR" "$BACKUP_PATH"; then
  echo "[db-restore] 备份文件不存在或路径越界" >&2
  exit 2
fi

write_task "running" "precheck" 5 ""

if [ "$TEST_MODE" = "true" ]; then
  SNAPSHOT_PATH="$BACKUP_DIR/db-${ENV_KEY}-$(date -u +%Y%m%d%H%M%S)-pre-${TASK_ID}.sql.gz"
  SNAPSHOT_PATH="$SNAPSHOT_PATH" SOURCE_SQL="$BACKUP_PATH" node -e '
    const fs = require("fs"), zlib = require("zlib");
    const header = `-- LingCraft-OA pre-restore safety snapshot (simulated)\n`;
    const sourceInfo = `-- source backup size: ${fs.statSync(process.env.SOURCE_SQL).size}\nSELECT 1;\n`;
    fs.writeFileSync(process.env.SNAPSHOT_PATH, zlib.gzipSync(header + sourceInfo));
  '
  write_task "running" "restore" 50 ""
  write_event "success" "测试模式模拟恢复完成（未连接/清空任何数据库），恢复前安全快照已生成"
  write_task "success" "done" 100 ""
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
if ! [[ "$MYSQL_PORT_V" =~ ^[0-9]{1,5}$ ]] || ! [[ "$MYSQL_USER_V" =~ ^[A-Za-z0-9_.@-]{1,64}$ ]] || ! [[ "$MYSQL_DB_V" =~ ^[A-Za-z0-9_$-]{1,64}$ ]]; then
  echo "[db-restore] 数据库连接配置不合法" >&2; exit 2
fi

# 1. 恢复前安全快照（真实 mysqldump）
SNAPSHOT_PATH="$BACKUP_DIR/db-${ENV_KEY}-$(date -u +%Y%m%d%H%M%S)-pre-${TASK_ID}.sql.gz"
write_task "running" "backup" 20 ""
if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump --host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --single-transaction --skip-lock-tables --column-statistics=0 "$MYSQL_DB_V" | gzip -c > "$SNAPSHOT_PATH.tmp" ); then
  if ! ( set -o pipefail; MYSQL_PWD="$MYSQL_PWD_V" mysqldump --host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" --single-transaction --skip-lock-tables "$MYSQL_DB_V" | gzip -c > "$SNAPSHOT_PATH.tmp" ); then
    rm -f -- "$SNAPSHOT_PATH.tmp"
    echo "[db-restore] 恢复前安全快照失败，已中止恢复" >&2
    exit 1
  fi
fi
mv -f "$SNAPSHOT_PATH.tmp" "$SNAPSHOT_PATH"

# 2. 停写窗口导入备份（mysql 参数数组，密码只走 MYSQL_PWD）
write_task "running" "restore" 55 ""
if [[ "$BACKUP_PATH" == *.gz ]]; then
  ( set -o pipefail; gunzip -c -- "$BACKUP_PATH" | MYSQL_PWD="$MYSQL_PWD_V" mysql --host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" "$MYSQL_DB_V" )
else
  MYSQL_PWD="$MYSQL_PWD_V" mysql --host="$MYSQL_HOST_V" --port="$MYSQL_PORT_V" --user="$MYSQL_USER_V" "$MYSQL_DB_V" < "$BACKUP_PATH"
fi
unset MYSQL_PWD_V

# 3. 健康检查（读取目标 PORT）
PORT_VALUE="${PORT:-$(read_env_value PORT)}"
PORT_VALUE="${PORT_VALUE:-7001}"
write_task "running" "health" 85 ""
HEALTH_OK=0
for _ in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT_VALUE}/api/auth/me" 2>/dev/null || true)"
  if [ -n "$code" ] && [ "$code" != "000" ]; then HEALTH_OK=1; break; fi
  sleep 1
done
if [ "$HEALTH_OK" != "1" ]; then
  echo "[db-restore] 恢复后健康检查超时未通过" >&2
  exit 1
fi

write_event "success" "数据库恢复完成且健康检查通过；恢复前快照已留存"
write_task "success" "done" 100 ""
echo "[db-restore] 恢复成功 taskId=$TASK_ID"
exit 0
