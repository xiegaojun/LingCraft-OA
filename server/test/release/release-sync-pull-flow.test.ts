import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, SERVER_DIR, TEST_DB_NAME } from '../helpers/database.ts';
import {
  SYNC_ARTIFACT_DB_FILE,
  SYNC_ARTIFACT_UPLOADS_FILE,
  syncStagingDir,
  syncStagingPaths,
  verifyStagedGzipArtifact,
} from '../../app/module/release/lib/sync_pull.ts';

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

const DB_HOST = process.env.MYSQL_HOST || '127.0.0.1';
const DB_PORT = process.env.MYSQL_PORT || '3306';
const DB_USER = process.env.MYSQL_USER || 'root';
const DB_PASSWORD = process.env.MYSQL_PASSWORD || '123456';
const ENV_KEYS = [
  'LC_RUNTIME_ENV',
  'RELEASE_BASE_DIR',
  'RELEASE_STATE_ROOT',
  'RELEASE_TEST_MODE',
  'DEPLOY_SECRET_KEY',
  'LC_SYNC_ENV_FILE',
];

describe('发布管理：环境数据同步源端只读拉取流程（本机源机端到端，Seam A，不触发 SSH）', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tempRoot = '';
  let stateRoot = '';
  let uploadsDir = '';
  let goodEnvFile = '';
  let badEnvFile = '';
  let missingEnvFile = '';
  const uploadFixture = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.bin';
  let app: MockApplication;
  let adminToken = '';

  function writeEnvFile(filePath: string, password: string): void {
    const values: Record<string, string> = {
      MYSQL_HOST: DB_HOST,
      MYSQL_PORT: DB_PORT,
      MYSQL_DATABASE: TEST_DB_NAME,
      MYSQL_USER: DB_USER,
      MYSQL_PASSWORD: password,
      FILE_STORAGE_DIR: uploadsDir,
    };
    const lines = ['# 同步只读测试 env 文件', ''];
    for (const [key, value] of Object.entries(values)) lines.push(`${key}="${value}"`);
    fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  }

  function taskFile(taskId: string): string {
    return path.join(stateRoot, 'dev', 'tasks', `${taskId}.json`);
  }

  async function waitTaskTerminal(taskId: string, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    const file = taskFile(taskId);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const task = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        if (task.status === 'success' || task.status === 'failed') {
          const jobs = await queryRows<{ status: string }>('SELECT status FROM sys_deploy_job WHERE task_id = ?', [
            taskId,
          ]);
          if (jobs[0]?.status === task.status) return task;
        }
      } catch {
        // 任务文件/台账尚未写入，继续轮询
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`等待同步任务终态超时：${taskId}`);
  }

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-sync-pull-flow-'));
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    uploadsDir = path.join(tempRoot, 'source-uploads').replace(/\\/g, '/');
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, uploadFixture), 'sync-pull-upload-fixture');
    goodEnvFile = path.join(tempRoot, 'source-good.env');
    badEnvFile = path.join(tempRoot, 'source-bad.env');
    missingEnvFile = path.join(tempRoot, 'source-missing.env');
    writeEnvFile(goodEnvFile, DB_PASSWORD);
    writeEnvFile(badEnvFile, 'Bad-Pull-Secret-5a7c19');

    process.env.LC_RUNTIME_ENV = 'development';
    process.env.RELEASE_BASE_DIR = path.join(tempRoot, 'base').replace(/\\/g, '/');
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';
    process.env.DEPLOY_SECRET_KEY = 'sync-pull-flow-test-deploy-secret';
    process.env.LC_SYNC_ENV_FILE = goodEnvFile;
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('只读拉取成功：落地临时区、清单与大小/SHA-256 校验、排除三表、uploads 归档、未导入', async () => {
    const sourceTables = await queryRows<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ? AND table_name IN ('sys_user','sys_deploy_server','sys_deploy_env','sys_deploy_job')",
      [TEST_DB_NAME],
    );
    expect(sourceTables.map((row) => String(row.name)).sort()).toEqual([
      'sys_deploy_env',
      'sys_deploy_job',
      'sys_deploy_server',
      'sys_user',
    ]);

    process.env.LC_SYNC_ENV_FILE = goodEnvFile;
    const res = await app
      .httpRequest()
      .post('/api/release/sync')
      .set(authHeader(adminToken))
      .send({ sourceEnv: 'test' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ sourceEnv: 'test', targetEnv: 'dev' });
    const taskId = res.body.data.taskId as string;

    const task = await waitTaskTerminal(taskId);
    expect(task).toMatchObject({
      taskId,
      envKey: 'dev',
      action: 'sync',
      status: 'success',
      step: 'done',
      progress: 100,
      error: null,
    });
    const logs = (task.logs as string[]).join('\n');
    expect(logs).toContain('只读拉取完成（未导入）');
    expect(logs).not.toContain(DB_PASSWORD);

    const stagingDir = syncStagingDir(stateRoot, 'dev', taskId);
    const paths = syncStagingPaths(stagingDir);
    expect(fs.existsSync(paths.dbFile)).toBe(true);
    expect(fs.existsSync(paths.uploadsFile)).toBe(true);
    expect(fs.existsSync(paths.manifestFile)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(paths.manifestFile, 'utf8')) as Record<string, any>;
    expect(manifest).toMatchObject({
      version: 1,
      taskId,
      sourceEnv: 'test',
      targetEnv: 'dev',
      db: { file: SYNC_ARTIFACT_DB_FILE },
      uploads: { file: SYNC_ARTIFACT_UPLOADS_FILE },
    });
    expect(manifest.db.excludedTables).toEqual(['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']);
    expect(JSON.stringify(manifest)).not.toContain(DB_PASSWORD);
    expect(manifest.source.objects).toEqual(
      expect.objectContaining({ triggers: 0, views: 0, procedures: 0, functions: 0, events: 0 }),
    );
    expect(Array.isArray(manifest.source.definerNotes)).toBe(true);

    const dbInfo = await verifyStagedGzipArtifact(paths.dbFile, {
      sizeBytes: manifest.db.sizeBytes,
      sha256: manifest.db.sha256,
    });
    expect(dbInfo.uncompressedBytes).toBe(manifest.db.uncompressedBytes);
    const uploadsInfo = await verifyStagedGzipArtifact(paths.uploadsFile, {
      sizeBytes: manifest.uploads.sizeBytes,
      sha256: manifest.uploads.sha256,
    });
    expect(uploadsInfo.uncompressedBytes).toBe(manifest.uploads.uncompressedBytes);
    expect(task.syncResult).toMatchObject({
      manifestFile: 'manifest.json',
      db: { file: SYNC_ARTIFACT_DB_FILE, sha256: manifest.db.sha256, sizeBytes: manifest.db.sizeBytes },
      uploads: {
        file: SYNC_ARTIFACT_UPLOADS_FILE,
        sha256: manifest.uploads.sha256,
        sizeBytes: manifest.uploads.sizeBytes,
      },
    });

    const dumpSql = zlib.gunzipSync(fs.readFileSync(paths.dbFile)).toString('utf8');
    expect(dumpSql).toContain('sys_user');
    expect(dumpSql).toContain('INSERT INTO');
    for (const table of ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']) {
      expect(dumpSql, `dump 泄漏排除表 ${table}`).not.toContain(table);
    }
    const uploadsTar = zlib.gunzipSync(fs.readFileSync(paths.uploadsFile)).toString('latin1');
    expect(uploadsTar).toContain(uploadFixture);

    const jobs = await queryRows<{ env_key: string; action: string; status: string; operator: string }>(
      'SELECT env_key, action, status, operator FROM sys_deploy_job WHERE task_id = ?',
      [taskId],
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ env_key: 'dev', action: 'sync', status: 'success', operator: 'admin' });
  });

  test('失败路径：源库凭据错误时任务失败、清理临时区、不泄漏密码并释放锁允许重试', async () => {
    const marker = 'Bad-Pull-Secret-5a7c19';
    process.env.LC_SYNC_ENV_FILE = badEnvFile;
    const res = await app
      .httpRequest()
      .post('/api/release/sync')
      .set(authHeader(adminToken))
      .send({ sourceEnv: 'prod' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const taskId = res.body.data.taskId as string;

    const task = await waitTaskTerminal(taskId);
    expect(task).toMatchObject({ taskId, envKey: 'dev', action: 'sync', status: 'failed' });
    expect(String(task.error || '')).toContain('mysqldump 失败');
    expect(String(task.error || '')).not.toContain(marker);
    expect((task.logs as string[]).join('\n')).not.toContain(marker);
    const stagingDir = syncStagingDir(stateRoot, 'dev', taskId);
    expect(fs.existsSync(stagingDir)).toBe(false);
    const jobs = await queryRows<{ status: string }>('SELECT status FROM sys_deploy_job WHERE task_id = ?', [taskId]);
    expect(jobs[0]?.status).toBe('failed');

    process.env.LC_SYNC_ENV_FILE = goodEnvFile;
    const retry = await app
      .httpRequest()
      .post('/api/release/sync')
      .set(authHeader(adminToken))
      .send({ sourceEnv: 'test' });
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    const retryTask = await waitTaskTerminal(retry.body.data.taskId as string);
    expect(retryTask.status).toBe('success');
  });

  test('失败路径：源 env 文件不可读时任务失败、不残留临时区且错误不泄漏密码', async () => {
    process.env.LC_SYNC_ENV_FILE = missingEnvFile;
    const res = await app
      .httpRequest()
      .post('/api/release/sync')
      .set(authHeader(adminToken))
      .send({ sourceEnv: 'prod' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const taskId = res.body.data.taskId as string;
    const task = await waitTaskTerminal(taskId);
    expect(task).toMatchObject({ taskId, status: 'failed' });
    expect(String(task.error || '')).toContain('source-missing.env');
    expect((task.logs as string[]).join('\n')).not.toContain(DB_PASSWORD);
    expect(fs.existsSync(syncStagingDir(stateRoot, 'dev', taskId))).toBe(false);
    process.env.LC_SYNC_ENV_FILE = goodEnvFile;
  });
});
