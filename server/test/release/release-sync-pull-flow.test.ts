import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, SERVER_DIR, TEST_DB_NAME } from '../helpers/database.ts';
import { isMaintenanceActive } from '../../app/lib/maintenance_state.ts';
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
  'FILE_STORAGE_DIR',
  'SYNC_IMPORT_BACKUP_DIR',
];

describe('发布管理：环境数据同步完整流程（源端只读拉取 + 本机覆盖导入 + 维护态 + schema 对齐，Seam A，不触发 SSH）', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tempRoot = '';
  let stateRoot = '';
  let sourceUploadsDir = '';
  let targetUploadsDir = '';
  let backupDir = '';
  let goodEnvFile = '';
  let badEnvFile = '';
  let missingEnvFile = '';
  let badBackupTarget = '';
  const uploadFixture = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.bin';
  const probeTable = 'sync_flow_import_fail_probe';
  const sentinelName = 'sync-flow-deploy-server-sentinel';
  let app: MockApplication;
  let adminToken = '';

  function writeEnvFile(filePath: string, password: string): void {
    const values: Record<string, string> = {
      MYSQL_HOST: DB_HOST,
      MYSQL_PORT: DB_PORT,
      MYSQL_DATABASE: TEST_DB_NAME,
      MYSQL_USER: DB_USER,
      MYSQL_PASSWORD: password,
      FILE_STORAGE_DIR: sourceUploadsDir,
    };
    const lines = ['# 同步只读测试 env 文件', ''];
    for (const [key, value] of Object.entries(values)) lines.push(`${key}="${value}"`);
    fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  }

  function taskFile(taskId: string): string {
    return path.join(stateRoot, 'dev', 'tasks', `${taskId}.json`);
  }

  async function waitTaskTerminal(taskId: string, timeoutMs = 45_000): Promise<Record<string, unknown>> {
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

  async function waitMaintenanceCleared(timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!isMaintenanceActive()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('等待维护态清除超时');
  }

  async function resetTargetUploadsWithOrphan(): Promise<void> {
    fs.rmSync(targetUploadsDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(targetUploadsDir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(targetUploadsDir, 'orphan.txt'), 'orphan');
    fs.writeFileSync(path.join(targetUploadsDir, 'nested', 'stale.bin'), 'stale');
  }

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-sync-pull-flow-'));
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    sourceUploadsDir = path.join(tempRoot, 'source-uploads').replace(/\\/g, '/');
    targetUploadsDir = path.join(tempRoot, 'target-uploads').replace(/\\/g, '/');
    backupDir = path.join(tempRoot, 'backups').replace(/\\/g, '/');
    badBackupTarget = path.join(tempRoot, 'bad-backup-target');
    fs.mkdirSync(sourceUploadsDir, { recursive: true });
    fs.writeFileSync(path.join(sourceUploadsDir, uploadFixture), 'sync-pull-upload-fixture');
    await resetTargetUploadsWithOrphan();
    fs.writeFileSync(badBackupTarget, 'not-a-directory');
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
    process.env.FILE_STORAGE_DIR = targetUploadsDir;
    process.env.SYNC_IMPORT_BACKUP_DIR = backupDir;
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

  test('完整同步成功：拉取 → 维护态 → 快照/覆盖导入（保留部署三表）→ 对齐 → 清维护态，需重新登录', async () => {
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
    await executeSql(
      'INSERT INTO sys_deploy_server (name, host, ssh_port, username, auth_type, secret_enc, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
      [sentinelName, '127.0.0.1', 22, 'sentinel', 'password', null, 'sync flow sentinel'],
    );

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
    await waitMaintenanceCleared();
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
    expect(logs).toContain('进入维护态');
    expect(logs).toContain('环境数据同步完成');
    expect(logs).not.toContain('只读拉取完成（未导入）');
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

    const syncResult = task.syncResult as Record<string, any>;
    expect(syncResult).toMatchObject({
      manifestFile: 'manifest.json',
      db: { file: SYNC_ARTIFACT_DB_FILE, sha256: manifest.db.sha256, sizeBytes: manifest.db.sizeBytes },
      uploads: {
        file: SYNC_ARTIFACT_UPLOADS_FILE,
        sha256: manifest.uploads.sha256,
        sizeBytes: manifest.uploads.sizeBytes,
      },
      maintenanceCleared: true,
      reloginRequired: true,
      restartRequired: true,
      runtimeEnv: 'development',
    });
    expect(String(syncResult.completionHint)).toContain('手动重启开发服务');
    expect(syncResult.import).toMatchObject({
      uploads: { replaced: true, entries: 1 },
      dropped: { tables: expect.arrayContaining(['sys_user']), views: [] },
      preserved: expect.objectContaining({
        sys_deploy_server: expect.any(Number),
        sys_deploy_env: expect.any(Number),
        sys_deploy_job: expect.any(Number),
      }),
    });
    for (const excluded of ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']) {
      expect(syncResult.import.dropped.tables).not.toContain(excluded);
    }
    expect(syncResult.import.backup.sizeBytes).toBeGreaterThan(0);
    expect(fs.existsSync(syncResult.import.backup.filePath)).toBe(true);
    expect(fs.readFileSync(syncResult.import.backup.filePath, 'utf8')).toContain('-- MySQL dump');

    // uploads 整体替换：归档文件到位，孤儿文件/旧子目录已清除
    expect(fs.readdirSync(targetUploadsDir).sort()).toEqual([uploadFixture]);
    expect(fs.readFileSync(path.join(targetUploadsDir, uploadFixture), 'utf8')).toBe('sync-pull-upload-fixture');

    // 排除三表保留：部署台账三表不被 DROP，sentinel 行仍在
    const serverRows = await queryRows<{ name: string }>('SELECT name FROM sys_deploy_server WHERE name = ?', [
      sentinelName,
    ]);
    expect(serverRows).toHaveLength(1);
    const envRows = await queryRows<{ env_key: string }>('SELECT env_key FROM sys_deploy_env ORDER BY env_key');
    expect(envRows.map((row) => row.env_key)).toEqual(['prod', 'test']);

    // 进程内 schema 对齐后维护态已清、健康检查恢复 ok、会话仍可按接口返回 reloginRequired 重新登录
    expect(isMaintenanceActive()).toBe(false);
    const health = await app.httpRequest().get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.data).toEqual({ status: 'ok', db: true });
    const me = await app.httpRequest().get('/api/auth/me').set(authHeader(adminToken));
    expect(me.status).toBe(200);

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
  }, 60_000);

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
    expect(isMaintenanceActive()).toBe(false);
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
    await waitMaintenanceCleared();
    expect(retryTask.status).toBe('success');
  }, 60_000);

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

  test('导入失败（安全快照失败）：零改动、清除维护态、任务失败并清理临时区', async () => {
    await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
    await executeSql(`CREATE TABLE \`${probeTable}\` (id INT PRIMARY KEY, note VARCHAR(32))`);
    await executeSql(`INSERT INTO \`${probeTable}\` (id, note) VALUES (1, 'keep')`);
    await resetTargetUploadsWithOrphan();

    process.env.LC_SYNC_ENV_FILE = goodEnvFile;
    process.env.SYNC_IMPORT_BACKUP_DIR = badBackupTarget;
    try {
      const res = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(adminToken))
        .send({ sourceEnv: 'test' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const taskId = res.body.data.taskId as string;
      const task = await waitTaskTerminal(taskId);
      await waitMaintenanceCleared();

      expect(task).toMatchObject({ taskId, envKey: 'dev', action: 'sync', status: 'failed' });
      expect(String(task.error || '')).toContain('安全快照失败，已中止（零改动）');
      const logs = (task.logs as string[]).join('\n');
      expect(logs).toContain('进入维护态');
      expect(logs).not.toContain(DB_PASSWORD);
      expect(fs.existsSync(syncStagingDir(stateRoot, 'dev', taskId))).toBe(false);
      expect(isMaintenanceActive()).toBe(false);

      // 零改动：数据库探针表与上传目录孤儿文件均保持原样
      const probeRows = await queryRows<{ note: string }>(`SELECT note FROM \`${probeTable}\` WHERE id = 1`);
      expect(probeRows).toHaveLength(1);
      expect(probeRows[0].note).toBe('keep');
      expect(fs.existsSync(path.join(targetUploadsDir, 'orphan.txt'))).toBe(true);
      expect(fs.existsSync(path.join(targetUploadsDir, 'nested', 'stale.bin'))).toBe(true);

      const health = await app.httpRequest().get('/api/health');
      expect(health.status).toBe(200);
      expect(health.body.data).toEqual({ status: 'ok', db: true });
      const jobs = await queryRows<{ status: string }>('SELECT status FROM sys_deploy_job WHERE task_id = ?', [taskId]);
      expect(jobs[0]?.status).toBe('failed');
    } finally {
      process.env.SYNC_IMPORT_BACKUP_DIR = backupDir;
      await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
    }
  }, 60_000);
});
