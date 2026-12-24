#!/usr/bin/env bash
# LingCraft-OA 测试环境推送生产 root wrapper：将测试环境 releases 下的不可变版本包原子安装到生产环境 releases。
# 命令行只接受 --env <test|prod>，业务参数一律走 stdin JSON（见 04-runtime-layout.md §10.11）。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops-common.sh
source "$SCRIPT_DIR/ops-common.sh"

lc_op_parse_env_only "$@"
ENV_KEY="$2"

BASE_ROOT="${RELEASE_BASE_DIR:-/opt/lingcraft}"
if ! lc_op_assert_abs_root "$BASE_ROOT"; then
  echo '{"ok":false,"status":400,"error":"根目录必须为绝对路径"}'
  exit 2
fi

TMP_JSON="$(mktemp)"
cleanup() { rm -f -- "$TMP_JSON"; }
trap cleanup EXIT
cat > "$TMP_JSON"

LC_ENV_KEY="$ENV_KEY" LC_BASE_ROOT="$BASE_ROOT" LC_TMP_JSON="$TMP_JSON" node -e '
  const fs = require("fs");
  const path = require("path");
  const e = process.env;

  const fail = (status, message, code = 1) => {
    process.stdout.write(JSON.stringify({ ok: false, status, error: String(message) }) + "\n");
    process.exit(code);
  };

  let body;
  try { body = JSON.parse(fs.readFileSync(e.LC_TMP_JSON, "utf8")); }
  catch { fail(400, "stdin 必须为合法 JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "stdin JSON 必须是对象");

  const targetEnv = e.LC_ENV_KEY;
  const sourceEnv = body.sourceEnv;
  if (sourceEnv !== "test" && sourceEnv !== "prod") fail(400, "sourceEnv 必须为 test|prod");
  if (sourceEnv === targetEnv) fail(400, "源环境与目标环境不能相同");
  if (!(sourceEnv === "test" && targetEnv === "prod")) fail(400, "仅允许将测试环境版本包安装到生产环境");

  const idRe = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
  const releaseId = body.releaseId;
  if (typeof releaseId !== "string" || !idRe.test(releaseId) || releaseId.includes("..")) fail(400, "releaseId 格式非法");

  const baseRoot = e.LC_BASE_ROOT;
  const srcReleasesDir = path.join(baseRoot, sourceEnv, "releases");
  const destReleasesDir = path.join(baseRoot, targetEnv, "releases");
  const srcDir = path.join(srcReleasesDir, releaseId);
  const destDir = path.join(destReleasesDir, releaseId);
  const tmpDir = path.join(destReleasesDir, `.tmp-install-${releaseId}-${process.pid}`);

  let srcReleasesReal, destReleasesReal;
  try { srcReleasesReal = fs.realpathSync(srcReleasesDir); } catch { fail(400, "源环境 releases 目录不存在"); }
  try { destReleasesReal = fs.realpathSync(destReleasesDir); } catch { fail(400, "目标环境 releases 目录不存在"); }

  let destSt = null;
  try { destSt = fs.lstatSync(destDir); } catch {}
  if (destSt) {
    if (!destSt.isDirectory() || destSt.isSymbolicLink()) fail(400, `目标环境存在同名非法路径: ${releaseId}`);
    let destReal;
    try { destReal = fs.realpathSync(destDir); } catch { fail(400, `目标环境同名版本无法解析: ${releaseId}`); }
    if (path.dirname(destReal) !== destReleasesReal) fail(400, "目标版本路径越界");
    process.stdout.write(JSON.stringify({ ok: true, alreadyExists: true, releaseId, sourceEnv, targetEnv }) + "\n");
    process.exit(0);
  }

  let srcSt;
  try { srcSt = fs.lstatSync(srcDir); } catch { fail(400, `源版本目录不存在: ${releaseId}`); }
  if (!srcSt.isDirectory() || srcSt.isSymbolicLink()) fail(400, `源版本不是真实目录（拒绝软链接）: ${releaseId}`);
  let srcReal;
  try { srcReal = fs.realpathSync(srcDir); } catch { fail(400, `无法解析源版本真实路径: ${releaseId}`); }
  if (path.dirname(srcReal) !== srcReleasesReal) fail(400, `源版本路径越界: ${releaseId}`);

  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(srcDir, "release-meta.json"), "utf8")); }
  catch { fail(400, "源版本缺少合法的 release-meta.json"); }
  if (!meta || meta.releaseId !== releaseId) fail(400, "源版本元数据 releaseId 不匹配");
  for (const rel of ["web/index.html", "web/version.json"]) {
    let ok = false;
    try { ok = fs.statSync(path.join(srcDir, rel)).isFile(); } catch {}
    if (!ok) fail(400, `源版本缺少 ${rel}`);
  }

  const skipRuntime = (p) => {
    const rel = path.relative(srcDir, p).replace(/\\/g, "/");
    return !(
      rel === "server/.egg" || rel.startsWith("server/.egg/") ||
      rel === "server/logs" || rel.startsWith("server/logs/") ||
      rel === "server/run" || rel.startsWith("server/run/")
    );
  };

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.cpSync(srcDir, tmpDir, { recursive: true, dereference: true, filter: skipRuntime });
    // 再次确认目标未被并发创建，避免覆盖不可变版本目录
    if (fs.existsSync(destDir)) throw new Error("目标环境已存在同名版本目录，拒绝覆盖");
    fs.renameSync(tmpDir, destDir);
    try { fs.chmodSync(destDir, 0o2750); } catch {}
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fail(500, `安装版本包失败: ${err && err.message ? err.message : err}`);
  }
  process.stdout.write(JSON.stringify({ ok: true, alreadyExists: false, releaseId, sourceEnv, targetEnv }) + "\n");
'
