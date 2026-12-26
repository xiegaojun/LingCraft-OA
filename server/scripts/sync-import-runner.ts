import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import mysql from 'mysql2/promise';
import { parseRuntimeEnv } from '../app/lib/runtime_env.ts';
import {
  backupDatabaseWithMysqldump,
  type MysqlConnectionConfig,
} from '../app/lib/schema_hardening.ts';
import {
  SYNC_EXCLUDED_TABLES,
  verifyStagedGzipArtifact,
} from '../app/module/release/lib/sync_pull.ts';

/**
 * 票 #101：本机覆盖导入执行器（Node 直驱，不依赖 sudo/wrapper；Windows 开发机与 Linux 测试机同一实现）。
 *
 * 计划（缺省，只读）：
 *   枚举本机库全部视图与基表，排除 sys_deploy_server / sys_deploy_env / sys_deploy_job 得到待 DROP 清单。
 *
 * 执行（--apply）：
 *   1. 先校验产物（db.sql.gz gzip 完整性、uploads tar.gz 完整性/条目路径安全）与全部守卫；
 *   2. 先 mysqldump 安全快照，失败即中止（零改动：数据库与上传目录都不动）；
 *   3. 先文件后库：uploads 目标目录整体清空后解包（裸 UUID 单根目录，不留孤儿）；
 *   4. SET FOREIGN_KEY_CHECKS=0 后 DROP 所有非排除视图/表（原库全部删除，保留三张部署台账表）；
 *   5. 通过 mysql CLI（密码仅进子进程 MYSQL_PWD）流式导入 dump；
 *   6. 复核排除三表仍在且行数不变。
 *
 * 守卫（全部 fail-closed）：
 *   - LC_RUNTIME_ENV 必须显式设置为 development 或 test（未设置/空值/非法/production 拒绝，exit 2）；
 *   - MYSQL_HOST 必须为本机（127.0.0.1 / localhost / ::1）；
 *   - 库名白名单 ^[A-Za-z0-9_-]{1,64}$；*-test 或 lingcraft-oa-v<N>-t<NN> 需显式 --allow-isolated-test-db；
 *   - --apply 必须 --confirm-database 与目标库名完全一致；必须提供 --db-file；
 *   - --uploads-file 与 --uploads-dir 必须成对出现；uploads 目录必须为安全绝对路径。
 */

const LOG = '[db:sync:import]';

/** 与 clean-dev-legacy-runner.ts 保持一致 */
const DATABASE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ISOLATED_TEST_DB_PATTERN = /-test$/i;
const TICKET_TEST_DB_PATTERN = /^lingcraft-oa-v\d+-t\d+$/i;

const EXCLUDED_TABLE_SET: ReadonlySet<string> = new Set(SYNC_EXCLUDED_TABLES.map((name) => name.toLowerCase()));

type Row = Record<string, unknown>;

interface CliArgs {
  apply: boolean;
  allowIsolatedTestDb: boolean;
  database?: string;
  confirmDatabase?: string;
  dbFile?: string;
  uploadsFile?: string;
  uploadsDir?: string;
  backupDir?: string;
}

interface DropPlan {
  dropTables: string[];
  dropViews: string[];
  preserveTables: string[];
  skipped: string[];
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = { apply: false, allowIsolatedTestDb: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      i += 1;
      return value;
    };
    switch (token) {
      case '--apply':
        result.apply = true;
        break;
      case '--allow-isolated-test-db':
        result.allowIsolatedTestDb = true;
        break;
      case '--database':
        result.database = next();
        break;
      case '--confirm-database':
        result.confirmDatabase = next();
        break;
      case '--db-file':
        result.dbFile = next();
        break;
      case '--uploads-file':
        result.uploadsFile = next();
        break;
      case '--uploads-dir':
        result.uploadsDir = next();
        break;
      case '--backup-dir':
        result.backupDir = next();
        break;
      default:
        throw new Error(`未知参数：${token}`);
    }
  }
  return result;
}

function quoteIdentifier(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``;
}

function isExcludedTable(name: string): boolean {
  return EXCLUDED_TABLE_SET.has(name.toLowerCase());
}

/** 屏蔽任意已知密钥片段（密码只进子进程 MYSQL_PWD，错误输出也统一脱敏） */
function redactSecrets(text: string, secret: string): string {
  let out = String(text ?? '');
  if (secret.length >= 3) out = out.split(secret).join('***');
  return out;
}

function connectionOptions(config: MysqlConnectionConfig) {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    charset: 'utf8mb4_unicode_ci' as const,
    allowPublicKeyRetrieval: true,
    multipleStatements: false,
  };
}

/** uploads 目录安全校验：绝对路径（POSIX / Windows 盘符）、禁止 ..、禁止根目录/盘符根 */
function assertSafeUploadsDir(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (/[\0\r\n]/.test(value)) throw new Error('uploads 目标目录不合法');
  if (normalized.split('/').includes('..')) throw new Error('uploads 目标目录不得包含 ..');
  const posixAbs = /^\/[A-Za-z0-9._/-]+$/.test(normalized);
  const winAbs = /^[A-Za-z]:\/[A-Za-z0-9._/-]+$/.test(normalized);
  if (!posixAbs && !winAbs) throw new Error('uploads 目标目录必须为绝对路径');
  const trimmed = normalized.replace(/\/+$/, '');
  if (trimmed === '' || /^[A-Za-z]:$/.test(trimmed)) throw new Error('uploads 目标目录不得为根目录');
  return value;
}

/** 目标上传目录若已存在必须是真实目录（非符号链接/文件），校验阶段不做任何删除 */
function assertUploadsDirState(dir: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`uploads 目标路径不是目录：${dir}`);
  }
}

/** Windows GNU tar 的 -C/归档参数不识别反斜杠路径，统一转换为正斜杠（配合 --force-local 处理盘符冒号） */
function toTarPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

/** 列出并校验 tar.gz 条目路径：禁止绝对路径、盘符路径与 .. 穿越；返回文件类条目数 */
function listSafeTarEntries(tarFile: string): string[] {
  const res = spawnSync('tar', ['--force-local', '-tzf', toTarPath(tarFile)], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) throw new Error(`uploads 归档读取失败：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`uploads 归档无法列出条目（exit=${res.status}）：${String(res.stderr || '').slice(-500)}`);
  }
  const entries = String(res.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, '/');
    if (
      normalized.startsWith('/') ||
      /^[A-Za-z]:/.test(normalized) ||
      normalized.split('/').includes('..')
    ) {
      throw new Error(`uploads 归档包含不安全路径：${entry}`);
    }
  }
  return entries.filter((entry) => entry !== '.' && entry !== './' && !entry.endsWith('/'));
}

/** 先清空目标目录全部条目，再解包（整体替换，不留孤儿文件/目录） */
function replaceUploads(uploadsFile: string, uploadsDir: string, timeoutMs = 10 * 60_000): void {
  fs.mkdirSync(uploadsDir, { recursive: true });
  for (const entry of fs.readdirSync(uploadsDir)) {
    fs.rmSync(path.join(uploadsDir, entry), { recursive: true, force: true });
  }
  const res = spawnSync('tar', ['--force-local', '-xzf', toTarPath(uploadsFile), '-C', toTarPath(uploadsDir)], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (res.error) throw new Error(`uploads 解包失败：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`uploads 解包失败（exit=${res.status}）：${String(res.stderr || '').slice(-500)}`);
  }
}

async function readDatabasePlan(config: MysqlConnectionConfig): Promise<DropPlan> {
  const connection = await mysql.createConnection(connectionOptions(config));
  try {
    const [rows] = await connection.query(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME`,
      [config.database],
    );
    const plan: DropPlan = { dropTables: [], dropViews: [], preserveTables: [], skipped: [] };
    for (const row of rows as Row[]) {
      const name = String(row.name);
      const type = String(row.type);
      if (isExcludedTable(name)) {
        plan.skipped.push(name);
        plan.preserveTables.push(name);
        continue;
      }
      if (type === 'VIEW') plan.dropViews.push(name);
      else plan.dropTables.push(name);
    }
    return plan;
  } finally {
    await connection.end();
  }
}

async function countTableRows(config: MysqlConnectionConfig, tables: string[]): Promise<Record<string, number>> {
  const connection = await mysql.createConnection(connectionOptions(config));
  try {
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const [rows] = await connection.query(`SELECT COUNT(*) AS n FROM ${quoteIdentifier(table)}`);
      counts[table] = Number((rows as Row[])[0]?.n ?? 0);
    }
    return counts;
  } finally {
    await connection.end();
  }
}

/** DROP 原库全部非排除视图/表（排除三表不进入清单，双重防御） */
async function dropDatabaseObjects(config: MysqlConnectionConfig, plan: DropPlan): Promise<void> {
  const connection = await mysql.createConnection(connectionOptions(config));
  try {
    await connection.query('SET FOREIGN_KEY_CHECKS=0');
    try {
      for (const view of plan.dropViews) {
        if (isExcludedTable(view)) continue;
        await connection.query(`DROP VIEW IF EXISTS ${quoteIdentifier(view)}`);
      }
      for (const table of plan.dropTables) {
        if (isExcludedTable(table)) continue;
        await connection.query(`DROP TABLE IF EXISTS ${quoteIdentifier(table)}`);
      }
    } finally {
      await connection.query('SET FOREIGN_KEY_CHECKS=1').catch(() => undefined);
    }
  } finally {
    await connection.end();
  }
}

/** 流式 gunzip → mysql CLI 导入（参数数组，密码仅通过子进程 MYSQL_PWD 传递） */
function importDump(config: MysqlConnectionConfig, dbFile: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const args = [
      `--host=${config.host}`,
      `--port=${config.port}`,
      `--user=${config.user}`,
      '--protocol=TCP',
      '--default-character-set=utf8mb4',
      config.database,
    ];
    const child = spawn('mysql', args, {
      env: { ...process.env, MYSQL_PWD: config.password },
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });
    const source = fs.createReadStream(dbFile);
    const gunzip = zlib.createGunzip();
    let stderr = '';
    let settled = false;
    let exitCode: number | null = null;
    let gunzipEnded = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      source.destroy();
      gunzip.destroy();
      child.stdin.destroy();
      child.kill('SIGKILL');
      reject(new Error(redactSecrets(error.message, config.password)));
    };
    const maybeDone = () => {
      if (settled) return;
      if (exitCode === null || !gunzipEnded) return;
      settled = true;
      if (exitCode !== 0) {
        reject(
          new Error(
            redactSecrets(
              `mysql 导入失败（exit=${exitCode}）：${stderr.trim().slice(-1000) || '无错误输出'}`,
              config.password,
            ),
          ),
        );
        return;
      }
      resolve();
    };

    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr = `${stderr}${String(chunk)}`.slice(-8000);
    });
    child.stdin.on('error', () => {
      // 子进程提前退出时由 close 事件统一报错（忽略 EPIPE 噪声）
    });
    child.on('error', (error) => fail(new Error(`mysql 启动失败：${error.message}`)));
    child.on('close', (code) => {
      exitCode = code ?? -1;
      maybeDone();
    });
    source.on('error', (error) => fail(new Error(`读取 dump 文件失败：${error.message}`)));
    gunzip.on('error', (error) => fail(new Error(`gzip 解压失败：${error.message}`)));
    gunzip.on('end', () => {
      gunzipEnded = true;
      maybeDone();
    });
    source.pipe(gunzip).pipe(child.stdin);
  });
}

function printPlanSummary(database: string, runtimeEnv: string, plan: DropPlan): void {
  const lines = [
    `${LOG} 模式：仅计划（未传 --apply，不改库/不改文件）；目标库：${database}；运行角色：${runtimeEnv}`,
    `${LOG} 待 DROP：表 ${plan.dropTables.length} 张、视图 ${plan.dropViews.length} 个；保留（排除 DROP）：${plan.preserveTables.join(', ') || '（无）'}`,
  ];
  process.stderr.write(`${lines.join('\n')}\n`);
}

async function main(): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}\n`);
    return 2;
  }

  // fail-closed：必须显式声明 LC_RUNTIME_ENV=development|test；未设置/空值不回退 development
  const rawRuntimeEnv = process.env.LC_RUNTIME_ENV;
  if (rawRuntimeEnv === undefined || rawRuntimeEnv.trim() === '') {
    process.stderr.write(
      `${LOG} 拒绝执行：未显式设置 LC_RUNTIME_ENV=development|test（fail-closed：未设置或空值不回退 development）。\n`,
    );
    return 2;
  }
  let runtimeEnv: string;
  try {
    runtimeEnv = parseRuntimeEnv(rawRuntimeEnv);
  } catch (error) {
    process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}\n`);
    return 2;
  }
  if (runtimeEnv !== 'development' && runtimeEnv !== 'test') {
    process.stderr.write(
      `${LOG} 拒绝执行：LC_RUNTIME_ENV="${runtimeEnv}"，本脚本仅允许 development 或 test 运行环境角色。\n`,
    );
    return 2;
  }

  const host = process.env.MYSQL_HOST || '127.0.0.1';
  const isLocalHost = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!isLocalHost) {
    process.stderr.write(`${LOG} 拒绝执行：MYSQL_HOST="${host}" 非本机；覆盖导入仅允许本机数据库。\n`);
    return 2;
  }

  const database = args.database || process.env.MYSQL_DATABASE || 'LingCraft-OA';
  if (!DATABASE_NAME_PATTERN.test(database)) {
    process.stderr.write(`${LOG} 拒绝执行：非法的数据库名「${database}」。\n`);
    return 2;
  }
  const isIsolatedTestDb = ISOLATED_TEST_DB_PATTERN.test(database) || TICKET_TEST_DB_PATTERN.test(database);
  if (isIsolatedTestDb && !args.allowIsolatedTestDb) {
    process.stderr.write(
      `${LOG} 拒绝执行：目标库「${database}」匹配测试/隔离库名（*-test 或 lingcraft-oa-v<N>-t<NN>）；` +
        '如确为隔离验证，请显式传 --allow-isolated-test-db。\n',
    );
    return 2;
  }

  if (args.apply) {
    if (args.confirmDatabase !== database) {
      process.stderr.write(
        `${LOG} 拒绝执行：--apply 必须显式指定 --confirm-database 且与目标数据库「${database}」完全一致` +
          `（当前 --confirm-database="${args.confirmDatabase ?? ''}"）。\n`,
      );
      return 2;
    }
    if (!args.dbFile) {
      process.stderr.write(`${LOG} 拒绝执行：--apply 必须提供 --db-file <db.sql.gz>。\n`);
      return 2;
    }
    if (Boolean(args.uploadsFile) !== Boolean(args.uploadsDir)) {
      process.stderr.write(`${LOG} 拒绝执行：--uploads-file 与 --uploads-dir 必须同时提供。\n`);
      return 2;
    }
    if (args.uploadsDir) {
      try {
        assertSafeUploadsDir(args.uploadsDir);
      } catch (error) {
        process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}\n`);
        return 2;
      }
    }
  }

  const config: MysqlConnectionConfig = {
    host,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '123456',
    database,
  };

  const plan = await readDatabasePlan(config);
  printPlanSummary(config.database, runtimeEnv, plan);
  if (!args.apply) {
    process.stdout.write(
      `${JSON.stringify({ mode: 'plan', database: config.database, runtimeEnv, plan }, null, 2)}\n`,
    );
    return 0;
  }

  // 变更前先完成全部产物校验（gzip 完整性 + tar 条目路径安全 + 目标目录状态），任一失败零改动
  const dbFile = path.resolve(args.dbFile!);
  let dbInfo: Awaited<ReturnType<typeof verifyStagedGzipArtifact>>;
  let uploadsEntryCount = 0;
  let uploadsDirResolved: string | null = null;
  try {
    dbInfo = await verifyStagedGzipArtifact(dbFile);
    if (args.uploadsFile) {
      const uploadsFile = path.resolve(args.uploadsFile);
      await verifyStagedGzipArtifact(uploadsFile);
      uploadsEntryCount = listSafeTarEntries(uploadsFile).length;
      uploadsDirResolved = path.resolve(args.uploadsDir!);
      assertUploadsDirState(uploadsDirResolved);
    }
  } catch (error) {
    process.stderr.write(
      `${LOG} 产物校验失败，已中止（零改动）：${redactSecrets((error as Error).message, config.password)}\n`,
    );
    return 1;
  }

  // 安全快照必须先于任何文件/数据库改动；失败即中止（零改动）
  const backupDir =
    args.backupDir || process.env.SYNC_IMPORT_BACKUP_DIR || path.join(os.tmpdir(), 'lingcraft-sync-import-backups');
  let backup: { filePath: string; sizeBytes: number };
  try {
    backup = await backupDatabaseWithMysqldump(config, backupDir);
  } catch (error) {
    process.stderr.write(
      `${LOG} 安全快照失败，已中止（零改动）：${redactSecrets((error as Error).message, config.password)}\n`,
    );
    return 1;
  }
  process.stderr.write(`${LOG} mysqldump 安全快照完成：${backup.filePath}（${backup.sizeBytes} bytes）\n`);

  try {
    // ① 先文件：uploads 目标目录整体清空后解包（不留孤儿）
    if (args.uploadsFile && uploadsDirResolved) {
      replaceUploads(path.resolve(args.uploadsFile), uploadsDirResolved);
      process.stderr.write(
        `${LOG} uploads 已整体替换：${uploadsDirResolved}（解包条目 ${uploadsEntryCount} 个）\n`,
      );
    }

    // ② 再库：记录排除三表行数 → DROP 全部非排除视图/表 → 流式导入 dump → 复核排除三表行数不变
    const preservedBefore = await countTableRows(config, plan.preserveTables);
    await dropDatabaseObjects(config, plan);
    process.stderr.write(
      `${LOG} 已 DROP 非排除表 ${plan.dropTables.length} 张 / 视图 ${plan.dropViews.length} 个；` +
        `保留排除三表：${plan.preserveTables.join(', ') || '（无）'}\n`,
    );

    await importDump(config, dbFile);
    process.stderr.write(`${LOG} 数据库导入完成：${path.basename(dbFile)}（解压 ${dbInfo.uncompressedBytes} bytes）\n`);

    const preservedAfter = await countTableRows(config, plan.preserveTables);
    for (const table of plan.preserveTables) {
      if (preservedAfter[table] !== preservedBefore[table]) {
        throw new Error(
          `排除表 ${table} 行数发生变化（导入前 ${preservedBefore[table]}，导入后 ${preservedAfter[table]}）`,
        );
      }
    }

    process.stderr.write(
      `${LOG} 覆盖导入完成：库 ${config.database}；排除三表保留行数 ${JSON.stringify(preservedAfter)}；` +
        '请按运行环境要求完成服务重启/重新登录\n',
    );
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'apply',
          ok: true,
          database: config.database,
          runtimeEnv,
          backup,
          uploads: args.uploadsFile
            ? {
                dir: uploadsDirResolved,
                file: path.basename(path.resolve(args.uploadsFile)),
                replaced: true,
                entries: uploadsEntryCount,
              }
            : { replaced: false },
          dropped: { tables: plan.dropTables, views: plan.dropViews },
          preserved: preservedAfter,
          imported: {
            file: path.basename(dbFile),
            sizeBytes: dbInfo.sizeBytes,
            sha256: dbInfo.sha256,
            uncompressedBytes: dbInfo.uncompressedBytes,
          },
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      `${LOG} 覆盖导入失败（安全快照保留在 ${backup.filePath}）：${redactSecrets((error as Error).message, config.password)}\n`,
    );
    return 1;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${LOG} 执行失败：${(error as Error).message}\n`);
    process.exitCode = 1;
  });
