import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import {
  closeTestApp,
  createTestApp,
  dropBusinessTables,
  executeSql,
  queryRows,
  resetOrgFixtures,
  resetRbacFixtures,
} from '../helpers/database.ts';

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
  'sys_user_setting',
  'sys_file',
  'sys_file_folder',
  'form_def',
  'view_def',
  'dashboard_def',
  'flow_def',
  'flow_instance',
  'flow_task',
  'flow_approval_record',
  'flow_cc',
  'serial_counter',
]);

const DATETIME_FORMAT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

interface MenuItemBody {
  id: number;
  code: string | null;
}

interface GrantButtonNode {
  configId: number;
  code: string;
}

interface RecycleBuiltinBody {
  type: string;
  appName: string;
  typeName: string;
  id: number;
  name: string;
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

interface RecycleBuiltinListBody {
  list: RecycleBuiltinBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface FileItemBody {
  id: number;
  name: string;
  key: string;
  url: string;
}

describe('回收站内置应用数据：内置应用实体软删/恢复/彻底删除、可见性与权限（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let recycleMenuId: number;
  let restoreBuiltinConfigId: number;
  let purgeBuiltinConfigId: number;
  let restoreBusinessConfigId: number;
  let purgeBusinessConfigId: number;
  let rootDeptId: number;
  let roleManageMenuId: number;
  let roleManageDeleteConfigId: number;
  let profileMenuId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    await resetOrgFixtures();
    await executeSql('DELETE FROM sys_file');
    await executeSql('DELETE FROM sys_file_folder WHERE parent_id IS NOT NULL');
    await executeSql('DELETE FROM sys_file_folder WHERE kind = ?', ['user']);
    await dropBusinessTables(METADATA_TABLES);
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM flow_def');
    await executeSql('DELETE FROM dashboard_def');

    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    recycleMenuId = menus.find((menu) => menu.code === 'recycle-bin')!.id;
    roleManageMenuId = menus.find((menu) => menu.code === 'role-manage')!.id;
    profileMenuId = menus.find((menu) => menu.code === 'profile')!.id;

    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = (grantRes.body.data as { tree: Array<{ code: string | null; children: GrantButtonNode[] }> }).tree;
    const recycleButtons = tree.find((node) => node.code === 'recycle-bin')?.children ?? [];
    restoreBuiltinConfigId = recycleButtons.find((button) => button.code.endsWith(':restoreBuiltin'))!.configId;
    purgeBuiltinConfigId = recycleButtons.find((button) => button.code.endsWith(':purgeBuiltin'))!.configId;
    restoreBusinessConfigId = recycleButtons.find((button) => button.code.endsWith(':restoreBusiness'))!.configId;
    purgeBusinessConfigId = recycleButtons.find((button) => button.code.endsWith(':purgeBusiness'))!.configId;
    const roleManageButtons = tree.find((node) => node.code === 'role-manage')?.children ?? [];
    roleManageDeleteConfigId = roleManageButtons.find((button) => button.code.endsWith(':delete'))!.configId;
    expect(restoreBuiltinConfigId).toBeGreaterThan(0);
    expect(purgeBuiltinConfigId).toBeGreaterThan(0);

    const treeRes = await withAuth(app.httpRequest().get('/api/depts/tree'));
    expect(treeRes.status).toBe(200);
    const roots = treeRes.body.data as Array<{ id: number; name: string }>;
    rootDeptId = roots.find((dept) => dept.name === '总部')!.id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createRole(name: string, menuIds: number[] = [], buttonConfigIds: number[] = []): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, menuIds, buttonConfigIds });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.id as number;
  }

  async function createUserAndLogin(username: string, roleIds: number[], name = '测试用户', deptIds?: number[]) {
    const payload: Record<string, unknown> = { username, name, password: 'user-pass-1', roleIds };
    if (deptIds !== undefined) {
      payload.deptIds = deptIds;
      payload.primaryDeptId = deptIds[0] ?? null;
    }
    const res = await withAuth(app.httpRequest().post('/api/users')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const userId = res.body.data.id as number;
    const login = await loginAs(app, username, 'user-pass-1');
    return { token: login.token, userId };
  }

  async function createBuiltinOperator(username: string) {
    const roleId = await createRole(
      `${username}角色`,
      [recycleMenuId, roleManageMenuId],
      [restoreBuiltinConfigId, purgeBuiltinConfigId, roleManageDeleteConfigId],
    );
    return createUserAndLogin(username, [roleId], '回收站操作员');
  }

  async function listBuiltin(token: string, query = ''): Promise<RecycleBuiltinListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/recycle/builtin${query}`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecycleBuiltinListBody;
  }

  async function createDept(name: string, parentId: number | null): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.id as number;
  }

  async function createForm(name: string, tableName: string): Promise<{ id: number; tableName: string }> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name,
      tableName,
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number; tableName: string };
  }

  async function createExternalMenu(name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send({
      name,
      icon: '🔗',
      sort: 300,
      contentType: 'external',
      target: 'https://example.com/',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.id as number;
  }

  async function uploadFile(token: string, folderId: number, filename: string): Promise<FileItemBody> {
    let req = app.httpRequest().post('/api/files/upload').set('Authorization', `Bearer ${token}`);
    req = req.field('source', 'file').field('folderId', String(folderId));
    req = req.attach('files', Buffer.from('hello'), { filename, contentType: 'text/plain' });
    const res = await req;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as FileItemBody[])[0];
  }

  test('内置应用数据可见性与权限：所有回收站可见者可见；恢复/彻底删除按内置应用按钮校验且可操作他人删除的条目', async () => {
    const viewerRole = await createRole('回收站访客', [recycleMenuId]);
    const viewer = await createUserAndLogin('viewer', [viewerRole], '访客');
    const bizRole = await createRole(
      '回收站业务操作员',
      [recycleMenuId],
      [restoreBusinessConfigId, purgeBusinessConfigId],
    );
    const bizOnly = await createUserAndLogin('bizonly', [bizRole], '业务操作员');
    const operator = await createBuiltinOperator('operator');

    const menuId = await createExternalMenu('外部菜单');
    const removeRes = await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`));
    expect(removeRes.status).toBe(200);

    // 所有拥有回收站菜单权限的用户都能看到（含无按钮权限的只读访客）
    const list = await listBuiltin(viewer.token);
    const item = list.list.find((entry) => entry.type === 'menu' && entry.id === menuId);
    expect(item).toBeDefined();
    expect(item).toMatchObject({
      type: 'menu',
      appName: '应用管理',
      typeName: '菜单',
      name: '外部菜单',
      deletedBy: adminId,
      deletedByName: '超级管理员',
    });
    expect(item!.deletedAt).toMatch(DATETIME_FORMAT);

    // 无内置应用按钮权限：恢复/彻底删除均 403，提示缺少对应按钮权限码
    for (const call of [
      () => withAuth(app.httpRequest().post(`/api/recycle/builtin/menu/${menuId}/restore`), viewer.token),
      () => withAuth(app.httpRequest().delete(`/api/recycle/builtin/menu/${menuId}`), viewer.token),
    ]) {
      const res = await call();
      expect(res.status).toBe(403);
      expect(res.body.message).toContain(`menu:${recycleMenuId}:`);
    }
    // 仅有业务数据恢复/彻底删除权限：内置应用恢复/彻底删除 403
    const bizDenied = await withAuth(
      app.httpRequest().post(`/api/recycle/builtin/menu/${menuId}/restore`),
      bizOnly.token,
    );
    expect(bizDenied.status).toBe(403);
    expect(bizDenied.body.message).toContain(`menu:${recycleMenuId}:restoreBuiltin`);

    // 拥有内置应用恢复权限的用户可恢复他人（admin）删除的条目
    const restored = await withAuth(
      app.httpRequest().post(`/api/recycle/builtin/menu/${menuId}/restore`),
      operator.token,
    );
    expect(restored.status).toBe(200);
    expect((await listBuiltin(operator.token)).list.some((entry) => entry.id === menuId)).toBe(false);
    const menus = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect((menus.body.data as { list: MenuItemBody[] }).list.some((menu) => menu.id === menuId)).toBe(true);

    // 再次删除后由 operator 彻底删除（物理删除菜单行）
    expect((await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`))).status).toBe(200);
    const purged = await withAuth(app.httpRequest().delete(`/api/recycle/builtin/menu/${menuId}`), operator.token);
    expect(purged.status).toBe(200);
    expect(await queryRows('SELECT id FROM sys_menu WHERE id = ?', [menuId])).toHaveLength(0);

    // 未知类型/不存在条目：404
    expect(
      (await withAuth(app.httpRequest().post('/api/recycle/builtin/unknown/1/restore'), operator.token)).status,
    ).toBe(404);
    expect((await withAuth(app.httpRequest().delete('/api/recycle/builtin/user/999999'), operator.token)).status).toBe(
      404,
    );
  });

  test('内置应用页签列排序：默认删除时间倒序、白名单升降序与跨页、非法字段/方向 400', async () => {
    const operator = await createBuiltinOperator('operator');
    const alphaMenuId = await createExternalMenu('Alpha菜单');
    const betaMenuId = await createExternalMenu('Beta菜单');
    const gammaMenuId = await createExternalMenu('Gamma菜单');
    for (const menuId of [alphaMenuId, betaMenuId, gammaMenuId]) {
      expect((await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`))).status).toBe(200);
    }
    // 另一删除人（回收站操作员）删除一个角色，用于区分 deletedBy 排序
    const roleId = await createRole('Delta角色');
    expect((await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`), operator.token)).status).toBe(200);
    // 固定删除时间以便断言删除时间排序
    await executeSql('UPDATE sys_role SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:00', roleId]);
    await executeSql('UPDATE sys_menu SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:01', alphaMenuId]);
    await executeSql('UPDATE sys_menu SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:02', betaMenuId]);
    await executeSql('UPDATE sys_menu SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:03', gammaMenuId]);

    const namesOf = (body: RecycleBuiltinListBody) => body.list.map((entry) => entry.name);

    // 默认按删除时间倒序（最新删除在前）；显式默认参数等价默认
    expect(namesOf(await listBuiltin(adminToken))).toEqual(['Gamma菜单', 'Beta菜单', 'Alpha菜单', 'Delta角色']);
    expect(namesOf(await listBuiltin(adminToken, '?sortField=deletedAt&sortOrder=desc'))).toEqual([
      'Gamma菜单',
      'Beta菜单',
      'Alpha菜单',
      'Delta角色',
    ]);
    expect(namesOf(await listBuiltin(adminToken, '?sortField=deletedAt&sortOrder=asc'))).toEqual([
      'Delta角色',
      'Alpha菜单',
      'Beta菜单',
      'Gamma菜单',
    ]);
    // 名称排序
    expect(namesOf(await listBuiltin(adminToken, '?sortField=name&sortOrder=asc'))).toEqual([
      'Alpha菜单',
      'Beta菜单',
      'Delta角色',
      'Gamma菜单',
    ]);
    expect(namesOf(await listBuiltin(adminToken, '?sortField=name&sortOrder=desc'))).toEqual([
      'Gamma菜单',
      'Delta角色',
      'Beta菜单',
      'Alpha菜单',
    ]);
    // 删除人排序（回收站操作员 < 超级管理员；同删除人按 id 同向兜底）
    expect(namesOf(await listBuiltin(adminToken, '?sortField=deletedBy&sortOrder=asc'))).toEqual([
      'Delta角色',
      'Alpha菜单',
      'Beta菜单',
      'Gamma菜单',
    ]);
    expect(namesOf(await listBuiltin(adminToken, '?sortField=deletedBy&sortOrder=desc'))).toEqual([
      'Gamma菜单',
      'Beta菜单',
      'Alpha菜单',
      'Delta角色',
    ]);

    // 分页服务端排序：再删 10 个菜单，共 14 条；名称升序逐页取
    for (let index = 1; index <= 10; index += 1) {
      const menuId = await createExternalMenu(`Page${String(index).padStart(2, '0')}菜单`);
      expect((await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`))).status).toBe(200);
    }
    const page1 = await listBuiltin(adminToken, '?sortField=name&sortOrder=asc&page=1&pageSize=10');
    expect(page1).toMatchObject({ total: 14, page: 1, pageSize: 10 });
    expect(namesOf(page1)).toEqual([
      'Alpha菜单',
      'Beta菜单',
      'Delta角色',
      'Gamma菜单',
      'Page01菜单',
      'Page02菜单',
      'Page03菜单',
      'Page04菜单',
      'Page05菜单',
      'Page06菜单',
    ]);
    const page2 = await listBuiltin(adminToken, '?sortField=name&sortOrder=asc&page=2&pageSize=10');
    expect(namesOf(page2)).toEqual(['Page07菜单', 'Page08菜单', 'Page09菜单', 'Page10菜单']);

    // 非法排序字段/方向 400
    const badCases: Array<{ query: string; message: string }> = [
      { query: '?sortField=appName&sortOrder=asc', message: '不支持的排序字段「appName」' },
      { query: '?sortField=typeName&sortOrder=asc', message: '不支持的排序字段「typeName」' },
      { query: '?sortField=ghost&sortOrder=asc', message: '不支持的排序字段「ghost」' },
      { query: '?sortField=name&sortOrder=ASC', message: '不支持的排序方向' },
      { query: '?sortField=name&sortOrder=up', message: '不支持的排序方向' },
    ];
    for (const item of badCases) {
      const res = await withAuth(app.httpRequest().get(`/api/recycle/builtin${item.query}`), adminToken);
      expect(res.status, item.query).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, item.query).toContain(item.message);
    }
  });

  test('用户与角色软删：视同不存在（登录/令牌/列表/选择器），保留关联；恢复后原样还原', async () => {
    const operator = await createBuiltinOperator('operator');
    const roleId = await createRole('研发角色', [profileMenuId]);
    const deptId = await createDept('研发部', rootDeptId);
    const user = await createUserAndLogin('staff', [roleId], '员工甲', [deptId]);
    const loginToken = user.token;
    expect((await withAuth(app.httpRequest().get('/api/auth/me'), loginToken)).status).toBe(200);

    // 删除用户：软删进入回收站
    const removed = await withAuth(app.httpRequest().delete(`/api/users/${user.userId}`));
    expect(removed.status).toBe(200);
    const deletedRow = await queryRows<Record<string, unknown>>(
      'SELECT is_deleted, deleted_by, deleted_at FROM sys_user WHERE id = ?',
      [user.userId],
    );
    expect(Number(deletedRow[0].is_deleted)).toBe(1);
    expect(Number(deletedRow[0].deleted_by)).toBe(adminId);
    expect(deletedRow[0].deleted_at).toBeTruthy();

    // 软删用户视同不存在：已签发令牌 401、无法登录、不在用户列表/选择器/组织统计中
    expect((await withAuth(app.httpRequest().get('/api/auth/me'), loginToken)).status).toBe(401);
    const loginAgain = await app
      .httpRequest()
      .post('/api/auth/login')
      .send({ username: 'staff', password: 'user-pass-1' });
    expect(loginAgain.status).toBe(401);
    const usersList = await withAuth(app.httpRequest().get('/api/users?pageSize=100'));
    expect((usersList.body.data as { list: Array<{ id: number }> }).list.some((u) => u.id === user.userId)).toBe(false);
    const search = await withAuth(app.httpRequest().get('/api/users/search?keyword=staff'));
    expect(search.status).toBe(200);
    expect((search.body.data as { list: Array<{ id: number }> }).list).toHaveLength(0);
    const treeRes = await withAuth(app.httpRequest().get('/api/depts/tree'));
    const roots = treeRes.body.data as Array<{ id: number; children: Array<{ id: number; userCount: number }> }>;
    expect(roots[0].children.find((node) => node.id === deptId)?.userCount).toBe(0);

    // 关联关系保留（恢复原样，彻底删除时才清理）
    expect(await queryRows('SELECT id FROM sys_user_role WHERE user_id = ?', [user.userId])).toHaveLength(1);
    expect(await queryRows('SELECT id FROM sys_user_dept WHERE user_id = ?', [user.userId])).toHaveLength(1);

    // 删除角色：被软删用户引用不阻止（软删用户视同不存在）
    const roleRemoved = await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`));
    expect(roleRemoved.status).toBe(200);
    const roleOptions = await withAuth(app.httpRequest().get('/api/users/options'));
    expect((roleOptions.body.data as { roles: Array<{ id: number }> }).roles.some((role) => role.id === roleId)).toBe(
      false,
    );

    // 内置应用列表展示用户/角色条目（用户名称「姓名（账号）」）
    const builtinList = await listBuiltin(operator.token);
    expect(builtinList.list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'user',
          appName: '用户管理',
          typeName: '用户',
          id: user.userId,
          name: '员工甲（staff）',
          deletedByName: '超级管理员',
        }),
        expect.objectContaining({
          type: 'role',
          appName: '角色管理',
          typeName: '角色',
          id: roleId,
          name: '研发角色',
        }),
      ]),
    );

    // 恢复用户：可重新登录；角色仍在回收站时不出现在用户角色中，恢复角色后关系原样生效
    const restoreUser = await withAuth(
      app.httpRequest().post(`/api/recycle/builtin/user/${user.userId}/restore`),
      operator.token,
    );
    expect(restoreUser.status).toBe(200);
    const relogin = await loginAs(app, 'staff', 'user-pass-1');
    const me = await withAuth(app.httpRequest().get('/api/auth/me'), relogin.token);
    expect(me.status).toBe(200);
    // 已软删角色视同不存在：恢复用户后，回收站中的角色不再授予菜单权限
    expect((me.body.data as { menuCodes: string[] }).menuCodes).not.toContain('profile');
    const detailBeforeRole = await withAuth(app.httpRequest().get(`/api/users/${user.userId}`));
    expect((detailBeforeRole.body.data as { roleIds: number[]; deptIds: number[] }).roleIds).toEqual([]);
    expect((detailBeforeRole.body.data as { deptIds: number[] }).deptIds).toEqual([deptId]);

    const restoreRole = await withAuth(
      app.httpRequest().post(`/api/recycle/builtin/role/${roleId}/restore`),
      operator.token,
    );
    expect(restoreRole.status).toBe(200);
    const detailAfter = await withAuth(app.httpRequest().get(`/api/users/${user.userId}`));
    expect((detailAfter.body.data as { roleIds: number[] }).roleIds).toEqual([roleId]);
    const meAfterRole = await withAuth(app.httpRequest().get('/api/auth/me'), relogin.token);
    expect((meAfterRole.body.data as { menuCodes: string[] }).menuCodes).toContain('profile');
  });

  test('名称占位：软删用户账号名与角色名在回收站期间不可复用，彻底删除后释放并清理关联', async () => {
    const operator = await createBuiltinOperator('operator');
    const roleId = await createRole('占位角色');
    const user = await createUserAndLogin('occupied', [roleId], '占位用户');

    expect((await withAuth(app.httpRequest().delete(`/api/users/${user.userId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`))).status).toBe(200);

    const dupUser = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'occupied',
      name: '新用户',
      password: 'user-pass-1',
    });
    expect(dupUser.status).toBe(400);
    expect(dupUser.body.message).toContain('回收站');
    const dupRole = await withAuth(app.httpRequest().post('/api/roles')).send({ name: '占位角色' });
    expect(dupRole.status).toBe(400);
    expect(dupRole.body.message).toContain('回收站');

    // 彻底删除用户与角色：物理删行并清理保留的关联，名称释放可复用
    expect(
      (await withAuth(app.httpRequest().delete(`/api/recycle/builtin/user/${user.userId}`), operator.token)).status,
    ).toBe(200);
    expect(await queryRows('SELECT id FROM sys_user WHERE id = ?', [user.userId])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_user_role WHERE user_id = ?', [user.userId])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_user_dept WHERE user_id = ?', [user.userId])).toHaveLength(0);

    expect(
      (await withAuth(app.httpRequest().delete(`/api/recycle/builtin/role/${roleId}`), operator.token)).status,
    ).toBe(200);
    expect(await queryRows('SELECT id FROM sys_role WHERE id = ?', [roleId])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_role_menu WHERE role_id = ?', [roleId])).toHaveLength(0);

    const reUser = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'occupied',
      name: '新用户',
      password: 'user-pass-1',
    });
    expect(reUser.status).toBe(200);
    const reRole = await withAuth(app.httpRequest().post('/api/roles')).send({ name: '占位角色' });
    expect(reRole.status).toBe(200);
  });

  test('部门与文件夹恢复降级：原上级已删降级根级；文件夹同级重名阻止恢复，彻底删除不联动文件条目', async () => {
    const operator = await createBuiltinOperator('operator');
    const parentDept = await createDept('父部', rootDeptId);
    const childDept = await createDept('子部', parentDept);

    // 软删子部后父部可删（已软删子部门不阻塞）；父部保留负责人等关系
    expect((await withAuth(app.httpRequest().delete(`/api/depts/${childDept}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/depts/${parentDept}`))).status).toBe(200);

    // 恢复子部：原上级父部仍在回收站中 → 降级为顶级部门（parentId 置空）
    const restoreChild = await withAuth(
      app.httpRequest().post(`/api/recycle/builtin/dept/${childDept}/restore`),
      operator.token,
    );
    expect(restoreChild.status).toBe(200);
    const childRow = await queryRows<Record<string, unknown>>(
      'SELECT parent_id, is_deleted, deleted_by, deleted_at FROM sys_dept WHERE id = ?',
      [childDept],
    );
    expect(Number(childRow[0].is_deleted)).toBe(0);
    expect(childRow[0].parent_id).toBeNull();
    expect(childRow[0].deleted_by).toBeNull();
    const treeAfterChild = await withAuth(app.httpRequest().get('/api/depts/tree'));
    const rootsAfterChild = treeAfterChild.body.data as Array<{ id: number; children: Array<{ id: number }> }>;
    expect(rootsAfterChild.some((node) => node.id === childDept)).toBe(true);

    // 恢复父部：原上级「总部」仍在 → 回到总部下
    expect(
      (await withAuth(app.httpRequest().post(`/api/recycle/builtin/dept/${parentDept}/restore`), operator.token))
        .status,
    ).toBe(200);
    const treeAfterParent = await withAuth(app.httpRequest().get('/api/depts/tree'));
    const rootsAfterParent = treeAfterParent.body.data as Array<{ id: number; children: Array<{ id: number }> }>;
    const rootNode = rootsAfterParent.find((node) => node.id === rootDeptId)!;
    expect(rootNode.children.some((node) => node.id === parentDept)).toBe(true);

    // 文件夹：删除子树 → 文件夹各自进入内置应用页签，其中文件进入文件页签
    const parentFolderRes = await withAuth(app.httpRequest().post('/api/files/folders')).send({ name: '父夹' });
    expect(parentFolderRes.status).toBe(200);
    const parentFolderId = parentFolderRes.body.data.id as number;
    const childFolderRes = await withAuth(app.httpRequest().post('/api/files/folders')).send({
      name: '子夹',
      parentId: parentFolderId,
    });
    expect(childFolderRes.status).toBe(200);
    const childFolderId = childFolderRes.body.data.id as number;
    const file = await uploadFile(adminToken, childFolderId, '子夹文件.txt');

    expect((await withAuth(app.httpRequest().delete(`/api/files/folders/${parentFolderId}`))).status).toBe(200);
    const builtin = await listBuiltin(operator.token);
    const folderItems = builtin.list.filter((entry) => entry.type === 'folder');
    expect(folderItems).toHaveLength(2);
    expect(folderItems.map((entry) => entry.name).sort()).toEqual(['子夹', '父夹'].sort());
    for (const item of folderItems) {
      expect(item).toMatchObject({ appName: '文件管理', typeName: '文件夹', deletedByName: '超级管理员' });
    }
    const recycleFiles = await withAuth(app.httpRequest().get('/api/recycle/files'), operator.token);
    expect((recycleFiles.body.data as { list: Array<{ id: number }> }).list.map((item) => item.id)).toContain(file.id);

    // 恢复子夹：原上级父夹仍在回收站 → 回到根级（parentId 为空）
    expect(
      (await withAuth(app.httpRequest().post(`/api/recycle/builtin/folder/${childFolderId}/restore`), operator.token))
        .status,
    ).toBe(200);
    const childFolderRow = await queryRows<Record<string, unknown>>(
      'SELECT parent_id, is_deleted FROM sys_file_folder WHERE id = ?',
      [childFolderId],
    );
    expect(Number(childFolderRow[0].is_deleted)).toBe(0);
    expect(childFolderRow[0].parent_id).toBeNull();

    // 同级重名冲突：再删一个「冲突夹」并重建同名活跃文件夹，恢复被阻止并提示
    const conflictRes = await withAuth(app.httpRequest().post('/api/files/folders')).send({ name: '冲突夹' });
    const conflictFolderId = conflictRes.body.data.id as number;
    expect((await withAuth(app.httpRequest().delete(`/api/files/folders/${conflictFolderId}`))).status).toBe(200);
    const activeSameName = await withAuth(app.httpRequest().post('/api/files/folders')).send({ name: '冲突夹' });
    expect(activeSameName.status).toBe(200);
    const blocked = await withAuth(
      app.httpRequest().post(`/api/recycle/builtin/folder/${conflictFolderId}/restore`),
      operator.token,
    );
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toContain('同名');

    // 彻底删除文件夹只删文件夹行，不触碰文件条目；文件彻底删除仍由文件页签负责
    expect(
      (await withAuth(app.httpRequest().delete(`/api/recycle/builtin/folder/${conflictFolderId}`), operator.token))
        .status,
    ).toBe(200);
    expect(await queryRows('SELECT id FROM sys_file_folder WHERE id = ?', [conflictFolderId])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_file WHERE id = ?', [file.id])).toHaveLength(1);
  });

  test('表单/视图/流程/看板定义：软删进内置应用页签、历史无删除人回显、恢复与彻底删除（表单定义不 DROP 业务表）', async () => {
    const operator = await createBuiltinOperator('operator');
    const form = await createForm('生命周期单', 'builtin_lifecycle_form');
    const recordRes = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '保留记录',
    });
    expect(recordRes.status, JSON.stringify(recordRes.body)).toBe(200);
    const recordId = recordRes.body.data.id as number;

    const viewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '生命周期视图',
      formId: form.id,
    });
    expect(viewRes.status, JSON.stringify(viewRes.body)).toBe(200);
    const viewId = viewRes.body.data.id as number;

    const dashboardRes = await withAuth(app.httpRequest().post('/api/dashboards')).send({
      name: '生命周期看板',
      charts: [],
    });
    expect(dashboardRes.status, JSON.stringify(dashboardRes.body)).toBe(200);
    const dashboardId = dashboardRes.body.data.id as number;

    const flowRes = await withAuth(app.httpRequest().post('/api/flows')).send({
      name: '生命周期流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    });
    expect(flowRes.status, JSON.stringify(flowRes.body)).toBe(200);
    const flowId = flowRes.body.data.id as number;

    for (const url of [
      `/api/forms/${form.id}`,
      `/api/views/${viewId}`,
      `/api/flows/${flowId}`,
      `/api/dashboards/${dashboardId}`,
    ]) {
      expect((await withAuth(app.httpRequest().delete(url))).status, url).toBe(200);
    }

    const builtin = await listBuiltin(operator.token);
    const byType = (type: string) => builtin.list.filter((entry) => entry.type === type);
    expect(byType('form')).toEqual([
      expect.objectContaining({
        appName: '表单设计',
        typeName: '表单',
        id: form.id,
        name: '生命周期单',
        deletedBy: adminId,
        deletedByName: '超级管理员',
      }),
    ]);
    expect(byType('view')).toEqual([
      expect.objectContaining({ appName: '视图设计', typeName: '视图', id: viewId, name: '生命周期视图' }),
    ]);
    expect(byType('flow')).toEqual([
      expect.objectContaining({ appName: '流程设计', typeName: '流程', id: flowId, name: '生命周期流程' }),
    ]);
    expect(byType('dashboard')).toEqual([
      expect.objectContaining({ appName: '看板设计', typeName: '看板', id: dashboardId, name: '生命周期看板' }),
    ]);
    for (const item of builtin.list) {
      expect(item.deletedByName).toBe('超级管理员');
      expect(item.deletedAt).toMatch(DATETIME_FORMAT);
    }

    // 全部恢复：四个定义均恢复可读
    const restoreAll = await withAuth(app.httpRequest().post('/api/recycle/builtin/restore-all'), operator.token);
    expect(restoreAll.status).toBe(200);
    expect((restoreAll.body.data as { restored: number }).restored).toBe(4);
    expect((await withAuth(app.httpRequest().get(`/api/forms/${form.id}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().get(`/api/views/${viewId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().get(`/api/flows/${flowId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${dashboardId}`))).status).toBe(200);

    // 历史存量软删定义（无删除人）：deletedByName 为 null、删除时间沿用回填值，仍可恢复
    await executeSql(
      "UPDATE form_def SET is_deleted = 1, deleted_by = NULL, deleted_at = '2026-01-02 03:04:05' WHERE id = ?",
      [form.id],
    );
    const legacyList = await listBuiltin(operator.token);
    const legacyItem = legacyList.list.find((entry) => entry.type === 'form' && entry.id === form.id);
    expect(legacyItem).toMatchObject({ deletedBy: null, deletedByName: null, deletedAt: '2026-01-02 03:04:05' });
    expect(
      (await withAuth(app.httpRequest().post(`/api/recycle/builtin/form/${form.id}/restore`), operator.token)).status,
    ).toBe(200);

    // 彻底删除表单定义：仅删 form_def 元数据，绝不 DROP 业务表（业务表与记录保留）
    expect((await withAuth(app.httpRequest().delete(`/api/forms/${form.id}`))).status).toBe(200);
    const purgeForm = await withAuth(app.httpRequest().delete(`/api/recycle/builtin/form/${form.id}`), operator.token);
    expect(purgeForm.status).toBe(200);
    expect(await queryRows('SELECT id FROM form_def WHERE id = ?', [form.id])).toHaveLength(0);
    const remainingRows = await queryRows<{ id: number }>(`SELECT id FROM \`${form.tableName}\` WHERE id = ?`, [
      recordId,
    ]);
    expect(remainingRows).toHaveLength(1);
  });

  test('全部恢复与全部彻底删除内置应用数据：作用于全部删除人的可见条目', async () => {
    const operator = await createBuiltinOperator('operator');
    const roleId = await createRole('待清角色');
    const menuId = await createExternalMenu('待清菜单');
    const deptId = await createDept('待清部门', rootDeptId);

    // admin 删除部门与菜单，operator 删除角色 → 列表同时呈现不同删除人的条目
    expect((await withAuth(app.httpRequest().delete(`/api/depts/${deptId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`), operator.token)).status).toBe(200);

    const before = await listBuiltin(operator.token);
    expect(before.total).toBe(3);
    expect(before.list.find((entry) => entry.id === roleId && entry.type === 'role')?.deletedByName).toBe(
      '回收站操作员',
    );

    // 全部恢复：不同删除人的条目一并恢复
    const restoreAll = await withAuth(app.httpRequest().post('/api/recycle/builtin/restore-all'), operator.token);
    expect(restoreAll.status).toBe(200);
    expect((restoreAll.body.data as { restored: number }).restored).toBe(3);
    expect((await listBuiltin(operator.token)).total).toBe(0);

    // 再次全部删除后全部彻底删除：清空全部内置应用数据
    expect((await withAuth(app.httpRequest().delete(`/api/depts/${deptId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`))).status).toBe(200);
    const purgeAll = await withAuth(app.httpRequest().post('/api/recycle/builtin/purge-all'), operator.token);
    expect(purgeAll.status).toBe(200);
    expect((purgeAll.body.data as { purged: number }).purged).toBe(3);
    expect((await listBuiltin(operator.token)).total).toBe(0);
    expect(await queryRows('SELECT id FROM sys_dept WHERE id = ?', [deptId])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_menu WHERE id = ?', [menuId])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_role WHERE id = ?', [roleId])).toHaveLength(0);
  });
});
