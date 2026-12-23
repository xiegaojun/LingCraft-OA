#!/usr/bin/env node
/**
 * 核心表结构治理 CLI（票 #69 切片 A）：
 * - 默认 / --check：只读预检报告（摘要输出到 stderr，JSON 输出到 stdout），不改库。
 * - --apply --confirm-database <库名> [--database <库名>] [--backup-dir <目录>]：
 *   必须 --confirm-database 与目标库名完全一致，否则拒绝执行；
 *   先 mysqldump 全量备份（MYSQL_PWD 传密码）成功非空后，再经 @oxc-node/core 运行 TS 治理 runner。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readOptionValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  return argv[index + 1];
}

function main() {
  const argv = process.argv.slice(2).filter((arg) => arg !== '--');
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(
      [
        'Usage:',
        '  pnpm --filter @lingcraft/server run db:harden -- [--check] [--database <db>]',
        '  pnpm --filter @lingcraft/server run db:harden -- --apply --confirm-database <db> [--database <db>] [--backup-dir <dir>]',
        '',
        'Options:',
        '  --check                只读预检（默认），输出 JSON 报告，不修改数据库',
        '  --apply                先 mysqldump 备份，再执行幂等治理',
        '  --confirm-database <d> --apply 必填，必须与目标库名完全一致（防误执行）',
        '  --database <db>        覆盖目标数据库名（默认读取 MYSQL_DATABASE，未设置时 LingCraft-OA）',
        '  --backup-dir <dir>     备份输出目录（默认 os.tmpdir()/lingcraft-schema-backups）',
        '',
      ].join('\n'),
    );
    return;
  }

  const apply = argv.includes('--apply');
  const targetDatabase = readOptionValue(argv, '--database') ?? process.env.MYSQL_DATABASE ?? 'LingCraft-OA';
  const confirmDatabase = readOptionValue(argv, '--confirm-database');

  if (apply && confirmDatabase !== targetDatabase) {
    process.stderr.write(
      `[db:harden] 拒绝执行：--apply 必须显式指定 --confirm-database 且与目标数据库 "${targetDatabase}" 完全一致（当前 --confirm-database="${confirmDatabase ?? ''}"）。\n`,
    );
    process.exitCode = 2;
    return;
  }

  const finalArgv = [...argv];
  if (apply && !finalArgv.includes('--backup-dir') && !process.env.SCHEMA_BACKUP_DIR) {
    finalArgv.push('--backup-dir', path.join(os.tmpdir(), 'lingcraft-schema-backups'));
  }

  const require = createRequire(path.join(SERVER_DIR, 'package.json'));
  const registerUrl = pathToFileURL(require.resolve('@oxc-node/core/register')).href;
  const runnerPath = path.join(SERVER_DIR, 'scripts', 'harden-runner.ts');

  const child = spawn(process.execPath, ['--import', registerUrl, runnerPath, ...finalArgv], {
    cwd: SERVER_DIR,
    env: { ...process.env },
    stdio: 'inherit',
  });
  child.on('error', (error) => {
    process.stderr.write(`[db:harden] 启动治理 runner 失败：${error.message}\n`);
    process.exitCode = 1;
  });
  child.on('close', (code) => {
    process.exitCode = code ?? 1;
  });
}

main();
