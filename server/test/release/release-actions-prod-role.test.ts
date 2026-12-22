import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, SERVER_DIR } from '../helpers/database.ts';

const REPO_ROOT = path.resolve(SERVER_DIR, '..');
const CACHE_ROOT = path.join(REPO_ROOT, 'node_modules', '.cache');

describe('发布管理：production 本机角色写接口硬边界与本地自切换/SSL（Seam A）', () => {
  let app: MockApplication;
  let adminToken = '';
  let tempRoot = '';
  let baseDir = '';
  let stateRoot = '';
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'LC_RUNTIME_ENV',
    'RELEASE_BASE_DIR',
    'RELEASE_STATE_ROOT',
    'RELEASE_TEST_MODE',
    'DEPLOY_SECRET_KEY',
  ];

  const prod1 = 'rel-prod-0001';
  const prod2 = 'rel-prod-0002';
  const prodDel = 'rel-prod-del1';

  function auth() {
    return { Authorization: `Bearer ${adminToken}` };
  }

  function makeRelease(envKey: string, releaseId: string) {
    const dir = path.join(baseDir, envKey, 'releases', releaseId);
    fs.mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'release-meta.json'),
      JSON.stringify({
        releaseId,
        version: '0.1.0',
        gitSha: 'prodabc',
        buildTime: new Date().toISOString(),
        sha256: 'b'.repeat(64),
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'web', 'version.json'),
      JSON.stringify({ releaseId, version: '0.1.0', gitSha: 'prodabc', buildTime: new Date().toISOString() }),
    );
    fs.writeFileSync(path.join(dir, 'web', 'index.html'), `<html>${releaseId}</html>`);
  }

  async function waitTask(env: string, taskId: string) {
    const start = Date.now();
    while (Date.now() - start < 45_000) {
      const res = await app.httpRequest().get(`/api/release/tasks/${taskId}?env=${env}`).set(auth());
      if (res.status === 200 && (res.body.data.status === 'success' || res.body.data.status === 'failed')) {
        return res.body.data as { status: string; error?: string | null };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`任务 ${taskId} 超时未终态`);
  }

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(CACHE_ROOT, 'lc-test-prod-'));
    baseDir = path.join(tempRoot, 'base').replace(/\\/g, '/');
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    process.env.LC_RUNTIME_ENV = 'production';
    process.env.RELEASE_BASE_DIR = baseDir;
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';
    process.env.DEPLOY_SECRET_KEY = 'prod-role-actions-test-secret';

    for (const id of [prod1, prod2, prodDel]) makeRelease('prod', id);
    makeRelease('test', 'rel-test-0001');
    const currentLink = path.join(baseDir, 'prod', 'current');
    fs.symlinkSync(
      path.join(baseDir, 'prod', 'releases', prod1),
      currentLink,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    fs.mkdirSync(path.join(baseDir, 'prod', 'backups'), { recursive: true });

    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  test('admin 在 production 角色下调用 publish/promote/跨机 switch/db-restore/bootstrap/跨环境 precheck 全部 403', async () => {
    expect((await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'prod' })).status).toBe(
      403,
    );
    expect(
      (
        await app.httpRequest().post('/api/release/promote').set(auth()).send({
          sourceEnv: 'test',
          targetEnv: 'prod',
          releaseId: 'rel-test-0001',
          confirmNoDbRollback: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/switch')
          .set(auth())
          .send({ envKey: 'test', releaseId: 'rel-test-0001', confirmNoDbRollback: true })
      ).status,
    ).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/db/restore')
          .set(auth())
          .send({ envKey: 'prod', backupFile: 'a.sql.gz', confirmDomain: 'x.example.com' })
      ).status,
    ).toBe(403);
    expect((await app.httpRequest().post('/api/release/precheck').set(auth()).send({ envKey: 'test' })).status).toBe(
      403,
    );
    expect((await app.httpRequest().get('/api/release/servers').set(auth())).status).toBe(403);
    expect((await app.httpRequest().post('/api/release/bootstrap').set(auth()).send({ envKey: 'prod' })).status).toBe(
      403,
    );

    // 本机环境 precheck 放开菜单权限即可执行本机环境检查，跨环境仍 403
    const localPre = await app.httpRequest().post('/api/release/precheck').set(auth()).send({ envKey: 'prod' });
    expect(localPre.status).toBe(200);
    expect(localPre.body.data.envKey).toBe('prod');
    expect(typeof localPre.body.data.ok).toBe('boolean');
    const systemdItems = localPre.body.data.items.filter((i: { key: string }) => i.key.startsWith('systemd'));
    expect(systemdItems.length).toBeGreaterThan(0);
    for (const item of systemdItems) {
      expect(item.level).toBe('warn');
      expect(item.detail).toBe('测试模式未探测真实 systemd 服务');
    }
    expect(localPre.body.data.ok).toBe(localPre.body.data.items.every((i: { level: string }) => i.level !== 'fail'));

    const me = await app.httpRequest().get('/api/auth/me').set(auth());
    expect(me.body.data.runtimeEnv).toBe('production');
  });

  test('本机 production 角色可切换本机 prod 非当前版本并在测试模式真实执行脚本（不重启真服务）', async () => {
    const res = await app
      .httpRequest()
      .post('/api/release/switch')
      .set(auth())
      .send({ envKey: 'prod', releaseId: prod2, confirmNoDbRollback: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const task = await waitTask('prod', res.body.data.taskId);
    expect(task.status, JSON.stringify(task)).toBe('success');
    const ov = await app.httpRequest().get('/api/release/overview?env=prod').set(auth());
    expect(ov.body.data.currentReleaseId).toBe(prod2);
  }, 60_000);

  test('本机 production 角色可物理删除本机非当前版本，但不可删本机当前版本', async () => {
    const ok = await app
      .httpRequest()
      .post('/api/release/versions/delete')
      .set(auth())
      .send({ envKey: 'prod', releaseIds: [prodDel] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(fs.existsSync(path.join(baseDir, 'prod', 'releases', prodDel))).toBe(false);
    const cur = await app
      .httpRequest()
      .post('/api/release/versions/delete')
      .set(auth())
      .send({ envKey: 'prod', releaseIds: [prod2] });
    expect(cur.status).toBe(400);
  });

  test('本机 production 角色 SSL 允许改本机 prod、跨环境 test 403', async () => {
    const dir = path.join(tempRoot, 'ssl');
    fs.mkdirSync(dir, { recursive: true });
    const cert = path.join(dir, 'c.pem');
    const key = path.join(dir, 'k.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '30',
        '-subj',
        '/CN=prod.example.com',
        '-addext',
        'subjectAltName=DNS:prod.example.com',
      ],
      { timeout: 30_000, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const certPem = fs.readFileSync(cert, 'utf8');
    const keyPem = fs.readFileSync(key, 'utf8');

    const cross = await app
      .httpRequest()
      .post('/api/release/ssl/apply')
      .set(auth())
      .send({ envKey: 'test', mode: 'manual', domain: 'prod.example.com', certPem, keyPem });
    expect(cross.status).toBe(403);

    const localOk = await app
      .httpRequest()
      .post('/api/release/ssl/apply')
      .set(auth())
      .send({ envKey: 'prod', mode: 'manual', domain: 'prod.example.com', certPem, keyPem });
    expect(localOk.status, JSON.stringify(localOk.body)).toBe(200);
    expect(localOk.body.data.certMeta.daysLeft).toBeGreaterThan(20);
    expect(fs.existsSync(path.join(stateRoot, '.test-ssl', 'prod', 'fullchain.pem'))).toBe(true);
    const metaFile = JSON.parse(fs.readFileSync(path.join(stateRoot, 'prod', 'ssl-meta.json'), 'utf8'));
    expect(metaFile.domain).toBe('prod.example.com');
    const ovAfterSsl = await app.httpRequest().get('/api/release/overview?env=prod').set(auth());
    expect(ovAfterSsl.body.data.domain).toBe('prod.example.com');

    const renewOwn = await app
      .httpRequest()
      .post('/api/release/ssl/renew')
      .set(auth())
      .send({ envKey: 'prod', domain: 'prod.example.com' });
    expect(renewOwn.status).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/ssl/renew')
          .set(auth())
          .send({ envKey: 'test', domain: 'prod.example.com' })
      ).status,
    ).toBe(403);

    expect((await app.httpRequest().get('/api/release/ssl/dns-check?env=test').set(auth())).status).toBe(403);
    const dnsLocal = await app.httpRequest().get('/api/release/ssl/dns-check?env=prod').set(auth());
    expect(dnsLocal.status).toBe(200);
    expect(dnsLocal.body.data.domain).toBe('prod.example.com');

    const pre = await app.httpRequest().get('/api/release/ssl/precheck?env=prod').set(auth());
    expect(pre.status).toBe(200);
    expect(pre.body.data.dnsCheck.domain).toBe('prod.example.com');
    expect(Array.isArray(pre.body.data.items)).toBe(true);
    expect(pre.body.data.certMeta).not.toBeNull();
    expect((await app.httpRequest().get('/api/release/ssl/precheck?env=test').set(auth())).status).toBe(403);
  }, 60_000);
});
