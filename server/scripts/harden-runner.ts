import mysql from 'mysql2/promise';
import {
  applyCoreSchemaHardening,
  backupDatabaseWithMysqldump,
  inspectCoreSchema,
  type MysqlConnectionConfig,
} from '../app/lib/schema_hardening.ts';

interface CliArgs {
  check: boolean;
  apply: boolean;
  confirmDatabase?: string;
  backupDir?: string;
  database?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = { check: false, apply: false };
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
      case '--check':
        result.check = true;
        break;
      case '--apply':
        result.apply = true;
        break;
      case '--confirm-database':
        result.confirmDatabase = next();
        break;
      case '--backup-dir':
        result.backupDir = next();
        break;
      case '--database':
        result.database = next();
        break;
      default:
        throw new Error(`未知参数：${token}`);
    }
  }
  return result;
}

function printCheckSummary(database: string | null, report: Awaited<ReturnType<typeof inspectCoreSchema>>): void {
  const lines = [
    `[db:harden] 数据库：${database ?? '(unknown)'}；模式：${report.missingTables.length > 0 ? '部分表不存在（全新/部分建库）' : '全表存在'}`,
    `[db:harden] missingTables=${report.missingTables.length > 0 ? report.missingTables.join(',') : '(none)'}；hasHardErrors=${report.hasHardErrors}；needsHardening=${report.needsHardening}`,
  ];
  for (const table of ['sys_user', 'sys_dept', 'sys_user_dept']) {
    const info = report.tables[table];
    if (!info?.exists) continue;
    lines.push(
      `[db:harden] ${table}: PK=${info.hasPrimaryKey} autoInc=${info.idAutoIncrement} idType=${info.idColumnType} ` +
        `collation=${info.tableCollation} issues=[${info.issues.join(',')}] missingIndexes=${info.missingIndexes.length} ` +
        `dupRelExtra=${info.duplicateRelationExtraRows} multiPrimaryUsers=${info.multiPrimaryUserCount} ` +
        `dupUsernames=${info.duplicateUsernameGroupCount}`,
    );
  }
  if (report.hardErrors.length > 0) {
    lines.push(`[db:harden] 硬错误明细：\n  - ${report.hardErrors.join('\n  - ')}`);
  }
  process.stderr.write(`${lines.join('\n')}\n`);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const config: MysqlConnectionConfig = {
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '123456',
    database: args.database || process.env.MYSQL_DATABASE || 'LingCraft-OA',
  };

  if (args.apply && args.confirmDatabase !== config.database) {
    process.stderr.write(
      `[db:harden] 拒绝执行：--apply 必须显式携带与目标库完全一致的 --confirm-database（目标库 "${config.database}"，传入 "${args.confirmDatabase ?? ''}"）。\n`,
    );
    return 2;
  }

  const connection = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    charset: 'utf8mb4_unicode_ci',
    allowPublicKeyRetrieval: true,
    multipleStatements: false,
  });

  try {
    if (!args.apply) {
      const report = await inspectCoreSchema(connection as unknown as Parameters<typeof inspectCoreSchema>[0]);
      // Windows MySQL lower_case_table_names 下 SELECT DATABASE() 返回小写库名，这里统一回显连接目标库名
      report.database = config.database;
      printCheckSummary(config.database, report);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return 0;
    }

    const backupDir = args.backupDir || process.env.SCHEMA_BACKUP_DIR;
    if (!backupDir) {
      process.stderr.write('[db:harden] 缺少备份目录（--backup-dir 或 SCHEMA_BACKUP_DIR）。\n');
      return 2;
    }

    // 备份移到 applyCoreSchemaHardening 内层：只读预检硬错误通过后才 mysqldump，硬错误时零备份文件、零 DDL/DML
    let backup: { filePath: string; sizeBytes: number } | null = null;
    try {
      const result = await applyCoreSchemaHardening(
        connection as unknown as Parameters<typeof applyCoreSchemaHardening>[0],
        {
          logger: (message) => process.stderr.write(`[db:harden] ${message}\n`),
          beforeApply: async () => {
            backup = await backupDatabaseWithMysqldump(config, backupDir as string);
            process.stderr.write(`[db:harden] mysqldump 备份完成：${backup.filePath}（${backup.sizeBytes} bytes）\n`);
          },
        },
      );
      printCheckSummary(config.database, result.after);
      process.stdout.write(
        `${JSON.stringify(
          {
            mode: 'apply',
            database: config.database,
            backup,
            appliedActionCount: result.actions.length,
            actions: result.actions,
            beforeSummary: {
              hasHardErrors: result.before.hasHardErrors,
              hardErrors: result.before.hardErrors,
              missingTables: result.before.missingTables,
              tables: Object.fromEntries(
                Object.entries(result.before.tables).map(([name, info]) => [
                  name,
                  {
                    exists: info.exists,
                    hasPrimaryKey: info.hasPrimaryKey,
                    idAutoIncrement: info.idAutoIncrement,
                    idColumnType: info.idColumnType,
                    duplicateRelationExtraRows: info.duplicateRelationExtraRows,
                    multiPrimaryUserCount: info.multiPrimaryUserCount,
                    issues: info.issues,
                    missingIndexes: info.missingIndexes,
                  },
                ]),
              ),
              invalidTimestamps: result.before.invalidTimestamps,
            },
            afterSummary: {
              hasHardErrors: result.after.hasHardErrors,
              needsHardening: result.after.needsHardening,
              invalidTimestamps: result.after.invalidTimestamps,
            },
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    } catch (error) {
      const backupHint = backup
        ? `（已生成的备份仍保留在：${(backup as { filePath: string }).filePath}）`
        : '（未生成备份或备份未完成）';
      process.stderr.write(`[db:harden] 治理失败已中止${backupHint}：\n${(error as Error).message}\n`);
      return 1;
    }
  } finally {
    await connection.end();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`[db:harden] 执行失败：${(error as Error).message}\n`);
    process.exitCode = 1;
  });
