#!/usr/bin/env bash
# LingCraft-OA 幂等创建环境数据库与最小权限账号（root 执行；密码只从 stdin JSON 传入，绝不打印 stdout）。
# 用法: echo '{"password":"<随机密码>"}' | bash ensure-env-databases.sh --env test
# 契约见 docs/specs/v4/04-runtime-layout.md §10。
set -Eeuo pipefail

if [ "$#" -ne 2 ] || [ "${1:-}" != "--env" ]; then
  echo '{"ok":false,"status":400,"error":"参数仅允许 --env <test|prod>"}'
  exit 2
fi
ENV_KEY="$2"
case "$ENV_KEY" in test|prod) ;; *) echo '{"ok":false,"status":400,"error":"env 必须为 test|prod"}'; exit 2 ;; esac

if [ "$(id -u)" -ne 0 ] && [ "${LC_ALLOW_NON_ROOT_TEST:-false}" != "true" ]; then
  echo '{"ok":false,"status":403,"error":"需要 root 权限执行"}'
  exit 1
fi

TMP_JSON="$(mktemp)"
trap 'rm -f -- "$TMP_JSON"' EXIT
cat > "$TMP_JSON"
chmod 0600 "$TMP_JSON"

LC_TMP_JSON="$TMP_JSON" LC_ENV_KEY="$ENV_KEY" LC_ENV_FILE="${LC_ENV_FILE:-/etc/lingcraft/${ENV_KEY}.env}" node -e '
  const fs = require("fs");
  const path = require("path");
  const { spawnSync } = require("child_process");
  const e = process.env;

  const fail = (status, msg, code = 1) => {
    process.stdout.write(JSON.stringify({ ok: false, status, error: String(msg) }) + "\n");
    process.exit(code);
  };

  let b;
  try { b = JSON.parse(fs.readFileSync(e.LC_TMP_JSON, "utf8")); } catch { fail(400, "stdin 必须为合法 JSON", 2); }
  if (!b || typeof b !== "object" || Array.isArray(b)) fail(400, "stdin JSON 必须是对象", 2);

  const dbName = b.dbName || (e.LC_ENV_KEY === "prod" ? "lingcraft_prod" : "lingcraft_test");
  const dbUser = b.dbUser || dbName;
  if (!/^[A-Za-z0-9_]{1,64}$/.test(dbName) || !/^[A-Za-z0-9_]{1,32}$/.test(dbUser)) fail(400, "数据库名或用户名非法", 2);
  // 密码限定安全字符集，杜绝 SQL 字符串字面量转义风险
  if (typeof b.password !== "string" || !/^[A-Za-z0-9_+=-]{16,128}$/.test(b.password)) {
    fail(400, "password 须为 16–128 位字母数字或 _+=-", 2);
  }

  const envFile = e.LC_ENV_FILE;
  const kv = new Map();
  if (fs.existsSync(envFile)) {
    for (const raw of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const i = line.indexOf("=");
      if (i > 0) kv.set(line.slice(0, i).trim(), line.slice(i + 1));
    }
  }

  const rootEnv = { ...process.env };
  const mysqlArgs = ["--user=root", "--batch", "--skip-column-names"];
  if (typeof b.mysqlRootPassword === "string" && b.mysqlRootPassword) {
    rootEnv.MYSQL_PWD = b.mysqlRootPassword;
    mysqlArgs.push("--host=127.0.0.1");
  } else {
    mysqlArgs.push("--protocol=socket");
  }
  const runMysql = (sql, dbArgs = mysqlArgs, env = rootEnv) => {
    const r = spawnSync("mysql", [...dbArgs, ...(sql ? ["-e", sql] : [])], { env, input: sql ? undefined : "", encoding: "utf8", timeout: 60_000 });
    return r;
  };

  // 先探活
  const ping = spawnSync("mysqladmin", ["ping", "--silent"], { env: rootEnv, encoding: "utf8", timeout: 15_000 });
  if (ping.status !== 0) fail(500, "MySQL 服务不可连接（mysqladmin ping 失败）");

  const existsRes = runMysql(`SELECT COUNT(*) FROM mysql.user WHERE user=\x27${dbUser}\x27 AND host IN (\x27localhost\x27,\x27127.0.0.1\x27);`);
  if (existsRes.status !== 0) fail(500, "查询 mysql.user 失败（请检查 root 连接权限）");
  const userExists = String(existsRes.stdout).trim().split(/\s+/)[0] === "1";
  const rotate = b.rotatePassword === true;

  let effectivePassword = b.password;
  const createUsersSql = [
    `CREATE USER IF NOT EXISTS \x27${dbUser}\x27@\x27localhost\x27 IDENTIFIED BY \x27${b.password}\x27;`,
    `CREATE USER IF NOT EXISTS \x27${dbUser}\x27@\x27127.0.0.1\x27 IDENTIFIED BY \x27${b.password}\x27;`,
  ];
  if (userExists && !rotate) {
    if (kv.get("MYSQL_PASSWORD")) effectivePassword = kv.get("MYSQL_PASSWORD");
  } else if (userExists && rotate) {
    createUsersSql.push(
      `ALTER USER \x27${dbUser}\x27@\x27localhost\x27 IDENTIFIED BY \x27${b.password}\x27;`,
      `ALTER USER \x27${dbUser}\x27@\x27127.0.0.1\x27 IDENTIFIED BY \x27${b.password}\x27;`,
    );
  }

  const statements = [
    `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    ...createUsersSql,
    `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES, LOCK TABLES ON \`${dbName}\`.* TO \x27${dbUser}\x27@\x27localhost\x27;`,
    `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES, LOCK TABLES ON \`${dbName}\`.* TO \x27${dbUser}\x27@\x27127.0.0.1\x27;`,
    "FLUSH PRIVILEGES;",
  ];
  // 多条语句通过 stdin 送入 mysql（不经 -e argv，减少进程列表暴露面）
  const sqlRun = spawnSync("mysql", mysqlArgs, {
    env: rootEnv,
    input: statements.join("\n") + "\n",
    encoding: "utf8",
    timeout: 60_000,
  });
  if (sqlRun.status !== 0) {
    const errSummary = String(sqlRun.stderr || sqlRun.error?.message || "")
      .split("\n")
      .filter((line) => line && !line.includes("Using a password"))
      .slice(0, 3)
      .join(" ");
    fail(500, `MySQL 建库/授权失败：${errSummary}`);
  }

  kv.set("MYSQL_HOST", "127.0.0.1");
  kv.set("MYSQL_PORT", "3306");
  kv.set("MYSQL_DATABASE", dbName);
  kv.set("MYSQL_USER", dbUser);
  kv.set("MYSQL_PASSWORD", effectivePassword);
  kv.set("FILE_STORAGE_DIR", `/srv/lingcraft/${e.LC_ENV_KEY}/uploads`);
  fs.mkdirSync(path.dirname(envFile), { recursive: true, mode: 0o750 });
  const body = [...kv.entries()].map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  const tmp = `${envFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, body, { mode: 0o640 });
  fs.renameSync(tmp, envFile);
  try { fs.chmodSync(envFile, 0o640); } catch {}

  process.stdout.write(JSON.stringify({ ok: true, envKey: e.LC_ENV_KEY, database: dbName, user: dbUser, envFile, passwordRotated: !(userExists && !rotate) }) + "\n");
'
RC=$?
if getent group lingcraft-app >/dev/null 2>&1 && [ -f "${LC_ENV_FILE:-/etc/lingcraft/${ENV_KEY}.env}" ]; then
  chown root:lingcraft-app "${LC_ENV_FILE:-/etc/lingcraft/${ENV_KEY}.env}" 2>/dev/null || true
  chmod 0640 "${LC_ENV_FILE:-/etc/lingcraft/${ENV_KEY}.env}" 2>/dev/null || true
fi
exit "$RC"
