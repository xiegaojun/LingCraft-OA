#!/usr/bin/env bash
# LingCraft-OA 数据库恢复 root wrapper：stdin JSON，脱离后端/SSH 会话启动 db-restore.sh 并立即返回。
# 命令行只接受 --env <test|prod>，契约见 docs/specs/v4/04-runtime-layout.md §10。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops-common.sh
source "$SCRIPT_DIR/ops-common.sh"

lc_op_parse_env_only "$@"
ENV_KEY="$2"

BASE_ROOT="${RELEASE_BASE_DIR:-/opt/lingcraft}"
STATE_ROOT="${RELEASE_STATE_ROOT:-/var/lib/lingcraft}"
for root_var in "$BASE_ROOT" "$STATE_ROOT"; do
  if ! lc_op_assert_abs_root "$root_var"; then
    echo '{"ok":false,"status":400,"error":"根目录必须为绝对路径"}'
    exit 2
  fi
done

STATE_DIR="$STATE_ROOT/$ENV_KEY"
mkdir -p "$STATE_DIR/logs"
TMP_JSON="$(mktemp)"
trap 'rm -f -- "$TMP_JSON"' EXIT
cat > "$TMP_JSON"

LC_ENV_KEY="$ENV_KEY" LC_BASE_ROOT="$BASE_ROOT" LC_STATE_ROOT="$STATE_ROOT" LC_STATE_DIR="$STATE_DIR" \
LC_TMP_JSON="$TMP_JSON" LC_SCRIPT_DIR="$SCRIPT_DIR" node -e '
  const fs = require("fs");
  const path = require("path");
  const { spawn, spawnSync } = require("child_process");
  const e = process.env;
  const fail = (status, msg, code = 1) => {
    process.stdout.write(JSON.stringify({ ok: false, status, error: String(msg) }) + "\n");
    process.exit(code);
  };

  let body;
  try { body = JSON.parse(fs.readFileSync(e.LC_TMP_JSON, "utf8")); } catch { fail(400, "stdin 必须为合法 JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "stdin JSON 必须是对象");

  const backupFile = body.backupFile;
  const taskId = body.taskId;
  const idRe = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
  if (typeof backupFile !== "string" || backupFile.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$/.test(backupFile) || backupFile.includes("..")) {
    fail(400, "backupFile 文件名非法");
  }
  if (typeof taskId !== "string" || !idRe.test(taskId) || taskId.includes("..")) fail(400, "taskId 格式非法");
  const operator = body.operator === undefined ? (process.env.LC_OPERATOR || "system") : body.operator;
  if (typeof operator !== "string" || operator.length > 128) fail(400, "operator 非法");

  const restoreScript = path.join(e.LC_SCRIPT_DIR, "db-restore.sh");
  if (!fs.existsSync(restoreScript)) fail(500, `db-restore.sh 不存在: ${restoreScript}`);

  const scriptArgs = [restoreScript, "--env", e.LC_ENV_KEY, "--file", backupFile, "--task-id", taskId, "--operator", operator];
  if (process.env.RELEASE_TEST_MODE === "true") {
    const logFile = path.join(e.LC_STATE_DIR, "logs", `${taskId}.wrapper.log`);
    const fd = fs.openSync(logFile, "a");
    try {
      const child = spawn("bash", scriptArgs, {
        detached: true,
        stdio: ["ignore", fd, fd],
        env: { ...process.env, LC_OPERATOR: operator, RELEASE_TEST_MODE: "true" },
        windowsHide: true,
      });
      child.unref();
    } finally {
      fs.closeSync(fd);
    }
    process.stdout.write(JSON.stringify({ ok: true, taskId, backupFile, mode: "detached-spawn", unit: null }) + "\n");
    process.exit(0);
  }

  const unit = `lingcraft-restore-${taskId}`;
  const envPairs = [
    `RELEASE_BASE_DIR=${e.LC_BASE_ROOT}`,
    `RELEASE_STATE_ROOT=${e.LC_STATE_ROOT}`,
    "RELEASE_TEST_MODE=false",
  ];
  if (process.env.RELEASE_HEALTH_TIMEOUT_SECONDS) envPairs.push(`RELEASE_HEALTH_TIMEOUT_SECONDS=${process.env.RELEASE_HEALTH_TIMEOUT_SECONDS}`);
  const sysArgs = [`--unit=${unit}`, "--collect", ...envPairs.map((kv) => `--property=Environment=${kv}`), ...scriptArgs];
  const res = spawnSync("systemd-run", sysArgs, { encoding: "utf8", timeout: 30_000 });
  if (res.error || res.status !== 0) {
    fail(500, `systemd-run 启动失败: ${res.error?.message || String(res.stderr || "").trim() || res.status}`);
  }
  process.stdout.write(JSON.stringify({ ok: true, taskId, backupFile, mode: "systemd-run", unit }) + "\n");
'
