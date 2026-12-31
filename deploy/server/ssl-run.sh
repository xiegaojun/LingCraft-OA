#!/usr/bin/env bash
# LingCraft-OA SSL root wrapper：stdin 读 PEM，落 mktemp 0700 目录（文件 0600），调用同目录 ssl-apply.sh。
# 命令行只接受 --env <test|prod>，绝不把私钥写日志或 argv。契约见 04-runtime-layout.md §10。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops-common.sh
source "$SCRIPT_DIR/ops-common.sh"

lc_op_parse_env_only "$@"
ENV_KEY="$2"

TMP_DIR="$(mktemp -d)"
chmod 0700 "$TMP_DIR"
TMP_JSON="$TMP_DIR/input.json"
cleanup() { rm -rf -- "$TMP_DIR"; }
trap cleanup EXIT
cat > "$TMP_JSON"
chmod 0600 "$TMP_JSON"

# 解析校验 JSON 并写出临时 PEM 文件与参数清单文件（NUL 分隔，防任意 shell 字符）
set +e
LC_TMP_DIR="$TMP_DIR" LC_TMP_JSON="$TMP_JSON" node -e '
  const fs = require("fs");
  const path = require("path");
  const e = process.env;
  const fail = (msg, code = 2) => { process.stderr.write(String(msg) + "\n"); process.exit(code); };
  let b;
  try { b = JSON.parse(fs.readFileSync(e.LC_TMP_JSON, "utf8")); } catch { fail("stdin 必须为合法 JSON"); }
  if (!b || typeof b !== "object" || Array.isArray(b)) fail("stdin JSON 必须是对象");
  if (b.mode !== "manual" && b.mode !== "certbot" && b.mode !== "renew") fail("mode 必须为 manual|certbot|renew");
  if (typeof b.domain !== "string" || !/^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(b.domain) || b.domain.includes("..")) fail("domain 格式非法");
  if (b.email !== undefined && (typeof b.email !== "string" || !/^[\w.%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(b.email))) fail("email 格式非法");
  const args = [];
  if (b.mode === "manual") {
    let certPem = b.certPem;
    if (!certPem && typeof b.certOnlyPath === "string" && b.certOnlyPath) {
      try { certPem = fs.readFileSync(b.certOnlyPath, "utf8"); } catch { fail("certOnlyPath 读取失败"); }
    }
    if (typeof certPem !== "string" || certPem.length < 1 || certPem.length > 131072 || !certPem.includes("BEGIN CERTIFICATE")) fail("certPem 非法");
    if (typeof b.keyPem !== "string" || b.keyPem.length < 1 || b.keyPem.length > 131072 || !b.keyPem.includes("PRIVATE KEY")) fail("keyPem 非法");
    const certFile = path.join(e.LC_TMP_DIR, "upload-cert.pem");
    const keyFile = path.join(e.LC_TMP_DIR, "upload-key.pem");
    fs.writeFileSync(certFile, certPem, { mode: 0o600 });
    fs.writeFileSync(keyFile, b.keyPem, { mode: 0o600 });
    args.push("--cert-file", certFile, "--key-file", keyFile);
  }
  args.push("--domain", b.domain, "--mode", b.mode);
  if (b.email) args.push("--email", b.email);
  fs.writeFileSync(path.join(e.LC_TMP_DIR, "args.bin"), Buffer.from(args.join("\0") + "\0"));
  fs.writeFileSync(path.join(e.LC_TMP_DIR, "mode.txt"), b.mode);
'
PARSE_RC=$?
set -e
if [ "$PARSE_RC" -ne 0 ]; then
  echo '{"ok":false,"status":400,"error":"SSL 参数校验失败（详见 stderr）"}'
  exit "$PARSE_RC"
fi

mapfile -d '' -t EXTRA_ARGS < "$TMP_DIR/args.bin" || true

if [ "$(cat "$TMP_DIR/mode.txt")" = "renew" ] && [ "${RELEASE_TEST_MODE:-false}" = "true" ]; then
  echo '{"ok":false,"status":400,"error":"测试模式不执行真实 Certbot 续期"}'
  exit 1
fi

set +e
OUT="$(bash "$SCRIPT_DIR/ssl-apply.sh" --env "$ENV_KEY" "${EXTRA_ARGS[@]}" 2>"$TMP_DIR/stderr.log")"
RC=$?
set -e

set +e
LC_RC="$RC" LC_OUT="$OUT" LC_ERR_FILE="$TMP_DIR/stderr.log" node -e '
  const fs = require("fs");
  const rc = Number(process.env.LC_RC);
  const out = process.env.LC_OUT || "";
  if (rc === 0) {
    const lines = out.trim().split(/\r?\n/);
    let parsed = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      try { parsed = JSON.parse(lines[i]); break; } catch {}
    }
    if (parsed && parsed.ok) {
      process.stdout.write(JSON.stringify({
        ok: true,
        envKey: parsed.envKey,
        domain: parsed.domain,
        mode: parsed.mode,
        sslMode: parsed.sslMode,
        meta: parsed.meta,
        sslMeta: parsed.sslMeta,
        sslMetaPath: parsed.sslMetaPath,
        ...(parsed.warning ? { warning: parsed.warning, note: parsed.warning } : {}),
      }) + "\n");
      process.exit(0);
    }
    process.stdout.write(JSON.stringify({ ok: false, status: 500, error: "ssl-apply.sh 输出解析失败" }) + "\n");
    process.exit(1);
  }
  let errText = "";
  try { errText = fs.readFileSync(process.env.LC_ERR_FILE, "utf8").trim(); } catch {}
  const firstLine = (errText.split(/\r?\n/).filter((l) => l.includes("ERROR") || l.includes("失败") || l.includes("非法") || l.includes("不匹配")).pop() || errText.split(/\r?\n/)[0] || `exit=${rc}`).slice(0, 300);
  process.stdout.write(JSON.stringify({ ok: false, status: 400, error: firstLine, exitCode: rc }) + "\n");
  process.exit(1);
'
NODE_RC=$?
set -e
exit "$NODE_RC"
