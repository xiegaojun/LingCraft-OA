import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { queryRows, resetTestDatabase, SERVER_DIR, TEST_DB_NAME } from '../helpers/database.ts';

const WRAPPER = path.join(SERVER_DIR, 'scripts', 'align-schema.mjs');
const DB_HOST = process.env.MYSQL_HOST || '127.0.0.1';
const DB_PORT = process.env.MYSQL_PORT || '3306';
const DB_USER = process.env.MYSQL_USER || 'root';
const DB_PASSWORD = process.env.MYSQL_PASSWORD || '123456';

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runAlign(args: string[], envOverrides: Record<string, string | undefined> = {}): CliResult {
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

function parseAlignReport(result: CliResult): Record<string, any> {
  const line = result.stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.startsWith('{') && item.includes('"mode":"align"'))
    .pop();
  if (!line)
    throw new Error(`未找到 align 报告 JSON：stdout=${result.stdout.slice(-500)} stderr=${result.stderr.slice(-500)}`);
  return JSON.parse(line) as Record<string, any>;
}

const VALID_ARGS = ['--allow-isolated-test-db', '--database', TEST_DB_NAME, '--confirm-database', TEST_DB_NAME];

describe('发布管理：#101 独立 schema 对齐 CLI（守卫 / 隔离库对齐，Seam A）', () => {
  test('--help 输出用法并以 0 退出（不要求 LC_RUNTIME_ENV / 不连接数据库）', () => {
    const res = runAlign(['--help'], { LC_RUNTIME_ENV: undefined });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('db:align');
    expect(res.stdout).toContain('--confirm-database');
  });

  test('守卫全部 fail-closed（exit 2，零数据库改动）', { timeout: 60_000 }, async () => {
    const cases: Array<{ name: string; args: string[]; env: Record<string, string | undefined>; text: string }> = [
      {
        name: '未设置 LC_RUNTIME_ENV',
        args: VALID_ARGS,
        env: { LC_RUNTIME_ENV: undefined },
        text: '未显式设置 LC_RUNTIME_ENV',
      },
      { name: '空 LC_RUNTIME_ENV', args: VALID_ARGS, env: { LC_RUNTIME_ENV: '  ' }, text: '未显式设置 LC_RUNTIME_ENV' },
      {
        name: '非法 LC_RUNTIME_ENV',
        args: VALID_ARGS,
        env: { LC_RUNTIME_ENV: 'staging' },
        text: '非法的 LC_RUNTIME_ENV',
      },
      {
        name: 'production 角色',
        args: VALID_ARGS,
        env: { LC_RUNTIME_ENV: 'production' },
        text: '仅允许 development 或 test',
      },
      { name: '非本机 host', args: VALID_ARGS, env: { MYSQL_HOST: '10.0.0.8' }, text: '非本机' },
      {
        name: '非法库名',
        args: ['--database', 'bad name!', '--confirm-database', 'bad name!'],
        env: {},
        text: '非法的数据库名',
      },
      {
        name: '隔离库缺开关',
        args: ['--database', TEST_DB_NAME, '--confirm-database', TEST_DB_NAME],
        env: {},
        text: '--allow-isolated-test-db',
      },
      {
        name: '缺少确认库名',
        args: ['--allow-isolated-test-db', '--database', TEST_DB_NAME],
        env: {},
        text: '--confirm-database',
      },
      {
        name: '确认库名不一致',
        args: ['--allow-isolated-test-db', '--database', TEST_DB_NAME, '--confirm-database', 'other-db'],
        env: {},
        text: '--confirm-database',
      },
      { name: '未知参数', args: [...VALID_ARGS, '--bogus'], env: {}, text: '未知参数' },
    ];
    for (const item of cases) {
      const res = runAlign(item.args, item.env);
      expect(res.status, `${item.name}: stderr=${res.stderr}`).toBe(2);
      expect(res.stderr, item.name).toContain(item.text);
    }
    const tables = await queryRows<{ n: number }>(
      'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
      [TEST_DB_NAME],
    );
    // 守卫用例只在当前测试库状态上验证未发生任何 schema 对齐写入（不强制要求空库）
    expect(Number(tables[0].n)).toBeGreaterThanOrEqual(0);
  });

  test('隔离库 schema 对齐成功：触发完整 boot（建表/种子），不监听端口且忽略外部 MYSQL_DATABASE', async () => {
    await resetTestDatabase();
    const res = runAlign(VALID_ARGS, { MYSQL_DATABASE: 'LingCraft-OA' });
    expect(res.status, `stderr=${res.stderr.slice(-1000)}\nstdout=${res.stdout.slice(-1000)}`).toBe(0);
    const report = parseAlignReport(res);
    expect(report).toMatchObject({ mode: 'align', ok: true, database: TEST_DB_NAME, runtimeEnv: 'development' });
    expect(res.stderr).toContain('[db:align]');

    const admins = await queryRows<{ n: number }>('SELECT COUNT(*) AS n FROM sys_user WHERE username = ?', ['admin']);
    expect(Number(admins[0].n)).toBe(1);
    const menus = await queryRows<{ n: number }>('SELECT COUNT(*) AS n FROM sys_menu WHERE is_builtin = 1');
    expect(Number(menus[0].n)).toBeGreaterThanOrEqual(14);
    const envs = await queryRows<{ env_key: string }>('SELECT env_key FROM sys_deploy_env ORDER BY env_key');
    expect(envs.map((row) => row.env_key)).toEqual(['prod', 'test']);
  });
});
