#!/usr/bin/env bash
# LingCraft-OA Ubuntu 24.04 主机幂等初始化脚本（root 执行，非交互）。
# 只写脚本代码：bootstrap 本体绝不由测试套件在开发机或生产机自动执行。
# 契约见 docs/specs/v4/04-runtime-layout.md §10。
#
# 用法:
#   sudo bootstrap-host.sh                 # 执行幂等初始化并输出 JSON 摘要
#   sudo bootstrap-host.sh --check         # 只读预检并输出 JSON 状态（不安装、不改任何文件）
# 可选环境变量:
#   PUBLIC_IP / DEPLOY_SSH_PUBLIC_KEY / DEPLOY_SSH_PUBLIC_KEY_FILE
#   RELEASE_BASE_DIR(默认 /opt/lingcraft) / RELEASE_STATE_ROOT(默认 /var/lib/lingcraft)
#   OPS_DIR(默认 /opt/lingcraft/ops) / NODE_VERSION(默认 22.18.0) / NODE_MIRROR
set -Eeuo pipefail

MODE="apply"
if [ "${1:-}" = "--check" ] && [ "$#" -eq 1 ]; then
  MODE="check"
elif [ "$#" -ne 0 ]; then
  echo "用法: bootstrap-host.sh [--check]" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_ROOT="${RELEASE_BASE_DIR:-/opt/lingcraft}"
STATE_ROOT="${RELEASE_STATE_ROOT:-/var/lib/lingcraft}"
OPS_DIR="${OPS_DIR:-/opt/lingcraft/ops}"
SSL_DIR="${SSL_BASE_DIR:-/etc/nginx/ssl}"
ENV_ETC_DIR="/etc/lingcraft"
UPLOADS_ROOT="/srv/lingcraft"
NODE_VERSION="${NODE_VERSION:-22.18.0}"
NODE_MIRROR="${NODE_MIRROR:-https://npmmirror.com/mirrors/node}"
PUBLIC_IP="${PUBLIC_IP:-}"
HOST_PUBLIC_IP_FILE="$STATE_ROOT/host-public-ip"

if [ -n "${LC_DEPLOY_SOURCE_DIR:-}" ]; then
  SRC_DEPLOY_DIR="$LC_DEPLOY_SOURCE_DIR"
else
  SRC_DEPLOY_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
fi
SRC_SERVER_DIR="$SCRIPT_DIR"

node_version_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e '
    const [maj, min] = process.versions.node.split(".").map(Number);
    process.exit(maj > 22 || (maj === 22 && min >= 18) ? 0 : 1);
  ' >/dev/null 2>&1
}

if [ "$MODE" = "check" ]; then
  export LC_CHECK_BASE="$BASE_ROOT" LC_CHECK_STATE="$STATE_ROOT" LC_CHECK_OPS="$OPS_DIR" \
    LC_CHECK_SSL="$SSL_DIR" LC_CHECK_ETC="$ENV_ETC_DIR" LC_CHECK_UPLOADS="$UPLOADS_ROOT" LC_CHECK_IP_FILE="$HOST_PUBLIC_IP_FILE"
  node -e '
    const fs = require("fs");
    const { execFileSync } = require("child_process");
    const e = process.env;
    const run = (cmd, args) => { try { return execFileSync(cmd, args, { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 5000 }).trim(); } catch { return ""; } };
    const nodeVer = process.version;
    const [maj, min] = nodeVer.slice(1).split(".").map(Number);
    const nodeOk = maj > 22 || (maj === 22 && min >= 18);
    const dirs = [
      `${e.LC_CHECK_OPS}`, `${e.LC_CHECK_BASE}/incoming`,
      `${e.LC_CHECK_BASE}/test/releases`, `${e.LC_CHECK_BASE}/prod/releases`,
      `${e.LC_CHECK_BASE}/test/backups`, `${e.LC_CHECK_BASE}/prod/backups`,
      `${e.LC_CHECK_BASE}/test/web-static`, `${e.LC_CHECK_BASE}/prod/web-static`,
      `${e.LC_CHECK_UPLOADS}/test`, `${e.LC_CHECK_UPLOADS}/prod`,
      `${e.LC_CHECK_STATE}/test/tasks`, `${e.LC_CHECK_STATE}/prod/tasks`,
      `${e.LC_CHECK_ETC}`, `${e.LC_CHECK_SSL}/test`, `${e.LC_CHECK_SSL}/prod`,
    ].map((p) => ({ path: p, exists: fs.existsSync(p) }));
    const hasCmd = (c) => Boolean(run("sh", ["-c", `command -v ${c} || true`]));
    const sudoersExists = fs.existsSync("/etc/sudoers.d/lingcraft-release");
    const sudoersValid = sudoersExists && hasCmd("visudo") ? (() => { try { execFileSync("visudo", ["-cf", "/etc/sudoers.d/lingcraft-release"], { stdio: "ignore" }); return true; } catch { return false; } })() : false;
    const summary = {
      ok: nodeOk && dirs.every((d) => d.exists) && sudoersExists && sudoersValid && hasCmd("mysql") && hasCmd("nginx"),
      node: { ok: nodeOk, version: nodeVer },
      mysql: { installed: hasCmd("mysql") },
      nginx: { installed: hasCmd("nginx") },
      certbot: { installed: hasCmd("certbot") },
      sudoers: { exists: sudoersExists, valid: sudoersValid },
      opsScripts: ["local-switch.sh", "version-delete.sh", "ssl-run.sh", "db-restore-run.sh", "promote-install.sh", "release-apply.sh", "dedupe-release.mjs"].map((n) => ({ name: n, exists: fs.existsSync(`${e.LC_CHECK_OPS}/${n}`) })),
      hostPublicIpFile: { path: e.LC_CHECK_IP_FILE, exists: fs.existsSync(e.LC_CHECK_IP_FILE) },
      directories: dirs,
    };
    process.stdout.write(JSON.stringify(summary) + "\n");
  '
  exit 0
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "[bootstrap] 必须以 root 执行（或用 --check 做只读预检）" >&2
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive

# 1. apt 依赖（幂等，apt update 失败最多重试 3 次）
APT_UPDATED=0
for attempt in 1 2 3; do
  if apt-get update; then APT_UPDATED=1; break; fi
  sleep 3
done
if [ "$APT_UPDATED" != "1" ]; then
  echo "[bootstrap] apt-get update 失败" >&2
  exit 1
fi
apt-get install -y mysql-server nginx curl rsync openssl ca-certificates certbot xz-utils gzip
systemctl enable --now mysql

# 2. Node 22 LTS（>=22.18 已满足则跳过；/usr/bin/node 与 /usr/local/bin/node 均指向 Node 22）
if ! node_version_ok; then
  PKG="node-v${NODE_VERSION}-linux-x64.tar.xz"
  TMP_TAR="/tmp/${PKG}"
  if ! curl -fL --retry 3 --max-time 300 -o "$TMP_TAR" "${NODE_MIRROR}/v${NODE_VERSION}/${PKG}"; then
    curl -fL --retry 3 --max-time 300 -o "$TMP_TAR" "https://nodejs.org/dist/v${NODE_VERSION}/${PKG}"
  fi
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "$TMP_TAR" -C /usr/local/lib/nodejs
  rm -f "$TMP_TAR"
  NODE_HOME="/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-x64"
  ln -sfn "$NODE_HOME/bin/node" /usr/local/bin/node
  ln -sfn "$NODE_HOME/bin/npm" /usr/local/bin/npm
  ln -sfn "$NODE_HOME/bin/npx" /usr/local/bin/npx
  ln -sfn "$NODE_HOME/bin/node" /usr/bin/node
  ln -sfn "$NODE_HOME/bin/npm" /usr/bin/npm
  ln -sfn "$NODE_HOME/bin/npx" /usr/bin/npx
  if [ -x "$NODE_HOME/bin/corepack" ]; then PATH="$NODE_HOME/bin:$PATH" "$NODE_HOME/bin/corepack" enable || true; fi
  hash -r || true
fi
if ! node_version_ok; then
  echo "[bootstrap] 安装后 node 版本仍低于 22.18" >&2
  exit 1
fi

# 3. 系统组/用户与 SSH 公钥
if ! getent group lingcraft-app >/dev/null 2>&1; then groupadd -r lingcraft-app; fi
if ! id -u lingcraft-app >/dev/null 2>&1; then
  useradd -r -g lingcraft-app -s /usr/sbin/nologin -d /nonexistent lingcraft-app
fi
if ! getent group lingcraft-deploy >/dev/null 2>&1; then groupadd lingcraft-deploy; fi
if ! id -u lingcraft-deploy >/dev/null 2>&1; then
  useradd -m -g lingcraft-deploy -s /bin/bash lingcraft-deploy
fi
usermod -aG lingcraft-app lingcraft-deploy

PUBKEY="${DEPLOY_SSH_PUBLIC_KEY:-}"
if [ -z "$PUBKEY" ] && [ -n "${DEPLOY_SSH_PUBLIC_KEY_FILE:-}" ] && [ -f "${DEPLOY_SSH_PUBLIC_KEY_FILE}" ]; then
  PUBKEY="$(cat "${DEPLOY_SSH_PUBLIC_KEY_FILE}")"
fi
PUBKEY="$(printf '%s' "$PUBKEY" | tr -d '\r\n')"
if [ -n "$PUBKEY" ]; then
  case "$PUBKEY" in
    ssh-*|ecdsa-*) ;;
    *) echo "[bootstrap] DEPLOY_SSH_PUBLIC_KEY 不是合法的 OpenSSH 公钥格式" >&2; exit 1 ;;
  esac
  install -d -m 0700 -o lingcraft-deploy -g lingcraft-deploy /home/lingcraft-deploy/.ssh
  AUTH_FILE="/home/lingcraft-deploy/.ssh/authorized_keys"
  touch "$AUTH_FILE"
  if ! grep -qxF -- "$PUBKEY" "$AUTH_FILE"; then
    printf '%s\n' "$PUBKEY" >> "$AUTH_FILE"
  fi
  chmod 0600 "$AUTH_FILE"
  chown lingcraft-deploy:lingcraft-deploy "$AUTH_FILE"
fi

# 4. 目录与属主权限矩阵
install -d -o root -g root -m 0755 "$BASE_ROOT" "$OPS_DIR"
for env in test prod; do
  install -d -o root -g root -m 0755 "$BASE_ROOT/$env"
  install -d -o lingcraft-deploy -g lingcraft-app -m 2750 "$BASE_ROOT/$env/releases"
  install -d -o root -g lingcraft-app -m 2770 "$BASE_ROOT/$env/backups"
  install -d -o root -g lingcraft-app -m 0755 "$BASE_ROOT/$env/web-static" "$BASE_ROOT/$env/web-static/assets"
  install -d -o lingcraft-app -g lingcraft-app -m 0750 "$UPLOADS_ROOT/$env/uploads"
  install -d -o root -g lingcraft-app -m 2770 "$STATE_ROOT/$env" "$STATE_ROOT/$env/tasks"
  install -d -o root -g root -m 0700 "$SSL_DIR/$env"
done
install -d -o lingcraft-deploy -g lingcraft-deploy -m 0770 "$BASE_ROOT/incoming"
install -d -o root -g lingcraft-app -m 0750 "$ENV_ETC_DIR"
# 已存在的 env 文件收敛为 root:lingcraft-app 0640（不创建或覆盖内容）
for env_file in "$ENV_ETC_DIR"/*.env; do
  if [ -f "$env_file" ]; then
    chown root:lingcraft-app "$env_file" || true
    chmod 0640 "$env_file" || true
  fi
done
# STATE_ROOT 本身允许组用户进入读公共 host-public-ip 文件（子目录仍 2770 保护）
chown root:root "$STATE_ROOT" 2>/dev/null || true
chmod 0755 "$STATE_ROOT" 2>/dev/null || true

# 5. MySQL 低内存配置与 sysctl swappiness
MYSQL_CNF_DIR="/etc/mysql/mysql.conf.d"
if [ -d "$MYSQL_CNF_DIR" ]; then
  cat > "$MYSQL_CNF_DIR/zz-lingcraft.cnf" <<'EOF'
[mysqld]
bind-address=127.0.0.1
character-set-server=utf8mb4
collation-server=utf8mb4_unicode_ci
innodb_buffer_pool_size=128M
innodb_log_buffer_size=16M
max_connections=50
table_open_cache=400
thread_cache_size=8
performance_schema=OFF
skip-log-bin
EOF
  chmod 0644 "$MYSQL_CNF_DIR/zz-lingcraft.cnf"
  systemctl restart mysql
fi
mysqladmin ping --silent || mysqladmin ping

cat > /etc/sysctl.d/99-lingcraft.conf <<'EOF'
vm.swappiness=10
EOF
sysctl --system >/dev/null 2>&1 || sysctl -w vm.swappiness=10 >/dev/null 2>&1 || true

# 6. 安装 ops 脚本与模板（扁平安装到 /opt/lingcraft/ops，模板在 ops/nginx 与 ops/systemd）
for f in ops-common.sh release-apply.sh local-switch.sh version-delete.sh ssl-apply.sh ssl-run.sh db-restore.sh db-restore-run.sh promote-install.sh; do
  if [ ! -f "$SRC_SERVER_DIR/$f" ]; then echo "[bootstrap] 缺少脚本 $SRC_SERVER_DIR/$f" >&2; exit 1; fi
  install -o root -g root -m 0755 "$SRC_SERVER_DIR/$f" "$OPS_DIR/$f"
done
for f in dedupe-release.mjs dedupe-release.d.mts ssl-cert-meta.mjs; do
  if [ -f "$SRC_SERVER_DIR/$f" ]; then
    install -o root -g root -m 0644 "$SRC_SERVER_DIR/$f" "$OPS_DIR/$f"
  fi
done
install -d -o root -g root -m 0755 "$OPS_DIR/nginx" "$OPS_DIR/systemd"
if [ -d "$SRC_DEPLOY_DIR/nginx" ]; then
  for t in "$SRC_DEPLOY_DIR/nginx"/*.template; do
    [ -f "$t" ] && install -o root -g root -m 0644 "$t" "$OPS_DIR/nginx/$(basename "$t")"
  done
fi
if [ -d "$SRC_DEPLOY_DIR/systemd" ]; then
  for t in "$SRC_DEPLOY_DIR/systemd"/*.template; do
    [ -f "$t" ] && install -o root -g root -m 0644 "$t" "$OPS_DIR/systemd/$(basename "$t")"
  done
fi

# 安装并 enable（不立即 start，避免尚未发布版本时崩溃重启）systemd 业务单元
for env in test prod; do
  TPL="$OPS_DIR/systemd/lingcraft-env.service.template"
  if [ -f "$TPL" ]; then
    sed "s/__ENV_KEY__/${env}/g" "$TPL" > "/etc/systemd/system/lingcraft-${env}.service.tmp"
    install -o root -g root -m 0644 "/etc/systemd/system/lingcraft-${env}.service.tmp" "/etc/systemd/system/lingcraft-${env}.service"
    rm -f "/etc/systemd/system/lingcraft-${env}.service.tmp"
    systemctl enable "lingcraft-${env}.service" >/dev/null 2>&1 || true
  fi
done
systemctl daemon-reload

# 7. sudoers 零通配符白名单：先临时文件 visudo -cf 校验再 0440 安装
SUDOERS_SRC="$SRC_SERVER_DIR/sudoers-lingcraft"
if [ ! -f "$SUDOERS_SRC" ]; then
  echo "[bootstrap] 缺少 sudoers-lingcraft" >&2
  exit 1
fi
SUDOERS_TMP="$(mktemp)"
trap 'rm -f -- "$SUDOERS_TMP"' EXIT
if [ "$OPS_DIR" = "/opt/lingcraft/ops" ]; then
  cp "$SUDOERS_SRC" "$SUDOERS_TMP"
else
  sed "s|/opt/lingcraft/ops|${OPS_DIR}|g" "$SUDOERS_SRC" > "$SUDOERS_TMP"
fi
chmod 0440 "$SUDOERS_TMP"
visudo -cf "$SUDOERS_TMP"
install -o root -g root -m 0440 "$SUDOERS_TMP" /etc/sudoers.d/lingcraft-release

if [ -n "$PUBLIC_IP" ]; then
  if ! [[ "$PUBLIC_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
    echo "[bootstrap] PUBLIC_IP 格式非法" >&2
    exit 1
  fi
  printf '%s\n' "$PUBLIC_IP" > "$HOST_PUBLIC_IP_FILE.tmp"
  install -o root -g root -m 0644 "$HOST_PUBLIC_IP_FILE.tmp" "$HOST_PUBLIC_IP_FILE"
  rm -f "$HOST_PUBLIC_IP_FILE.tmp"
fi

nginx -t
systemctl enable nginx >/dev/null 2>&1 || true
systemctl reload nginx 2>/dev/null || systemctl restart nginx 2>/dev/null || true
systemctl enable --now certbot.timer >/dev/null 2>&1 || true

export LC_SUM_BASE="$BASE_ROOT" LC_SUM_STATE="$STATE_ROOT" LC_SUM_OPS="$OPS_DIR" LC_SUM_IP_FILE="$HOST_PUBLIC_IP_FILE"
node -e '
  const { execFileSync } = require("child_process");
  const fs = require("fs");
  const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
  const summary = {
    ok: true,
    node: process.version,
    mysql: run("mysql", ["--version"]),
    nginx: run("nginx", ["-v"]) || "installed",
    sudoersPath: "/etc/sudoers.d/lingcraft-release",
    opsDir: process.env.LC_SUM_OPS,
    releasesDir: `${process.env.LC_SUM_BASE}/test/releases`,
    hostPublicIpFile: process.env.LC_SUM_IP_FILE,
    hostPublicIp: fs.existsSync(process.env.LC_SUM_IP_FILE) ? fs.readFileSync(process.env.LC_SUM_IP_FILE, "utf8").trim() : null,
  };
  process.stdout.write(JSON.stringify(summary) + "\n");
'
