import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { executeSql, queryRows, SERVER_DIR, TEST_DB_NAME } from '../helpers/database.ts';

const WRAPPER = path.join(SERVER_DIR, 'scripts', 'sync-import.mjs');
const DB_HOST = process.env.MYSQL_HOST || '127.0.0.1';
const DB_PORT = process.env.MYSQL_PORT || '3306';
const DB_USER = process.env.MYSQL_USER || 'root';
const DB_PASSWORD = process.env.MYSQL_PASSWORD || '123456';

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** 以最小受控环境执行 CLI（显式指向隔离测试库；可用 undefined 删除某个环境变量） */
function runSyncImport(args: string[], envOverrides: Record<string, string | undefined> = {}): CliResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_RUNTIME_ENV: 'development',
    MYSQL_HOST: DB_HOST,
    MYSQL_PORT: DB_PORT,
    MYSQL_USER: DB_USER,
    MYSQL_PASSWORD: DB_PASSWORD,
    MYSQL_DATABASE: TEST_DB_NAME,
    ...envOverrides,
  };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
  }
  const res = spawnSync(process.execPath, [WRAPPER, ...args], {
    cwd: SERVER_DIR,
    env,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  });
  return { status: res.status, stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
}

function parseJsonStdout(result: CliResult): Record<string, any> {
  return JSON.parse(result.stdout.trim()) as Record<string, any>;
}

describe('发布管理：#101 本机覆盖导入执行器（守卫 / 计划 / 覆盖导入，Seam A，隔离库）', () => {
  const probeTable = 'sync_import_probe_old';
  const probeView = 'sync_import_probe_view';

  beforeAll(async () => {
    await executeSql(`DROP VIEW IF EXISTS \`${probeView}\``);
    await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
    await executeSql(`CREATE TABLE \`${probeTable}\` (id INT PRIMARY KEY, note VARCHAR(32))`);
    await executeSql(`INSERT INTO \`${probeTable}\` (id, note) VALUES (1, 'probe')`);
    await executeSql(`CREATE VIEW \`${probeView}\` AS SELECT id FROM \`${probeTable}\``);
  });

  afterAll(async () => {
    await executeSql(`DROP VIEW IF EXISTS \`${probeView}\``);
    await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
  });

  test('--help 输出用法并以 0 退出（不连接数据库）', () => {
    const res = runSyncImport(['--help'], { LC_RUNTIME_ENV: undefined });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('db:sync:import');
    expect(res.stdout).toContain('--confirm-database');
  });

  test('守卫 fail-closed：LC_RUNTIME_ENV 未显式设置/为空/非法/production 一律拒绝（exit 2）', () => {
    const cases: Array<{ env: string | undefined; text: string }> = [
      { env: undefined, text: '未显式设置 LC_RUNTIME_ENV' },
      { env: '   ', text: '未显式设置 LC_RUNTIME_ENV' },
      { env: 'production', text: '仅允许 development 或 test' },
      { env: 'staging', text: '非法的 LC_RUNTIME_ENV' },
    ];
    for (const item of cases) {
      const res = runSyncImport([], { LC_RUNTIME_ENV: item.env });
      expect(res.status, String(item.env)).toBe(2);
      expect(res.stderr, String(item.env)).toContain(item.text);
      expect(res.stdout).toBe('');
    }
  });

  test('守卫：非本机 MYSQL_HOST / 非法库名 / 隔离库需显式开关 / 未知参数均拒绝（exit 2）', () => {
    const remote = runSyncImport([], { MYSQL_HOST: '10.0.0.9' });
    expect(remote.status).toBe(2);
    expect(remote.stderr).toContain('非本机');

    const badName = runSyncImport(['--database', 'bad;drop']);
    expect(badName.status).toBe(2);
    expect(badName.stderr).toContain('非法的数据库名');

    const isolated = runSyncImport(['--database', TEST_DB_NAME]);
    expect(isolated.status).toBe(2);
    expect(isolated.stderr).toContain('--allow-isolated-test-db');

    const unknown = runSyncImport(['--bogus']);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('未知参数');
  });

  test('守卫：--apply 必须 --confirm-database 与目标库一致、必须提供 --db-file、uploads 成对且目录为绝对路径', () => {
    const base = ['--allow-isolated-test-db', '--database', TEST_DB_NAME];
    const noConfirm = runSyncImport(['--apply', ...base]);
    expect(noConfirm.status).toBe(2);
    expect(noConfirm.stderr).toContain('--confirm-database');

    const mismatch = runSyncImport(['--apply', ...base, '--confirm-database', 'OtherDb']);
    expect(mismatch.status).toBe(2);
    expect(mismatch.stderr).toContain('--confirm-database');

    const noDbFile = runSyncImport(['--apply', ...base, '--confirm-database', TEST_DB_NAME]);
    expect(noDbFile.status).toBe(2);
    expect(noDbFile.stderr).toContain('--db-file');

    const halfUploads = runSyncImport([
      '--apply',
      ...base,
      '--confirm-database',
      TEST_DB_NAME,
      '--db-file',
      path.join(SERVER_DIR, 'package.json'),
      '--uploads-file',
      path.join(SERVER_DIR, 'package.json'),
    ]);
    expect(halfUploads.status).toBe(2);
    expect(halfUploads.stderr).toContain('--uploads-dir');

    const relativeUploads = runSyncImport([
      '--apply',
      ...base,
      '--confirm-database',
      TEST_DB_NAME,
      '--db-file',
      path.join(SERVER_DIR, 'package.json'),
      '--uploads-file',
      path.join(SERVER_DIR, 'package.json'),
      '--uploads-dir',
      'relative/uploads',
    ]);
    expect(relativeUploads.status).toBe(2);
    expect(relativeUploads.stderr).toContain('绝对路径');
  });

  test('计划模式（默认只读）：枚举待 DROP 的表/视图并排除部署台账三表，不改库', async () => {
    const res = runSyncImport(['--allow-isolated-test-db', '--database', TEST_DB_NAME]);
    expect(res.status, res.stderr).toBe(0);
    const report = parseJsonStdout(res);
    expect(report).toMatchObject({ mode: 'plan', database: TEST_DB_NAME, runtimeEnv: 'development' });
    const plan = report.plan as {
      dropTables: string[];
      dropViews: string[];
      preserveTables: string[];
      skipped: string[];
    };
    expect(plan.dropTables).toContain('sys_user');
    expect(plan.dropTables).toContain(probeTable);
    expect(plan.dropViews).toContain(probeView);
    for (const table of ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']) {
      expect(plan.dropTables).not.toContain(table);
      expect(plan.preserveTables).toContain(table);
      expect(plan.skipped).toContain(table);
    }
    // 只读计划不产生任何改动
    const probe = await queryRows<{ note: string }>(`SELECT note FROM \`${probeTable}\``);
    expect(probe).toEqual([{ note: 'probe' }]);
    const viewExists = await queryRows<{ n: number }>(
      'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [TEST_DB_NAME, probeView],
    );
    expect(Number(viewExists[0].n)).toBe(1);
    expect(res.stderr).toContain('[db:sync:import]');
  });
});
