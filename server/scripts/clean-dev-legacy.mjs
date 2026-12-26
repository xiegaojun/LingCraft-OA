#!/usr/bin/env node
/**
 * 票 #86：开发环境存量数据清理 CLI（受控、幂等；**不是**每次启动都清库的 bootstrap 迁移）。
 *
 * 用法：
 *   pnpm --filter @lingcraft/server run db:clean:dev                      # 只读计划（不改库）
 *   pnpm --filter @lingcraft/server run db:clean:dev -- --apply           # 先 mysqldump 快照再清理
 *
 * 守卫（全部在 runner 内强制）：
 *   - 必须显式设置 LC_RUNTIME_ENV=development（fail-closed：未设置/空值不再回退为 development；test / production 拒绝）；
 *   - MYSQL_HOST 必须为本机（127.0.0.1 / localhost / ::1），跨机需显式 --allow-remote；
 *   - 目标库名匹配 *-test 或 lingcraft-oa-v<N>-t<NN> 时默认拒绝，仅隔离验证可显式 --allow-isolated-test-db；
 *   - 必须显式 --apply 才真正执行，否则只打印计划；
 *   - --apply 前先 mysqldump 全量快照（--no-tablespaces / utf8mb4），快照失败即中止（零改动）。
 *
 * 清理：清空所有表单业务表数据行；清空与业务记录关联的流程运行数据（flow_instance / flow_task /
 * flow_route / flow_approval_record / flow_cc_record，不动 flow_def 定义）；
 * 置空视图/表单按钮与流程连线按钮 icon（不动 sys_button 目录）；
 * 从表单定义 JSON 移除已废弃的 lcUserSelect / lcDeptSelect 字段（不 DROP 物理列）。
 * 保留：表单/视图/流程定义、用户/角色/菜单、sys_file 记录与磁盘文件、serial_counter 流水号计数。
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
      '  pnpm --filter @lingcraft/server run db:clean:dev [-- --apply] [--database <db>] [--backup-dir <dir>]',
      '',
      'Options:',
      '  --apply                    先 mysqldump 快照，再执行幂等清理（缺省只读计划，不改库）',
      '  --database <db>            覆盖目标数据库名（默认读取 MYSQL_DATABASE，未设置时 LingCraft-OA）',
      '  --backup-dir <dir>         快照输出目录（默认 SCHEMA_BACKUP_DIR 或 os.tmpdir()/lingcraft-dev-clean-backups）',
      '  --allow-isolated-test-db   仅隔离验证用：允许目标库名为 *-test / lingcraft-oa-v<N>-t<NN>',
      '  --allow-remote             允许 MYSQL_HOST 指向非本机（默认仅本机）',
      '  --help, -h                 显示本帮助',
      '',
      '环境：必须显式设置 LC_RUNTIME_ENV=development（未设置/空值即拒绝）；连接参数取 MYSQL_HOST/MYSQL_PORT/MYSQL_USER/MYSQL_PASSWORD。',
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
  const runnerPath = path.join(SERVER_DIR, 'scripts', 'clean-dev-legacy-runner.ts');

  const child = spawn(process.execPath, ['--import', registerUrl, runnerPath, ...argv], {
    cwd: SERVER_DIR,
    env: { ...process.env },
    stdio: 'inherit',
  });
  child.on('error', (error) => {
    process.stderr.write(`[db:clean:dev] 启动清理 runner 失败：${error.message}\n`);
    process.exitCode = 1;
  });
  child.on('close', (code) => {
    process.exitCode = code ?? 1;
  });
}

main();
