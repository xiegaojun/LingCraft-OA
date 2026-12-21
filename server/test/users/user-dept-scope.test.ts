import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetOrgFixtures } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  code: string | null;
}

interface GrantButtonNode {
  configId: number;
  code: string;
}

interface GrantMenuNode {
  code: string | null;
  children: GrantButtonNode[];
}

interface UserItemBody {
  id: number;
  username: string;
  deptIds: number[];
}

/**
 * 用户列表按部门过滤与组织架构「用户」弹窗权限（票 #49，Seam A）：
 * - `GET /api/users?deptId=` 按主部门或任一所属部门过滤（含兼任部门），可与 keyword/分页组合；
 * - 组织架构操作者（org-manage 菜单 + 固定按钮「用户」）可读取用户列表/候选项并在弹窗内新增用户，
 *   删除仍按用户管理删除按钮权限校验（不绕过权限）。
 */
describe('用户按部门过滤与组织架构用户弹窗权限（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;
  let rdDeptId: number;
  let marketDeptId: number;
  let menuIdByCode: Record<string, number>;
  let treeByCode: Record<string, GrantMenuNode>;
  let sequence = 0;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    menuIdByCode = Object.fromEntries(menus.map((menu) => [menu.code ?? '', menu.id]));
    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = (grantRes.body.data as { tree: GrantMenuNode[] }).tree;
    treeByCode = Object.fromEntries(tree.map((node) => [node.code ?? '', node]));
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'));
    rootDeptId = (tree.body.data as Array<{ id: number }>)[0].id;
    rdDeptId = await createDept('研发部', rootDeptId);
    marketDeptId = await createDept('市场部', rootDeptId);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createDept(name: string, parentId: number | null): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createUser(payload: Record<string, unknown>): Promise<UserItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as UserItemBody;
  }

  async function listUsers(query: string, token = adminToken): Promise<{ status: number; body: any }> {
    const res = await withAuth(app.httpRequest().get(`/api/users?${query}`), token);
    return { status: res.status, body: res.body };
  }

  function fixedConfigId(menuCode: string, action: string): number {
    const node = treeByCode[menuCode];
    expect(node, menuCode).toBeTruthy();
    const child = node.children.find((item) => item.code === `menu:${menuIdByCode[menuCode]}:${action}`);
    expect(child, `${menuCode}/${action}`).toBeTruthy();
    return child!.configId;
  }

  function buttonCode(menuCode: string, action: string): string {
    return `menu:${menuIdByCode[menuCode]}:${action}`;
  }

  /** 夹具：创建角色（菜单权限 + 指定内置应用固定按钮）并创建用户，返回令牌与用户 id */
  async function userWithGrants(
    prefix: string,
    grants: Record<string, string[]>,
  ): Promise<{ token: string; userId: number }> {
    sequence += 1;
    const username = `${prefix}-${sequence}`;
    const menuCodes = Object.keys(grants);
    const configIds = menuCodes.flatMap((menuCode) =>
      grants[menuCode].map((action) => fixedConfigId(menuCode, action)),
    );
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: `${username}-role`,
      menuIds: menuCodes.map((menuCode) => menuIdByCode[menuCode]),
      buttonConfigIds: configIds,
    });
    expect(roleRes.status).toBe(200);
    const roleId = roleRes.body.data.id as number;
    const user = await createUser({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds: [roleId],
    });
    const token = (await loginAs(app, username, `${username}-pass`)).token;
    return { token, userId: user.id };
  }

  test('GET /api/users?deptId= 按主部门或任一所属部门过滤（含兼任），可与 keyword 与分页组合', async () => {
    const zhang = await createUser({
      username: 'zhangsan',
      name: '张三',
      password: 'zs-pass-123',
      deptIds: [rdDeptId, marketDeptId],
      primaryDeptId: marketDeptId,
    });
    const li = await createUser({
      username: 'lisi',
      name: '李四',
      password: 'ls-pass-123',
      deptIds: [rdDeptId],
      primaryDeptId: rdDeptId,
    });
    await createUser({
      username: 'wangwu',
      name: '王五',
      password: 'ww-pass-123',
      deptIds: [marketDeptId],
      primaryDeptId: marketDeptId,
    });

    // 研发部：zhangsan 兼任 + lisi 主部门；不含 market 主部门的 wangwu 与总部 admin
    const rd = await listUsers(`deptId=${rdDeptId}&pageSize=100`);
    expect(rd.status).toBe(200);
    expect(rd.body.data.total).toBe(2);
    expect((rd.body.data.list as UserItemBody[]).map((user) => user.id).sort((a, b) => a - b)).toEqual(
      [zhang.id, li.id].sort((a, b) => a - b),
    );

    // 市场部：zhangsan（主部门）+ wangwu
    const market = await listUsers(`deptId=${marketDeptId}&pageSize=100`);
    expect(market.status).toBe(200);
    expect(market.body.data.total).toBe(2);
    const marketUsernames = (market.body.data.list as Array<{ username: string }>).map((user) => user.username).sort();
    expect(marketUsernames).toEqual(['wangwu', 'zhangsan']);

    // 部门过滤与关键字搜索组合
    const keyword = await listUsers(`deptId=${rdDeptId}&keyword=${encodeURIComponent('李四')}`);
    expect(keyword.status).toBe(200);
    expect(keyword.body.data.total).toBe(1);
    expect(keyword.body.data.list[0]).toMatchObject({ id: li.id, username: 'lisi' });

    // 分页在部门过滤后的集合内切片
    const paged = await listUsers(`deptId=${rdDeptId}&page=2&pageSize=10`);
    expect(paged.status).toBe(200);
    expect(paged.body.data).toMatchObject({ total: 2, page: 2, pageSize: 10 });
    expect(paged.body.data.list).toEqual([]);

    // 不存在的部门返回空列表；非法 deptId 返回 400
    const missing = await listUsers('deptId=999999');
    expect(missing.status).toBe(200);
    expect(missing.body.data).toMatchObject({ total: 0, list: [] });
    for (const raw of ['abc', '0', '-1']) {
      const invalid = await listUsers(`deptId=${raw}`);
      expect(invalid.status).toBe(400);
      expect(invalid.body).toMatchObject({ code: 400, message: '部门参数不正确', data: null });
    }
  });

  test('组织架构「用户」按钮：可读取部门用户/候选项并新增用户；删除仍需用户管理删除按钮权限', async () => {
    const orgUser = await userWithGrants('org-user-perm', { 'org-manage': ['user'] });
    await createUser({
      username: 'scoped-user',
      name: '部门用户',
      password: 'scoped-pass-1',
      deptIds: [rdDeptId],
      primaryDeptId: rdDeptId,
    });

    // 组织架构·用户可读取用户列表（按部门过滤）与用户表单候选项
    const scoped = await listUsers(`deptId=${rdDeptId}`, orgUser.token);
    expect(scoped.status).toBe(200);
    expect((scoped.body.data.list as UserItemBody[]).map((user) => user.username)).toEqual(['scoped-user']);
    const options = await withAuth(app.httpRequest().get('/api/users/options'), orgUser.token);
    expect(options.status).toBe(200);
    expect((options.body.data as { depts: unknown[] }).depts.length).toBeGreaterThan(0);

    // 组织架构·用户可在部门用户弹窗中新增用户（预填主部门）
    const createdRes = await withAuth(app.httpRequest().post('/api/users'), orgUser.token).send({
      username: 'created-by-org-user',
      name: '组织架构新增',
      password: 'org-pass-123',
      deptIds: [marketDeptId],
      primaryDeptId: marketDeptId,
    });
    expect(createdRes.status).toBe(200);
    const createdId = createdRes.body.data.id as number;
    expect(createdRes.body.data).toMatchObject({ deptIds: [marketDeptId], primaryDeptId: marketDeptId });

    // 删除仍按用户管理删除权限校验（缺失返回 403）
    const deniedDelete = await withAuth(app.httpRequest().delete(`/api/users/${createdId}`), orgUser.token);
    expect(deniedDelete.status).toBe(403);
    expect(deniedDelete.body.code).toBe(403);
    expect(deniedDelete.body.data).toBeNull();
    expect(deniedDelete.body.message).toContain('无权限');
    // 编辑/重置密码/批量删除等其他用户管理写接口仍拒绝
    const deniedUpdate = await withAuth(app.httpRequest().put(`/api/users/${createdId}`), orgUser.token).send({
      name: '越权改名',
    });
    expect(deniedUpdate.status).toBe(403);
    const deniedReset = await withAuth(
      app.httpRequest().post(`/api/users/${createdId}/reset-password`),
      orgUser.token,
    ).send({ password: 'reset-pass-1' });
    expect(deniedReset.status).toBe(403);
    const deniedBatch = await withAuth(app.httpRequest().post('/api/users/batch-delete'), orgUser.token).send({
      ids: [createdId],
    });
    expect(deniedBatch.status).toBe(403);

    // 同时拥有用户管理删除按钮权限时可删除
    const orgUserDeleter = await userWithGrants('org-user-deleter', {
      'org-manage': ['user'],
      'user-manage': ['delete'],
    });
    const deleted = await withAuth(app.httpRequest().delete(`/api/users/${createdId}`), orgUserDeleter.token);
    expect(deleted.status).toBe(200);
  });

  test('组织架构无「用户」按钮不能访问用户接口；用户管理按钮权限语义保持不变', async () => {
    // 组织架构菜单但未授予「用户」按钮：用户接口一律 403
    const orgNoUser = await userWithGrants('org-no-user', { 'org-manage': ['add', 'edit', 'delete'] });
    for (const url of ['/api/users', `/api/users?deptId=${rdDeptId}`, '/api/users/options']) {
      const denied = await withAuth(app.httpRequest().get(url), orgNoUser.token);
      expect(denied.status, url).toBe(403);
      expect(denied.body.message).toContain('无权限访问');
    }
    const deniedCreate = await withAuth(app.httpRequest().post('/api/users'), orgNoUser.token).send({
      username: 'nope-org-user',
      name: '越权新增',
      password: 'nope-pass-123',
    });
    expect(deniedCreate.status).toBe(403);
    expect(deniedCreate.body.message).toContain('无权限访问');

    // 用户管理菜单但缺少新增按钮：新增 403 缺少按钮权限（原有细粒度语义不变）
    const userNoAdd = await userWithGrants('user-no-add', { 'user-manage': ['edit'] });
    const missingAdd = await withAuth(app.httpRequest().post('/api/users'), userNoAdd.token).send({
      username: 'nope-user-add',
      name: '缺新增按钮',
      password: 'nope-pass-123',
    });
    expect(missingAdd.status).toBe(403);
    expect(missingAdd.body.message).toBe(`无权限执行该操作（缺少按钮权限「${buttonCode('user-manage', 'add')}」）`);

    // 用户管理菜单 + 新增按钮：新增可用；读取列表按用户管理菜单权限可用
    const userAdder = await userWithGrants('user-adder-only', { 'user-manage': ['add'] });
    const allowedList = await withAuth(app.httpRequest().get('/api/users'), userAdder.token);
    expect(allowedList.status).toBe(200);
    const created = await withAuth(app.httpRequest().post('/api/users'), userAdder.token).send({
      username: 'created-by-user-adder',
      name: '用户管理新增',
      password: 'adder-pass-1',
    });
    expect(created.status).toBe(200);
  });
});
