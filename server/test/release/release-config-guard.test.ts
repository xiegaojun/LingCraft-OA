import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { SERVER_DIR } from '../helpers/database.ts';

const CONFIG_URL = pathToFileURL(path.join(SERVER_DIR, 'config', 'config.default.ts')).href;

function runConfigChild(envOverrides: Record<string, string | undefined>): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VITEST;
  delete env.VITEST_POOL_ID;
  delete env.VITEST_WORKER_ID;
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const script = `
    const mod = await import(${JSON.stringify(CONFIG_URL)});
    const factory = mod.default;
    const cfg = factory({ name: 'guard-probe', baseDir: ${JSON.stringify(SERVER_DIR)}, root: ${JSON.stringify(SERVER_DIR)}, env: 'production' });
    process.stdout.write(JSON.stringify({ minFreeBytes: cfg.release?.minFreeBytes, releaseTestMode: cfg.release?.releaseTestMode }));
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', '@oxc-node/core/register', '--input-type=module', '-e', script],
      {
        cwd: SERVER_DIR,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('RELEASE_TEST_MODE 生产角色护栏（独立 Node 子进程，非测试运行器环境）', () => {
  test('production 角色 + RELEASE_TEST_MODE=true 在非测试运行器下直接抛错拒绝启动', async () => {
    const result = await runConfigChild({
      EGG_SERVER_ENV: 'prod',
      NODE_ENV: 'production',
      LC_RUNTIME_ENV: 'production',
      RELEASE_TEST_MODE: 'true',
      RELEASE_MIN_FREE_BYTES: undefined,
    });
    expect(result.code).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain('生产运行角色禁止开启 RELEASE_TEST_MODE');
  }, 30_000);

  test('production 角色默认关闭测试模式且 minFreeBytes 默认 3 GiB、支持 RELEASE_MIN_FREE_BYTES 覆盖', async () => {
    const defaults = await runConfigChild({
      EGG_SERVER_ENV: 'prod',
      NODE_ENV: 'production',
      LC_RUNTIME_ENV: 'production',
      RELEASE_TEST_MODE: 'false',
      RELEASE_MIN_FREE_BYTES: undefined,
    });
    expect(defaults.code, defaults.stderr).toBe(0);
    expect(JSON.parse(defaults.stdout)).toEqual({
      minFreeBytes: 3 * 1024 ** 3,
      releaseTestMode: false,
    });

    const overridden = await runConfigChild({
      EGG_SERVER_ENV: 'prod',
      NODE_ENV: 'production',
      LC_RUNTIME_ENV: 'production',
      RELEASE_TEST_MODE: undefined,
      RELEASE_MIN_FREE_BYTES: String(5 * 1024 ** 3),
    });
    expect(overridden.code, overridden.stderr).toBe(0);
    expect(JSON.parse(overridden.stdout)).toEqual({
      minFreeBytes: 5 * 1024 ** 3,
      releaseTestMode: false,
    });
  }, 60_000);

  test('非生产角色（test）开启 RELEASE_TEST_MODE=true 不触发护栏', async () => {
    const result = await runConfigChild({
      EGG_SERVER_ENV: 'prod',
      NODE_ENV: 'production',
      LC_RUNTIME_ENV: 'test',
      RELEASE_TEST_MODE: 'true',
    });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ releaseTestMode: true });
  }, 30_000);
});
