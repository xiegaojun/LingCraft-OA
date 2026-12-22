import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

describe('发布管理：环境角色硬校验（LC_RUNTIME_ENV=production 对 admin 同样生效，Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let tempRoot = '';
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'LC_RUNTIME_ENV',
    'RELEASE_BASE_DIR',
    'RELEASE_STATE_ROOT',
    'RELEASE_TEST_MODE',
    'DEPLOY_SECRET_KEY',
  ];

  function auth() {
    return { Authorization: `Bearer ${adminToken}` };
  }

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-release-prod-role-'));
    const baseDir = path.join(tempRoot, 'base').replace(/\\/g, '/');
    const stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    process.env.LC_RUNTIME_ENV = 'production';
    process.env.RELEASE_BASE_DIR = baseDir;
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';

    const prodRelDir = path.join(baseDir, 'prod', 'releases', '20261220-prod-0001');
    fs.mkdirSync(path.join(prodRelDir, 'web'), { recursive: true });
    fs.writeFileSync(
      path.join(prodRelDir, 'release-meta.json'),
      JSON.stringify({ releaseId: '20261220-prod-0001', gitSha: 'prod0001', version: '0.1.0' }),
    );
    fs.writeFileSync(
      path.join(prodRelDir, 'web', 'version.json'),
      JSON.stringify({ releaseId: '20261220-prod-0001', gitSha: 'prod0001', version: '0.1.0' }),
    );
    fs.symlinkSync(
      path.join(baseDir, 'prod', 'releases', '20261220-prod-0001'),
      path.join(baseDir, 'prod', 'current'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('生产角色 /api/auth/me 与 context 标识 production/prod，admin 也被硬拦截服务器与连接配置写接口', async () => {
    const meRes = await app.httpRequest().get('/api/auth/me').set(auth());
    expect(meRes.body.data.runtimeEnv).toBe('production');

    const ctxRes = await app.httpRequest().get('/api/release/context').set(auth());
    expect(ctxRes.status).toBe(200);
    expect(ctxRes.body.data).toMatchObject({ runtimeEnv: 'production', currentEnvKey: 'prod' });

    await executeSql(
      `INSERT INTO sys_deploy_server (name, host, ssh_port, username, auth_type, secret_enc, remark, created_at, updated_at)
       VALUES ('已有服务器', '192.0.2.77', 22, 'lingcraft-deploy', 'key', NULL, '', NOW(), NOW())`,
    );
    const serverRows = await queryRows<{ id: number }>('SELECT id FROM sys_deploy_server LIMIT 1');
    const serverId = Number(serverRows[0].id);

    const createRes = await app.httpRequest().post('/api/release/servers').set(auth()).send({
      name: '新服务器',
      host: '192.0.2.88',
      authType: 'key',
    });
    expect(createRes.status).toBe(403);
    expect(
      (await app.httpRequest().put(`/api/release/servers/${serverId}`).set(auth()).send({ name: '改' })).status,
    ).toBe(403);
    expect((await app.httpRequest().delete(`/api/release/servers/${serverId}`).set(auth())).status).toBe(403);
    expect((await app.httpRequest().post(`/api/release/servers/${serverId}/test-ssh`).set(auth())).status).toBe(403);
    expect((await app.httpRequest().put('/api/release/envs/prod').set(auth()).send({ serverId })).status).toBe(403);
    expect(
      (await app.httpRequest().put('/api/release/envs/prod').set(auth()).send({ backendPort: 17001 })).status,
    ).toBe(403);
    // 混合字段即使 SSL 权限满足，因包含 serverId 连接字段也整批 403 且不写库
    const mixed = await app
      .httpRequest()
      .put('/api/release/envs/prod')
      .set(auth())
      .send({ serverId: null, domain: 'mixed.example.cn' });
    expect(mixed.status).toBe(403);
  });

  test('生产角色可改本机 prod SSL 配置但不可改 test；只读接口仅允许本机 env，聚合接口 403', async () => {
    const sslRes = await app
      .httpRequest()
      .put('/api/release/envs/prod')
      .set(auth())
      .send({ domain: 'prod-ssl.example.cn', sslMode: 'manual' });
    expect(sslRes.status).toBe(200);
    expect(sslRes.body.data).toMatchObject({ envKey: 'prod', domain: 'prod-ssl.example.cn', sslMode: 'manual' });

    expect(
      (await app.httpRequest().put('/api/release/envs/test').set(auth()).send({ domain: 'test-ssl.example.cn' }))
        .status,
    ).toBe(403);

    const prodOverview = await app.httpRequest().get('/api/release/overview?env=prod').set(auth());
    expect(prodOverview.status).toBe(200);
    expect(prodOverview.body.data).toMatchObject({
      envKey: 'prod',
      reachable: true,
      currentReleaseId: '20261220-prod-0001',
    });

    const defaultOverview = await app.httpRequest().get('/api/release/overview').set(auth());
    expect(defaultOverview.status).toBe(200);
    expect(defaultOverview.body.data.envKey).toBe('prod');

    expect((await app.httpRequest().get('/api/release/overview?env=test').set(auth())).status).toBe(403);
    expect((await app.httpRequest().get('/api/release/aggregate-versions').set(auth())).status).toBe(403);
    expect((await app.httpRequest().get('/api/release/tasks/some-task?env=test').set(auth())).status).toBe(403);
  });
});
