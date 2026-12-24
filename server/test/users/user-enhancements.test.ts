import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, resetOrgFixtures } from '../helpers/database.ts';

interface UserItemBody {
  id: number;
  username: string;
  idCard: string | null;
  online: boolean;
  lastSeenAt: string | null;
}

const VALID_ID_CARD = '11010519491231002X';

describe('用户管理增强：身份证号与在线状态（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    // 每次用例后 admin 仍可登录；重新获取令牌（上一用例可能已登出）
    adminToken = (await loginAsAdmin(app)).token;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createUser(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/users')).send(payload);
  }

  async function getUsers(): Promise<UserItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/users?pageSize=100'));
    expect(res.status).toBe(200);
    return (res.body.data as { list: UserItemBody[] }).list;
  }

  const BASE_USER = { username: 'zhangsan', name: '张三', password: 'zs-pass-123' };

  describe('身份证号', () => {
    test('新增/编辑可保存 18 位身份证号（校验位通过），列表可见；小写 x 规范化为大写', async () => {
      const created = await createUser({ ...BASE_USER, idCard: '11010519491231002x' });
      expect(created.status).toBe(200);
      expect(created.body.data).toMatchObject({ idCard: VALID_ID_CARD });
      const id = created.body.data.id as number;

      const listed = (await getUsers()).find((user) => user.id === id);
      expect(listed?.idCard).toBe(VALID_ID_CARD);

      // 非必填：未填写时为 null；显式清空保存为 null
      const noCard = await createUser({ username: 'lisi', name: '李四', password: 'ls-pass-123' });
      expect(noCard.status).toBe(200);
      expect(noCard.body.data.idCard).toBeNull();
      const cleared = await withAuth(app.httpRequest().put(`/api/users/${id}`)).send({ idCard: '' });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data.idCard).toBeNull();

      const updated = await withAuth(app.httpRequest().put(`/api/users/${id}`)).send({ idCard: VALID_ID_CARD });
      expect(updated.status).toBe(200);
      expect(updated.body.data.idCard).toBe(VALID_ID_CARD);
    });

    test('身份证号校验：长度/字符/出生日期/校验位不合法均返回 400 且不落库', async () => {
      const invalidValues: unknown[] = [
        '12345',
        '1101051949123100', // 16 位
        '11010519491231002Y', // 非法字符
        '11010519991331002X', // 非法出生日期（13 月）
        '11010519490231002X', // 非法出生日期（2 月 31 日）
        '110105194912310021', // 校验位错误
        123456789,
        { value: VALID_ID_CARD },
      ];
      for (const idCard of invalidValues) {
        const res = await createUser({ ...BASE_USER, idCard });
        expect(res.status, JSON.stringify(idCard)).toBe(400);
        expect(res.body.message, JSON.stringify(idCard)).toBe('身份证号格式不正确');
      }
      expect((await getUsers()).map((user) => user.username)).toEqual(['admin']);

      const created = (await createUser(BASE_USER)).body.data as UserItemBody;
      const badUpdate = await withAuth(app.httpRequest().put(`/api/users/${created.id}`)).send({
        idCard: '110105194912310021',
      });
      expect(badUpdate.status).toBe(400);
      expect(badUpdate.body.message).toBe('身份证号格式不正确');
    });
  });

  describe('是否在线（last_seen_at 15 分钟内）', () => {
    test('登录置为在线；受保护请求刷新时间；超过 15 分钟视为离线；退出登录置离线', async () => {
      const created = (await createUser(BASE_USER)).body.data as UserItemBody;

      // 新建用户尚未登录 → 离线
      let listed = (await getUsers()).find((user) => user.id === created.id)!;
      expect(listed.online).toBe(false);
      expect(listed.lastSeenAt).toBeNull();

      // admin 登录后在线
      const adminListed = (await getUsers()).find((user) => user.username === 'admin')!;
      expect(adminListed.online).toBe(true);

      // zhangsan 登录 → 在线
      const { token } = await loginAs(app, 'zhangsan', 'zs-pass-123');
      listed = (await getUsers()).find((user) => user.id === created.id)!;
      expect(listed.online).toBe(true);
      expect(listed.lastSeenAt).not.toBeNull();

      // 模拟超过 15 分钟未活动 → 离线（admin 同样计算，不硬编码在线）
      await executeSql('UPDATE sys_user SET last_seen_at = NOW() - INTERVAL 16 MINUTE WHERE id = ?', [created.id]);
      listed = (await getUsers()).find((user) => user.id === created.id)!;
      expect(listed.online).toBe(false);

      // 受保护请求刷新 last_seen_at → 重新在线
      const me = await withAuth(app.httpRequest().get('/api/auth/me'), token);
      expect(me.status).toBe(200);
      listed = (await getUsers()).find((user) => user.id === created.id)!;
      expect(listed.online).toBe(true);

      // 退出登录置离线
      const logout = await withAuth(app.httpRequest().post('/api/auth/logout'), token);
      expect(logout.status).toBe(200);
      listed = (await getUsers()).find((user) => user.id === created.id)!;
      expect(listed.online).toBe(false);
      expect(listed.lastSeenAt).toBeNull();

      // admin 同样按 last_seen_at 计算（用具备用户管理权限的观察者查询，避免 admin 自身请求刷新时间）
      const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
      const userManageMenu = (menusRes.body.data as { list: Array<{ id: number; code: string | null }> }).list.find(
        (menu) => menu.code === 'user-manage',
      )!;
      const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
        name: '用户管理员',
        menuIds: [userManageMenu.id],
      });
      expect(roleRes.status).toBe(200);
      const observer = await createUser({
        username: 'observer',
        name: '观察者',
        password: 'obs-pass-123',
        roleIds: [roleRes.body.data.id as number],
      });
      expect(observer.status).toBe(200);
      const observerLogin = await loginAs(app, 'observer', 'obs-pass-123');
      const adminId = (await getUsers()).find((user) => user.username === 'admin')!.id;
      await executeSql('UPDATE sys_user SET last_seen_at = NOW() - INTERVAL 16 MINUTE WHERE id = ?', [adminId]);
      const observed = await withAuth(app.httpRequest().get('/api/users?pageSize=100'), observerLogin.token);
      expect(observed.status).toBe(200);
      const adminOffline = (observed.body.data as { list: UserItemBody[] }).list.find(
        (user) => user.username === 'admin',
      )!;
      expect(adminOffline.online).toBe(false);
      await withAuth(app.httpRequest().delete(`/api/roles/${roleRes.body.data.id as number}`));
    });
  });
});
