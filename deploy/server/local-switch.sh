#!/usr/bin/env bash
# LingCraft-OA 本机切换/发布 root wrapper：固定 --env 参数，stdin JSON，脱离业务进程启动 release-apply.sh。
# 契约见 docs/specs/v4/04-runtime-layout.md §10。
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

LC_ENV_KEY="$ENV_KEY" LC_BASE_ROOT="$BASE_ROOT" LC_STATE_DIR="$STATE_DIR" LC_TMP_JSON="$TMP_JSON" \
LC_SCRIPT_DIR="$SCRIPT_DIR" node -e '
  const fs = require("fs");
  const path = require("path");
  const { spawn, spawnSync } = require("child_process");
  const e = process.env;

  const fail = (status, msg, code = 1) => {
    process.stdout.write(JSON.stringify({ ok: false, status, error: String(msg) }) + "\n");
    process.exit(code);
  };

  let body;
  try { body = JSON.parse(fs.readFileSync(e.LC_TMP_JSON, "utf8")); }
  catch { fail(400, "stdin 必须为合法 JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "stdin JSON 必须是对象");

  const idRe = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
  const releaseId = body.releaseId;
  const taskId = body.taskId;
  if (typeof releaseId !== "string" || !idRe.test(releaseId) || releaseId.includes("..")) fail(400, "releaseId 格式非法");
  if (typeof taskId !== "string" || !idRe.test(taskId) || taskId.includes("..")) fail(400, "taskId 格式非法");
  const action = body.action === undefined ? "switch" : body.action;
  if (!["publish", "promote", "switch"].includes(action)) fail(400, "action 必须为 publish|promote|switch");
  const operator = body.operator === undefined ? (process.env.LC_OPERATOR || "system") : body.operator;
  if (typeof operator !== "string" || operator.length > 128) fail(400, "operator 非法");

  const applyScript = path.join(e.LC_SCRIPT_DIR, "release-apply.sh");
  if (!fs.existsSync(applyScript)) fail(500, `release-apply.sh 不存在: ${applyScript}`);

  const childArgs = [applyScript, "--env", e.LC_ENV_KEY, "--release-id", releaseId, "--task-id", taskId, "--action", action, "--operator", operator];

  if (process.env.RELEASE_TEST_MODE === "true") {
    const logFile = path.join(e.LC_STATE_DIR, "logs", `${taskId}.wrapper.log`);
    const fd = fs.openSync(logFile, "a");
    try {
      const child = spawn("bash", childArgs, {
        detached: true,
        stdio: ["ignore", fd, fd],
        env: { ...process.env, LC_OPERATOR: operator, RELEASE_TEST_MODE: "true" },
        windowsHide: true,
      });
      child.unref();
    } finally {
      fs.closeSync(fd);
    }
    process.stdout.write(JSON.stringify({ ok: true, taskId, releaseId, mode: "detached-spawn", unit: null }) + "\n");
    process.exit(0);
  }

  // 真实模式：root wrapper 内直接调用 systemd-run（wrapper 已被 sudo 提权为 root）
  const unit = `lingcraft-${e.LC_ENV_KEY}-${taskId}`;
  const envPairs = [
    `RELEASE_BASE_DIR=${e.LC_BASE_ROOT}`,
    `RELEASE_STATE_ROOT=${process.env.RELEASE_STATE_ROOT || path.dirname(e.LC_STATE_DIR)}`,
    `RELEASE_MIN_FREE_BYTES=${process.env.RELEASE_MIN_FREE_BYTES || "3221225472"}`,
    "RELEASE_TEST_MODE=false",
  ];
  if (process.env.RELEASE_HEALTH_TIMEOUT_SECONDS) envPairs.push(`RELEASE_HEALTH_TIMEOUT_SECONDS=${process.env.RELEASE_HEALTH_TIMEOUT_SECONDS}`);
  const sysArgs = [`--unit=${unit}`, "--collect", ...envPairs.map((kv) => `--property=Environment=${kv}`), applyScript, ...childArgs.slice(1)];
  const res = spawnSync("systemd-run", sysArgs, { encoding: "utf8", timeout: 30_000 });
  if (res.error || res.status !== 0) {
    fail(500, `systemd-run 启动失败: ${res.error?.message || String(res.stderr || "").trim() || res.status}`);
  }
  process.stdout.write(JSON.stringify({ ok: true, taskId, releaseId, mode: "systemd-run", unit }) + "\n");
'
