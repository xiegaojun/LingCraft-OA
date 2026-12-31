#!/usr/bin/env bash
# LingCraft-OA SSL 证书/域名/Nginx 安全应用脚本（manual 与 certbot 两种模式）。
# 契约见 docs/specs/v4/04-runtime-layout.md 第 7 节。私钥绝不写日志。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -z "${SSL_TEMPLATE_FILE:-}" ]; then
  if [ -f "$SCRIPT_DIR/nginx/lingcraft-env-ssl.conf.template" ]; then
    TEMPLATE_FILE="$SCRIPT_DIR/nginx/lingcraft-env-ssl.conf.template"
  else
    TEMPLATE_FILE="$SCRIPT_DIR/../nginx/lingcraft-env-ssl.conf.template"
  fi
else
  TEMPLATE_FILE="$SSL_TEMPLATE_FILE"
fi

ENV_KEY=""
DOMAIN=""
MODE=""
CERT_FILE=""
KEY_FILE=""
EMAIL=""
PORT_OVERRIDE=""
ENV_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --) shift ;;
    --env) ENV_KEY="${2:-}"; shift 2 ;;
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --cert-file) CERT_FILE="${2:-}"; shift 2 ;;
    --key-file) KEY_FILE="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --port) PORT_OVERRIDE="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    -h|--help) echo "用法: ssl-apply.sh --env <test|prod> --domain <fqdn> --mode <manual|certbot> [--cert-file ... --key-file ...] [--email ...] [--port ...]"; exit 0 ;;
    *) echo "[ssl-apply] 未知参数: $1" >&2; exit 2 ;;
  esac
done

to_node_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

case "$ENV_KEY" in
  test|prod) ;;
  *) echo "[ssl-apply] env 必须为 test|prod" >&2; exit 2 ;;
esac
if ! [[ "$DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$ ]] || [[ "$DOMAIN" == *..* ]]; then
  echo "[ssl-apply] domain 格式非法" >&2
  exit 2
fi
case "$MODE" in
  manual|certbot|renew) ;;
  *) echo "[ssl-apply] mode 必须为 manual|certbot|renew" >&2; exit 2 ;;
esac
if [ -n "$EMAIL" ] && ! [[ "$EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
  echo "[ssl-apply] email 格式非法" >&2
  exit 2
fi

if [ -z "$ENV_FILE" ]; then ENV_FILE="/etc/lingcraft/${ENV_KEY}.env"; fi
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
        process.stdout.write(v);
        break;
      }
    }
  '
}

DEFAULT_PORT="7002"
if [ "$ENV_KEY" = "prod" ]; then DEFAULT_PORT="7001"; fi
PORT_VALUE="${PORT_OVERRIDE:-}"
if [ -z "$PORT_VALUE" ]; then PORT_VALUE="${PORT:-}"; fi
if [ -z "$PORT_VALUE" ]; then PORT_VALUE="$(read_env_value PORT)"; fi
if [ -z "$PORT_VALUE" ]; then PORT_VALUE="$DEFAULT_PORT"; fi
if ! [[ "$PORT_VALUE" =~ ^[0-9]{1,5}$ ]]; then
  echo "[ssl-apply] 端口非法" >&2
  exit 2
fi

SSL_BASE_DIR="${SSL_BASE_DIR:-/etc/nginx/ssl}"
NGINX_CONF_DIR="${NGINX_CONF_DIR:-/etc/nginx/conf.d}"
LETSENCRYPT_LIVE_DIR="${LETSENCRYPT_LIVE_DIR:-/etc/letsencrypt/live}"
BASE_ROOT="${RELEASE_BASE_DIR:-/opt/lingcraft}"
for p in "$SSL_BASE_DIR" "$NGINX_CONF_DIR" "$LETSENCRYPT_LIVE_DIR" "$BASE_ROOT"; do
  if [[ ! "$p" =~ ^(/|[A-Za-z]:/) ]]; then
    echo "[ssl-apply] 路径必须为绝对路径: $p" >&2
    exit 2
  fi
done
SSL_ENV_DIR="$SSL_BASE_DIR/$ENV_KEY"
CONF_PATH="$NGINX_CONF_DIR/lingcraft-${ENV_KEY}.conf"
WEB_ROOT="$BASE_ROOT/$ENV_KEY/web-static"
LETSENCRYPT_WEBROOT="${LETSENCRYPT_WEBROOT:-$WEB_ROOT}"
STATE_DIR="${RELEASE_STATE_ROOT:-/var/lib/lingcraft}/$ENV_KEY"
SSL_META_FILE="$STATE_DIR/ssl-meta.json"
TEST_MODE="${RELEASE_TEST_MODE:-false}"

if [ ! -f "$TEMPLATE_FILE" ]; then
  echo "[ssl-apply] Nginx SSL 模板不存在: $TEMPLATE_FILE" >&2
  exit 1
fi

# manual 模式先做真实 openssl 校验（测试模式也照常校验证书/私钥与域名）
if [ "$MODE" = "manual" ]; then
  for f in "$CERT_FILE" "$KEY_FILE"; do
    if [ -z "$f" ] || [ ! -f "$f" ]; then
      echo "[ssl-apply] 证书与私钥临时文件必须存在" >&2
      exit 2
    fi
    size="$(wc -c < "$f" | tr -d ' ')"
    if [[ ! "$size" =~ ^[0-9]+$ ]] || [ "$size" -lt 1 ] || [ "$size" -gt 131072 ]; then
      echo "[ssl-apply] 证书或私钥文件大小超出限制" >&2
      exit 2
    fi
  done
  if ! grep -q "BEGIN CERTIFICATE" "$CERT_FILE"; then
    echo "[ssl-apply] 证书文件不是有效 PEM" >&2; exit 1
  fi
  if ! grep -q "PRIVATE KEY" "$KEY_FILE"; then
    echo "[ssl-apply] 私钥文件不是无加密 PEM（不支持加密私钥口令）" >&2; exit 1
  fi
  if ! openssl x509 -in "$CERT_FILE" -noout -checkend 86400 >/dev/null 2>&1; then
    echo "[ssl-apply] 证书已过期或剩余有效期不足 24 小时" >&2; exit 1
  fi
  # 注意 OpenSSL 1.1.1 的 -checkhost 即使不匹配也返回退出码 0，必须同时检查输出文本
  checkhost_out="$(openssl x509 -in "$CERT_FILE" -noout -checkhost "$DOMAIN" 2>/dev/null || true)"
  case "$checkhost_out" in
    *"does match"*) ;;
    *)
      echo "[ssl-apply] 证书 SAN/CN 不覆盖域名 $DOMAIN" >&2
      exit 1
      ;;
  esac
  cert_pub_line="$(openssl x509 -in "$CERT_FILE" -noout -pubkey 2>/dev/null | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum 2>/dev/null || true)"
  key_pub_line="$(openssl pkey -in "$KEY_FILE" -pubout 2>/dev/null | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum 2>/dev/null || true)"
  cert_pub_hash="${cert_pub_line%% *}"
  key_pub_hash="${key_pub_line%% *}"
  if [ -z "$cert_pub_hash" ] || [ "$cert_pub_hash" != "$key_pub_hash" ]; then
    echo "[ssl-apply] 证书公钥与私钥不匹配" >&2
    exit 1
  fi
fi

BACKUP_TMP="$(mktemp -d)"
cleanup_exit() {
  if [ -n "${BACKUP_TMP:-}" ] && [ -d "$BACKUP_TMP" ]; then rm -rf -- "$BACKUP_TMP"; fi
}
trap cleanup_exit EXIT

HAD_OLD_CONF=0
HAD_OLD_SSL=0
if [ -f "$CONF_PATH" ]; then cp "$CONF_PATH" "$BACKUP_TMP/old.conf"; HAD_OLD_CONF=1; fi
if [ -d "$SSL_ENV_DIR" ]; then cp -R "$SSL_ENV_DIR" "$BACKUP_TMP/ssl"; HAD_OLD_SSL=1; fi

restore_backup() {
  if [ "$HAD_OLD_CONF" = "1" ]; then
    cp "$BACKUP_TMP/old.conf" "$CONF_PATH" || true
  else
    rm -f -- "$CONF_PATH"
  fi
  if [ "$MODE" = "manual" ]; then
    if [ "$HAD_OLD_SSL" = "1" ]; then
      rm -rf -- "$SSL_ENV_DIR"
      cp -R "$BACKUP_TMP/ssl" "$SSL_ENV_DIR" || true
    else
      rm -rf -- "$SSL_ENV_DIR"
    fi
  fi
  if [ "$TEST_MODE" != "true" ]; then
    if nginx -t >/dev/null 2>&1; then systemctl reload nginx || true; fi
  fi
}

on_ssl_error() {
  local msg="${1:-SSL 配置应用失败}"
  trap - ERR
  echo "[ssl-apply] 失败并回滚: $msg" >&2
  restore_backup
  exit 1
}
trap 'on_ssl_error "命令执行失败"' ERR

SSL_CERT_PATH=""
SSL_KEY_PATH=""
if [ "$MODE" = "manual" ]; then
  mkdir -p "$SSL_ENV_DIR"
  cp "$CERT_FILE" "$SSL_ENV_DIR/.fullchain.pem.tmp.$$"
  cp "$KEY_FILE" "$SSL_ENV_DIR/.privkey.pem.tmp.$$"
  chmod 0600 "$SSL_ENV_DIR/.fullchain.pem.tmp.$$" "$SSL_ENV_DIR/.privkey.pem.tmp.$$"
  if [ "$TEST_MODE" != "true" ]; then
    chown root:root "$SSL_ENV_DIR/.fullchain.pem.tmp.$$" "$SSL_ENV_DIR/.privkey.pem.tmp.$$"
  fi
  mv -f "$SSL_ENV_DIR/.fullchain.pem.tmp.$$" "$SSL_ENV_DIR/fullchain.pem"
  mv -f "$SSL_ENV_DIR/.privkey.pem.tmp.$$" "$SSL_ENV_DIR/privkey.pem"
  SSL_CERT_PATH="$SSL_ENV_DIR/fullchain.pem"
  SSL_KEY_PATH="$SSL_ENV_DIR/privkey.pem"
else
  SSL_CERT_PATH="$LETSENCRYPT_LIVE_DIR/$DOMAIN/fullchain.pem"
  SSL_KEY_PATH="$LETSENCRYPT_LIVE_DIR/$DOMAIN/privkey.pem"
  if [ "$TEST_MODE" != "true" ]; then
    mkdir -p "$LETSENCRYPT_WEBROOT"
    if [ "$MODE" = "renew" ]; then
      certbot renew --cert-name "$DOMAIN" --non-interactive --deploy-hook "systemctl reload nginx"
    elif [ -f "$SSL_CERT_PATH" ]; then
      certbot renew --cert-name "$DOMAIN" --non-interactive --deploy-hook "systemctl reload nginx"
    else
      CERTBOT_ARGS=(certonly --webroot -w "$LETSENCRYPT_WEBROOT" -d "$DOMAIN" --non-interactive --agree-tos --deploy-hook "systemctl reload nginx")
      if [ -n "$EMAIL" ]; then CERTBOT_ARGS+=(-m "$EMAIL"); else CERTBOT_ARGS+=(--register-unsafely-without-email); fi
      certbot "${CERTBOT_ARGS[@]}"
    fi
  fi
fi

# 渲染 Nginx 配置并原子替换
mkdir -p "$NGINX_CONF_DIR"
TMP_CONF="$NGINX_CONF_DIR/.lingcraft-${ENV_KEY}.${BASHPID:-$$}.tmp"
TEMPLATE_NODE="$(to_node_path "$TEMPLATE_FILE")"
TMP_CONF_NODE="$(to_node_path "$TMP_CONF")"
SSL_CERT_NODE="$(to_node_path "$SSL_CERT_PATH")"
SSL_KEY_NODE="$(to_node_path "$SSL_KEY_PATH")"
TEMPLATE_NODE="$TEMPLATE_NODE" TMP_CONF_NODE="$TMP_CONF_NODE" \
DOMAIN="$DOMAIN" ENV_KEY="$ENV_KEY" PORT_VALUE="$PORT_VALUE" WEB_ROOT="$WEB_ROOT" \
SSL_CERT_NODE="$SSL_CERT_NODE" SSL_KEY_NODE="$SSL_KEY_NODE" node -e '
  const fs = require("fs");
  const e = process.env;
  let content = fs.readFileSync(e.TEMPLATE_NODE, "utf8");
  const map = {
    __DOMAIN__: e.DOMAIN,
    __ENV_KEY__: e.ENV_KEY,
    __PORT__: e.PORT_VALUE,
    __WEB_ROOT__: e.WEB_ROOT,
    __SSL_CERT__: e.SSL_CERT_NODE,
    __SSL_KEY__: e.SSL_KEY_NODE,
  };
  for (const [k, v] of Object.entries(map)) content = content.replaceAll(k, () => v);
  if (/__[A-Z0-9_]+__/.test(content)) throw new Error("渲染后仍存在未替换模板占位符");
  fs.writeFileSync(e.TMP_CONF_NODE, content, "utf8");
'
mv -f "$TMP_CONF" "$CONF_PATH"

if [ "$TEST_MODE" = "true" ]; then
  # 测试模式：检查渲染配置落盘与证书文件写入正确
  DOMAIN="$DOMAIN" CONF_NODE="$(to_node_path "$CONF_PATH")" node -e '
    const fs = require("fs");
    const s = fs.readFileSync(process.env.CONF_NODE, "utf8");
    if (!s.includes("server_name " + process.env.DOMAIN + ";")) process.exit(1);
    if (s.includes("proxy_pass") === false) process.exit(1);
  ' || on_ssl_error "测试模式 Nginx 配置校验失败"
else
  if ! nginx -t >/dev/null 2>&1; then
    on_ssl_error "nginx -t 校验失败"
  fi
  if ! systemctl reload nginx; then
    on_ssl_error "systemctl reload nginx 失败"
  fi
  # 必须真实验证 TLS 证书链与域名（绝不使用 -k），并测本机 443 监听
  http_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 --resolve "${DOMAIN}:443:127.0.0.1" "https://${DOMAIN}/" 2>/dev/null || true)"
  if [ "$MODE" = "manual" ] && [[ ! "$http_code" =~ ^(200|204|301|302|307|308)$ ]]; then
    # 自签/私有 CA 证书用刚写入的证书链作为 CA 再验一次（公网 CA 走上面系统默认信任库）
    http_code="$(curl -sS -o /dev/null -w '%{http_code}' --cacert "$SSL_CERT_PATH" --max-time 15 --resolve "${DOMAIN}:443:127.0.0.1" "https://${DOMAIN}/" 2>/dev/null || true)"
  fi
  case "$http_code" in
    200|204|301|302|307|308) ;;
    *) on_ssl_error "本机 HTTPS 证书/域名验证或响应校验失败（HTTP=$http_code）" ;;
  esac

  # 外网可达性仅作记录（安全组/防火墙未放通时不判失败，但必须写入 warning/note）
  EXT_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "https://${DOMAIN}/" 2>/dev/null || true)"
  case "$EXT_CODE" in
    200|204|301|302|307|308) EXTERNAL_WARNING="" ;;
    *) EXTERNAL_WARNING="本机 HTTPS 与证书验证已通过，但外网 https://${DOMAIN}/ 探测返回 HTTP=${EXT_CODE:-000}（请检查安全组/公网解析）" ;;
  esac
fi
EXTERNAL_WARNING="${EXTERNAL_WARNING:-}"

# 成功后清理后端上传的临时明文证书/私钥副本
if [ "$MODE" = "manual" ]; then
  rm -f -- "$CERT_FILE" "$KEY_FILE"
fi
trap - ERR

CERT_NODE="$(to_node_path "$SSL_CERT_PATH")"
META_SCRIPT_NODE="$(to_node_path "$SCRIPT_DIR/ssl-cert-meta.mjs")"
META_OUT_NODE="$(to_node_path "$SSL_META_FILE")"
CERT_NODE="$CERT_NODE" META_SCRIPT_NODE="$META_SCRIPT_NODE" META_OUT_NODE="$META_OUT_NODE" DOMAIN="$DOMAIN" \
ENV_KEY="$ENV_KEY" MODE="$MODE" EXTERNAL_WARNING="$EXTERNAL_WARNING" \
node --input-type=module -e '
  import fs from "node:fs";
  import path from "node:path";
  import { pathToFileURL } from "node:url";
  const certPath = process.env.CERT_NODE;
  let meta = null;
  if (fs.existsSync(certPath)) {
    const { readCertificateMeta } = await import(pathToFileURL(process.env.META_SCRIPT_NODE).href);
    meta = readCertificateMeta(certPath);
  }
  const now = new Date().toISOString();
  const effectiveSslMode = process.env.MODE === "renew" ? "certbot" : process.env.MODE;
  const sslMeta = {
    domain: process.env.DOMAIN,
    mode: process.env.MODE,
    sslMode: effectiveSslMode,
    subject: meta?.subject ?? null,
    issuer: meta?.issuer ?? null,
    validFrom: meta?.validFrom ?? null,
    validTo: meta?.validTo ?? null,
    expireAt: meta?.expireAt ?? null,
    daysLeft: meta?.daysLeft ?? null,
    fingerprint: meta?.fingerprint ?? null,
    fingerprint256: meta?.fingerprint256 ?? null,
    serialNumber: meta?.serialNumber ?? null,
    updatedAt: meta?.updatedAt || now,
  };
  const outFile = process.env.META_OUT_NODE;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const tmp = `${outFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(sslMeta, null, 2), { encoding: "utf8", mode: 0o660 });
  fs.renameSync(tmp, outFile);
  try { fs.chmodSync(outFile, 0o660); } catch {}
  const result = { ok: true, envKey: process.env.ENV_KEY, mode: process.env.MODE, sslMode: effectiveSslMode, domain: process.env.DOMAIN, sslCert: certPath, meta, sslMeta, sslMetaPath: outFile };
  if (process.env.EXTERNAL_WARNING) { result.warning = process.env.EXTERNAL_WARNING; result.note = process.env.EXTERNAL_WARNING; }
  process.stdout.write(JSON.stringify(result) + "\n");
'

if [ "$TEST_MODE" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
  chown root:lingcraft-app "$SSL_META_FILE" 2>/dev/null || true
  chmod 0660 "$SSL_META_FILE" 2>/dev/null || true
fi
