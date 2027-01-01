import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, SERVER_DIR } from '../helpers/database.ts';

const REPO_ROOT = path.resolve(SERVER_DIR, '..');
const CACHE_ROOT = path.join(REPO_ROOT, 'node_modules', '.cache');

interface VersionItem {
  id: string;
  packageDeleted: boolean;
  status: string;
  isCurrent: boolean;
}

interface OverviewDto {
  currentReleaseId: string | null;
  previousReleaseId: string | null;
  versions: VersionItem[];
  events: Array<Record<string, unknown>>;
}

describe('发布管理：切换/互斥/物理删除写接口（Seam A development 角色）', () => {
  let app: MockApplication;
  let adminToken = '';
  let tempRoot = '';
  let baseDir = '';
  let stateRoot = '';
  let releaseMenuId = 0;
  let menuOnlyToken = '';
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'LC_RUNTIME_ENV',
    'RELEASE_BASE_DIR',
    'RELEASE_STATE_ROOT',
    'RELEASE_TEST_MODE',
    'DEPLOY_SECRET_KEY',
  ];

  const ids = {
    v1: 'rel-00000001',
    v2: 'rel-00000002',
    v3: 'rel-00000003',
    delA: 'rel-00000004',
    delB: 'rel-00000005',
    keep: 'rel-00000006',
    prod1: 'rel-prod-0001',
  };

  function auth(token = adminToken) {
    return { Authorization: `Bearer ${token}` };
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
        gitSha: 'abc1234',
        dirty: false,
        buildTime: '2026-12-20T01:00:00.000Z',
        remark: `备注-${releaseId}`,
        sha256: 'a'.repeat(64),
        sizeBytes: 100,
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'web', 'version.json'),
      JSON.stringify({
        releaseId,
        version: '0.1.0',
        gitSha: 'abc1234',
        dirty: false,
        buildTime: '2026-12-20T01:00:00.000Z',
      }),
    );
    fs.writeFileSync(path.join(dir, 'web', 'index.html'), `<html>${releaseId}</html>`);
    fs.writeFileSync(path.join(dir, 'web', 'assets', `${releaseId}.js`), `console.log('${releaseId}');`);
    return dir;
  }

  function linkCurrent(envKey: string, releaseId: string) {
    const envDir = path.join(baseDir, envKey);
    const link = path.join(envDir, 'current');
    fs.rmSync(link, { force: true, recursive: true });
    fs.symlinkSync(path.join(envDir, 'releases', releaseId), link, process.platform === 'win32' ? 'junction' : 'dir');
  }

  async function overview(env: string): Promise<OverviewDto> {
    const res = await app.httpRequest().get(`/api/release/overview?env=${env}`).set(auth());
    expect(res.status).toBe(200);
    return res.body.data as OverviewDto;
  }

  async function waitTask(env: string, taskId: string, timeoutMs = 45_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await app.httpRequest().get(`/api/release/tasks/${taskId}?env=${env}`).set(auth());
      if (res.status === 200 && (res.body.data.status === 'success' || res.body.data.status === 'failed')) {
        return res.body.data as { status: string; error?: string | null };
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`任务 ${taskId} 在 ${timeoutMs}ms 内未到达终态`);
  }

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(CACHE_ROOT, 'lc-test-act-'));
    baseDir = path.join(tempRoot, 'base').replace(/\\/g, '/');
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    process.env.LC_RUNTIME_ENV = 'development';
    process.env.RELEASE_BASE_DIR = baseDir;
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';
    process.env.DEPLOY_SECRET_KEY = 'slice3-actions-test-secret';

    for (const id of [ids.v1, ids.v2, ids.v3, ids.delA, ids.delB, ids.keep]) makeRelease('test', id);
    makeRelease('prod', ids.prod1);
    linkCurrent('test', ids.v2);
    linkCurrent('prod', ids.prod1);

    // 备份/上传/外部哨兵目录
    fs.mkdirSync(path.join(baseDir, 'test', 'backups'), { recursive: true });
    fs.writeFileSync(path.join(baseDir, 'test', 'backups', 'sentinel-keep.sql.gz'), 'sentinel');
    fs.mkdirSync(path.join(baseDir, 'test', 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(baseDir, 'test', 'uploads', 'sentinel-upload.txt'), 'upload-sentinel');
    const outsideDir = path.join(baseDir, 'outside-sentinel');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'keep.txt'), 'do-not-delete');
    fs.symlinkSync(outsideDir, path.join(baseDir, 'test', 'releases', 'rel-symlink-001'), 'junction');

    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;

    const grantRes = await app.httpRequest().get('/api/roles/grant-options').set(auth());
    const node = (grantRes.body.data.tree as Array<{ code: string | null; children: Array<{ code: string }> }>).find(
      (item) => item.code === 'release-manage',
    )!;
    releaseMenuId = Number(node.children[0].code.split(':')[1]);

    const roleRes = await app
      .httpRequest()
      .post('/api/roles')
      .set(auth())
      .send({ name: '仅发布菜单无按钮', menuIds: [releaseMenuId] });
    await app
      .httpRequest()
      .post('/api/users')
      .set(auth())
      .send({
        username: 'release-menu-only',
        name: '仅菜单用户',
        password: 'menu-only-pass-123',
        roleIds: [roleRes.body.data.id],
      });
    menuOnlyToken = (await loginAs(app, 'release-menu-only', 'menu-only-pass-123')).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  test('版本切换与回退：异步 taskId、轮询终态、current 与台账更新、参数校验', async () => {
    const res = await app
      .httpRequest()
      .post('/api/release/switch')
      .set(auth())
      .send({ envKey: 'test', releaseId: ids.v3, confirmNoDbRollback: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    const taskId = res.body.data.taskId as string;
    expect(typeof taskId).toBe('string');

    const task = await waitTask('test', taskId);
    expect(task.status, JSON.stringify(task)).toBe('success');
    const ov = await overview('test');
    expect(ov.currentReleaseId).toBe(ids.v3);
    expect(ov.previousReleaseId, JSON.stringify(ov.events)).toBe(ids.v2);
    expect(ov.events.some((e) => e.action === 'switch' && e.status === 'success' && e.releaseId === ids.v3)).toBe(true);
    expect(fs.realpathSync(path.join(baseDir, 'test', 'current'))).toBe(
      fs.realpathSync(path.join(baseDir, 'test', 'releases', ids.v3)),
    );

    // 回退到 v2
    const back = await app
      .httpRequest()
      .post('/api/release/switch')
      .set(auth())
      .send({ envKey: 'test', releaseId: ids.v2, confirmNoDbRollback: true });
    expect(back.status).toBe(200);
    expect((await waitTask('test', back.body.data.taskId)).status).toBe('success');
    expect((await overview('test')).currentReleaseId).toBe(ids.v2);

    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/switch')
          .set(auth())
          .send({ envKey: 'test', releaseId: ids.v3, confirmNoDbRollback: false })
      ).status,
    ).toBe(400);
    expect(
      (await app.httpRequest().post('/api/release/switch').set(auth()).send({ envKey: 'test', releaseId: ids.v3 }))
        .status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/switch')
          .set(auth())
          .send({ envKey: 'test', releaseId: 'rel-not-exist-999', confirmNoDbRollback: true })
      ).status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/switch')
          .set(auth())
          .send({ envKey: 'test', releaseId: '../escape-99', confirmNoDbRollback: true })
      ).status,
    ).toBe(400);
  }, 90_000);

  test('同环境磁盘进行中任务互斥返回 409，清理后恢复可调用', async () => {
    const taskDir = path.join(stateRoot, 'test', 'tasks');
    fs.mkdirSync(taskDir, { recursive: true });
    const fakeTaskFile = path.join(taskDir, 'task-simulated-running.json');
    fs.writeFileSync(
      fakeTaskFile,
      JSON.stringify({
        taskId: 'task-simulated-running',
        envKey: 'test',
        action: 'switch',
        status: 'running',
        targetReleaseId: ids.v3,
        updatedAt: new Date().toISOString(),
      }),
    );
    try {
      const conflict = await app
        .httpRequest()
        .post('/api/release/switch')
        .set(auth())
        .send({ envKey: 'test', releaseId: ids.v1, confirmNoDbRollback: true });
      expect(conflict.status).toBe(409);
    } finally {
      fs.rmSync(fakeTaskFile, { force: true });
    }
    let ok = await app
      .httpRequest()
      .post('/api/release/switch')
      .set(auth())
      .send({ envKey: 'test', releaseId: ids.v1, confirmNoDbRollback: true });
    for (let i = 0; i < 10 && ok.status === 409; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      ok = await app
        .httpRequest()
        .post('/api/release/switch')
        .set(auth())
        .send({ envKey: 'test', releaseId: ids.v1, confirmNoDbRollback: true });
    }
    expect(ok.status).toBe(200);
    expect((await waitTask('test', ok.body.data.taskId)).status).toBe('success');
  }, 60_000);

  test('物理删除整批原子校验：当前版本/路径穿越/软链整批拒绝，合法批量删除且台账 packageDeleted', async () => {
    const currentBefore = (await overview('test')).currentReleaseId!;

    const mixed = await app
      .httpRequest()
      .post('/api/release/versions/delete')
      .set(auth())
      .send({ envKey: 'test', releaseIds: [ids.keep, currentBefore] });
    expect(mixed.status).toBe(400);
    expect(fs.existsSync(path.join(baseDir, 'test', 'releases', ids.keep))).toBe(true);

    for (const badIds of [['../outside'], [ids.keep, 'rel-symlink-001'], [ids.keep, ids.keep], []]) {
      const r = await app
        .httpRequest()
        .post('/api/release/versions/delete')
        .set(auth())
        .send({ envKey: 'test', releaseIds: badIds });
      expect(r.status).toBe(400);
    }
    expect(fs.existsSync(path.join(baseDir, 'outside-sentinel', 'keep.txt'))).toBe(true);
    expect(fs.existsSync(path.join(baseDir, 'test', 'releases', ids.keep))).toBe(true);

    const ok = await app
      .httpRequest()
      .post('/api/release/versions/delete')
      .set(auth())
      .send({ envKey: 'test', releaseIds: [ids.delA, ids.delB] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(fs.existsSync(path.join(baseDir, 'test', 'releases', ids.delA))).toBe(false);
    expect(fs.existsSync(path.join(baseDir, 'test', 'releases', ids.delB))).toBe(false);
    expect(fs.existsSync(path.join(baseDir, 'test', 'backups', 'sentinel-keep.sql.gz'))).toBe(true);
    expect(fs.existsSync(path.join(baseDir, 'test', 'uploads', 'sentinel-upload.txt'))).toBe(true);
    expect(fs.existsSync(path.join(baseDir, 'outside-sentinel', 'keep.txt'))).toBe(true);

    const ov = await overview('test');
    for (const id of [ids.delA, ids.delB]) {
      const item = ov.versions.find((v) => v.id === id);
      expect(item).toMatchObject({ packageDeleted: true, status: 'deleted' });
    }
    expect(ov.events.some((e) => e.action === 'delete' && Array.isArray(e.releaseIds))).toBe(true);
  });

  test('本地跨机转推 promote：复制不可变包到目标并切换，参数与归档清理校验', async () => {
    const targetDir = path.join(baseDir, 'prod', 'releases', ids.v1);
    expect(fs.existsSync(targetDir)).toBe(false);

    const res = await app.httpRequest().post('/api/release/promote').set(auth()).send({
      sourceEnv: 'test',
      targetEnv: 'prod',
      releaseId: ids.v1,
      confirmNoDbRollback: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const taskId = res.body.data.taskId as string;
    const task = await waitTask('prod', taskId);
    expect(task.status, JSON.stringify(task)).toBe('success');

    const srcMeta = fs.readFileSync(path.join(baseDir, 'test', 'releases', ids.v1, 'release-meta.json'), 'utf8');
    const dstMeta = fs.readFileSync(path.join(targetDir, 'release-meta.json'), 'utf8');
    expect(dstMeta).toBe(srcMeta);
    const prodOv = await overview('prod');
    expect(prodOv.currentReleaseId).toBe(ids.v1);
    expect(prodOv.events.some((e) => e.action === 'promote' && e.status === 'success')).toBe(true);

    // 任务查询缺省 env 时按本地 job 自动定位目标环境
    const noEnvTask = await app.httpRequest().get(`/api/release/tasks/${taskId}`).set(auth());
    expect(noEnvTask.status).toBe(200);
    expect(noEnvTask.body.data.status).toBe('success');

    // 开发端不留临时归档包或任务构建目录
    const workDir = path.join(REPO_ROOT, 'node_modules', '.cache', 'lc-deploy-jobs', taskId);
    expect(fs.existsSync(workDir)).toBe(false);

    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'test', targetEnv: 'test', releaseId: ids.v1, confirmNoDbRollback: true })
      ).status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: ids.v1 })
      ).status,
    ).toBe(400);

    // 目标已留存同一包时再次 promote 也走 promote 流程且不报错
    const again = await app.httpRequest().post('/api/release/promote').set(auth()).send({
      sourceEnv: 'test',
      targetEnv: 'prod',
      releaseId: ids.v1,
      confirmNoDbRollback: true,
    });
    expect(again.status).toBe(200);
    expect((await waitTask('prod', again.body.data.taskId)).status).toBe('success');

    // publish 参数校验同步 400（不触发真实构建）
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/publish')
          .set(auth())
          .send({ envKey: 'test', remark: 'x'.repeat(121) })
      ).status,
    ).toBe(400);
    expect((await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'bad' })).status).toBe(400);
  }, 90_000);

  test('SSL manual 应用：Node crypto 公钥/SAN/有效期校验、元数据入库无私钥、错误分支与 DNS 检查', async () => {
    const fixtureDir = path.join(tempRoot, 'ssl-fixtures');
    fs.mkdirSync(fixtureDir, { recursive: true });
    const certPath = path.join(fixtureDir, 'leaf.pem');
    const keyPath = path.join(fixtureDir, 'leaf.key');
    const otherCertPath = path.join(fixtureDir, 'other.pem');
    const otherKeyPath = path.join(fixtureDir, 'other.key');
    const opensslBase = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30'];
    execFileSync(
      'openssl',
      [
        ...opensslBase,
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-subj',
        '/CN=test.example.com',
        '-addext',
        'subjectAltName=DNS:test.example.com',
      ],
      { timeout: 30_000, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    execFileSync(
      'openssl',
      [
        ...opensslBase,
        '-keyout',
        otherKeyPath,
        '-out',
        otherCertPath,
        '-subj',
        '/CN=other.example.com',
        '-addext',
        'subjectAltName=DNS:other.example.com',
      ],
      { timeout: 30_000, stdio: ['ignore', 'ignore', 'pipe'] },
    );

    const certPem = fs.readFileSync(certPath, 'utf8');
    const keyPem = fs.readFileSync(keyPath, 'utf8');
    const ok = await app.httpRequest().post('/api/release/ssl/apply').set(auth()).send({
      envKey: 'test',
      mode: 'manual',
      domain: 'test.example.com',
      certPem,
      keyPem,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.ok).toBe(true);
    expect(ok.body.data.certMeta).toMatchObject({ mode: 'manual' });
    expect(ok.body.data.certMeta.issuer).toBeTruthy();
    expect(ok.body.data.certMeta.expireAt).toBeTruthy();
    expect(ok.body.data.certMeta.daysLeft).toBeGreaterThanOrEqual(28);
    expect(ok.body.data.certMeta.fingerprint).toBeTruthy();
    expect(JSON.stringify(ok.body.data)).not.toContain('PRIVATE KEY');

    const rows = await queryRows<{ domain: string; ssl_mode: string; cert_meta: unknown }>(
      "SELECT domain, ssl_mode, cert_meta FROM sys_deploy_env WHERE env_key = 'test'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].domain).toBe('test.example.com');
    expect(rows[0].ssl_mode).toBe('manual');
    const certMetaText = typeof rows[0].cert_meta === 'string' ? rows[0].cert_meta : JSON.stringify(rows[0].cert_meta);
    expect(certMetaText).not.toContain('PRIVATE KEY');
    expect(certMetaText).not.toContain('BEGIN CERTIFICATE');
    expect(certMetaText).toContain('fingerprint');

    const sslDir = path.join(stateRoot, '.test-ssl', 'test');
    expect(fs.readFileSync(path.join(sslDir, 'fullchain.pem'), 'utf8')).toBe(certPem);
    expect(fs.readFileSync(path.join(sslDir, 'privkey.pem'), 'utf8')).toBe(keyPem);
    const metaJson = JSON.parse(fs.readFileSync(path.join(stateRoot, 'test', 'ssl-meta.json'), 'utf8'));
    expect(metaJson).toMatchObject({ domain: 'test.example.com', sslMode: 'manual' });
    const ovSsl = await overview('test');
    expect((ovSsl as unknown as { domain: string; certMeta: Record<string, unknown> }).domain).toBe('test.example.com');

    // 剩余有效期 <24h 证书预检直接 400，不落证书文件
    const shortCert = path.join(fixtureDir, 'short.pem');
    const shortKey = path.join(fixtureDir, 'short.key');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        shortKey,
        '-out',
        shortCert,
        '-days',
        '1',
        '-subj',
        '/CN=test.example.com',
        '-addext',
        'subjectAltName=DNS:test.example.com',
      ],
      { timeout: 30_000, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const shortApply = await app
      .httpRequest()
      .post('/api/release/ssl/apply')
      .set(auth())
      .send({
        envKey: 'test',
        mode: 'manual',
        domain: 'test.example.com',
        certPem: fs.readFileSync(shortCert, 'utf8'),
        keyPem: fs.readFileSync(shortKey, 'utf8'),
      });
    expect(shortApply.status).toBe(400);
    expect(shortApply.body.message).toContain('24');

    const badDomain = await app.httpRequest().post('/api/release/ssl/apply').set(auth()).send({
      envKey: 'test',
      mode: 'manual',
      domain: 'test.example.com"; ',
      certPem,
      keyPem,
    });
    expect(badDomain.status).toBe(400);

    const wrongSan = await app
      .httpRequest()
      .post('/api/release/ssl/apply')
      .set(auth())
      .send({
        envKey: 'test',
        mode: 'manual',
        domain: 'test.example.com',
        certPem: fs.readFileSync(otherCertPath, 'utf8'),
        keyPem: fs.readFileSync(otherKeyPath, 'utf8'),
      });
    expect(wrongSan.status).toBe(400);
    expect(wrongSan.body.message).toContain('域名');

    const wrongKeyPem = crypto
      .generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' });
    const misKey = await app.httpRequest().post('/api/release/ssl/apply').set(auth()).send({
      envKey: 'test',
      mode: 'manual',
      domain: 'test.example.com',
      certPem,
      keyPem: wrongKeyPem,
    });
    expect(misKey.status).toBe(400);
    expect(misKey.body.message).toContain('不匹配');

    const certbotTest = await app.httpRequest().post('/api/release/ssl/apply').set(auth()).send({
      envKey: 'test',
      mode: 'certbot',
      domain: 'test.example.com',
    });
    expect(certbotTest.status).toBe(400);

    const dns = await app.httpRequest().get('/api/release/ssl/dns-check?env=test').set(auth());
    expect(dns.status).toBe(200);
    expect(dns.body.data.domain).toBe('test.example.com');
    expect(Array.isArray(dns.body.data.resolvedIps)).toBe(true);
    expect(typeof dns.body.data.matched).toBe('boolean');
  }, 90_000);

  test('备份下载/删除与数据库恢复/环境预检（测试模式绝不触碰测试库数据）', async () => {
    const backupDir = path.join(baseDir, 'test', 'backups');
    const sqlContent = Buffer.from('CREATE TABLE demo_backup_check (id INT);\n');
    fs.writeFileSync(path.join(backupDir, 'manual-backup.sql'), sqlContent);
    fs.writeFileSync(path.join(backupDir, 'restore-source.sql.gz'), zlib.gzipSync('SELECT 1;\n'));
    fs.writeFileSync(path.join(backupDir, 'to-delete.sql.gz'), zlib.gzipSync('SELECT 2;\n'));

    const dl = await app.httpRequest().get('/api/release/backups/download?env=test&file=manual-backup.sql').set(auth());
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toContain('attachment');
    expect(dl.headers['content-disposition']).toContain('manual-backup.sql');
    const bodyBuf = Buffer.isBuffer(dl.body) && dl.body.length > 0 ? dl.body : Buffer.from(dl.text || '');
    expect(Buffer.compare(bodyBuf, sqlContent)).toBe(0);

    expect(
      (await app.httpRequest().get('/api/release/backups/download?env=test&file=../../outside').set(auth())).status,
    ).toBe(400);
    expect(
      (await app.httpRequest().get('/api/release/backups/download?env=test&file=missing.sql').set(auth())).status,
    ).toBe(404);

    const precheck = await app.httpRequest().post('/api/release/precheck').set(auth()).send({ envKey: 'test' });
    expect(precheck.status).toBe(200);
    expect(precheck.body.data.envKey).toBe('test');
    expect(typeof precheck.body.data.ok).toBe('boolean');
    expect(precheck.body.data.items.length).toBeGreaterThanOrEqual(5);
    expect(precheck.body.data.items[0]).toHaveProperty('level');
    const systemdItems = precheck.body.data.items.filter((i: { key: string }) => i.key.startsWith('systemd'));
    expect(systemdItems.length).toBeGreaterThan(0);
    for (const item of systemdItems) {
      expect(item.level).toBe('warn');
      expect(item.detail).toBe('测试模式未探测真实 systemd 服务');
    }
    expect(precheck.body.data.ok).toBe(precheck.body.data.items.every((i: { level: string }) => i.level !== 'fail'));

    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/db/restore')
          .set(auth())
          .send({ envKey: 'test', backupFile: 'restore-source.sql.gz', confirmDomain: 'wrong.example.com' })
      ).status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/db/restore')
          .set(auth())
          .send({ envKey: 'test', backupFile: '../restore-source.sql.gz', confirmDomain: 'test.example.com' })
      ).status,
    ).toBe(400);

    const ctxBefore = await app.httpRequest().get('/api/release/context').set(auth());
    const domainNow = ctxBefore.body.data.envs.find((e: { envKey: string }) => e.envKey === 'test').domain as string;
    const restore = await app.httpRequest().post('/api/release/db/restore').set(auth()).send({
      envKey: 'test',
      backupFile: 'restore-source.sql.gz',
      confirmDomain: domainNow,
    });
    expect(restore.status, JSON.stringify(restore.body)).toBe(200);
    const taskId = restore.body.data.taskId as string;
    const task = await waitTask('test', taskId);
    expect(task.status, JSON.stringify(task)).toBe('success');
    const ov = await overview('test');
    expect(ov.events.some((e) => e.action === 'db-restore' && e.status === 'success')).toBe(true);
    expect(fs.readdirSync(backupDir).some((f) => f.includes(taskId))).toBe(true);
    const userCount = await queryRows<{ c: number }>('SELECT COUNT(*) AS c FROM sys_user');
    expect(Number(userCount[0].c)).toBeGreaterThan(0);

    const del = await app
      .httpRequest()
      .post('/api/release/backups/delete')
      .set(auth())
      .send({ envKey: 'test', files: ['to-delete.sql.gz'] });
    expect(del.status).toBe(200);
    expect(del.body.data.deletedCount).toBe(1);
    expect(fs.existsSync(path.join(backupDir, 'to-delete.sql.gz'))).toBe(false);
    expect(fs.existsSync(path.join(backupDir, 'manual-backup.sql'))).toBe(true);
    expect(fs.existsSync(path.join(baseDir, 'test', 'releases', ids.v2))).toBe(true);

    const delBad = await app
      .httpRequest()
      .post('/api/release/backups/delete')
      .set(auth())
      .send({ envKey: 'test', files: ['manual-backup.sql', 'nonexistent.sql'] });
    expect(delBad.status).toBe(400);
    expect(fs.existsSync(path.join(backupDir, 'manual-backup.sql'))).toBe(true);
  }, 90_000);

  test('仅菜单无按钮权限：switch/delete/ssl/publish/promote/precheck/restore/backup 均 403', async () => {
    for (const [url, body] of [
      ['/api/release/switch', { envKey: 'test', releaseId: ids.v3, confirmNoDbRollback: true }],
      ['/api/release/versions/delete', { envKey: 'test', releaseIds: [ids.delA] }],
      ['/api/release/ssl/apply', { envKey: 'test', mode: 'manual', domain: 'test.example.com' }],
      ['/api/release/publish', { envKey: 'test' }],
    ] as const) {
      const res = await app.httpRequest().post(url).set(auth(menuOnlyToken)).send(body);
      expect(res.status, url).toBe(403);
    }
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth(menuOnlyToken))
          .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: ids.v1, confirmNoDbRollback: true })
      ).status,
    ).toBe(403);
    expect(
      (await app.httpRequest().post('/api/release/precheck').set(auth(menuOnlyToken)).send({ envKey: 'test' })).status,
    ).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/db/restore')
          .set(auth(menuOnlyToken))
          .send({ envKey: 'test', backupFile: 'manual-backup.sql', confirmDomain: 'test.example.com' })
      ).status,
    ).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .get('/api/release/backups/download?env=test&file=manual-backup.sql')
          .set(auth(menuOnlyToken))
      ).status,
    ).toBe(403);
    expect((await app.httpRequest().get('/api/release/servers').set(auth(menuOnlyToken))).status).toBe(403);
    expect(
      (await app.httpRequest().post('/api/release/ssl/renew').set(auth(menuOnlyToken)).send({ envKey: 'test' })).status,
    ).toBe(403);
    expect(
      (await app.httpRequest().post('/api/release/bootstrap').set(auth(menuOnlyToken)).send({ envKey: 'test' })).status,
    ).toBe(403);
    expect((await app.httpRequest().get('/api/release/ssl/precheck?env=test').set(auth(menuOnlyToken))).status).toBe(
      200,
    );
  });

  test('磁盘阈值与 packagePath 同步 400（不产生任务）、版本删除互斥 409 与任务磁盘权威', async () => {
    const jobsBefore = await queryRows<{ c: number }>('SELECT COUNT(*) AS c FROM sys_deploy_job');
    const prevMin = app.config.release.minFreeBytes;
    try {
      app.config.release.minFreeBytes = 10 ** 15;
      const lowDisk = await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'test' });
      expect(lowDisk.status).toBe(400);
      expect(lowDisk.body.message).toContain('磁盘剩余空间不足');
    } finally {
      app.config.release.minFreeBytes = prevMin;
    }
    const externalPkg = await app
      .httpRequest()
      .post('/api/release/publish')
      .set(auth())
      .send({ envKey: 'test', packagePath: 'C:/packages/demo.tar.gz' });
    expect(externalPkg.status).toBe(400);
    expect(externalPkg.body.message).toContain('packagePath');
    const jobsAfter = await queryRows<{ c: number }>('SELECT COUNT(*) AS c FROM sys_deploy_job');
    expect(Number(jobsAfter[0].c)).toBe(Number(jobsBefore[0].c));

    // version-delete wrapper 活跃任务引用互斥 409
    const lockTarget = 'rel-lock-del-01';
    makeRelease('test', lockTarget);
    const taskDir = path.join(stateRoot, 'test', 'tasks');
    fs.mkdirSync(taskDir, { recursive: true });
    const lockTaskFile = path.join(taskDir, 'task-del-lock-001.json');
    fs.writeFileSync(
      lockTaskFile,
      JSON.stringify({
        taskId: 'task-del-lock-001',
        envKey: 'test',
        action: 'switch',
        status: 'running',
        releaseId: lockTarget,
        targetReleaseId: lockTarget,
        updatedAt: new Date().toISOString(),
      }),
    );
    try {
      const conflict = await app
        .httpRequest()
        .post('/api/release/versions/delete')
        .set(auth())
        .send({ envKey: 'test', releaseIds: [lockTarget] });
      expect(conflict.status).toBe(409);
      expect(fs.existsSync(path.join(baseDir, 'test', 'releases', lockTarget))).toBe(true);
    } finally {
      fs.rmSync(lockTaskFile, { force: true });
    }
    const okDel = await app
      .httpRequest()
      .post('/api/release/versions/delete')
      .set(auth())
      .send({ envKey: 'test', releaseIds: [lockTarget] });
    expect(okDel.status, JSON.stringify(okDel.body)).toBe(200);
    expect(okDel.body.data.deletedCount).toBe(1);

    // GET /tasks/:taskId 磁盘 task JSON 优先于陈旧 DB，并顺带回写 DB；DB success 不被磁盘非 success 回退
    const prioId = 'task-disk-prio-001';
    await app.httpRequest().get(`/api/release/tasks/${prioId}?env=test`).set(auth()); // 404 不影响后续
    fs.writeFileSync(
      path.join(taskDir, `${prioId}.json`),
      JSON.stringify({
        taskId: prioId,
        envKey: 'test',
        action: 'switch',
        status: 'success',
        step: 'done',
        progress: 100,
        logs: ['disk success'],
      }),
    );
    await executeSql(
      "INSERT INTO sys_deploy_job (task_id, env_key, action, status, step, progress, operator, created_at, updated_at) VALUES (?, 'test', 'switch', 'running', 'apply', 50, 'admin', NOW(), NOW()) ON DUPLICATE KEY UPDATE status = 'running'",
      [prioId],
    );
    const prioRes = await app.httpRequest().get(`/api/release/tasks/${prioId}?env=test`).set(auth());
    expect(prioRes.status).toBe(200);
    expect(prioRes.body.data.status).toBe('success');
    const syncedRows = await queryRows<{ status: string }>('SELECT status FROM sys_deploy_job WHERE task_id = ?', [
      prioId,
    ]);
    expect(syncedRows[0].status).toBe('success');

    const noregId = 'task-noregress-001';
    await executeSql(
      "INSERT INTO sys_deploy_job (task_id, env_key, action, status, step, progress, operator, created_at, updated_at) VALUES (?, 'test', 'switch', 'success', 'done', 100, 'admin', NOW(), NOW())",
      [noregId],
    );
    fs.writeFileSync(
      path.join(taskDir, `${noregId}.json`),
      JSON.stringify({
        taskId: noregId,
        envKey: 'test',
        action: 'switch',
        status: 'failed',
        step: 'apply',
        progress: 100,
        error: 'stale failure',
        logs: [],
      }),
    );
    const noregRes = await app.httpRequest().get(`/api/release/tasks/${noregId}?env=test`).set(auth());
    expect(noregRes.status).toBe(200);
    const stillSuccess = await queryRows<{ status: string }>('SELECT status FROM sys_deploy_job WHERE task_id = ?', [
      noregId,
    ]);
    expect(stillSuccess[0].status).toBe('success');
  }, 60_000);

  test('发布版本号：context 返回 defaultVersion 读取根 package.json；publish 校验 version 并缺省回退', async () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string };
    const ctxRoot = await app.httpRequest().get('/api/release/context').set(auth());
    expect(ctxRoot.status).toBe(200);
    expect(ctxRoot.body.data.defaultVersion).toBe(rootPkg.version);

    const fixtureRoot = path.join(tempRoot, 'version-fixture-root');
    fs.mkdirSync(fixtureRoot, { recursive: true });
    fs.writeFileSync(
      path.join(fixtureRoot, 'package.json'),
      JSON.stringify({ name: 'version-fixture', version: '3.4.5-beta.1' }),
    );
    const prevPackageRoot = app.config.release.packageRoot;
    app.config.release.packageRoot = fixtureRoot;
    try {
      const ctxFixture = await app.httpRequest().get('/api/release/context').set(auth());
      expect(ctxFixture.status).toBe(200);
      expect(ctxFixture.body.data.defaultVersion).toBe('3.4.5-beta.1');
    } finally {
      app.config.release.packageRoot = prevPackageRoot;
    }

    const jobsBefore = await queryRows<{ c: number }>('SELECT COUNT(*) AS c FROM sys_deploy_job');
    const invalidVersions: unknown[] = [
      '',
      '   ',
      '1.0',
      'v0.2.0',
      '01.2.3',
      '0.2.0+build',
      '0.2.0-beta.',
      'a'.repeat(51),
      123,
    ];
    for (const version of invalidVersions) {
      const res = await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'test', version });
      expect(res.status, JSON.stringify(version)).toBe(400);
      expect(res.body.message).toContain('版本号');
    }

    const prevMin = app.config.release.minFreeBytes;
    try {
      app.config.release.minFreeBytes = 10 ** 15;
      const explicit = await app
        .httpRequest()
        .post('/api/release/publish')
        .set(auth())
        .send({ envKey: 'test', version: '1.2.3-beta.1' });
      expect(explicit.status).toBe(400);
      expect(explicit.body.message).toContain('磁盘剩余空间不足');

      const fallback = await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'test' });
      expect(fallback.status).toBe(400);
      expect(fallback.body.message).toContain('磁盘剩余空间不足');

      const emptyRoot = path.join(tempRoot, 'version-empty-root');
      fs.mkdirSync(emptyRoot, { recursive: true });
      app.config.release.packageRoot = emptyRoot;
      const missing = await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'test' });
      expect(missing.status).toBe(400);
      expect(missing.body.message).toContain('package.json');
    } finally {
      app.config.release.minFreeBytes = prevMin;
      app.config.release.packageRoot = prevPackageRoot;
    }
    const jobsAfter = await queryRows<{ c: number }>('SELECT COUNT(*) AS c FROM sys_deploy_job');
    expect(Number(jobsAfter[0].c)).toBe(Number(jobsBefore[0].c));
  });

  test('SSL renew/ssl-precheck/bootstrap 契约：测试模式续期 400、bootstrap 缺 serverId 400、测试模式模拟成功且 action 保留', async () => {
    const renew = await app.httpRequest().post('/api/release/ssl/renew').set(auth()).send({
      envKey: 'test',
      domain: 'test.example.com',
    });
    expect(renew.status).toBe(400);

    // 先确保 prod 解绑后缺 serverId 返回 400
    await app.httpRequest().put('/api/release/envs/prod').set(auth()).send({ serverId: null });
    const unbound = await app.httpRequest().post('/api/release/bootstrap').set(auth()).send({ envKey: 'prod' });
    expect(unbound.status).toBe(400);
    expect(unbound.body.message).toContain('请先配置目标服务器 SSH 连接');

    const srv = await app.httpRequest().post('/api/release/servers').set(auth()).send({
      name: 'bootstrap 测试目标',
      host: '127.0.0.1',
      sshPort: 1,
      authType: 'password',
      secret: 'not-used-in-test-mode',
    });
    expect(srv.status).toBe(200);
    const serverId = srv.body.data.id as number;
    try {
      const boot = await app
        .httpRequest()
        .post('/api/release/bootstrap')
        .set(auth())
        .send({ envKey: 'test', serverId });
      expect(boot.status, JSON.stringify(boot.body)).toBe(200);
      const taskId = boot.body.data.taskId as string;
      const task = (await waitTask('test', taskId, 40_000)) as { status: string; error?: string | null };
      expect(task.status, JSON.stringify(task)).toBe('success');
      const jobRows = await queryRows<{ action: string; status: string }>(
        'SELECT action, status FROM sys_deploy_job WHERE task_id = ?',
        [taskId],
      );
      expect(jobRows[0]).toMatchObject({ action: 'bootstrap', status: 'success' });
      const rawTask = JSON.parse(fs.readFileSync(path.join(stateRoot, 'test', 'tasks', `${taskId}.json`), 'utf8'));
      expect(rawTask.action).toBe('bootstrap');
      expect(rawTask.summary?.testMode).toBe(true);
    } finally {
      await app.httpRequest().delete(`/api/release/servers/${serverId}`).set(auth());
    }
  }, 90_000);
});
