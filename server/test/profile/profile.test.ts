import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetOrgFixtures, resetRbacFixtures } from '../helpers/database.ts';

interface ProfileBody {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  isSuperAdmin: boolean;
}

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  sort: number;
}

interface RoleItemBody {
  id: number;
  name: string;
}

interface UserItemBody {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  roleIds: number[];
}

const VALID_PASSWORD = 'alice-pass-1';
const NEW_PASSWORD = 'alice-pass-2';

describe('个人中心：本人资料、修改密码、越权防护与菜单权限（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let profileMenuId: number;
  let userManageMenuId: number;
  let rootDeptId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    await resetRbacFixtures();
    const menusRes = await withAuth(app.httpRequest().get('/api/menus'));
    expect(menusRes.status).toBe(200);
    const menus = menusRes.body.data as MenuItemBody[];
    profileMenuId = menus.find((menu) => menu.code === 'profile')!.id;
    userManageMenuId = menus.find((menu) => menu.code === 'user-manage')!.id;
    const treeRes = await withAuth(app.httpRequest().get('/api/depts/tree'));
    expect(treeRes.status).toBe(200);
    rootDeptId = treeRes.body.data[0].id as number;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createDept(name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId: rootDeptId });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createRole(payload: Record<string, unknown>): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function createUser(payload: Record<string, unknown>): Promise<UserItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as UserItemBody;
  }

  async function fetchMine(token: string): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/mine'), token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as MenuItemBody[];
  }

  function getProfile(token: string) {
    return withAuth(app.httpRequest().get('/api/profile'), token);
  }

  function updateProfile(token: string, payload: unknown) {
    return withAuth(app.httpRequest().put('/api/profile'), token).send(payload as object);
  }

  function changePassword(token: string, payload: unknown) {
    return withAuth(app.httpRequest().put('/api/profile/password'), token).send(payload as object);
  }

  function loginRequest(username: string, password: string) {
    return app.httpRequest().post('/api/auth/login').send({ username, password });
  }

  /** 夹具：研发部 + 仅拥有「个人中心」菜单权限的角色 + 用户 alice（含手机/邮箱/部门） */
  async function seedAlice() {
    const deptId = await createDept('研发部');
    const role = await createRole({ name: '普通员工', menuIds: [profileMenuId] });
    const user = await createUser({
      username: 'alice',
      name: '爱丽丝',
      password: VALID_PASSWORD,
      phone: '13800000001',
      email: 'alice@example.com',
      deptId,
      roleIds: [role.id],
    });
    const login = await loginAs(app, 'alice', VALID_PASSWORD);
    return { deptId, role, user, token: login.token };
  }

  test('有个人中心菜单权限的用户可见该菜单并读取本人资料（含所属部门，不含密码哈希）；admin 亦可读取本人资料', async () => {
    const { deptId, user, token } = await seedAlice();

    // 菜单权限过滤：有「个人中心」菜单权限 → 桌面可见该菜单
    const mine = await fetchMine(token);
    expect(mine.map((menu) => menu.code)).toEqual(['profile']);
    expect(mine[0]).toMatchObject({ id: profileMenuId, name: '个人中心' });

    const res = await getProfile(token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toEqual({
      id: user.id,
      username: 'alice',
      name: '爱丽丝',
      phone: '13800000001',
      email: 'alice@example.com',
      deptId,
      deptName: '研发部',
      isSuperAdmin: false,
    });
    // 不泄漏密码哈希
    expect(JSON.stringify(res.body.data)).not.toContain('$2');

    // admin（超管绕过权限校验）读取本人资料：归属种子部门「总部」
    const adminRes = await getProfile(adminToken);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data).toMatchObject({
      username: 'admin',
      name: '超级管理员',
      phone: null,
      email: null,
      deptId: rootDeptId,
      deptName: '总部',
      isSuperAdmin: true,
    });
    expect(JSON.stringify(adminRes.body.data)).not.toContain('$2');
  });

  test('无个人中心菜单权限的用户看不到该菜单且访问个人中心接口返回 403；未登录返回 401', async () => {
    // 仅有「用户管理」菜单权限的用户：桌面看不到个人中心
    const role = await createRole({ name: '用户管理员', menuIds: [userManageMenuId] });
    await createUser({ username: 'bob', name: '鲍勃', password: 'bob-pass-1', roleIds: [role.id] });
    const bobToken = (await loginAs(app, 'bob', 'bob-pass-1')).token;
    const bobMine = await fetchMine(bobToken);
    expect(bobMine.map((menu) => menu.code)).toEqual(['user-manage']);
    expect(bobMine.some((menu) => menu.code === 'profile')).toBe(false);

    const denied = await getProfile(bobToken);
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ code: 403, message: '无权限访问「个人中心」', data: null });

    // 未分配任何角色的普通用户：桌面无图标，接口 403
    await createUser({ username: 'carol', name: '卡罗尔', password: 'carol-pass-1' });
    const carolToken = (await loginAs(app, 'carol', 'carol-pass-1')).token;
    expect(await fetchMine(carolToken)).toEqual([]);
    expect((await getProfile(carolToken)).status).toBe(403);

    // 未登录访问个人中心接口返回 401
    const anon = await app.httpRequest().get('/api/profile');
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });
  });
});
