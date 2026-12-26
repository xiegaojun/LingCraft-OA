import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, createTestApp, executeSql, queryRows, SERVER_DIR } from '../helpers/database.ts';

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

const ENV_KEYS = [
  'LC_RUNTIME_ENV',
  'RELEASE_BASE_DIR',
  'RELEASE_STATE_ROOT',
  'RELEASE_TEST_MODE',
  'DEPLOY_SECRET_KEY',
  'LC_SYNC_ENV_FILE',
];

/** 同步任务命名空间（development 另立 dev，不借用源环境 envKey 以免锁住远端环境） */
const SYNC_NAMESPACES = ['dev', 'test', 'prod'] as const;

describe('发布管理：环境数据同步骨架（syncData 权限码 / 方向矩阵 / 角色边界 / 互斥，Seam A）', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tempRoot = '';
  let stateRoot = '';

  beforeAll(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-release-sync-'));
    stateRoot = path.join(tempRoot, 'state').replace(/\\/g, '/');
    process.env.RELEASE_BASE_DIR = path.join(tempRoot, 'base').replace(/\\/g, '/');
    process.env.RELEASE_STATE_ROOT = stateRoot;
    process.env.RELEASE_TEST_MODE = 'true';
    process.env.DEPLOY_SECRET_KEY = 'sync-skeleton-test-deploy-secret';
    // 后台拉取会尝试按源环境 env 文件本地读取；指向不存在路径让无源配置的用例确定性失败并释放锁
    process.env.LC_SYNC_ENV_FILE = path.join(tempRoot, 'missing-source.env').replace(/\\/g, '/');
  });

  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  /** 各用例间清理同步任务台账（磁盘任务文件 + sys_deploy_job），避免上一条用例的任务挡住下一条 */
  async function clearSyncTasks(): Promise<void> {
    for (const envKey of SYNC_NAMESPACES) {
      fs.rmSync(path.join(stateRoot, envKey, 'tasks'), { recursive: true, force: true });
      fs.rmSync(path.join(stateRoot, envKey, 'sync'), { recursive: true, force: true });
      fs.rmSync(path.join(stateRoot, envKey, 'events.jsonl'), { force: true });
    }
    await executeSql("DELETE FROM sys_deploy_job WHERE action = 'sync'");
  }

  function taskFile(envKey: string, taskId: string): string {
    return path.join(stateRoot, envKey, 'tasks', `${taskId}.json`);
  }

  async function waitTaskTerminal(
    envKey: string,
    taskId: string,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const file = taskFile(envKey, taskId);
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
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`等待同步任务终态超时：${taskId}`);
  }

  describe('development 角色', () => {
    let app: MockApplication;
    let adminToken = '';
    let releaseMenuId = 0;
    let syncConfigId = 0;

    beforeAll(async () => {
      process.env.LC_RUNTIME_ENV = 'development';
      app = await createTestApp();
      adminToken = (await loginAsAdmin(app)).token;
      const grantRes = await app.httpRequest().get('/api/roles/grant-options').set(authHeader(adminToken));
      expect(grantRes.status).toBe(200);
      const node = (
        grantRes.body.data.tree as Array<{ code: string | null; children: Array<{ code: string; configId: number }> }>
      ).find((item) => item.code === 'release-manage');
      expect(node).toBeTruthy();
      releaseMenuId = Number(node!.children[0].code.split(':')[1]);
      const syncChild = node!.children.find((child) => child.code === `menu:${releaseMenuId}:syncData`);
      expect(syncChild, 'release-manage 固定按钮目录应含 syncData').toBeTruthy();
      syncConfigId = Number(syncChild!.configId);
    });

    afterAll(async () => {
      await clearSyncTasks();
      await closeTestApp(app);
    });

    test('权限码：syncData 为独立固定按钮权限，仅菜单权限无该按钮时 403', async () => {
      const meRes = await app.httpRequest().get('/api/auth/me').set(authHeader(adminToken));
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.buttonCodes).toContain(`menu:${releaseMenuId}:syncData`);

      const menuOnlyRole = await app
        .httpRequest()
        .post('/api/roles')
        .set(authHeader(adminToken))
        .send({ name: '发布仅菜单权限', menuIds: [releaseMenuId] });
      expect(menuOnlyRole.status).toBe(200);
      const menuOnlyUser = await app
        .httpRequest()
        .post('/api/users')
        .set(authHeader(adminToken))
        .send({
          username: 'sync-menu-only',
          name: '仅菜单权限',
          password: 'sync-menu-only-123',
          roleIds: [menuOnlyRole.body.data.id],
        });
      expect(menuOnlyUser.status).toBe(200);
      const menuOnlyToken = (await loginAs(app, 'sync-menu-only', 'sync-menu-only-123')).token;
      const denied = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(menuOnlyToken))
        .send({ sourceEnv: 'test' });
      expect(denied.status).toBe(403);

      const syncRole = await app
        .httpRequest()
        .post('/api/roles')
        .set(authHeader(adminToken))
        .send({ name: '发布同步权限', menuIds: [releaseMenuId], buttonConfigIds: [syncConfigId] });
      expect(syncRole.status).toBe(200);
      const syncUser = await app
        .httpRequest()
        .post('/api/users')
        .set(authHeader(adminToken))
        .send({
          username: 'sync-operator',
          name: '同步操作员',
          password: 'sync-operator-123',
          roleIds: [syncRole.body.data.id],
        });
      expect(syncUser.status).toBe(200);
      const syncToken = (await loginAs(app, 'sync-operator', 'sync-operator-123')).token;
      await clearSyncTasks();
      const allowed = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(syncToken))
        .send({ sourceEnv: 'test' });
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
      expect(typeof allowed.body.data.taskId).toBe('string');
      await waitTaskTerminal('dev', allowed.body.data.taskId);
    });

    test('方向矩阵：开发环境可从测试与生产同步，非法源环境 400', async () => {
      for (const sourceEnv of ['test', 'prod'] as const) {
        await clearSyncTasks();
        const res = await app.httpRequest().post('/api/release/sync').set(authHeader(adminToken)).send({ sourceEnv });
        expect(res.status, `${sourceEnv}: ${JSON.stringify(res.body)}`).toBe(200);
        expect(res.body.data).toMatchObject({ sourceEnv, targetEnv: 'dev' });
        expect(typeof res.body.data.taskId).toBe('string');
        await waitTaskTerminal('dev', res.body.data.taskId);
      }

      for (const bad of [{}, { sourceEnv: 'development' }, { sourceEnv: 'dev' }, { sourceEnv: 1 }]) {
        const res = await app.httpRequest().post('/api/release/sync').set(authHeader(adminToken)).send(bad);
        expect(res.status, JSON.stringify(bad)).toBe(400);
      }
    });

    test('任务台账：任务落在 dev 命名空间且不写源环境命名空间，失败终态回写 DB', async () => {
      await clearSyncTasks();
      const res = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(adminToken))
        .send({ sourceEnv: 'prod' });
      expect(res.status).toBe(200);
      const taskId = res.body.data.taskId as string;

      const file = taskFile('dev', taskId);
      expect(fs.existsSync(file)).toBe(true);
      const task = await waitTaskTerminal('dev', taskId);
      expect(task).toMatchObject({ taskId, envKey: 'dev', action: 'sync', status: 'failed' });
      expect(String(task.error || '')).toContain('missing-source.env');
      expect((task.logs as string[]).join('\n')).toContain('开始环境数据同步');
      expect(fs.existsSync(taskFile('test', taskId))).toBe(false);
      expect(fs.existsSync(taskFile('prod', taskId))).toBe(false);

      const jobs = await queryRows<{ env_key: string; action: string; status: string; operator: string }>(
        'SELECT env_key, action, status, operator FROM sys_deploy_job WHERE task_id = ?',
        [taskId],
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ env_key: 'dev', action: 'sync', status: 'failed', operator: 'admin' });
    });

    test('任务查询：GET /tasks/:taskId 支持 dev 命名空间（显式 env=dev 与缺省 env 反查）', async () => {
      await clearSyncTasks();
      const res = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(adminToken))
        .send({ sourceEnv: 'test' });
      expect(res.status).toBe(200);
      const taskId = res.body.data.taskId as string;
      await waitTaskTerminal('dev', taskId);

      const withEnv = await app
        .httpRequest()
        .get(`/api/release/tasks/${taskId}?env=dev`)
        .set(authHeader(adminToken));
      expect(withEnv.status, JSON.stringify(withEnv.body)).toBe(200);
      expect(withEnv.body.data).toMatchObject({ taskId, envKey: 'dev', action: 'sync', status: 'failed' });
      expect(Array.isArray(withEnv.body.data.logs)).toBe(true);

      const withoutEnv = await app.httpRequest().get(`/api/release/tasks/${taskId}`).set(authHeader(adminToken));
      expect(withoutEnv.status, JSON.stringify(withoutEnv.body)).toBe(200);
      expect(withoutEnv.body.data).toMatchObject({ taskId, envKey: 'dev', action: 'sync' });

      const missing = await app
        .httpRequest()
        .get('/api/release/tasks/task-missing-dev0001?env=dev')
        .set(authHeader(adminToken));
      expect(missing.status).toBe(404);
    });

    test('互斥：本机已有进行中的同步任务或并发提交时 409', async () => {
      await clearSyncTasks();
      fs.mkdirSync(path.join(stateRoot, 'dev', 'tasks'), { recursive: true });
      fs.writeFileSync(
        taskFile('dev', 'task-simulated-sync'),
        JSON.stringify({
          taskId: 'task-simulated-sync',
          envKey: 'dev',
          action: 'sync',
          status: 'running',
          updatedAt: new Date().toISOString(),
        }),
      );
      const conflict = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(adminToken))
        .send({ sourceEnv: 'test' });
      expect(conflict.status).toBe(409);

      await clearSyncTasks();
      const [first, second] = await Promise.all([
        app.httpRequest().post('/api/release/sync').set(authHeader(adminToken)).send({ sourceEnv: 'test' }),
        app.httpRequest().post('/api/release/sync').set(authHeader(adminToken)).send({ sourceEnv: 'prod' }),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      const winner = first.status === 200 ? first : second;
      await waitTaskTerminal('dev', winner.body.data.taskId as string);
    });
  });

  describe('test 角色', () => {
    let app: MockApplication;
    let adminToken = '';

    beforeAll(async () => {
      process.env.LC_RUNTIME_ENV = 'test';
      app = await bootTestApp();
      adminToken = (await loginAsAdmin(app)).token;
    });

    afterAll(async () => {
      await clearSyncTasks();
      await closeTestApp(app);
    });

    test('方向矩阵：测试环境仅可从生产同步，源为测试或非法值被拒', async () => {
      const res = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(adminToken))
        .send({ sourceEnv: 'prod' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ sourceEnv: 'prod', targetEnv: 'test' });
      expect(fs.existsSync(taskFile('test', res.body.data.taskId))).toBe(true);
      await waitTaskTerminal('test', res.body.data.taskId);

      const reverse = await app
        .httpRequest()
        .post('/api/release/sync')
        .set(authHeader(adminToken))
        .send({ sourceEnv: 'test' });
      expect(reverse.status).toBe(403);
      expect(reverse.body.message).toContain('生产');
    });

    test('任务查询：测试角色访问 dev 命名空间任务 403', async () => {
      const res = await app
        .httpRequest()
        .get('/api/release/tasks/task-anything-0001?env=dev')
        .set(authHeader(adminToken));
      expect(res.status, JSON.stringify(res.body)).toBe(403);
    });
  });

  describe('production 角色', () => {
    let app: MockApplication;
    let adminToken = '';

    beforeAll(async () => {
      process.env.LC_RUNTIME_ENV = 'production';
      app = await bootTestApp();
      adminToken = (await loginAsAdmin(app)).token;
    });

    afterAll(async () => {
      await clearSyncTasks();
      await closeTestApp(app);
    });

    test('生产环境任意方向 403（admin 不豁免）', async () => {
      for (const sourceEnv of ['test', 'prod'] as const) {
        const res = await app.httpRequest().post('/api/release/sync').set(authHeader(adminToken)).send({ sourceEnv });
        expect(res.status, sourceEnv).toBe(403);
      }
      expect(fs.existsSync(path.join(stateRoot, 'prod', 'tasks'))).toBe(false);
    });

    test('任务查询：生产角色访问 dev 命名空间任务 403', async () => {
      const res = await app
        .httpRequest()
        .get('/api/release/tasks/task-anything-0001?env=dev')
        .set(authHeader(adminToken));
      expect(res.status, JSON.stringify(res.body)).toBe(403);
    });
  });
});
