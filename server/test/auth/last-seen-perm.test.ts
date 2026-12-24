import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

describe('认证 last_seen_at 节流与权限 SQL 过滤实时性（票 #69 切片 B，Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  test('auth 中间件对最近 60 秒内 last_seen_at 节流写库，null/超时则刷新，且认证与停用校验不变', async () => {
    const created = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'throttle-user',
      name: '节流用户',
      password: 'throttle-pass-123',
    });
    expect(created.status).toBe(200);
    const userId = created.body.data.id as number;
    const token = (await loginAs(app, 'throttle-user', 'throttle-pass-123')).token;

    // 最近 60 秒内的 last_seen_at 不重复写库：SQL 固定为 10 秒前的时间点，多次请求后保持不变
    await executeSql('UPDATE sys_user SET last_seen_at = NOW(3) - INTERVAL 10 SECOND WHERE id = ?', [userId]);
    const beforeRows = await queryRows<{ last_seen_at: Date | string }>(
      'SELECT last_seen_at FROM sys_user WHERE id = ?',
      [userId],
    );
    for (let i = 0; i < 3; i += 1) {
      const res = await withAuth(app.httpRequest().get('/api/auth/me'), token);
      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(userId);
    }
    const afterRows = await queryRows<{ last_seen_at: Date | string }>(
      'SELECT last_seen_at FROM sys_user WHERE id = ?',
      [userId],
    );
    expect(new Date(afterRows[0].last_seen_at).getTime()).toBe(new Date(beforeRows[0].last_seen_at).getTime());

    // last_seen_at 为 null 或超过 60 秒时立即刷新
    await executeSql('UPDATE sys_user SET last_seen_at = NULL WHERE id = ?', [userId]);
    await withAuth(app.httpRequest().get('/api/auth/me'), token);
    const nullRefreshed = await queryRows<{ last_seen_at: Date | string | null }>(
      'SELECT last_seen_at FROM sys_user WHERE id = ?',
      [userId],
    );
    expect(nullRefreshed[0].last_seen_at).not.toBeNull();

    // 停用后立即 401（用户存在/启用校验不受节流影响）
    const disable = await withAuth(app.httpRequest().put(`/api/users/${userId}`)).send({ status: 'disabled' });
    expect(disable.status).toBe(200);
    const afterDisable = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(afterDisable.status).toBe(401);
  });

  test('普通用户权限按角色精确查询：改授权立即生效、无角色返回空权限', async () => {
    const menus = (await withAuth(app.httpRequest().get('/api/menus?pageSize=100'))).body.data.list as Array<{
      id: number;
      code: string | null;
    }>;
    const profileMenu = menus.find((menu) => menu.code === 'profile')!;
    const flowMenu = menus.find((menu) => menu.code === 'flow-center')!;
    expect(profileMenu && flowMenu).toBeTruthy();

    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '实时权限角色',
      menuIds: [profileMenu.id],
    });
    expect(roleRes.status).toBe(200);
    const roleId = roleRes.body.data.id as number;

    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'perm-live-user',
      name: '权限实时用户',
      password: 'perm-pass-123',
      roleIds: [roleId],
    });
    expect(userRes.status).toBe(200);
    const token = (await loginAs(app, 'perm-live-user', 'perm-pass-123')).token;

    const initial = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(initial.status).toBe(200);
    expect(initial.body.data.menuIds).toEqual([profileMenu.id]);

    const addGrant = await withAuth(app.httpRequest().put(`/api/roles/${roleId}`)).send({
      menuIds: [profileMenu.id, flowMenu.id],
    });
    expect(addGrant.status).toBe(200);
    const afterAdd = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(afterAdd.body.data.menuIds).toContain(flowMenu.id);
    expect(afterAdd.body.data.menuIds).toHaveLength(2);

    const clearGrant = await withAuth(app.httpRequest().put(`/api/roles/${roleId}`)).send({ menuIds: [] });
    expect(clearGrant.status).toBe(200);
    const afterClear = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(afterClear.body.data.menuIds).toEqual([]);

    // 无角色普通用户
    await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'no-role-user',
      name: '无角色用户',
      password: 'norole-pass-123',
    });
    const noRoleToken = (await loginAs(app, 'no-role-user', 'norole-pass-123')).token;
    const noRoleMe = await withAuth(app.httpRequest().get('/api/auth/me'), noRoleToken);
    expect(noRoleMe.status).toBe(200);
    expect(noRoleMe.body.data).toMatchObject({ menuIds: [], menuCodes: [], buttonCodes: [] });
  });
});
