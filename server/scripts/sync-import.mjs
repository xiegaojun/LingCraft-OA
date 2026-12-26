#!/usr/bin/env node
/**
 * 票 #101：本机覆盖导入 CLI 包装器（Node 直驱，不依赖 sudo/wrapper）。
 *
 * 用法：
 *   pnpm --filter @lingcraft/server run db:sync:import -- [--database <db>] [--allow-isolated-test-db]   # 只读计划
 *   pnpm --filter @lingcraft/server run db:sync:import -- --apply --confirm-database <db> --db-file <db.sql.gz> \
 *     [--uploads-file <uploads.tar.gz> --uploads-dir <dir>] [--backup-dir <dir>] [--allow-isolated-test-db]
 *
 * 守卫与执行逻辑全部在 sync-import-runner.ts（经 @oxc-node/core 运行）：
 *   - LC_RUNTIME_ENV 必须显式设置为 development 或 test（fail-closed，未设置/空值即拒绝，production 拒绝）；
 *   - MYSQL_HOST 必须为本机；库名需符合白名单，隔离测试库需显式 --allow-isolated-test-db；
 *   - --apply 必须 --confirm-database 与目标库完全一致，且先校验产物、再 mysqldump 快照成功才改动；
 *   - uploads 先整体清空目标目录再解包（裸 UUID 单根目录），随后 DROP 全部非排除表并导入 dump。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function printUsage() {
  process.stdout.write(
    [
      'Usage:',
      '  pnpm --filter @lingcraft/server run db:sync:import -- [--database <db>] [--allow-isolated-test-db]',
      '  pnpm --filter @lingcraft/server run db:sync:import -- --apply --confirm-database <db> --db-file <db.sql.gz>',
      '    [--uploads-file <uploads.tar.gz> --uploads-dir <dir>] [--backup-dir <dir>] [--allow-isolated-test-db]',
      '',
      'Options:',
      '  --apply                    执行覆盖导入（缺省只读计划：只枚举待 DROP 的表/视图，不改库/不改文件）',
      '  --confirm-database <db>    --apply 必填，必须与目标数据库名完全一致（防误执行）',
      '  --database <db>            覆盖目标数据库名（默认读取 MYSQL_DATABASE，未设置时 LingCraft-OA）',
      '  --db-file <path>           --apply 必填：gzip 压缩的 SQL dump（#100 拉取产物 db.sql.gz）',
      '  --uploads-file <path>      可选：uploads tar.gz 归档（需同时提供 --uploads-dir）',
      '  --uploads-dir <dir>        可选：目标上传目录（必须是绝对路径；先清空再解包，整体替换）',
      '  --backup-dir <dir>         快照输出目录（默认 SYNC_IMPORT_BACKUP_DIR 或 os.tmpdir()/lingcraft-sync-import-backups）',
      '  --allow-isolated-test-db   仅隔离验证用：允许目标库名为 *-test / lingcraft-oa-v<N>-t<NN>',
      '  --help, -h                 显示本帮助',
      '',
      '环境：必须显式设置 LC_RUNTIME_ENV=development|test（未设置/空值/production 即拒绝）；',
      '      连接参数取 MYSQL_HOST（仅本机）/MYSQL_PORT/MYSQL_USER/MYSQL_PASSWORD。',
      '',
    ].join('\n'),
  );
}

function main() {
  const argv = process.argv.slice(2).filter((arg) => arg !== '--');
  if (argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    return;
  }

  const require = createRequire(path.join(SERVER_DIR, 'package.json'));
  const registerUrl = pathToFileURL(require.resolve('@oxc-node/core/register')).href;
  const runnerPath = path.join(SERVER_DIR, 'scripts', 'sync-import-runner.ts');

  const child = spawn(process.execPath, ['--import', registerUrl, runnerPath, ...argv], {
    cwd: SERVER_DIR,
    env: { ...process.env },
    stdio: 'inherit',
  });
  child.on('error', (error) => {
    process.stderr.write(`[db:sync:import] 启动导入 runner 失败：${error.message}\n`);
    process.exitCode = 1;
  });
  child.on('close', (code) => {
    process.exitCode = code ?? 1;
  });
}

main();
