import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertSafeStorageDir,
  describeDefinerImpact,
  parseSyncSourceInfoOutput,
  redactSyncSecrets,
  REMOTE_DUMP_DB_NODE,
  REMOTE_SOURCE_INFO_NODE,
  verifyStagedGzipArtifact,
} from '../../app/module/release/lib/sync_pull.ts';
import { executeSql, resetTestDatabase, SERVER_DIR, TEST_DB_NAME } from '../helpers/database.ts';

const DB_HOST = process.env.MYSQL_HOST || '127.0.0.1';
const DB_PORT = process.env.MYSQL_PORT || '3306';
const DB_USER = process.env.MYSQL_USER || 'root';
const DB_PASSWORD = process.env.MYSQL_PASSWORD || '123456';

interface ScriptRunResult {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
}

function runScript(script: string, args: string[], envFile: string): ScriptRunResult {
  const argsJson = JSON.stringify(args).replace(/</g, '\\u003c');
  const body = `process.argv.splice(1, 0, ...${argsJson});\n${script}`;
  const res = spawnSync(process.execPath, ['--input-type=commonjs'], {
    input: body,
    env: { ...process.env, LC_SYNC_ENV_FILE: envFile },
    cwd: SERVER_DIR,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout as Buffer, stderr: res.stderr as Buffer };
}

function writeEnvFile(filePath: string, overrides: Record<string, string> = {}): void {
  const values: Record<string, string> = {
    MYSQL_HOST: DB_HOST,
    MYSQL_PORT: DB_PORT,
    MYSQL_DATABASE: TEST_DB_NAME,
    MYSQL_USER: DB_USER,
    MYSQL_PASSWORD: DB_PASSWORD,
    FILE_STORAGE_DIR: uploadsDir,
    ...overrides,
  };
  const lines = ['# 同步只读测试 env 文件', ''];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    lines.push(`${key}="${value}"`);
  }
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

let tempRoot = '';
let envFile = '';
let uploadsDir = '';

describe('环境数据同步源端只读拉取：脚本/白名单/排除三表/校验/脱敏（Seam A，不触发 SSH）', () => {
  beforeAll(async () => {
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-sync-pull-'));
    uploadsDir = path.join(tempRoot, 'uploads').replace(/\\/g, '/');
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, '11111111-2222-4333-8444-555555555555.bin'), 'upload-fixture-bytes');
    envFile = path.join(tempRoot, 'test.env');

    await resetTestDatabase();
    await executeSql(
      'CREATE TABLE sync_pull_regular (id INT PRIMARY KEY, note VARCHAR(64) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    );
    await executeSql("INSERT INTO sync_pull_regular (id, note) VALUES (1, 'sync-pull-fixture-row')");
    await executeSql('CREATE TABLE sys_deploy_server (id INT PRIMARY KEY) ENGINE=InnoDB');
    await executeSql('CREATE TABLE sys_deploy_env (id INT PRIMARY KEY) ENGINE=InnoDB');
    await executeSql('CREATE TABLE sys_deploy_job (id INT PRIMARY KEY) ENGINE=InnoDB');
    await executeSql('CREATE OR REPLACE VIEW sync_pull_probe_view AS SELECT 1 AS probe_value');
    writeEnvFile(envFile);
  });

  afterAll(async () => {
    await executeSql('DROP VIEW IF EXISTS sync_pull_probe_view').catch(() => undefined);
    await executeSql('DROP TABLE IF EXISTS sync_pull_regular').catch(() => undefined);
    await executeSql('DROP TABLE IF EXISTS sys_deploy_server').catch(() => undefined);
    await executeSql('DROP TABLE IF EXISTS sys_deploy_env').catch(() => undefined);
    await executeSql('DROP TABLE IF EXISTS sys_deploy_job').catch(() => undefined);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('脚本内容：固定只读 mysqldump 参数、排除三表、密码只走 MYSQL_PWD、经 stdin 读取 env', () => {
    const script = REMOTE_DUMP_DB_NODE;
    for (const flag of [
      '--single-transaction',
      '--skip-lock-tables',
      '--no-tablespaces',
      '--default-character-set=utf8mb4',
      '--hex-blob',
      '--column-statistics=0',
      'MYSQL_PWD',
      '/etc/lingcraft/',
      "envKey !== 'test' && envKey !== 'prod'",
    ]) {
      expect(script, `缺少 ${flag}`).toContain(flag);
    }
    for (const table of ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']) {
      expect(script, `未排除 ${table}`).toContain(table);
    }
    expect(script).not.toContain('--password');
    expect(script).not.toContain('shell: true');
    expect(REMOTE_SOURCE_INFO_NODE).toContain("envKey !== 'test' && envKey !== 'prod'");
    expect(REMOTE_SOURCE_INFO_NODE).toContain('/etc/lingcraft/');
    expect(REMOTE_SOURCE_INFO_NODE).toContain('information_schema');
  });

  test('参数白名单：非法 envKey 被脚本拒绝，存储目录白名单拒绝相对路径/越界路径/换行', () => {
    for (const bad of ['dev', 'test; rm -rf /', 'prod\n', '']) {
      const dumpRes = runScript(REMOTE_DUMP_DB_NODE, [bad], envFile);
      expect(dumpRes.status, `dump args=${JSON.stringify(bad)}`).toBe(2);
      expect(dumpRes.stderr.toString('utf8')).toContain('bad params');
      const infoRes = runScript(REMOTE_SOURCE_INFO_NODE, [bad], envFile);
      expect(infoRes.status, `info args=${JSON.stringify(bad)}`).toBe(2);
    }

    expect(assertSafeStorageDir('/srv/lingcraft/test/uploads', { remote: true })).toBe('/srv/lingcraft/test/uploads');
    expect(assertSafeStorageDir('C:/tmp/uploads', { remote: false })).toBe('C:/tmp/uploads');
    for (const bad of ['relative/uploads', '/srv/../etc', '/srv/lingcraft/test/uploads\n', '', '/srv/with space']) {
      expect(() => assertSafeStorageDir(bad, { remote: true })).toThrow(/上传目录不合法/);
    }
    expect(() => assertSafeStorageDir('C:/tmp/uploads', { remote: true })).toThrow(/上传目录不合法/);
    expect(() => parseSyncSourceInfoOutput('not-json', { remote: true })).toThrow(/格式不正确/);
    expect(() =>
      parseSyncSourceInfoOutput(JSON.stringify({ fileStorageDir: '/srv/../etc', database: 'lingcraft_test' }), {
        remote: true,
      }),
    ).toThrow(/上传目录不合法/);
  });

  test('排除三表：真实 mysqldump 输出包含普通表与数据但不包含 sys_deploy_server/sys_deploy_env/sys_deploy_job', () => {
    const res = runScript(REMOTE_DUMP_DB_NODE, ['test'], envFile);
    expect(res.status, res.stderr.toString('utf8')).toBe(0);
    expect(res.stderr.toString('utf8')).toBe('');
    expect(res.stdout.length).toBeGreaterThan(0);
    const sql = zlib.gunzipSync(res.stdout).toString('utf8');
    expect(sql).toContain('sync_pull_regular');
    expect(sql).toContain('sync-pull-fixture-row');
    for (const table of ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']) {
      expect(sql, `dump 泄漏排除表 ${table}`).not.toContain(table);
    }
  });

  test('源库对象探测：只读查询返回 trigger/view/procedure/function/event 统计与 DEFINER 影响说明', () => {
    const res = runScript(REMOTE_SOURCE_INFO_NODE, ['test'], envFile);
    expect(res.status, res.stderr.toString('utf8')).toBe(0);
    const info = parseSyncSourceInfoOutput(res.stdout.toString('utf8'), { remote: false });
    expect(info.database).toBe(TEST_DB_NAME);
    expect(info.fileStorageDir).toBe(uploadsDir);
    expect(info.objects.views).toBeGreaterThanOrEqual(1);
    expect(info.objects.triggers).toBe(0);
    expect(info.objects.procedures).toBe(0);
    expect(info.objects.functions).toBe(0);
    expect(info.objects.events).toBe(0);
    expect(info.objectsError).toBeNull();

    const notes = describeDefinerImpact({ triggers: 1, views: 1, procedures: 1, functions: 1, events: 1 });
    expect(notes.join('\n')).toContain('DEFINER');
    expect(notes.join('\n')).toContain('--routines');
    expect(notes.join('\n')).toContain('--events');
    expect(notes.join('\n')).toContain('trigger');
    expect(notes.join('\n')).toContain('view');
    expect(describeDefinerImpact({ triggers: 0, views: 0, procedures: 0, functions: 0, events: 0 })).toEqual([]);
  });

  test('密码不落日志/输出：dump 与探测失败路径及成功路径均不泄漏 DB 密码', () => {
    const marker = 'Wrong-Sync-Secret-7f3a9c';
    const badEnvFile = path.join(tempRoot, 'bad.env');
    writeEnvFile(badEnvFile, { MYSQL_PASSWORD: marker });

    const dumpRes = runScript(REMOTE_DUMP_DB_NODE, ['test'], badEnvFile);
    expect(dumpRes.status).not.toBe(0);
    const dumpErr = dumpRes.stderr.toString('utf8');
    expect(dumpErr).toContain('mysqldump 失败');
    expect(dumpErr).not.toContain(marker);
    expect(dumpRes.stdout.toString('utf8')).not.toContain(marker);

    const probeRes = runScript(REMOTE_SOURCE_INFO_NODE, ['test'], badEnvFile);
    expect(probeRes.status, probeRes.stderr.toString('utf8')).toBe(0);
    const rawProbe = probeRes.stdout.toString('utf8');
    expect(rawProbe).not.toContain(marker);
    const info = parseSyncSourceInfoOutput(rawProbe, { remote: false });
    expect(info.objectsError).toBeTruthy();
    expect(info.objectsError).not.toContain(marker);

    const okRes = runScript(REMOTE_DUMP_DB_NODE, ['test'], envFile);
    expect(okRes.status).toBe(0);
    expect(okRes.stderr.toString('utf8')).not.toContain(DB_PASSWORD);
    expect(okRes.stdout.includes(Buffer.from(DB_PASSWORD, 'utf8'))).toBe(false);
    expect(redactSyncSecrets(`before ${marker} after`, [marker])).toBe('before *** after');
  });

  test('单文件流式校验与大小/SHA-256 失败路径', async () => {
    const gzBytes = zlib.gzipSync(Buffer.from('streaming-gzip-verify-content'));
    const goodFile = path.join(tempRoot, 'good.sql.gz');
    fs.writeFileSync(goodFile, gzBytes);
    const expectedSha = crypto.createHash('sha256').update(gzBytes).digest('hex');

    const info = await verifyStagedGzipArtifact(goodFile);
    expect(info).toEqual({
      sizeBytes: gzBytes.length,
      sha256: expectedSha,
      uncompressedBytes: Buffer.byteLength('streaming-gzip-verify-content'),
    });
    await expect(
      verifyStagedGzipArtifact(goodFile, { sizeBytes: gzBytes.length, sha256: expectedSha }),
    ).resolves.toMatchObject({ sizeBytes: gzBytes.length, sha256: expectedSha });

    await expect(verifyStagedGzipArtifact(goodFile, { sizeBytes: gzBytes.length + 1 })).rejects.toThrow(
      /大小校验不一致/,
    );
    await expect(verifyStagedGzipArtifact(goodFile, { sha256: '0'.repeat(64) })).rejects.toThrow(
      /SHA-256 校验不一致/,
    );
    await expect(verifyStagedGzipArtifact(path.join(tempRoot, 'missing.sql.gz'))).rejects.toThrow(/不存在/);

    const emptyFile = path.join(tempRoot, 'empty.sql.gz');
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    await expect(verifyStagedGzipArtifact(emptyFile)).rejects.toThrow(/为空/);

    const truncatedFile = path.join(tempRoot, 'truncated.sql.gz');
    fs.writeFileSync(truncatedFile, gzBytes.subarray(0, Math.max(4, gzBytes.length - 6)));
    await expect(verifyStagedGzipArtifact(truncatedFile)).rejects.toThrow(/gzip 完整性校验失败/);

    const notGzipFile = path.join(tempRoot, 'plain.sql.gz');
    fs.writeFileSync(notGzipFile, 'not a gzip payload');
    await expect(verifyStagedGzipArtifact(notGzipFile)).rejects.toThrow(/gzip 完整性校验失败/);

    const emptyPayloadFile = path.join(tempRoot, 'empty-payload.sql.gz');
    fs.writeFileSync(emptyPayloadFile, zlib.gzipSync(Buffer.alloc(0)));
    await expect(verifyStagedGzipArtifact(emptyPayloadFile)).rejects.toThrow(/解压后内容为空/);
  });
});
