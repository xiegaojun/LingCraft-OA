import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import {
  closeTestApp,
  createTestApp,
  executeSql,
  queryRows,
  resetRbacFixtures,
  SERVER_DIR,
} from '../helpers/database.ts';

const RELEASE_ACTIONS = ['publish', 'switchVersion', 'deleteVersion', 'manageSsl', 'configServer', 'syncData'] as const;

interface FixedButtonNode {
  code: string;
  label: string;
  configId: number;
}

interface ServerDto {
  id: number;
  name: string;
  host: string;
  sshPort: number;
  username: string;
  authType: string;
  hasSecret: boolean;
  secretStatus: string;
  hostKeyFingerprint: string | null;
  remark: string;
}

interface VersionItem {
  id: string;
  isCurrent: boolean;
  isPrevious: boolean;
  packageDeleted: boolean;
  status: string;
  sizeBytes: number;
  exclusiveBytes: number;
}

interface OverviewDto {
  envKey: string;
  reachable: boolean;
  currentReleaseId: string | null;
  previousReleaseId: string | null;
  versions: VersionItem[];
  events: Array<Record<string, unknown> & { packageDeleted?: boolean }>;
  serverStats: {
    diskTotalBytes: number | null;
    diskFreeBytes: number | null;
    memTotalBytes: number;
    memUsedBytes: number;
    swapTotalBytes: number | null;
    swapFreeBytes: number | null;
  } | null;
  backups: Array<{ file: string; sizeBytes: number }>;
  domain: string;
  sslMode: string;
  certMeta: Record<string, unknown> | null;
  dbName?: string | null;
}

describe('发布管理：内置菜单、固定按钮、服务器加密配置与只读台账（Seam A，development 角色）', () => {
  let app: MockApplication;
  let adminToken: string;
  let releaseMenuId = 0;
  const releaseButtonConfigs: Record<string, number> = {};
  let baseDir = '';
  let stateRoot = '';
  let tempRoot = '';
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'LC_RUNTIME_ENV',
    'RELEASE_BASE_DIR',
    'RELEASE_STATE_ROOT',
    'RELEASE_TEST_MODE',
    'DEPLOY_SECRET_KEY',
  ];

  function auth(token = adminToken) {
    return { Authorization: `Bearer ${token}` };
  }

  function writeSymlink(target: string, linkPath: string) {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  }

  function makeRelease(envKey: string, releaseId: string, gitSha: string) {
    const dir = path.join(baseDir, envKey, 'releases', releaseId);
    fs.mkdirSync(path.join(dir, 'web'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'release-meta.json'),
      JSON.stringify({
        releaseId,
        version: '0.1.0',
        gitSha,
        dirty: false,
        buildTime: '2026-12-20T01:00:00.000Z',
        remark: `备注-${releaseId}`,
        sha256: 'a'.repeat(64),
        sizeBytes: 100,
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'web', 'version.json'),
      JSON.stringify({ releaseId, version: '0.1.0', gitSha, dirty: false, buildTime: '2026-12-20T01:00:00.000Z' }),
    );
    fs.writeFileSync(path.join(dir, 'web', 'index.html'), `<html>${releaseId}</html>`);
    return dir;
  }

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-release-s2-'));
    baseDir = path.join(tempRoot, 'base').replace(/\\/g, '/');
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    process.env.LC_RUNTIME_ENV = 'development';
    process.env.RELEASE_BASE_DIR = baseDir;
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';
    process.env.DEPLOY_SECRET_KEY = 'slice2-test-deploy-secret-key';

    // test 环境版本目录夹具：r1（上一版本）、r2（当前运行）、r3（未上线留存包）与已物理删除的 old 版本
    const r1 = '20261220-101010-aaaa111';
    const r2 = '20261221-101010-bbbb222';
    const r3 = '20261222-101010-cccc333';
    const deletedId = '20261219-101010-dddd444';
    makeRelease('test', r1, 'aaaa111');
    makeRelease('test', r2, 'bbbb222');
    makeRelease('test', r3, 'cccc333');
    makeRelease('prod', '20261218-101010-prod001', 'prod001');

    const testEnvDir = path.join(baseDir, 'test');
    writeSymlink(path.join(testEnvDir, 'releases', r2), path.join(testEnvDir, 'current'));
    const prodEnvDir = path.join(baseDir, 'prod');
    writeSymlink(path.join(prodEnvDir, 'releases', '20261218-101010-prod001'), path.join(prodEnvDir, 'current'));

    const stateTestDir = path.join(stateRoot, 'test');
    fs.mkdirSync(path.join(stateTestDir, 'tasks'), { recursive: true });
    const events = [
      {
        id: 'e-1',
        time: '2026-12-20T10:10:00.000Z',
        envKey: 'test',
        action: 'publish',
        actionLabel: '版本发布',
        releaseId: r1,
        previousReleaseId: null,
        operator: 'admin',
        status: 'success',
      },
      {
        id: 'e-2',
        time: '2026-12-21T10:10:00.000Z',
        envKey: 'test',
        action: 'switch',
        actionLabel: '版本切换',
        releaseId: r2,
        previousReleaseId: r1,
        operator: 'admin',
        status: 'success',
      },
      {
        id: 'e-3',
        time: '2026-12-22T11:00:00.000Z',
        envKey: 'test',
        action: 'delete',
        actionLabel: '物理删除',
        releaseId: null,
        releaseIds: [deletedId],
        operator: 'admin',
        status: 'success',
      },
    ];
    fs.writeFileSync(
      path.join(stateTestDir, 'events.jsonl'),
      [...events.map((item) => JSON.stringify(item)), '{bad-json-line'].join('\n') + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(stateTestDir, 'tasks', 'task-abc12345.json'),
      JSON.stringify({
        taskId: 'task-abc12345',
        envKey: 'test',
        action: 'switch',
        status: 'success',
        step: 'done',
        progress: 100,
        logs: ['step ok'],
        error: null,
      }),
    );
    const backupDir = path.join(testEnvDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'db-test-20261222110000-task-abc.sql.gz'), Buffer.from('fake-gzip-content'));

    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const grantRes = await app.httpRequest().get('/api/roles/grant-options').set(auth());
    expect(grantRes.status).toBe(200);
    const node = (grantRes.body.data.tree as Array<{ code: string | null; children: FixedButtonNode[] }>).find(
      (item) => item.code === 'release-manage',
    );
    if (node) {
      releaseMenuId = node.children[0] ? Number(node.children[0].code.split(':')[1]) : 0;
      for (const child of node.children) {
        const action = child.code.split(':').pop()!;
        releaseButtonConfigs[action] = child.configId;
      }
    }
  });

  afterAll(async () => {
    await closeTestApp(app);
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('第 14 个内置菜单与 6 个固定按钮：种子、不可删除、权限码与 /api/auth/me runtimeEnv', async () => {
    expect(releaseMenuId).toBeGreaterThan(0);
    const mineRes = await app.httpRequest().get('/api/menus/mine').set(auth());
    expect(mineRes.status).toBe(200);
    const releaseMenu = mineRes.body.data.find((m: { code: string }) => m.code === 'release-manage');
    expect(releaseMenu).toMatchObject({
      name: '发布管理',
      code: 'release-manage',
      isBuiltin: true,
      contentType: 'builtin',
      sort: 50,
      iconType: 'svg',
      icon: 'release',
    });

    const delRes = await app.httpRequest().delete(`/api/menus/${releaseMenu.id}`).set(auth());
    expect(delRes.status).toBe(400);

    const meRes = await app.httpRequest().get('/api/auth/me').set(auth());
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.runtimeEnv).toBe('development');
    expect(meRes.body.data.menuCodes).toContain('release-manage');
    const buttonCodes = meRes.body.data.buttonCodes as string[];
    for (const action of RELEASE_ACTIONS) {
      expect(buttonCodes).toContain(`menu:${releaseMenuId}:${action}`);
      expect(releaseButtonConfigs[action]).toBeGreaterThan(0);
    }

    const loginRes = await app.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' });
    expect(loginRes.body.data.user.runtimeEnv).toBe('development');
  });

  test('配置 LC_RUNTIME_ENV 非法值在 config 阶段 fail-fast 抛错，缺省回退 development', () => {
    const script = `
      import('./config/config.default.ts').then((m) => {
        const cfg = m.default({ name: 'app', baseDir: process.cwd(), env: 'unittest', root: process.cwd() });
        if (process.env.EXPECT_FAIL === '1') { console.error('should have thrown'); process.exit(9); }
        console.log(cfg.release.runtimeEnv);
      }).catch((err) => { console.log('THREW:' + err.message); });
    `;
    const bad = spawnSync(process.execPath, ['--import', '@oxc-node/core/register', '-e', script], {
      cwd: SERVER_DIR,
      encoding: 'utf8',
      env: { ...process.env, LC_RUNTIME_ENV: 'staging', EXPECT_FAIL: '1' },
    });
    expect(bad.stdout).toContain('THREW:');
    const ok = spawnSync(process.execPath, ['--import', '@oxc-node/core/register', '-e', script], {
      cwd: SERVER_DIR,
      encoding: 'utf8',
      env: { ...process.env, LC_RUNTIME_ENV: '' },
    });
    expect(ok.stdout.trim()).toBe('development');
  });

  test('菜单权限与按钮权限分离：仅菜单权限可读 overview 但不能改服务器配置', async () => {
    const roleRes = await app
      .httpRequest()
      .post('/api/roles')
      .set(auth())
      .send({
        name: '发布只读角色',
        menuIds: [releaseMenuId],
      });
    expect(roleRes.status).toBe(200);
    const userRes = await app
      .httpRequest()
      .post('/api/users')
      .set(auth())
      .send({
        username: 'release-viewer',
        name: '发布查看员',
        password: 'viewer-pass-123',
        roleIds: [roleRes.body.data.id],
      });
    expect(userRes.status).toBe(200);
    const token = (await loginAs(app, 'release-viewer', 'viewer-pass-123')).token;

    expect((await app.httpRequest().get('/api/release/context').set(auth(token))).status).toBe(200);
    // GET /servers 需要 configServer 按钮 + development 角色：仅菜单权限返回 403
    expect((await app.httpRequest().get('/api/release/servers').set(auth(token))).status).toBe(403);
    const overviewRes = await app.httpRequest().get('/api/release/overview?env=test').set(auth(token));
    expect(overviewRes.status).toBe(200);
    expect((await app.httpRequest().get('/api/release/aggregate-versions').set(auth(token))).status).toBe(200);

    const createDenied = await app.httpRequest().post('/api/release/servers').set(auth(token)).send({
      name: '目标机',
      host: '192.0.2.20',
      authType: 'key',
    });
    expect(createDenied.status).toBe(403);
    expect(
      (await app.httpRequest().put('/api/release/envs/test').set(auth(token)).send({ backendPort: 7011 })).status,
    ).toBe(403);
    // PUT envs 携带 domain/sslMode 一律 400 引导走 /ssl/apply（即使无 manageSsl 权限）
    expect(
      (await app.httpRequest().put('/api/release/envs/test').set(auth(token)).send({ domain: 'a.example.cn' })).status,
    ).toBe(400);

    // 无 release-manage 菜单权限的用户连只读接口也 403
    await resetRbacFixtures();
    const noMenuRole = await app
      .httpRequest()
      .post('/api/roles')
      .set(auth())
      .send({ name: '无发布菜单角色', menuIds: [] });
    const noMenuUser = await app
      .httpRequest()
      .post('/api/users')
      .set(auth())
      .send({
        username: 'release-outsider',
        name: '无权限用户',
        password: 'outsider-pass-123',
        roleIds: [noMenuRole.body.data.id],
      });
    expect(noMenuUser.status).toBe(200);
    const outsiderToken = (await loginAs(app, 'release-outsider', 'outsider-pass-123')).token;
    expect((await app.httpRequest().get('/api/release/overview?env=test').set(auth(outsiderToken))).status).toBe(403);
    expect((await app.httpRequest().get('/api/release/servers').set(auth(outsiderToken))).status).toBe(403);
  });

  test('服务器配置加密落库、接口零明文零密文回传、部分更新不丢凭据与严格安全校验', async () => {
    const plainPassword = 'Sup3rSecret-Pass%word!';
    const createRes = await app.httpRequest().post('/api/release/servers').set(auth()).send({
      name: '测试远端服务器',
      host: '192.0.2.100',
      sshPort: 2222,
      username: 'lingcraft-deploy',
      authType: 'password',
      secret: plainPassword,
      remark: '测试备注',
    });
    expect(createRes.status).toBe(200);
    expect(JSON.stringify(createRes.body)).not.toContain(plainPassword);
    expect(JSON.stringify(createRes.body)).not.toMatch(/secretEnc|secret_enc/);
    const server = createRes.body.data as ServerDto;
    expect(server).toMatchObject({
      name: '测试远端服务器',
      host: '192.0.2.100',
      sshPort: 2222,
      username: 'lingcraft-deploy',
      authType: 'password',
      hasSecret: true,
      secretStatus: '已设置',
    });

    const rowsBefore = await queryRows<{ secret_enc: string | null }>(
      'SELECT secret_enc FROM sys_deploy_server WHERE id = ?',
      [server.id],
    );
    const encBefore = rowsBefore[0].secret_enc;
    expect(encBefore).toBeTruthy();
    expect(encBefore).not.toContain(plainPassword);
    expect(String(encBefore).split('.')).toHaveLength(3);
    expect(String(encBefore)).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const listRes = await app.httpRequest().get('/api/release/servers').set(auth());
    expect(listRes.status).toBe(200);
    expect(JSON.stringify(listRes.body)).not.toContain(plainPassword);
    expect(JSON.stringify(listRes.body)).not.toMatch(/secretEnc|secret_enc/);

    const renameRes = await app
      .httpRequest()
      .put(`/api/release/servers/${server.id}`)
      .set(auth())
      .send({ name: '测试远端服务器-改名' });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data.name).toBe('测试远端服务器-改名');
    const rowsAfterRename = await queryRows<{ secret_enc: string | null }>(
      'SELECT secret_enc FROM sys_deploy_server WHERE id = ?',
      [server.id],
    );
    expect(rowsAfterRename[0].secret_enc).toBe(encBefore);

    // 显式 clearSecret 清除凭据
    const clearRes = await app
      .httpRequest()
      .put(`/api/release/servers/${server.id}`)
      .set(auth())
      .send({ clearSecret: true });
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.data.hasSecret).toBe(false);
    const rowsAfterClear = await queryRows<{ secret_enc: string | null }>(
      'SELECT secret_enc FROM sys_deploy_server WHERE id = ?',
      [server.id],
    );
    expect(rowsAfterClear[0].secret_enc).toBeNull();

    // 非法主机/账号/端口（选项注入、shell 注入、负数/越界端口）一律 400
    const badPayloads = [
      { name: 'x', host: '-oProxyCommand=touch /tmp/pwn' },
      { name: 'x', host: 'evil.com;id' },
      { name: 'x', host: 'evil host' },
      { name: '', host: 'example.com' },
      { name: 'x', host: 'example.com', username: '-oProxyCommand=evil' },
      { name: 'x', host: 'example.com', username: 'root;id' },
      { name: 'x', host: 'example.com', sshPort: 0 },
      { name: 'x', host: 'example.com', sshPort: 65536 },
      { name: 'x', host: 'example.com', sshPort: 22.5 },
      { name: 'x', host: 'example.com', authType: 'token' },
    ];
    for (const payload of badPayloads) {
      const res = await app.httpRequest().post('/api/release/servers').set(auth()).send(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }

    // test-ssh 连本机拒绝端口：返回业务错误 502 且不泄露秘密
    const localRefused = await app.httpRequest().post('/api/release/servers').set(auth()).send({
      name: '本机拒连',
      host: '127.0.0.1',
      sshPort: 1,
      authType: 'key',
    });
    expect(localRefused.status).toBe(200);
    const refusedTest = await app
      .httpRequest()
      .post(`/api/release/servers/${localRefused.body.data.id}/test-ssh`)
      .set(auth());
    expect(refusedTest.status).toBe(502);
    expect(JSON.stringify(refusedTest.body)).not.toMatch(/LC_SSH_PASS/);
  });

  test('服务器主机指纹（ADR-0021）：ServerDto 暴露 hostKeyFingerprint，host/sshPort 变更与 clearHostKey 清空指纹', async () => {
    const created = await app.httpRequest().post('/api/release/servers').set(auth()).send({
      name: '指纹测试机',
      host: '192.0.2.150',
      sshPort: 22,
      authType: 'key',
    });
    expect(created.status).toBe(200);
    const server = created.body.data as ServerDto;
    expect(server.hostKeyFingerprint).toBeNull();

    const fp = `SHA256:${'B'.repeat(43)}`;
    await executeSql('UPDATE sys_deploy_server SET host_key_fingerprint = ? WHERE id = ?', [fp, server.id]);
    const listRes = await app.httpRequest().get('/api/release/servers').set(auth());
    expect(listRes.status).toBe(200);
    const listed = (listRes.body.data as ServerDto[]).find((item) => item.id === server.id);
    expect(listed?.hostKeyFingerprint).toBe(fp);

    // 仅改 remark/username 不清空指纹
    const renameRes = await app
      .httpRequest()
      .put(`/api/release/servers/${server.id}`)
      .set(auth())
      .send({ remark: '更新备注', username: 'other-user' });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data.hostKeyFingerprint).toBe(fp);

    // host 变更自动清空指纹
    const hostChangeRes = await app
      .httpRequest()
      .put(`/api/release/servers/${server.id}`)
      .set(auth())
      .send({ host: '192.0.2.151' });
    expect(hostChangeRes.status).toBe(200);
    expect(hostChangeRes.body.data.hostKeyFingerprint).toBeNull();
    const rowsAfterHost = await queryRows<{ host_key_fingerprint: string | null }>(
      'SELECT host_key_fingerprint FROM sys_deploy_server WHERE id = ?',
      [server.id],
    );
    expect(rowsAfterHost[0].host_key_fingerprint).toBeNull();

    // sshPort 变更自动清空指纹
    await executeSql('UPDATE sys_deploy_server SET host_key_fingerprint = ? WHERE id = ?', [fp, server.id]);
    const portChangeRes = await app
      .httpRequest()
      .put(`/api/release/servers/${server.id}`)
      .set(auth())
      .send({ sshPort: 2222 });
    expect(portChangeRes.status).toBe(200);
    expect(portChangeRes.body.data.hostKeyFingerprint).toBeNull();

    // clearHostKey: true 显式重置指纹（服务器合法重装换 key 后人工恢复）
    await executeSql('UPDATE sys_deploy_server SET host_key_fingerprint = ? WHERE id = ?', [fp, server.id]);
    const clearRes = await app
      .httpRequest()
      .put(`/api/release/servers/${server.id}`)
      .set(auth())
      .send({ clearHostKey: true });
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.data.hostKeyFingerprint).toBeNull();
    const rowsAfterClear = await queryRows<{ host_key_fingerprint: string | null }>(
      'SELECT host_key_fingerprint FROM sys_deploy_server WHERE id = ?',
      [server.id],
    );
    expect(rowsAfterClear[0].host_key_fingerprint).toBeNull();

    const delRes = await app.httpRequest().delete(`/api/release/servers/${server.id}`).set(auth());
    expect(delRes.status).toBe(200);
  });

  test('环境配置更新：端口冲突、域名格式、混合字段双权限校验与被引用服务器删除保护', async () => {
    const serverA = (
      await app.httpRequest().post('/api/release/servers').set(auth()).send({
        name: '环境绑定机',
        host: '192.0.2.50',
        authType: 'key',
      })
    ).body.data as ServerDto;

    const bindRes = await app
      .httpRequest()
      .put('/api/release/envs/test')
      .set(auth())
      .send({ serverId: serverA.id, backendPort: 17002 });
    expect(bindRes.status).toBe(200);
    expect(bindRes.body.data).toMatchObject({ envKey: 'test', serverId: serverA.id, backendPort: 17002 });

    // prod 默认端口 7001：test 不能改成 7001
    const conflictRes = await app.httpRequest().put('/api/release/envs/test').set(auth()).send({ backendPort: 7001 });
    expect(conflictRes.status).toBe(400);

    const badDomains = [
      'bad domain',
      'example.com:8080',
      'a_b.example.com',
      'evil.com;id',
      'foo/bar.com',
      'a.-bad.com',
    ];
    for (const domain of badDomains) {
      const res = await app.httpRequest().put('/api/release/envs/test').set(auth()).send({ domain });
      expect(res.status, domain).toBe(400);
    }

    // 仅 configServer 权限无 manageSsl 权限：混合更新 serverId/domain 必须整批拒绝且不写库
    const partialRole = await app
      .httpRequest()
      .post('/api/roles')
      .set(auth())
      .send({
        name: '仅服务器配置权限',
        menuIds: [releaseMenuId],
        buttonConfigIds: [releaseButtonConfigs.configServer],
      });
    await app
      .httpRequest()
      .post('/api/users')
      .set(auth())
      .send({
        username: 'config-only-user',
        name: '仅配置权限',
        password: 'config-pass-123',
        roleIds: [partialRole.body.data.id],
      });
    const configToken = (await loginAs(app, 'config-only-user', 'config-pass-123')).token;
    const mixedDenied = await app
      .httpRequest()
      .put('/api/release/envs/test')
      .set(auth(configToken))
      .send({ serverId: null, domain: 'should-not-save.example.cn' });
    expect(mixedDenied.status).toBe(400);
    // 即便具备 configServer + manageSsl 的管理员调用 PUT domain 同样 400
    const adminDomainPut = await app
      .httpRequest()
      .put('/api/release/envs/test')
      .set(auth())
      .send({ domain: 'admin-put.example.cn', sslMode: 'manual' });
    expect(adminDomainPut.status).toBe(400);
    expect(adminDomainPut.body.message).toContain('/api/release/ssl/apply');
    // 无 GET 单 env 路由要求，直接通过 context 验证
    const ctxAfterMixed = await app.httpRequest().get('/api/release/context').set(auth());
    const testEnvCtx = ctxAfterMixed.body.data.envs.find((e: { envKey: string }) => e.envKey === 'test');
    expect(testEnvCtx.serverId).toBe(serverA.id);
    expect(testEnvCtx.domain).not.toBe('should-not-save.example.cn');

    const delReferenced = await app.httpRequest().delete(`/api/release/servers/${serverA.id}`).set(auth());
    expect(delReferenced.status).toBe(400);
    expect(delReferenced.body.message).toContain('请先解除环境目标绑定');

    // 解绑后允许删除
    expect((await app.httpRequest().put('/api/release/envs/test').set(auth()).send({ serverId: null })).status).toBe(
      200,
    );
    const delOk = await app.httpRequest().delete(`/api/release/servers/${serverA.id}`).set(auth());
    expect(delOk.status, JSON.stringify(delOk.body)).toBe(200);
  });

  test('overview 本机读取：当前/上一版本、已物理删除占位、事件倒序容错、任务查询与路径安全', async () => {
    const res = await app.httpRequest().get('/api/release/overview?env=test').set(auth());
    expect(res.status).toBe(200);
    const data = res.body.data as OverviewDto;
    expect(data.envKey).toBe('test');
    expect(data.reachable).toBe(true);
    expect(data.currentReleaseId).toBe('20261221-101010-bbbb222');
    expect(data.previousReleaseId).toBe('20261220-101010-aaaa111');

    const r2 = data.versions.find((v) => v.id === '20261221-101010-bbbb222')!;
    expect(r2).toMatchObject({ isCurrent: true, isPrevious: false, packageDeleted: false, status: 'running' });
    expect(r2.sizeBytes).toBeGreaterThan(0);
    expect(typeof r2.exclusiveBytes).toBe('number');
    expect(r2.exclusiveBytes).toBeGreaterThan(0);
    const r1 = data.versions.find((v) => v.id === '20261220-101010-aaaa111')!;
    expect(r1.isPrevious).toBe(true);
    const deleted = data.versions.find((v) => v.id === '20261219-101010-dddd444')!;
    expect(deleted).toMatchObject({ packageDeleted: true, status: 'deleted', isCurrent: false });
    expect(deleted.exclusiveBytes).toBe(0);
    expect(data.serverStats).toHaveProperty('swapTotalBytes');
    expect(data.serverStats).toHaveProperty('swapFreeBytes');
    if (process.platform === 'linux') expect(typeof data.serverStats!.swapTotalBytes).toBe('number');
    expect(typeof data.dbName).toBe('string');

    expect(data.events.length).toBe(3);
    expect(data.events[0].id).toBe('e-3');
    expect(data.events[1].id).toBe('e-2');
    expect(data.serverStats).not.toBeNull();
    expect(typeof data.serverStats!.memTotalBytes).toBe('number');
    expect(data.serverStats!.memUsedBytes).toBeGreaterThanOrEqual(0);
    expect(data.serverStats).toHaveProperty('diskTotalBytes');
    expect(data.serverStats).toHaveProperty('diskFreeBytes');
    expect(data.backups.some((b) => b.file === 'db-test-20261222110000-task-abc.sql.gz')).toBe(true);

    const taskRes = await app.httpRequest().get('/api/release/tasks/task-abc12345?env=test').set(auth());
    expect(taskRes.status).toBe(200);
    expect(taskRes.body.data).toMatchObject({ taskId: 'task-abc12345', status: 'success', progress: 100 });

    expect((await app.httpRequest().get('/api/release/tasks/not-exist-999?env=test').set(auth())).status).toBe(404);
    expect((await app.httpRequest().get('/api/release/tasks/bad..id?env=test').set(auth())).status).toBe(400);
    expect((await app.httpRequest().get('/api/release/tasks/bad%3Bid?env=test').set(auth())).status).toBe(400);
    expect((await app.httpRequest().get('/api/release/overview?env=staging').set(auth())).status).toBe(400);

    const aggRes = await app.httpRequest().get('/api/release/aggregate-versions').set(auth());
    expect(aggRes.status).toBe(200);
    expect(aggRes.body.data.testReachable).toBe(true);
    expect(typeof aggRes.body.data.prodReachable).toBe('boolean');
    const aggR2 = aggRes.body.data.versions.find((v: { id: string }) => v.id === '20261221-101010-bbbb222');
    expect(aggR2).toMatchObject({ inTest: true, currentInTest: true });
  });

  test('远端环境查询 SSH 不可达时 overview 降级 reachable:false 而非整页 500', async () => {
    const remoteServer = (
      await app.httpRequest().post('/api/release/servers').set(auth()).send({
        name: '不可达采集目标',
        host: '127.0.0.1',
        sshPort: 1,
        authType: 'key',
      })
    ).body.data as ServerDto;
    expect(
      (await app.httpRequest().put('/api/release/envs/prod').set(auth()).send({ serverId: remoteServer.id })).status,
    ).toBe(200);
    const res = await app.httpRequest().get('/api/release/overview?env=prod').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toMatchObject({ envKey: 'prod', reachable: false, versions: [] });
    expect((await app.httpRequest().put('/api/release/envs/prod').set(auth()).send({ serverId: null })).status).toBe(
      200,
    );
  });
});
