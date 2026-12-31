#!/usr/bin/env bash
# LingCraft-OA 跨账号物理删除版本 root helper：整批预检 + 台账可写验证 + 互斥锁内删除。
# 命令行只接受 --env <test|prod>，业务参数一律走 stdin JSON（见 04-runtime-layout.md §10）。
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
RELEASES_DIR="$BASE_ROOT/$ENV_KEY/releases"
mkdir -p "$STATE_DIR"

TMP_JSON="$(mktemp)"
cleanup() { rm -f -- "$TMP_JSON"; }
trap cleanup EXIT
cat > "$TMP_JSON"

# 非阻塞环境互斥锁：与切换/部署/恢复互斥（Linux flock；MSYS 无 flock 时由 tasks 活跃任务扫描兜底）
if command -v flock >/dev/null 2>&1; then
  exec 9>"$STATE_DIR/switch.lock"
  if ! flock -n 9; then
    echo '{"ok":false,"status":409,"error":"环境正有发布/切换/恢复任务执行，请稍后重试"}'
    exit 3
  fi
fi

set +e
LC_ENV_KEY="$ENV_KEY" LC_BASE_ROOT="$BASE_ROOT" LC_STATE_DIR="$STATE_DIR" LC_RELEASES_DIR="$RELEASES_DIR" \
LC_TMP_JSON="$TMP_JSON" node -e '
  const fs = require("fs");
  const path = require("path");
  const e = process.env;
  const started = Date.now();

  const fail = (status, message, code = 1) => {
    process.stdout.write(JSON.stringify({ ok: false, status, error: String(message) }) + "\n");
    process.exit(code);
  };

  let body;
  try { body = JSON.parse(fs.readFileSync(e.LC_TMP_JSON, "utf8")); }
  catch { fail(400, "stdin 必须为合法 JSON"); }

  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "stdin JSON 必须是对象");
  const ids = body.releaseIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100) fail(400, "releaseIds 须为 1–100 个元素的数组");
  const idRe = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
  const seen = new Set();
  for (const id of ids) {
    if (typeof id !== "string" || !idRe.test(id) || id.includes("..")) fail(400, `非法 releaseId: ${String(id)}`);
    if (seen.has(id)) fail(400, `releaseIds 存在重复: ${id}`);
    seen.add(id);
  }
  const operator = body.operator === undefined ? "system" : String(body.operator).slice(0, 128);
  const releasesDir = e.LC_RELEASES_DIR;
  let releasesReal;
  try { releasesReal = fs.realpathSync(releasesDir); }
  catch { fail(400, "releases 目录不存在"); }

  let currentReal = null;
  try { currentReal = fs.realpathSync(path.join(e.LC_BASE_ROOT, e.LC_ENV_KEY, "current")); } catch {}
  const currentId = currentReal && path.basename(path.dirname(currentReal)) === "releases" ? path.basename(currentReal) : null;

  // 整批预检：任一不合格绝不删任何目录
  for (const id of ids) {
    const dir = path.join(releasesDir, id);
    let st;
    try { st = fs.lstatSync(dir); } catch { fail(400, `版本目录不存在: ${id}`); }
    if (!st.isDirectory() || st.isSymbolicLink()) fail(400, `版本不是真实目录（拒绝软链接）: ${id}`);
    let real;
    try { real = fs.realpathSync(dir); } catch { fail(400, `无法解析版本真实路径: ${id}`); }
    if (path.dirname(real) !== releasesReal) fail(400, `版本路径越界: ${id}`);
    if ((currentId && id === currentId) || (currentReal && real === currentReal)) {
      fail(400, `当前运行版本 ${currentId || id} 不可删除`);
    }
  }

  // 进行中任务引用检查（30 分钟内 pending/running）
  const tasksDir = path.join(e.LC_STATE_DIR, "tasks");
  const now = Date.now();
  if (fs.existsSync(tasksDir)) {
    for (const name of fs.readdirSync(tasksDir)) {
      if (!name.endsWith(".json")) continue;
      let task, mtime = 0;
      const full = path.join(tasksDir, name);
      try {
        task = JSON.parse(fs.readFileSync(full, "utf8"));
        mtime = fs.statSync(full).mtimeMs;
      } catch { continue; }
      if (task.status !== "pending" && task.status !== "running") continue;
      const updatedMs = task.updatedAt ? Date.parse(task.updatedAt) : mtime;
      const freshMs = Number.isFinite(updatedMs) ? Math.max(updatedMs, mtime) : mtime;
      if (now - freshMs > 30 * 60 * 1000) continue;
      if (ids.includes(task.releaseId) || ids.includes(task.targetReleaseId)) {
        fail(409, `所选版本正在被进行中的任务使用（${name.replace(/\.json$/, "")}）`);
      }
    }
  }

  // 删除前验证台账可写（state 目录可建临时文件 + events.jsonl 可 append）
  const probe = path.join(e.LC_STATE_DIR, `.ledger-probe-${process.pid}.tmp`);
  try {
    fs.writeFileSync(probe, "ok", { mode: 0o660 });
    fs.unlinkSync(probe);
    const eventsProbe = path.join(e.LC_STATE_DIR, "events.jsonl");
    if (fs.existsSync(eventsProbe)) {
      if ((fs.statSync(eventsProbe).mode & 0o222) === 0) throw new Error("events.jsonl 无写权限位（只读）");
      fs.accessSync(eventsProbe, fs.constants.W_OK);
      const fd = fs.openSync(eventsProbe, "a");
      fs.closeSync(fd);
    }
  } catch (err) {
    try { fs.unlinkSync(probe); } catch {}
    fail(500, `台账不可写，已取消整批删除: ${err?.message || err}`, 4);
  }

  // 纯同步 unlink/rmdir 递归删除（跨平台确定性优于 Node 24.8 在部分 Windows 上失效的 fs.rmSync）
  const rmTreeSync = (target) => {
    let st;
    try { st = fs.lstatSync(target); } catch (err2) { if (err2.code === "ENOENT") return; throw err2; }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      for (const name of fs.readdirSync(target)) rmTreeSync(path.join(target, name));
      fs.rmdirSync(target);
    } else {
      try { fs.unlinkSync(target); } catch (err2) {
        if (err2.code === "EPERM" || err2.code === "EISDIR") fs.rmdirSync(target);
        else throw err2;
      }
    }
  };

  const dirSize = (root) => {
    let total = 0;
    const stack = [root];
    while (stack.length) {
      const cur = stack.pop();
      let entries;
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        const p = path.join(cur, ent.name);
        try {
          const st = fs.lstatSync(p);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) stack.push(p);
          else if (st.isFile()) total += st.size;
        } catch {}
      }
    }
    return total;
  };

  let freedBytes = 0;
  const deleted = [];
  try {
    for (const id of ids) {
      const dir = path.join(releasesDir, id);
      // 再次断言精确路径边界，防 TOCTOU
      if (path.dirname(path.resolve(dir)) !== path.resolve(releasesDir)) throw new Error(`路径断言失败: ${id}`);
      const bytes = dirSize(dir);
      rmTreeSync(dir);
      if (fs.existsSync(dir)) throw new Error(`删除后目录仍存在: ${id}`);
      freedBytes += bytes;
      deleted.push(id);
    }
  } catch (err) {
    try {
      const event = {
        id: `delete-${started}-${Math.random().toString(36).slice(2, 8)}`,
        time: new Date().toISOString(),
        envKey: e.LC_ENV_KEY,
        action: "delete",
        actionLabel: "物理删除",
        releaseId: null,
        releaseIds: deleted,
        operator,
        status: "failed",
        durationMs: Date.now() - started,
        freedBytes,
        note: String(err?.message || err).slice(0, 500),
      };
      fs.appendFileSync(path.join(e.LC_STATE_DIR, "events.jsonl"), JSON.stringify(event) + "\n", { mode: 0o660 });
    } catch {}
    fail(500, `删除中途失败（已删 ${deleted.length}/${ids.length}）: ${err?.message || err}`, 5);
  }

  const event = {
    id: `delete-${started}-${Math.random().toString(36).slice(2, 8)}`,
    time: new Date().toISOString(),
    envKey: e.LC_ENV_KEY,
    action: "delete",
    actionLabel: "物理删除",
    releaseId: null,
    releaseIds: ids,
    operator,
    status: "success",
    durationMs: Date.now() - started,
    freedBytes,
  };
  const eventsFile = path.join(e.LC_STATE_DIR, "events.jsonl");
  fs.appendFileSync(eventsFile, JSON.stringify(event) + "\n", { encoding: "utf8", mode: 0o660 });
  try { fs.chmodSync(eventsFile, 0o660); } catch {}
  process.stdout.write(JSON.stringify({ ok: true, deletedCount: ids.length, freedBytes, releaseIds: ids }) + "\n");
'
RC=$?
set -e
if [ "${RELEASE_TEST_MODE:-false}" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
  chown -R root:lingcraft-app "$STATE_DIR" 2>/dev/null || true
  chmod 2770 "$STATE_DIR" 2>/dev/null || true
  [ -d "$STATE_DIR/tasks" ] && chmod 2770 "$STATE_DIR/tasks" 2>/dev/null || true
  find "$STATE_DIR" -maxdepth 2 -type f \( -name '*.json' -o -name 'events.jsonl' \) -exec chmod 0660 {} + 2>/dev/null || true
fi
exit "$RC"
