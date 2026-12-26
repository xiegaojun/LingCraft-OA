#!/usr/bin/env node
/**
 * 票 #101：独立 schema 对齐 CLI 包装器（Windows 开发机无法自重启时手动/完成提示使用）。
 *
 * 用法：
 *   pnpm --filter @lingcraft/server run db:align -- --database <db> --confirm-database <db> [--allow-isolated-test-db]
 *
 * 守卫（在 align-schema-runner.ts 内 fail-closed 校验，exit 2）：
 *   - LC_RUNTIME_ENV 必须显式设置为 development 或 test；
 *   - MYSQL_HOST 必须为本机；库名需符合白名单，隔离测试库需显式 --allow-isolated-test-db；
 *   - --confirm-database 必须与目标数据库名完全一致。
 * 行为：对目标库执行一次完整 Egg boot（schema 治理、legacy 补齐、realm.sync 建表、幂等种子迁移），
 * 不监听端口；成功后输出 JSON 报告。开发机请随后手动重启开发服务。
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
      '  pnpm --filter @lingcraft/server run db:align -- --database <db> --confirm-database <db> [--allow-isolated-test-db]',
      '',
      'Options:',
      '  --database <db>            目标数据库名（默认读取 MYSQL_DATABASE，未设置时 LingCraft-OA）',
      '  --confirm-database <db>    必填，必须与目标数据库名完全一致（防误执行）',
      '  --allow-isolated-test-db   仅隔离验证用：允许目标库名为 *-test / lingcraft-oa-v<N>-t<NN>',
      '  --help, -h                 显示本帮助',
      '',
      '环境：必须显式设置 LC_RUNTIME_ENV=development|test（未设置/空值/production 即拒绝）；',
      '      MYSQL_HOST 必须为本机；连接参数取 MYSQL_HOST/MYSQL_PORT/MYSQL_USER/MYSQL_PASSWORD。',
      '行为：执行一次完整 Egg boot 的 schema 治理/建表/幂等种子迁移（不监听端口）；开发机完成后需手动重启开发服务。',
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
  const runnerPath = path.join(SERVER_DIR, 'scripts', 'align-schema-runner.ts');

  const child = spawn(process.execPath, ['--import', registerUrl, runnerPath, ...argv], {
    cwd: SERVER_DIR,
    env: { ...process.env },
    stdio: 'inherit',
  });
  child.on('error', (error) => {
    process.stderr.write(`[db:align] 启动 schema 对齐 runner 失败：${error.message}\n`);
    process.exitCode = 1;
  });
  child.on('close', (code) => {
    process.exitCode = code ?? 1;
  });
}

main();
