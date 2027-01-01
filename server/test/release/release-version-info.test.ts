import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, deleteNonBuiltinUsers, SERVER_DIR } from '../helpers/database.ts';

const RELEASE_ID = '20261231-114520-70a26673';
const BUILD_TIME = '2026-12-31T03:45:20.000Z';
const WEB_RELEASE_ID = '20261230-090000-web0001';
const WEB_BUILD_TIME = '2026-12-30T01:00:00.000Z';
const PLAIN_USERNAME = 'version-reader';
const PLAIN_PASSWORD = 'reader-pass-1';

/** 设置页版本与更新：仅需登录的只读版本信息接口（Seam A） */
describe('发布管理：版本信息接口（仅需登录，Seam A）', () => {
  let app: MockApplication;
  let adminToken = '';
  let plainToken = '';
  let packageRoot = '';
  const savedEnv: Record<string, string | undefined> = {};

  function writeJson(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(value), 'utf8');
  }

  /** 每个用例前恢复「运行中发布包根目录」夹具：release-meta.json、web/version.json、根 package.json 各带不同值 */
  function resetPackageRoot(): void {
    writeJson(path.join(packageRoot, 'release-meta.json'), {
      releaseId: RELEASE_ID,
      version: '0.2.0',
      gitSha: '70a26673',
      dirty: false,
      buildTime: BUILD_TIME,
    });
    writeJson(path.join(packageRoot, 'web', 'version.json'), {
      releaseId: WEB_RELEASE_ID,
      version: '0.2.1-web',
      buildTime: WEB_BUILD_TIME,
    });
    writeJson(path.join(packageRoot, 'package.json'), { name: 'lingcraft-oa', version: '0.9.9-dev' });
  }

  function getVersionInfo(token?: string) {
    const request = app.httpRequest().get('/api/release/version-info');
    return token ? request.set('Authorization', `Bearer ${token}`) : request;
  }

  beforeAll(async () => {
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    packageRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-version-info-'));
    savedEnv.RELEASE_PACKAGE_ROOT = process.env.RELEASE_PACKAGE_ROOT;
    process.env.RELEASE_PACKAGE_ROOT = packageRoot;
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  beforeEach(async () => {
    await deleteNonBuiltinUsers();
    const created = await app
      .httpRequest()
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: PLAIN_USERNAME, password: PLAIN_PASSWORD, name: '普通读者' });
    expect(created.status).toBe(200);
    plainToken = (await loginAs(app, PLAIN_USERNAME, PLAIN_PASSWORD)).token;
    resetPackageRoot();
  });

  afterAll(async () => {
    await deleteNonBuiltinUsers();
    await closeTestApp(app);
    if (savedEnv.RELEASE_PACKAGE_ROOT === undefined) delete process.env.RELEASE_PACKAGE_ROOT;
    else process.env.RELEASE_PACKAGE_ROOT = savedEnv.RELEASE_PACKAGE_ROOT;
    fs.rmSync(packageRoot, { recursive: true, force: true });
  });

  test('未登录访问 GET /api/release/version-info 返回 401', async () => {
    const res = await getVersionInfo();
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: 401, message: '未登录，请先登录', data: null });
  });

  test('已登录读取运行包 release-meta.json：返回 version/releaseId/buildTime（优先于 web/version.json）', async () => {
    const res = await getVersionInfo(adminToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      code: 0,
      message: 'ok',
      data: { version: '0.2.0', releaseId: RELEASE_ID, buildTime: BUILD_TIME },
    });
  });

  test('无发布管理权限的普通登录用户可读取版本信息，但发布管理接口仍为 403', async () => {
    const contextRes = await app.httpRequest().get('/api/release/context').set('Authorization', `Bearer ${plainToken}`);
    expect(contextRes.status).toBe(403);

    const res = await getVersionInfo(plainToken);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ version: '0.2.0', releaseId: RELEASE_ID, buildTime: BUILD_TIME });
  });

  test('release-meta.json 缺失时回退读取 web/version.json 的版本信息', async () => {
    fs.rmSync(path.join(packageRoot, 'release-meta.json'));
    const res = await getVersionInfo(adminToken);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      version: '0.2.1-web',
      releaseId: WEB_RELEASE_ID,
      buildTime: WEB_BUILD_TIME,
    });
  });

  test('运行包元数据均缺失时回退根 package.json 的 version（releaseId 为 dev 标识、buildTime 为空）', async () => {
    fs.rmSync(path.join(packageRoot, 'release-meta.json'));
    fs.rmSync(path.join(packageRoot, 'web', 'version.json'));
    const res = await getVersionInfo(adminToken);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ version: '0.9.9-dev', releaseId: 'dev', buildTime: null });
  });

  test('运行包 release-meta.json 非法 JSON 时回退 web/version.json，不返回 500', async () => {
    fs.writeFileSync(path.join(packageRoot, 'release-meta.json'), '{not-json', 'utf8');
    const res = await getVersionInfo(adminToken);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      version: '0.2.1-web',
      releaseId: WEB_RELEASE_ID,
      buildTime: WEB_BUILD_TIME,
    });
  });

  test('开发环境（无发布包元数据）web/dist/version.json 含不同 version 时仍返回根 package.json 的 version', async () => {
    const distReleaseId = '20261229-180000-dist001';
    const distBuildTime = '2026-12-29T10:00:00.000Z';
    writeJson(path.join(packageRoot, 'web', 'dist', 'version.json'), {
      releaseId: distReleaseId,
      version: '9.9.9-dist',
      buildTime: distBuildTime,
    });
    fs.rmSync(path.join(packageRoot, 'release-meta.json'));
    fs.rmSync(path.join(packageRoot, 'web', 'version.json'));

    const res = await getVersionInfo(adminToken);
    expect(res.status).toBe(200);
    // version 唯一来源为根 package.json；web/dist/version.json 仅补充开发构建的 releaseId / buildTime
    expect(res.body.data).toEqual({
      version: '0.9.9-dev',
      releaseId: distReleaseId,
      buildTime: distBuildTime,
    });
  });

  test('发布包根目录指向仓库根（开发环境）时回退根 package.json 的 version', async () => {
    const repoRoot = path.resolve(SERVER_DIR, '..');
    const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const previous = app.config.release.packageRoot;
    app.config.release.packageRoot = repoRoot;
    try {
      const res = await getVersionInfo(adminToken);
      expect(res.status).toBe(200);
      expect(res.body.data.version).toBe(rootPkg.version);
      expect(typeof res.body.data.releaseId).toBe('string');
      expect(res.body.data.releaseId.length).toBeGreaterThan(0);
    } finally {
      app.config.release.packageRoot = previous;
    }
  });
});
