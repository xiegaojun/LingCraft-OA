import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, type SingleModeApplication } from 'egg';
import {
  assertExplicitSyncRuntimeEnv,
  assertLocalMysqlHost,
  assertSafeSyncDatabaseName,
} from '../app/module/release/lib/sync_guard.ts';

/**
 * 票 #101：独立 schema 对齐 CLI 执行器（Windows 开发机无法自重启时的独立对齐入口）。
 *
 * 行为：针对指定本机数据库启动一次完整 Egg boot（willReady 中的 schema 治理、legacy 列补齐、
 * realm.sync 建表、内置种子/迁移与 deploy env 种子），不监听端口，完成后关闭进程。
 * 守卫与 sync-import 一致（fail-closed）：LC_RUNTIME_ENV 显式 development|test、本机库、
 * 库名白名单、隔离库需 --allow-isolated-test-db、--confirm-database 必须与目标库完全一致。
 */

const LOG = '[db:align]';
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface CliArgs {
  database?: string;
  confirmDatabase?: string;
  allowIsolatedTestDb: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = { allowIsolatedTestDb: false };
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
      case '--database':
        result.database = next();
        break;
      case '--confirm-database':
        result.confirmDatabase = next();
        break;
      case '--allow-isolated-test-db':
        result.allowIsolatedTestDb = true;
        break;
      default:
        throw new Error(`未知参数：${token}`);
    }
  }
  return result;
}

async function main(): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}\n`);
    return 2;
  }

  let runtimeEnv: 'development' | 'test';
  let host: string;
  const database = args.database || process.env.MYSQL_DATABASE || 'LingCraft-OA';
  try {
    runtimeEnv = assertExplicitSyncRuntimeEnv(process.env.LC_RUNTIME_ENV);
    host = assertLocalMysqlHost(process.env.MYSQL_HOST);
    assertSafeSyncDatabaseName(database, args.allowIsolatedTestDb);
  } catch (error) {
    process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}。\n`);
    return 2;
  }
  if (args.confirmDatabase !== database) {
    process.stderr.write(
      `${LOG} 拒绝执行：必须显式指定 --confirm-database 且与目标数据库「${database}」完全一致` +
        `（当前 --confirm-database="${args.confirmDatabase ?? ''}"）。\n`,
    );
    return 2;
  }

  // 强制子进程 boot 目标库：同时覆盖 config.default（MYSQL_DATABASE）与 config.unittest（MYSQL_DATABASE_TEST）
  process.env.MYSQL_DATABASE = database;
  process.env.MYSQL_DATABASE_TEST = database;
  process.env.LC_RUNTIME_ENV = runtimeEnv;
  process.env.MYSQL_HOST = host;
  process.env.PORT = '0';

  process.stderr.write(
    `${LOG} 开始 schema 对齐：库 ${database}，运行角色 ${runtimeEnv}（执行启动期 schema 治理/建表/幂等迁移与种子，不监听 HTTP 端口）\n`,
  );
  let app: SingleModeApplication | undefined;
  try {
    app = await start({
      baseDir: SERVER_DIR,
      framework: 'egg',
      env: process.env.EGG_SERVER_ENV || 'local',
      mode: 'single',
    });
  } catch (error) {
    process.stderr.write(`${LOG} schema 对齐失败：${(error as Error).message}\n`);
    return 1;
  } finally {
    if (app) {
      // single 模式下 agent 与 application 分离，须一并关闭；Leoric 连接池不会随 close 关闭，由下方刷盘后显式退出兜底
      await app.close().catch(() => undefined);
      await app.agent.close().catch(() => undefined);
    }
  }

  process.stderr.write(
    `${LOG} schema 对齐完成：库 ${database}。开发机请手动重启开发服务，完成后使用源环境账号重新登录。\n`,
  );
  process.stdout.write(`${JSON.stringify({ mode: 'align', ok: true, database, runtimeEnv })}\n`);
  return 0;
}

function exitAfterFlush(code: number): void {
  let remaining = 2;
  const finish = () => {
    remaining -= 1;
    if (remaining === 0) process.exit(code);
  };
  process.stdout.write('', finish);
  process.stderr.write('', finish);
  // 兜底：输出回调异常时不至于被未关闭的连接池句柄挂起
  setTimeout(() => process.exit(code), 1000).unref();
}

main()
  .then((code) => {
    exitAfterFlush(code);
  })
  .catch((error: unknown) => {
    process.stderr.write(`[db:align] 执行失败：${(error as Error).message}\n`);
    exitAfterFlush(1);
  });
