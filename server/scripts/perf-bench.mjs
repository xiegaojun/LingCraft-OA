#!/usr/bin/env node
/**
 * 票 #69 切片 B 性能基准脚本（纯 .mjs，直接 `node scripts/perf-bench.mjs` 运行）。
 *
 * 安全约束：
 * - 目标库名必须以 `-bench` 或 `-test` 结尾，否则立即拒绝（绝不触碰 `LingCraft-OA` 开发库）；
 * - `--seed` 仅从源库（默认 LingCraft-OA）执行 SELECT / SHOW CREATE TABLE，DROP/CREATE/INSERT 只作用于目标 bench 库；
 * - `--run` 在独立端口与独立子进程启动后端（指向目标 bench 库与临时上传目录），结束后按 PID 杀本脚本子进程树并清理临时目录。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mysql from 'mysql2/promise';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(SERVER_DIR, 'package.json'));
const { hashSync } = require('bcryptjs');

const DEFAULT_DB = 'LingCraft-OA-bench';
const DEFAULT_SOURCE_DB = 'LingCraft-OA';
const DEFAULT_PORT = 7125;
const NORMAL_USER_PASSWORD = 'BenchPass123!';
const COPY_TABLES = [
  'sys_user',
  'sys_dept',
  'sys_user_dept',
  'sys_role',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
];
const PERF_SCHEMA_DIGESTS = `
  SELECT DIGEST AS digest, DIGEST_TEXT AS digestText, COUNT_STAR AS countStar, SUM_ROWS_EXAMINED AS rowsExamined
  FROM performance_schema.events_statements_summary_by_digest
  WHERE LOWER(SCHEMA_NAME) = LOWER(?) AND DIGEST_TEXT NOT LIKE '%performance_schema%'
`;

function parseArgs(argv) {
  const options = { database: DEFAULT_DB, source: DEFAULT_SOURCE_DB, port: DEFAULT_PORT, samples: 20, warmups: 3 };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--seed' || token === '--run') {
      options[token.slice(2)] = true;
    } else if (token.startsWith('--')) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      options[token.slice(2)] = value;
      i += 1;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  if (!options.seed && !options.run) {
    options.run = true;
  }
  options.port = Number(options.port);
  options.samples = Number(options.samples);
  options.warmups = Number(options.warmups);
  return options;
}

function assertBenchDatabase(name) {
  if (typeof name !== 'string' || !/-(bench|test)$/i.test(name)) {
    throw new Error(`[perf-bench] 拒绝操作数据库 "${name}"：目标库名必须以 -bench 或 -test 结尾。`);
  }
}

function quoteId(identifier) {
  return `\`${String(identifier).replace(/`/g, '``')}\``;
}

function resolveOutputPath(filePath) {
  if (!filePath) return undefined;
  // Windows 下将 /tmp/xxx 映射到系统临时目录，避免落到当前盘根目录 D:\tmp
  if (process.platform === 'win32' && /^\/tmp[\\/]/i.test(filePath)) {
    return path.join(os.tmpdir(), filePath.replace(/^\/tmp[\\/]+/i, ''));
  }
  return path.resolve(filePath);
}

function baseConnectionOptions() {
  return {
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '123456',
    charset: 'utf8mb4_unicode_ci',
    allowPublicKeyRetrieval: true,
  };
}

async function insertRows(connection, table, rows) {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]);
  const sql = `INSERT INTO ${quoteId(table)} (${columns.map(quoteId).join(', ')}) VALUES ?`;
  const chunkSize = 400;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize).map((row) => columns.map((col) => row[col]));
    await connection.query(sql, [chunk]);
  }
}

async function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function applyCoreHardening(database) {
  const registerUrl = pathToFileURL(require.resolve('@oxc-node/core/register')).href;
  const helperUrl = pathToFileURL(path.join(SERVER_DIR, 'app/lib/schema_hardening.ts')).href;
  const script = `
    import mysql from 'mysql2/promise';
    import { applyCoreSchemaHardening } from ${JSON.stringify(helperUrl)};
    const conn = await mysql.createConnection({
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '123456',
      database: process.argv[1],
      charset: 'utf8mb4_unicode_ci',
      allowPublicKeyRetrieval: true,
    });
    try {
      const result = await applyCoreSchemaHardening(conn);
      if (result.after.needsHardening) throw new Error('hardening incomplete');
      console.log('[perf-bench] core schema hardened: actions=' + result.actions.length);
    } finally {
      await conn.end();
    }
  `;
  const child = spawnSync(process.execPath, ['--import', registerUrl, '--input-type=module', '-e', script, database], {
    cwd: SERVER_DIR,
    encoding: 'utf8',
    timeout: 300_000,
  });
  if (child.status !== 0) {
    throw new Error(`[perf-bench] 核心表结构治理失败：\n${child.stdout}\n${child.stderr}`);
  }
  process.stdout.write(child.stdout);
}

async function seedBenchDatabase(options) {
  assertBenchDatabase(options.database);
  if (options.database.toLowerCase() === String(options.source).toLowerCase()) {
    throw new Error('[perf-bench] 源库与目标 bench 库不能相同。');
  }
  const adminConn = await mysql.createConnection(baseConnectionOptions());
  const sourceConn = await mysql.createConnection({ ...baseConnectionOptions(), database: options.source });
  try {
    console.log(`[perf-bench] 重建目标库 ${options.database}（源库仅 SELECT：${options.source}）`);
    await adminConn.query(`DROP DATABASE IF EXISTS ${quoteId(options.database)}`);
    await adminConn.query(
      `CREATE DATABASE ${quoteId(options.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    const targetConn = await mysql.createConnection({ ...baseConnectionOptions(), database: options.database });
    try {
      for (const table of COPY_TABLES) {
        await adminConn.query(
          `CREATE TABLE ${quoteId(options.database)}.${quoteId(table)} LIKE ${quoteId(options.source)}.${quoteId(table)}`,
        );
        const [rows] = await sourceConn.query(`SELECT * FROM ${quoteId(table)}`);
        const targetRows = Array.isArray(rows) ? rows : [];
        await insertRows(targetConn, table, targetRows);
        console.log(`[perf-bench] copied ${table}: ${targetRows.length} rows`);
      }
    } finally {
      await targetConn.end();
    }
  } finally {
    await sourceConn.end();
    await adminConn.end();
  }

  await applyCoreHardening(options.database);

  // 角色与授权夹具：8 个角色，每个用户 1–3 个角色（约 2.4 万 user_role），角色菜单/按钮授权
  const bench = await mysql.createConnection({ ...baseConnectionOptions(), database: options.database });
  try {
    await bench.query('DELETE FROM `sys_user_role`');
    await bench.query('DELETE FROM `sys_role_menu`');
    await bench.query('DELETE FROM `sys_role_button`');
    await bench.query('DELETE FROM `sys_role`');
    const passwordHash = hashSync(NORMAL_USER_PASSWORD, 10);
    const roleRows = Array.from({ length: 8 }, (_, index) => ({
      name: `bench_role_${index + 1}`,
      remark: `性能夹具角色 ${index + 1}`,
      created_at: new Date(),
      updated_at: new Date(),
    }));
    await bench.query('INSERT INTO `sys_role` (name, remark, created_at, updated_at) VALUES ?', [
      roleRows.map((row) => [row.name, row.remark, row.created_at, row.updated_at]),
    ]);
    const [roleRecords] = await bench.query('SELECT id FROM `sys_role` ORDER BY id ASC');
    const roleIds = roleRecords.map((row) => Number(row.id));
    const [menuRecords] = await bench.query('SELECT id, code FROM `sys_menu` ORDER BY id ASC');
    const menuIds = menuRecords.map((row) => Number(row.id));
    const userManageMenu = menuRecords.find((row) => row.code === 'user-manage');
    const [configRecords] = await bench.query('SELECT id, button_id FROM `sys_menu_button` ORDER BY id ASC');
    const [users] = await bench.query('SELECT id FROM `sys_user` ORDER BY id ASC');

    const userRoleValues = [];
    users.forEach((user, index) => {
      const first = roleIds[index % roleIds.length];
      const second = roleIds[(index + 3) % roleIds.length];
      const third = roleIds[(index + 5) % roleIds.length];
      const assigned = index % 3 === 0 ? [first, second, third] : [first, second];
      for (const roleId of new Set(assigned)) {
        userRoleValues.push([Number(user.id), roleId]);
      }
    });
    for (let offset = 0; offset < userRoleValues.length; offset += 1000) {
      await bench.query('INSERT INTO `sys_user_role` (user_id, role_id, created_at, updated_at) VALUES ?', [
        userRoleValues.slice(offset, offset + 1000).map(([userId, roleId]) => [userId, roleId, new Date(), new Date()]),
      ]);
    }

    for (let r = 0; r < roleIds.length; r += 1) {
      const roleId = roleIds[r];
      const selectedMenus = new Set(
        menuIds.filter(
          (menuId, index) => (index + r) % 3 === 0 || (userManageMenu && Number(menuId) === Number(userManageMenu.id)),
        ),
      );
      for (const menuId of selectedMenus) {
        await bench.query(
          'INSERT INTO `sys_role_menu` (role_id, menu_id, created_at, updated_at) VALUES (?, ?, NOW(), NOW())',
          [roleId, menuId],
        );
      }
      const selectedConfigs = configRecords.filter((config, index) => (index + r) % 2 === 0);
      for (const config of selectedConfigs) {
        await bench.query(
          'INSERT INTO `sys_role_button` (role_id, button_id, config_id, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())',
          [roleId, Number(config.button_id), Number(config.id)],
        );
      }
    }

    // 选一个非内置普通用户绑定已知密码哈希，供普通角色身份登录压测
    const [normalRows] = await bench.query(
      'SELECT id, username FROM `sys_user` WHERE is_builtin = 0 ORDER BY id ASC LIMIT 1',
    );
    const normalUser = normalRows[0];
    await bench.query('UPDATE `sys_user` SET password_hash = ? WHERE id = ?', [passwordHash, normalUser.id]);
    console.log(
      `[perf-bench] fixtures ready: users=${users.length}, userRoles=${userRoleValues.length}, normalUser=${normalUser.username}(${normalUser.id})`,
    );
  } finally {
    await bench.end();
  }
}

async function snapshotDigests(connection, database) {
  const [rows] = await connection.query(PERF_SCHEMA_DIGESTS, [database]);
  const map = new Map();
  for (const row of rows) {
    map.set(String(row.digest), {
      digestText: String(row.digestText),
      countStar: Number(row.countStar),
      rowsExamined: Number(row.rowsExamined),
    });
  }
  return map;
}

function diffDigests(before, after) {
  let countStar = 0;
  let rowsExamined = 0;
  for (const [digest, current] of after.entries()) {
    const previous = before.get(digest);
    countStar += current.countStar - (previous?.countStar ?? 0);
    rowsExamined += current.rowsExamined - (previous?.rowsExamined ?? 0);
  }
  return { countStar, rowsExamined };
}

function percentile(sortedValues, ratio) {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil(sortedValues.length * ratio) - 1));
  return Number(sortedValues[index].toFixed(2));
}

async function fetchOnce(baseUrl, routePath, token, timeoutMs = 120_000) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}${routePath}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const buffer = await response.arrayBuffer();
  const elapsed = performance.now() - started;
  let body = null;
  try {
    body = JSON.parse(Buffer.from(buffer).toString('utf8'));
  } catch {
    // 非 JSON 响应保留 null
  }
  return { status: response.status, bytes: buffer.byteLength, ms: elapsed, body };
}

async function measureEndpoint({ baseUrl, routePath, token, identity, label, perfConnection, database, options }) {
  const warmups = options.warmups;
  let firstWarmupMs = 0;
  for (let i = 0; i < warmups; i += 1) {
    const warmupResult = await fetchOnce(baseUrl, routePath, token);
    if (i === 0) firstWarmupMs = warmupResult.ms;
    if (warmupResult.status >= 500) {
      throw new Error(`[perf-bench] ${routePath} 预热返回 ${warmupResult.status}`);
    }
  }
  // 若接口当前不存在（如基线尚无 /users/search），跳过正式采样
  const probe = await fetchOnce(baseUrl, routePath, token);
  if (probe.status === 404) {
    return { label, path: routePath, identity, skipped: true, status: 404 };
  }
  const sampleCount =
    firstWarmupMs > 3000
      ? Math.min(5, options.samples)
      : firstWarmupMs > 800
        ? Math.min(10, options.samples)
        : options.samples;

  const before = perfConnection ? await snapshotDigests(perfConnection, database) : new Map();
  const durations = [];
  const statuses = [];
  let bytes = probe.bytes;
  for (let i = 0; i < sampleCount; i += 1) {
    const result = await fetchOnce(baseUrl, routePath, token);
    durations.push(result.ms);
    statuses.push(result.status);
    bytes = result.bytes;
  }
  const after = perfConnection ? await snapshotDigests(perfConnection, database) : new Map();
  const sorted = [...durations].sort((a, b) => a - b);
  const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length;
  const digestDiff = diffDigests(before, after);
  const sampleStatusOk = statuses.every((status) => status === probe.status && status === 200);

  // 并发 10 跑一轮吞吐（独立额外测量，不计入串行样本）
  const concurrencyStarted = performance.now();
  await Promise.all(Array.from({ length: 10 }, () => fetchOnce(baseUrl, routePath, token)));
  const concurrency10Ms = performance.now() - concurrencyStarted;

  return {
    label,
    path: routePath,
    identity,
    skipped: false,
    status: probe.status,
    statusOk: sampleStatusOk,
    warmups,
    samples: sampleCount,
    bytes,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    meanMs: Number(mean.toFixed(2)),
    minMs: Number(Math.min(...durations).toFixed(2)),
    maxMs: Number(Math.max(...durations).toFixed(2)),
    concurrency10Ms: Number(concurrency10Ms.toFixed(2)),
    performanceSchemaAvailable: Boolean(perfConnection),
    rowsExaminedPerRequest: perfConnection ? Number((digestDiff.rowsExamined / sampleCount).toFixed(1)) : null,
    queriesPerRequest: perfConnection ? Number((digestDiff.countStar / sampleCount).toFixed(1)) : null,
  };
}

async function stopServerTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    child.once('exit', finish);
    try {
      if (process.platform === 'win32') {
        // 只针对本脚本 spawn 的 bench server PID 杀进程树，绝不按镜像名杀全部 node
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).once('close', () =>
          setTimeout(finish, 500),
        );
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      finish();
    }
    setTimeout(finish, 15_000);
  });
}

async function startBenchServer(options, tempDir) {
  if (await isPortOpen(options.port)) {
    throw new Error(`[perf-bench] 端口 ${options.port} 已被占用，拒绝启动压测后端（避免影响其他进程）。`);
  }
  const binPackage = require.resolve('@eggjs/bin/package.json');
  const eggBinPath = path.join(path.dirname(binPackage), require(binPackage).bin['egg-bin']);
  const logLines = [];
  const child = spawn(process.execPath, [eggBinPath, 'dev', '--port', String(options.port)], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      MYSQL_DATABASE: options.database,
      PORT: String(options.port),
      FILE_STORAGE_DIR: path.join(tempDir, 'uploads'),
      LINGCRAFT_E2E: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const recordLog = (chunk) => {
    logLines.push(String(chunk));
    if (logLines.length > 120) logLines.shift();
  };
  child.stdout.on('data', recordLog);
  child.stderr.on('data', recordLog);
  child.on('error', (error) => logLines.push(`spawn error: ${error.message}`));

  const baseUrl = `http://127.0.0.1:${options.port}`;
  const deadline = Date.now() + 240_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`[perf-bench] bench server 提前退出 code=${child.exitCode}:\n${logLines.join('')}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: '123456' }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // 服务尚未监听
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!ready) {
    await stopServerTree(child);
    throw new Error(`[perf-bench] bench server 启动超时:\n${logLines.join('')}`);
  }
  return { child, baseUrl, logLines };
}

async function runBench(options) {
  assertBenchDatabase(options.database);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lingcraft-oa-bench-'));
  let serverHandle = null;
  let benchConn = null;
  let perfConn = null;
  try {
    benchConn = await mysql.createConnection({ ...baseConnectionOptions(), database: options.database });
    const [perfFlagRows] = await benchConn.query('SELECT @@performance_schema AS enabled');
    const performanceSchemaEnabled = Number(perfFlagRows[0]?.enabled) === 1;
    if (performanceSchemaEnabled) {
      perfConn = await mysql.createConnection({ ...baseConnectionOptions(), database: options.database });
    }

    serverHandle = await startBenchServer(options, tempDir);
    const { baseUrl } = serverHandle;
    const login = async (username, password) => {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(30_000),
      });
      const json = await response.json();
      if (response.status !== 200 || !json.data?.token) {
        throw new Error(`[perf-bench] 登录失败 ${username}: ${JSON.stringify(json)}`);
      }
      return json.data.token;
    };

    const adminToken = await login('admin', '123456');
    const [normalRows] = await benchConn.query(
      'SELECT username FROM `sys_user` WHERE is_builtin = 0 ORDER BY id ASC LIMIT 1',
    );
    const normalToken = await login(normalRows[0].username, NORMAL_USER_PASSWORD);

    const [mediumDeptRows] = await benchConn.query(
      `SELECT dept_id FROM \`sys_user_dept\` GROUP BY dept_id HAVING COUNT(*) BETWEEN 80 AND 300 ORDER BY COUNT(*) DESC LIMIT 1`,
    );
    const mediumDeptId = Number(mediumDeptRows[0]?.dept_id ?? 1);
    const [userIdRows] = await benchConn.query('SELECT id FROM `sys_user` ORDER BY id ASC LIMIT 5');
    const briefIds = userIdRows.map((row) => Number(row.id)).join(',');

    const plan = [
      { label: 'users-default', path: '/api/users', identity: 'admin', token: adminToken },
      { label: 'users-dept', path: `/api/users?deptId=${mediumDeptId}`, identity: 'admin', token: adminToken },
      {
        label: 'users-keyword-p3',
        path: `/api/users?keyword=${encodeURIComponent('王')}&page=3`,
        identity: 'admin',
        token: adminToken,
      },
      { label: 'form-options-users', path: '/api/form-options/users', identity: 'admin', token: adminToken },
      { label: 'depts-tree', path: '/api/depts/tree', identity: 'admin', token: adminToken },
      { label: 'depts-options', path: '/api/depts/options', identity: 'admin', token: adminToken },
      { label: 'users-options', path: '/api/users/options', identity: 'admin', token: adminToken },
      { label: 'auth-me', path: '/api/auth/me', identity: 'normal', token: normalToken },
      { label: 'auth-me-admin', path: '/api/auth/me', identity: 'admin', token: adminToken },
      { label: 'users-normal', path: '/api/users', identity: 'normal', token: normalToken },
      { label: 'users-search-default', path: '/api/users/search', identity: 'normal', token: normalToken },
      {
        label: 'users-search-keyword',
        path: `/api/users/search?keyword=${encodeURIComponent('王')}`,
        identity: 'normal',
        token: normalToken,
      },
      { label: 'users-brief', path: `/api/users/brief?ids=${briefIds}`, identity: 'normal', token: normalToken },
    ];

    const results = {};
    for (const item of plan) {
      const result = await measureEndpoint({
        baseUrl,
        routePath: item.path,
        token: item.token,
        identity: item.identity,
        label: item.label,
        perfConnection: perfConn,
        database: options.database,
        options,
      });
      results[item.label] = result;
      const summary = result.skipped
        ? 'skipped(404)'
        : `status=${result.status} bytes=${result.bytes} p50=${result.p50Ms}ms p95=${result.p95Ms}ms rows/req=${result.rowsExaminedPerRequest} q/req=${result.queriesPerRequest} n=${result.samples}`;
      console.log(`[perf-bench] ${item.label.padEnd(24)} ${summary}`);
    }

    const report = {
      database: options.database,
      port: options.port,
      createdAt: new Date().toISOString(),
      performanceSchemaEnabled,
      mediumDeptId,
      normalUser: normalRows[0].username,
      methodology: {
        notes: [
          '串行请求在固定次数预热后采样；首个预热 >3s 采样 5 次，>0.8s 采样 10 次，其余取 --samples（默认 20），样本数写入每项 samples。',
          'performance_schema 按目标 bench SCHEMA_NAME 过滤 digest（排除 performance_schema 语句），在每个端点正式采样窗口前后取 SUM_ROWS_EXAMINED/COUNT_STAR 差值除以该端点串行样本数（不含并发测量与预热）。',
          '缓存口径：两边同样预热次数（应用内短 TTL 缓存在预热阶段建立）；MySQL buffer pool 由基线与优化各自预热后的热运行口径记录。',
          '扫描行数为窗口内全部业务 SQL 的合计（含精确 COUNT(*)：MySQL 对带 WHERE status=? 的 COUNT 会扫描匹配的状态索引项并计入 rows_examined，因此无筛选分页与带状态筛选 COUNT 的扫描行数口径需区分说明；分页 LIMIT 查询本身只取当前页索引行）。',
        ],
      },
      results,
    };

    const outPath = resolveOutputPath(options.out);
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
      console.log(`[perf-bench] report saved to ${outPath}`);
    }
    return report;
  } finally {
    if (perfConn) await perfConn.end().catch(() => {});
    if (benchConn) await benchConn.end().catch(() => {});
    if (serverHandle?.child) {
      await stopServerTree(serverHandle.child);
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && (await isPortOpen(options.port))) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    console.log(`[perf-bench] bench server stopped and temp directory removed: ${tempDir}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  assertBenchDatabase(options.database);
  if (options.seed) {
    await seedBenchDatabase(options);
  }
  if (options.run) {
    await runBench(options);
  }
}

main().catch((error) => {
  console.error(`[perf-bench] failed: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
