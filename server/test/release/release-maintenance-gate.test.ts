import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { enterMaintenance, exitMaintenance, getMaintenanceState } from '../../app/lib/maintenance_state.ts';

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe('发布管理：环境数据同步维护闸门（/api/* 503，仅放行 /api/health，Seam A）', () => {
  let app: MockApplication;
  let adminToken = '';

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterEach(() => {
    exitMaintenance();
  });

  afterAll(async () => {
    exitMaintenance();
    await closeTestApp(app);
  });

  test('默认无维护态：业务接口正常、health 返回 { status: ok, db: true }', async () => {
    expect(getMaintenanceState().active).toBe(false);
    const me = await app.httpRequest().get('/api/auth/me').set(authHeader(adminToken));
    expect(me.status).toBe(200);

    const health = await app.httpRequest().get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.code).toBe(0);
    expect(health.body.data).toEqual({ status: 'ok', db: true });
  });

  test('进入维护态：/api/* 返回 503（含维护信息与 Retry-After），/api/health 放行并暴露维护态', async () => {
    enterMaintenance({ action: 'sync', taskId: 'task-maint-0001', message: '环境数据同步中，系统维护中，请稍候' });
    expect(getMaintenanceState()).toMatchObject({ active: true, action: 'sync', taskId: 'task-maint-0001' });

    // 已登录业务接口、登录接口、未知接口均被闸门拦截（不进入 auth 查询数据库）
    const requests = [
      { label: 'GET /api/auth/me', run: () => app.httpRequest().get('/api/auth/me').set(authHeader(adminToken)) },
      {
        label: 'POST /api/auth/login',
        run: () => app.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' }),
      },
      {
        label: 'GET /api/not-exists',
        run: () => app.httpRequest().get('/api/not-exists').set(authHeader(adminToken)),
      },
    ];
    for (const { label, run } of requests) {
      const res = await run();
      expect(res.status, label).toBe(503);
      expect(res.body, label).toMatchObject({
        code: 503,
        message: '环境数据同步中，系统维护中，请稍候',
        data: {
          maintenance: {
            active: true,
            action: 'sync',
            taskId: 'task-maint-0001',
            message: '环境数据同步中，系统维护中，请稍候',
          },
        },
      });
      expect(typeof res.body.data.maintenance.since).toBe('string');
      expect(res.headers['retry-after']).toBe('5');
    }

    // 未登录请求同样返回 503（维护闸门优先于鉴权）
    const anonymous = await app.httpRequest().get('/api/auth/me');
    expect(anonymous.status).toBe(503);

    // /api/health 放行：200 且返回维护态（不查询数据库）
    const health = await app.httpRequest().get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.code).toBe(0);
    expect(health.body.data).toMatchObject({
      status: 'maintenance',
      db: false,
      maintenance: { active: true, action: 'sync', taskId: 'task-maint-0001' },
    });

    // CORS 预检放行，避免浏览器把维护响应误判为跨域失败
    const preflight = await app.httpRequest().options('/api/auth/me');
    expect(preflight.status).not.toBe(503);
  });

  test('退出维护态：业务接口与 health 恢复正常；按 taskId 退出时不误清其它任务维护态', async () => {
    enterMaintenance({ action: 'sync', taskId: 'task-maint-0002', message: '环境数据同步中，系统维护中，请稍候' });
    exitMaintenance('task-other-9999');
    expect(getMaintenanceState().active).toBe(true);
    exitMaintenance('task-maint-0002');
    expect(getMaintenanceState().active).toBe(false);

    const me = await app.httpRequest().get('/api/auth/me').set(authHeader(adminToken));
    expect(me.status).toBe(200);
    const login = await app
      .httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: '123456' });
    expect(login.status).toBe(200);
    const health = await app.httpRequest().get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.data).toEqual({ status: 'ok', db: true });
  });
});
