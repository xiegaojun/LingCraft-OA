import mysql from 'mysql2/promise';
import { parseRuntimeEnv } from '../app/lib/runtime_env.ts';
import type { MysqlConnectionConfig } from '../app/lib/schema_hardening.ts';
import { SYNC_EXCLUDED_TABLES } from '../app/module/release/lib/sync_pull.ts';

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

function isExcludedTable(name: string): boolean {
  return EXCLUDED_TABLE_SET.has(name.toLowerCase());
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

async function readDatabasePlan(database: string): Promise<DropPlan> {
  const connection = await mysql.createConnection({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '123456',
    database,
    charset: 'utf8mb4_unicode_ci',
    allowPublicKeyRetrieval: true,
    multipleStatements: false,
  });
  try {
    const [rows] = await connection.query(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME`,
      [database],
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

  const plan = await readDatabasePlan(config.database);
  printPlanSummary(config.database, runtimeEnv, plan);
  if (!args.apply) {
    process.stdout.write(
      `${JSON.stringify({ mode: 'plan', database: config.database, runtimeEnv, plan }, null, 2)}\n`,
    );
    return 0;
  }

  // 执行阶段由后续切片补齐
  process.stderr.write(`${LOG} --apply 尚不可用\n`);
  return 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${LOG} 执行失败：${(error as Error).message}\n`);
    process.exitCode = 1;
  });
