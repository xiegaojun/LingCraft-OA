import path from 'node:path';
import type { MysqlConnectionConfig } from '../app/lib/schema_hardening.ts';
import {
  SyncImportPhaseError,
  assertSafeSyncUploadsDir,
  readSyncDropPlan,
  resolveSyncImportBackupDir,
  runSyncImportApply,
} from '../app/module/release/lib/sync_import.ts';
import {
  assertExplicitSyncRuntimeEnv,
  assertLocalMysqlHost,
  assertSafeSyncDatabaseName,
} from '../app/module/release/lib/sync_guard.ts';

/**
 * 票 #101：本机覆盖导入 CLI 执行器（Node 直驱，不依赖 sudo/wrapper；Windows 开发机与 Linux 测试机同一实现）。
 *
 * 计划（缺省，只读）：
 *   枚举本机库全部视图与基表，排除 sys_deploy_server / sys_deploy_env / sys_deploy_job 得到待 DROP 清单。
 *
 * 执行（--apply）：核心逻辑位于 app/module/release/lib/sync_import.ts（发布包内后端共用）：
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

function printPlanSummary(
  database: string,
  runtimeEnv: string,
  plan: Awaited<ReturnType<typeof readSyncDropPlan>>,
): void {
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

  const database = args.database || process.env.MYSQL_DATABASE || 'LingCraft-OA';
  let runtimeEnv: 'development' | 'test';
  let host: string;
  try {
    // fail-closed：必须显式声明 LC_RUNTIME_ENV=development|test；未设置/空值不回退 development
    runtimeEnv = assertExplicitSyncRuntimeEnv(process.env.LC_RUNTIME_ENV);
    host = assertLocalMysqlHost(process.env.MYSQL_HOST);
    assertSafeSyncDatabaseName(database, args.allowIsolatedTestDb);
  } catch (error) {
    process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}。\n`);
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
        assertSafeSyncUploadsDir(args.uploadsDir);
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

  if (!args.apply) {
    const plan = await readSyncDropPlan(config);
    printPlanSummary(config.database, runtimeEnv, plan);
    process.stdout.write(`${JSON.stringify({ mode: 'plan', database: config.database, runtimeEnv, plan }, null, 2)}\n`);
    return 0;
  }

  const backupDir = resolveSyncImportBackupDir(args.backupDir);
  try {
    const result = await runSyncImportApply({
      config,
      dbFile: args.dbFile!,
      uploadsFile: args.uploadsFile ? path.resolve(args.uploadsFile) : undefined,
      uploadsDir: args.uploadsDir ? path.resolve(args.uploadsDir) : undefined,
      backupDir,
      onProgress: (line) => process.stderr.write(`${LOG} ${line}\n`),
    });
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'apply',
          ok: true,
          database: config.database,
          runtimeEnv,
          backup: result.backup,
          uploads: result.uploads,
          dropped: result.dropped,
          preserved: result.preserved,
          imported: result.imported,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof SyncImportPhaseError) {
      if (error.phase === 'validation') {
        process.stderr.write(`${LOG} 产物校验失败，已中止（零改动）：${error.message}\n`);
      } else if (error.phase === 'snapshot') {
        process.stderr.write(`${LOG} 安全快照失败，已中止（零改动）：${error.message}\n`);
      } else if (error.phase === 'apply' && error.backup) {
        process.stderr.write(`${LOG} 覆盖导入失败（安全快照保留在 ${error.backup.filePath}）：${error.message}\n`);
      } else {
        process.stderr.write(`${LOG} 执行失败：${error.message}\n`);
      }
      return 1;
    }
    throw error;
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
