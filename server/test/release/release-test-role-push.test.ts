import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, SERVER_DIR } from '../helpers/database.ts';

const REPO_ROOT = path.resolve(SERVER_DIR, '..');
const CACHE_ROOT = path.join(REPO_ROOT, 'node_modules', '.cache');

describe('发布管理：测试环境角色推送生产（Seam A）', () => {
  let app: MockApplication;
  let adminToken = '';
  let menuOnlyToken = '';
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

  const testCur = 'rel-test-0001';
  const testNext = 'rel-test-0002';
  const prodCur = 'rel-prod-0001';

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
        gitSha: 'testabc',
        dirty: false,
        buildTime: '2026-12-23T01:00:00.000Z',
        sha256: 'c'.repeat(64),
        sizeBytes: 2048,
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'web', 'version.json'),
      JSON.stringify({ releaseId, version: '0.1.0', gitSha: 'testabc', buildTime: '2026-12-23T01:00:00.000Z' }),
    );
    fs.writeFileSync(path.join(dir, 'web', 'index.html'), `<html>${releaseId}</html>`);
    return dir;
  }

  function linkCurrent(envKey: string, releaseId: string) {
    fs.symlinkSync(
      path.join(baseDir, envKey, 'releases', releaseId),
      path.join(baseDir, envKey, 'current'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }

  async function waitTask(env: string, taskId: string) {
    const start = Date.now();
    while (Date.now() - start < 45_000) {
      const res = await app.httpRequest().get(`/api/release/tasks/${taskId}?env=${env}`).set(auth());
      if (res.status === 200 && (res.body.data.status === 'success' || res.body.data.status === 'failed')) {
        return res.body.data as { status: string; error?: string | null; logs?: string[]; targetReleaseId?: string };
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`任务 ${taskId} 超时未终态`);
  }

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(CACHE_ROOT, 'lc-test-push-'));
    baseDir = path.join(tempRoot, 'base').replace(/\\/g, '/');
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    process.env.LC_RUNTIME_ENV = 'test';
    process.env.RELEASE_BASE_DIR = baseDir;
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';
    process.env.DEPLOY_SECRET_KEY = 'test-role-push-test-secret';

    makeRelease('test', testCur);
    const nextDir = makeRelease('test', testNext);
    fs.mkdirSync(path.join(nextDir, 'server', '.egg'), { recursive: true });
    fs.writeFileSync(path.join(nextDir, 'server', '.egg', 'manifest.json'), '{}');
    fs.mkdirSync(path.join(nextDir, 'server', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(nextDir, 'server', 'logs', 'runtime.log'), 'runtime');
    fs.mkdirSync(path.join(nextDir, 'server', 'run'), { recursive: true });
    fs.writeFileSync(path.join(nextDir, 'server', 'run', 'pid'), '123');
    fs.writeFileSync(path.join(nextDir, 'server', 'app.js'), 'console.log("app");\n');
    makeRelease('prod', prodCur);
    linkCurrent('test', testCur);
    linkCurrent('prod', prodCur);
    fs.mkdirSync(path.join(baseDir, 'prod', 'backups'), { recursive: true });

    const outsideDir = path.join(baseDir, 'outside-sentinel');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'keep.txt'), 'keep');
    fs.symlinkSync(outsideDir, path.join(baseDir, 'test', 'releases', 'rel-link-0001'), 'junction');

    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;

    const grantRes = await app.httpRequest().get('/api/roles/grant-options').set(auth());
    const node = (grantRes.body.data.tree as Array<{ code: string | null; children: Array<{ code: string }> }>).find(
      (item) => item.code === 'release-manage',
    )!;
    const releaseMenuId = Number(node.children[0].code.split(':')[1]);
    const roleRes = await app
      .httpRequest()
      .post('/api/roles')
      .set(auth())
      .send({ name: '测试环境仅发布菜单无按钮', menuIds: [releaseMenuId] });
    await app
      .httpRequest()
      .post('/api/users')
      .set(auth())
      .send({
        username: 'test-menu-only',
        name: '测试仅菜单用户',
        password: 'menu-only-pass-123',
        roleIds: [roleRes.body.data.id],
      });
    menuOnlyToken = (await loginAs(app, 'test-menu-only', 'menu-only-pass-123')).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  test('测试角色 admin 可推送测试版本包到生产：受控安装、切换、台账与任务轮询成功', async () => {
    const res = await app
      .httpRequest()
      .post('/api/release/promote')
      .set(auth())
      .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: testNext, confirmNoDbRollback: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const taskId = res.body.data.taskId as string;
    expect(typeof taskId).toBe('string');

    // 本实例发起的 prod 任务可按 env=prod 轮询，也可省略 env（按本实例 job 记录反推）
    const withoutEnv = await app.httpRequest().get(`/api/release/tasks/${taskId}`).set(auth());
    expect(withoutEnv.status, JSON.stringify(withoutEnv.body)).toBe(200);

    const task = await waitTask('prod', taskId);
    expect(task.status, JSON.stringify(task)).toBe('success');
    expect(task.targetReleaseId).toBe(testNext);

    // 生产 current 已切换，包内容已安装且排除运行期目录
    expect(fs.realpathSync(path.join(baseDir, 'prod', 'current'))).toBe(
      fs.realpathSync(path.join(baseDir, 'prod', 'releases', testNext)),
    );
    const dest = path.join(baseDir, 'prod', 'releases', testNext);
    expect(fs.existsSync(path.join(dest, 'release-meta.json'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'server', 'app.js'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'server', '.egg'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'server', 'logs'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'server', 'run'))).toBe(false);

    // 生产台账记录 promote 成功事件（操作人来自测试实例用户）
    const eventsFile = path.join(stateRoot, 'prod', 'events.jsonl');
    const events = fs
      .readFileSync(eventsFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const successEvent = events.find(
      (e) => e.action === 'promote' && e.status === 'success' && e.releaseId === testNext,
    );
    expect(successEvent, JSON.stringify(events)).toBeTruthy();
    expect(successEvent).toMatchObject({ previousReleaseId: prodCur, operator: 'admin' });

    // 再次推送同一版本：目标已留存 -> 跳过安装直接切换仍成功
    const again = await app
      .httpRequest()
      .post('/api/release/promote')
      .set(auth())
      .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: testNext, confirmNoDbRollback: true });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await waitTask('prod', again.body.data.taskId)).status).toBe('success');

    // 本机测试概览仍可读
    const ov = await app.httpRequest().get('/api/release/overview?env=test').set(auth());
    expect(ov.status).toBe(200);
    expect(ov.body.data.currentReleaseId).toBe(testCur);
  }, 120_000);

  test('测试角色边界：反向/跨环境写读与无按钮权限均 403，非法参数 400，本机切换不受影响', async () => {
    // 非本实例发起的 prod 任务不可读
    const tasksDir = path.join(stateRoot, 'prod', 'tasks');
    fs.mkdirSync(tasksDir, { recursive: true });
    fs.writeFileSync(
      path.join(tasksDir, 'foreign-task-0001.json'),
      JSON.stringify({ taskId: 'foreign-task-0001', envKey: 'prod', action: 'switch', status: 'success' }),
    );
    expect((await app.httpRequest().get('/api/release/tasks/foreign-task-0001?env=prod').set(auth())).status).toBe(403);

    // 生产概览/聚合/切换/删除/恢复/发布等仍 403
    expect((await app.httpRequest().get('/api/release/overview?env=prod').set(auth())).status).toBe(403);
    expect((await app.httpRequest().get('/api/release/aggregate-versions').set(auth())).status).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/switch')
          .set(auth())
          .send({ envKey: 'prod', releaseId: prodCur, confirmNoDbRollback: true })
      ).status,
    ).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/versions/delete')
          .set(auth())
          .send({ envKey: 'prod', releaseIds: [testCur] })
      ).status,
    ).toBe(403);
    expect((await app.httpRequest().post('/api/release/publish').set(auth()).send({ envKey: 'test' })).status).toBe(
      403,
    );
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/db/restore')
          .set(auth())
          .send({ envKey: 'prod', backupFile: 'backup.sql.gz', confirmDomain: 'lingcraft.xiegaojun.cn' })
      ).status,
    ).toBe(403);

    // 转推方向与参数校验
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'prod', targetEnv: 'test', releaseId: prodCur, confirmNoDbRollback: true })
      ).status,
    ).toBe(403);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'test', targetEnv: 'test', releaseId: testCur, confirmNoDbRollback: true })
      ).status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: testCur })
      ).status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: 'rel-missing-01', confirmNoDbRollback: true })
      ).status,
    ).toBe(400);
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth())
          .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: 'rel-link-0001', confirmNoDbRollback: true })
      ).status,
    ).toBe(400);

    // 仅菜单无 publish 按钮权限 -> 推送 403
    expect(
      (
        await app
          .httpRequest()
          .post('/api/release/promote')
          .set(auth(menuOnlyToken))
          .send({ sourceEnv: 'test', targetEnv: 'prod', releaseId: testCur, confirmNoDbRollback: true })
      ).status,
    ).toBe(403);

    // 测试角色本机切换能力保持不变
    const sw = await app
      .httpRequest()
      .post('/api/release/switch')
      .set(auth())
      .send({ envKey: 'test', releaseId: testCur, confirmNoDbRollback: true });
    expect(sw.status, JSON.stringify(sw.body)).toBe(200);
    expect((await waitTask('test', sw.body.data.taskId)).status).toBe('success');
  }, 120_000);
});
