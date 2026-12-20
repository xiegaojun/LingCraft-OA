import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetRbacFixtures } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  sort: number;
  isBuiltin: boolean;
}

interface ButtonItemBody {
  id: number;
  menuId: number;
  name: string;
  code: string;
}

interface RoleItemBody {
  id: number;
  name: string;
  remark: string | null;
  menuIds: number[];
  buttonIds: number[];
  userCount: number;
}

interface UserItemBody {
  id: number;
  username: string;
  name: string;
  roleIds: number[];
  roleNames: string[];
}

interface MeBody {
  id: number;
  username: string;
  name: string;
  isSuperAdmin: boolean;
  menuIds: number[];
  menuCodes: string[];
  buttonCodes: string[];
}

const ALL_BUILTIN_CODES = [
  'app-manage',
  'user-manage',
  'org-manage',
  'role-manage',
  'button-manage',
  'profile',
  'form-design',
  'view-design',
  'flow-design',
  'dashboard-design',
  'flow-center',
  'file-manage',
  'settings',
];

describe('角色授权生效：用户多角色并集、/api/auth/me 权限、/api/menus/mine 过滤与 admin 绕过（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let menuIdByCode: Record<string, number>;
  let menuIdByCodeSorted: number[];

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const res = await app.httpRequest().get('/api/menus?pageSize=100').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const menus = (res.body.data as { list: MenuItemBody[] }).list;
    menuIdByCode = Object.fromEntries(menus.map((menu) => [menu.code ?? '', menu.id]));
    menuIdByCodeSorted = ALL_BUILTIN_CODES.map((code) => menuIdByCode[code]);
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createExternalMenu(name: string): Promise<MenuItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send({
      name,
      icon: '🔗',
      sort: 500,
      contentType: 'external',
      target: 'https://example.com/orders',
    });
    expect(res.status).toBe(200);
    return res.body.data as MenuItemBody;
  }

  async function createButton(menuId: number, name: string, code: string): Promise<ButtonItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/buttons')).send({ menuId, name, code });
    expect(res.status).toBe(200);
    return res.body.data as ButtonItemBody;
  }

  async function createRole(payload: Record<string, unknown>): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function createUser(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/users')).send(payload);
  }

  async function updateUser(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/users/${id}`)).send(payload);
  }

  async function fetchMe(token: string): Promise<MeBody> {
    const res = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as MeBody;
  }

  async function fetchMine(token: string): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/mine'), token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as MenuItemBody[];
  }

  test('用户可分配多个角色：用户列表/新增/编辑返回角色，权限为所有角色并集（/api/auth/me 与 /api/menus/mine）', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    const exportBtn = await createButton(orderMenu.id, '导出', 'order:export');
    const printBtn = await createButton(orderMenu.id, '打印', 'order:print');
    const approveBtn = await createButton(orderMenu.id, '审批', 'order:approve');

    const catalogRole = await createRole({
      name: '目录管理员',
      menuIds: [menuIdByCode['user-manage'], menuIdByCode['button-manage']],
      buttonIds: [exportBtn.id, approveBtn.id],
    });
    const orgRole = await createRole({
      name: '组织管理员',
      menuIds: [menuIdByCode['org-manage'], menuIdByCode['button-manage']],
      buttonIds: [printBtn.id],
    });

    const createdRes = await createUser({
      username: 'bob',
      name: '鲍勃',
      password: 'bob-pass-123',
      roleIds: [orgRole.id, catalogRole.id],
    });
    expect(createdRes.status).toBe(200);
    const created = createdRes.body.data as UserItemBody;
    expect(created).toMatchObject({
      username: 'bob',
      roleIds: [catalogRole.id, orgRole.id].sort((a, b) => a - b),
      roleNames: ['目录管理员', '组织管理员'],
    });

    // 登录响应与 /api/auth/me 均返回权限并集
    const login = await loginAs(app, 'bob', 'bob-pass-123');
    const loginPermissions = login.body.data.user as unknown as MeBody;
    const expectedMenuIds = [menuIdByCode['user-manage'], menuIdByCode['org-manage'], menuIdByCode['button-manage']];
    const me = await fetchMe(login.token);
    expect(me).toMatchObject({
      username: 'bob',
      isSuperAdmin: false,
      menuIds: expectedMenuIds,
      menuCodes: ['user-manage', 'org-manage', 'button-manage'],
      buttonCodes: ['order:export', 'order:print', 'order:approve'],
    });
    expect(loginPermissions).toMatchObject({
      menuIds: expectedMenuIds,
      menuCodes: ['user-manage', 'org-manage', 'button-manage'],
      buttonCodes: ['order:export', 'order:print', 'order:approve'],
    });

    // 桌面可见菜单只包含有菜单权限的菜单，保持菜单排序值顺序
    const mine = await fetchMine(login.token);
    expect(mine.map((menu) => menu.code)).toEqual(['user-manage', 'org-manage', 'button-manage']);
    expect(mine.map((menu) => menu.id)).toEqual(expectedMenuIds);

    // 角色被用户引用时不可删除并给出明确提示
    const deleteInUse = await withAuth(app.httpRequest().delete(`/api/roles/${catalogRole.id}`));
    expect(deleteInUse.status).toBe(400);
    expect(deleteInUse.body).toEqual({
      code: 400,
      message: '角色「目录管理员」已分配给用户，无法删除，请先取消用户的该角色',
      data: null,
    });

    // 编辑用户角色：只保留组织管理员角色，权限随之收窄
    const updatedRes = await updateUser(created.id, { roleIds: [orgRole.id] });
    expect(updatedRes.status).toBe(200);
    expect(updatedRes.body.data).toMatchObject({ roleIds: [orgRole.id], roleNames: ['组织管理员'] });

    const meAfterUpdate = await fetchMe(login.token);
    expect(meAfterUpdate).toMatchObject({
      menuIds: [menuIdByCode['org-manage'], menuIdByCode['button-manage']],
      menuCodes: ['org-manage', 'button-manage'],
      buttonCodes: ['order:print'],
    });
    expect((await fetchMine(login.token)).map((menu) => menu.code)).toEqual(['org-manage', 'button-manage']);

    // 取消全部角色后不可删除的角色可被删除，该用户不再可见任何菜单且无按钮权限码
    const clearedRes = await updateUser(created.id, { roleIds: [] });
    expect(clearedRes.status).toBe(200);
    expect(clearedRes.body.data).toMatchObject({ roleIds: [], roleNames: [] });

    const deleteRole = await withAuth(app.httpRequest().delete(`/api/roles/${catalogRole.id}`));
    expect(deleteRole.status).toBe(200);

    const meCleared = await fetchMe(login.token);
    expect(meCleared).toMatchObject({ menuIds: [], menuCodes: [], buttonCodes: [] });
    expect(await fetchMine(login.token)).toEqual([]);

    // 用户列表中角色展示同步
    const list = await withAuth(app.httpRequest().get('/api/users'));
    expect(list.status).toBe(200);
    const bob = (list.body.data as { list: UserItemBody[] }).list.find((user) => user.username === 'bob');
    expect(bob).toMatchObject({ roleIds: [], roleNames: [] });
  });

  test('给用户授权新角色后无需重新登录：同一令牌刷新 /api/menus/mine 与 /api/auth/me 即可见菜单变化', async () => {
    const createdRes = await createUser({ username: 'carol', name: '卡罗尔', password: 'carol-pass-1' });
    expect(createdRes.status).toBe(200);
    const userId = createdRes.body.data.id as number;
    expect(createdRes.body.data).toMatchObject({ roleIds: [], roleNames: [] });

    const login = await loginAs(app, 'carol', 'carol-pass-1');
    expect(await fetchMine(login.token)).toEqual([]);
    expect(await fetchMe(login.token)).toMatchObject({ menuIds: [], menuCodes: [], buttonCodes: [] });

    // 授予角色：用户管理菜单权限
    const role = await createRole({ name: '用户管理员', menuIds: [menuIdByCode['user-manage']] });
    const assignRes = await updateUser(userId, { roleIds: [role.id] });
    expect(assignRes.status).toBe(200);

    expect((await fetchMine(login.token)).map((menu) => menu.code)).toEqual(['user-manage']);
    expect(await fetchMe(login.token)).toMatchObject({
      menuIds: [menuIdByCode['user-manage']],
      menuCodes: ['user-manage'],
    });

    // 再授予一个角色：权限并集扩大
    const profileRole = await createRole({ name: '个人中心角色', menuIds: [menuIdByCode['profile']] });
    await updateUser(userId, { roleIds: [role.id, profileRole.id] });
    expect((await fetchMine(login.token)).map((menu) => menu.code)).toEqual(['user-manage', 'profile']);
  });

  test('新增/编辑用户时的角色校验：角色必须存在，roleIds 必须为数组', async () => {
    const missingRole = await createUser({
      username: 'dave',
      name: '戴夫',
      password: 'dave-pass-1',
      roleIds: [999999],
    });
    expect(missingRole.status).toBe(400);
    expect(missingRole.body.code).toBe(400);

    const badType = await createUser({
      username: 'dave',
      name: '戴夫',
      password: 'dave-pass-1',
      roleIds: 'admin',
    });
    expect(badType.status).toBe(400);

    const badElement = await createUser({
      username: 'dave',
      name: '戴夫',
      password: 'dave-pass-1',
      roleIds: [1.5],
    });
    expect(badElement.status).toBe(400);

    const ok = await createUser({ username: 'dave', name: '戴夫', password: 'dave-pass-1' });
    expect(ok.status).toBe(200);
    const userId = ok.body.data.id as number;

    const updateMissing = await updateUser(userId, { roleIds: [999999] });
    expect(updateMissing.status).toBe(400);
    const updateBadType = await updateUser(userId, { roleIds: null });
    expect(updateBadType.status).toBe(400);

    // 未提交 roleIds 的编辑不改变已有角色
    const role = await createRole({ name: '保留角色' });
    await updateUser(userId, { roleIds: [role.id] });
    const rename = await updateUser(userId, { name: '戴夫（改）' });
    expect(rename.status).toBe(200);
    expect(rename.body.data).toMatchObject({ name: '戴夫（改）', roleIds: [role.id], roleNames: ['保留角色'] });

    // 重复角色 id 去重
    const dedupe = await updateUser(userId, { roleIds: [role.id, role.id] });
    expect(dedupe.status).toBe(200);
    expect(dedupe.body.data).toMatchObject({ roleIds: [role.id], roleNames: ['保留角色'] });
  });

  test('删除用户时清理其角色关联（不再计入角色引用用户数，角色可删除）', async () => {
    const role = await createRole({ name: '临时角色', menuIds: [menuIdByCode['profile']] });
    const createdRes = await createUser({
      username: 'erin',
      name: '艾琳',
      password: 'erin-pass-1',
      roleIds: [role.id],
    });
    expect(createdRes.status).toBe(200);
    const userId = createdRes.body.data.id as number;

    const rolesBefore = await withAuth(app.httpRequest().get('/api/roles'));
    expect((rolesBefore.body.data as { list: RoleItemBody[] }).list[0]).toMatchObject({ id: role.id, userCount: 1 });

    const removed = await withAuth(app.httpRequest().delete(`/api/users/${userId}`));
    expect(removed.status).toBe(200);

    const rolesAfter = await withAuth(app.httpRequest().get('/api/roles'));
    expect((rolesAfter.body.data as { list: RoleItemBody[] }).list[0]).toMatchObject({ id: role.id, userCount: 0 });

    const deleteRole = await withAuth(app.httpRequest().delete(`/api/roles/${role.id}`));
    expect(deleteRole.status).toBe(200);
  });

  test('admin 不受角色限制：/api/auth/me 返回全部菜单与全部按钮权限码（含内置固定按钮），/api/menus/mine 返回全部菜单', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    await createButton(orderMenu.id, '导出', 'order:export');
    await createButton(orderMenu.id, '打印', 'order:print');

    const me = await fetchMe(adminToken);
    expect(me.isSuperAdmin).toBe(true);
    expect(me.menuIds).toEqual([...menuIdByCodeSorted, orderMenu.id]);
    expect(me.menuCodes).toEqual(ALL_BUILTIN_CODES);
    expect(me.buttonCodes).toEqual(
      expect.arrayContaining([
        'order:export',
        'order:print',
        `menu:${menuIdByCode['app-manage']}:add`,
        `menu:${menuIdByCode['user-manage']}:resetPassword`,
        `menu:${menuIdByCode['org-manage']}:user`,
        `menu:${menuIdByCode['file-manage']}:upload`,
        `menu:${menuIdByCode['profile']}:changePassword`,
      ]),
    );

    const mine = await fetchMine(adminToken);
    expect(mine.map((menu) => menu.code)).toEqual([...ALL_BUILTIN_CODES, null]);
    expect(mine[mine.length - 1]).toMatchObject({ id: orderMenu.id, name: '订单管理' });

    // 即使创建了没有任何角色的普通用户，admin 也不受影响
    await createUser({ username: 'frank', name: '弗兰克', password: 'frank-pass-1' });
    expect((await fetchMine(adminToken)).length).toBe(14);
  });
});
