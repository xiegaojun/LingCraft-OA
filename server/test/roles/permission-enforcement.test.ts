import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  contentType: string;
  target: string | null;
  sort: number;
  isBuiltin: boolean;
}

interface RoleItemBody {
  id: number;
  name: string;
  menuIds: number[];
  buttonIds: number[];
}

interface UserItemBody {
  id: number;
  username: string;
  deptId: number | null;
  deptName: string | null;
  status: string;
  roleIds: number[];
  roleNames: string[];
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
}

interface RecordBody {
  id: number;
  title: string;
}

interface UserOptionBody {
  id: number;
  name: string;
  username: string;
  status: string;
}

/** 元数据表（清理业务表时保留） */
const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
]);

const FORM_PAYLOAD = {
  name: '报销单',
  fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
};

describe('系统管理菜单级权限校验：403 拒绝、按菜单授权放行、admin 绕过与授权候选项接口（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let menuIdByCode: Record<string, number>;
  let formId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
    const res = await app.httpRequest().get('/api/menus?pageSize=100').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    menuIdByCode = Object.fromEntries(
      (res.body.data as { list: MenuItemBody[] }).list.map((menu) => [menu.code ?? '', menu.id]),
    );
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function dropBusinessTables(): Promise<void> {
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
  }

  beforeEach(async () => {
    await resetRbacFixtures();
    await dropBusinessTables();
    await executeSql('DELETE FROM form_def');
    const res = await withAuth(app.httpRequest().post('/api/forms')).send(FORM_PAYLOAD);
    expect(res.status).toBe(200);
    formId = (res.body.data as FormItemBody).id;
  });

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

  async function createRole(name: string, payload: Record<string, unknown> = {}): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, ...payload });
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function createUser(username: string, extra: Record<string, unknown> = {}): Promise<UserItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      ...extra,
    });
    expect(res.status).toBe(200);
    return res.body.data as UserItemBody;
  }

  /** 夹具：创建普通用户并授予仅包含给定菜单 id 的角色（不授予任何按钮权限），返回其令牌 */
  async function userWithMenuIds(username: string, menuIds: number[]): Promise<{ token: string; userId: number }> {
    const role = await createRole(`${username}-role`, { menuIds });
    const user = await createUser(username, { roleIds: [role.id] });
    const login = await loginAs(app, username, `${username}-pass`);
    return { token: login.token, userId: user.id };
  }

  /** 固定按钮夹具：从角色权限树读取某内置应用的固定按钮配置 id */
  async function fixedButtonConfigIds(menuCode: string): Promise<number[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status).toBe(200);
    const tree = (res.body.data as { tree: Array<{ code: string | null; children: Array<{ configId: number }> }> })
      .tree;
    return (tree.find((node) => node.code === menuCode)?.children ?? []).map((child) => child.configId);
  }

  /** 夹具：创建普通用户并授予给定内置菜单权限及其全部固定按钮权限，返回其令牌 */
  async function userWithMenu(username: string, menuCode: string): Promise<{ token: string; userId: number }> {
    const role = await createRole(`${username}-role`, {
      menuIds: [menuIdByCode[menuCode]],
      buttonConfigIds: await fixedButtonConfigIds(menuCode),
    });
    const user = await createUser(username, { roleIds: [role.id] });
    const login = await loginAs(app, username, `${username}-pass`);
    return { token: login.token, userId: user.id };
  }

  test('缺少系统菜单权限的普通用户调用各系统管理 API 均返回 403；登录即可的接口与表单记录运行时 API 仍可用', async () => {
    const { token } = await userWithMenuIds('nobody', []);
    const checks: Array<{ method: 'get' | 'post' | 'put' | 'delete'; url: string; body?: Record<string, unknown> }> = [
      { method: 'get', url: '/api/users' },
      { method: 'post', url: '/api/users', body: { username: 'x', name: 'x', password: '123456' } },
      { method: 'put', url: '/api/users/1', body: { name: 'x' } },
      { method: 'post', url: '/api/users/1/reset-password', body: { password: '123456' } },
      { method: 'delete', url: '/api/users/1' },
      { method: 'post', url: '/api/users/batch-delete', body: { ids: [1] } },
      { method: 'get', url: '/api/users/options' },
      { method: 'get', url: '/api/depts/tree' },
      { method: 'post', url: '/api/depts', body: { name: 'x' } },
      { method: 'put', url: '/api/depts/1', body: { name: 'x' } },
      { method: 'delete', url: '/api/depts/1' },
      { method: 'get', url: '/api/depts/options' },
      { method: 'get', url: '/api/roles' },
      { method: 'get', url: '/api/roles/grant-options' },
      { method: 'get', url: '/api/roles/1' },
      { method: 'post', url: '/api/roles', body: { name: 'x' } },
      { method: 'put', url: '/api/roles/1', body: { name: 'x' } },
      { method: 'delete', url: '/api/roles/1' },
      { method: 'post', url: '/api/roles/batch-delete', body: { ids: [1] } },
      { method: 'get', url: '/api/menus' },
      { method: 'get', url: '/api/menus/options' },
      {
        method: 'post',
        url: '/api/menus',
        body: { name: 'x', icon: '🔗', sort: 1, contentType: 'external', target: 'https://example.com' },
      },
      { method: 'put', url: '/api/menus/1', body: { name: 'x' } },
      { method: 'delete', url: '/api/menus/1' },
      { method: 'post', url: '/api/menus/batch-delete', body: { ids: [1] } },
      { method: 'get', url: '/api/buttons' },
      { method: 'get', url: '/api/buttons/options' },
      { method: 'post', url: '/api/buttons', body: { menuId: 1, name: 'x', code: 'x:y' } },
      { method: 'put', url: '/api/buttons/1', body: { name: 'x' } },
      { method: 'delete', url: '/api/buttons/1' },
      { method: 'post', url: '/api/buttons/batch-delete', body: { ids: [1] } },
      { method: 'get', url: '/api/forms' },
      { method: 'get', url: `/api/forms/${formId}` },
      { method: 'post', url: '/api/forms', body: FORM_PAYLOAD },
      { method: 'put', url: `/api/forms/${formId}`, body: { name: 'x' } },
      { method: 'delete', url: `/api/forms/${formId}` },
      { method: 'post', url: '/api/forms/batch-delete', body: { ids: [formId] } },
      { method: 'get', url: '/api/forms/options' },
    ];

    for (const check of checks) {
      const req = app.httpRequest()[check.method](check.url);
      const res = await withAuth(req, token).send(check.body ?? {});
      expect(res.status, `${check.method.toUpperCase()} ${check.url}`).toBe(403);
      expect(res.body.code).toBe(403);
      expect(res.body.data).toBeNull();
      expect(res.body.message).toContain('无权限访问');
    }

    // 登录即可的接口不受菜单权限影响
    const me = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ username: 'nobody', menuIds: [], menuCodes: [], buttonCodes: [] });

    const logout = await withAuth(app.httpRequest().post('/api/auth/logout'), token);
    expect(logout.status).toBe(200);

    const mine = await withAuth(app.httpRequest().get('/api/menus/mine'), token);
    expect(mine.status).toBe(200);
    expect(mine.body.data).toEqual([]);

    // 表单记录读接口仅需登录；写接口必须携带 X-Menu-Id 且需入口菜单权限（无入口菜单权限一律 403）
    const adminCreated = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send({
      title: '差旅报销',
    });
    expect(adminCreated.status).toBe(200);
    const recordId = (adminCreated.body.data as RecordBody).id;

    const listRecords = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records`), token);
    expect(listRecords.status).toBe(200);
    expect((listRecords.body.data as { total: number }).total).toBe(1);

    const detailRecord = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${recordId}`), token);
    expect(detailRecord.status).toBe(200);
    expect(detailRecord.body.data).toMatchObject({ title: '差旅报销' });

    // 普通用户写记录：缺少 X-Menu-Id → 403
    const noHeaderCreate = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), token).send({
      title: '差旅报销（新）',
    });
    expect(noHeaderCreate.status).toBe(403);
    expect(noHeaderCreate.body.message).toContain('X-Menu-Id');
    const noHeaderUpdate = await withAuth(
      app.httpRequest().put(`/api/forms/${formId}/records/${recordId}`),
      token,
    ).send({
      title: '差旅报销（改）',
    });
    expect(noHeaderUpdate.status).toBe(403);
    const noHeaderDelete = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`), token);
    expect(noHeaderDelete.status).toBe(403);

    // 携带指向该表单的表单菜单 X-Menu-Id，但用户没有该菜单权限 → 403
    const formMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '报销录入',
      icon: '📝',
      sort: 200,
      contentType: 'form',
      target: String(formId),
    });
    expect(formMenuRes.status).toBe(200);
    const formMenuId = (formMenuRes.body.data as MenuItemBody).id;
    const deniedCreate = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), token)
      .set('X-Menu-Id', String(formMenuId))
      .send({ title: '越权新增' });
    expect(deniedCreate.status).toBe(403);
    expect(deniedCreate.body.message).toContain('无权限访问');
    const deniedUpdate = await withAuth(app.httpRequest().put(`/api/forms/${formId}/records/${recordId}`), token)
      .set('X-Menu-Id', String(formMenuId))
      .send({ title: '越权修改' });
    expect(deniedUpdate.status).toBe(403);
    const deniedDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`),
      token,
    ).set('X-Menu-Id', String(formMenuId));
    expect(deniedDelete.status).toBe(403);
    // 记录未被删除/修改
    const detailAfterDenied = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${recordId}`), token);
    expect(detailAfterDenied.status).toBe(200);
    expect(detailAfterDenied.body.data).toMatchObject({ title: '差旅报销' });
  });

  test('拥有对应系统菜单权限时可访问该模块 API，跨模块仍返回 403', async () => {
    const userAdmin = await userWithMenu('user-admin', 'user-manage');
    const orgAdmin = await userWithMenu('org-admin', 'org-manage');
    const roleAdmin = await userWithMenu('role-admin', 'role-manage');
    const appAdmin = await userWithMenu('app-admin', 'app-manage');
    const buttonAdmin = await userWithMenu('button-admin', 'button-manage');
    const formAdmin = await userWithMenu('form-admin', 'form-design');

    // 用户管理（user-manage）
    const listUsers = await withAuth(app.httpRequest().get('/api/users'), userAdmin.token);
    expect(listUsers.status).toBe(200);
    const createdUserRes = await withAuth(app.httpRequest().post('/api/users'), userAdmin.token).send({
      username: 'created-by-user-admin',
      name: '被创建用户',
      password: 'created-pass-1',
    });
    expect(createdUserRes.status).toBe(200);
    const createdUserId = createdUserRes.body.data.id as number;
    const resetPwd = await withAuth(
      app.httpRequest().post(`/api/users/${createdUserId}/reset-password`),
      userAdmin.token,
    ).send({ password: 'new-pass-123' });
    expect(resetPwd.status).toBe(200);
    const removeUser = await withAuth(app.httpRequest().delete(`/api/users/${createdUserId}`), userAdmin.token);
    expect(removeUser.status).toBe(200);
    for (const url of ['/api/depts/tree', '/api/roles', '/api/menus', '/api/buttons', '/api/forms']) {
      const denied = await withAuth(app.httpRequest().get(url), userAdmin.token);
      expect(denied.status, url).toBe(403);
    }

    // 组织架构（org-manage）
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'), orgAdmin.token);
    expect(tree.status).toBe(200);
    const deptRes = await withAuth(app.httpRequest().post('/api/depts'), orgAdmin.token).send({ name: '研发部' });
    expect(deptRes.status).toBe(200);
    const deptId = deptRes.body.data.id as number;
    const renameDept = await withAuth(app.httpRequest().put(`/api/depts/${deptId}`), orgAdmin.token).send({
      name: '研发中心',
    });
    expect(renameDept.status).toBe(200);
    const removeDept = await withAuth(app.httpRequest().delete(`/api/depts/${deptId}`), orgAdmin.token);
    expect(removeDept.status).toBe(200);
    const orgUsers = await withAuth(app.httpRequest().get('/api/users'), orgAdmin.token);
    expect(orgUsers.status).toBe(403);

    // 角色管理（role-manage）
    const listRoles = await withAuth(app.httpRequest().get('/api/roles'), roleAdmin.token);
    expect(listRoles.status).toBe(200);
    const roleRes = await withAuth(app.httpRequest().post('/api/roles'), roleAdmin.token).send({
      name: '角色管理员创建的角色',
      menuIds: [menuIdByCode['profile']],
    });
    expect(roleRes.status).toBe(200);
    const roleId = roleRes.body.data.id as number;
    const updateRole = await withAuth(app.httpRequest().put(`/api/roles/${roleId}`), roleAdmin.token).send({
      menuIds: [menuIdByCode['profile'], menuIdByCode['flow-center']],
    });
    expect(updateRole.status).toBe(200);
    const removeRole = await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`), roleAdmin.token);
    expect(removeRole.status).toBe(200);
    for (const url of ['/api/users', '/api/depts/tree', '/api/menus', '/api/buttons', '/api/forms']) {
      const denied = await withAuth(app.httpRequest().get(url), roleAdmin.token);
      expect(denied.status, url).toBe(403);
    }

    // 应用管理（app-manage）
    const listMenus = await withAuth(app.httpRequest().get('/api/menus'), appAdmin.token);
    expect(listMenus.status).toBe(200);
    expect((listMenus.body.data as { list: MenuItemBody[] }).list.length).toBe(13);
    const menuRes = await withAuth(app.httpRequest().post('/api/menus'), appAdmin.token).send({
      name: '外链菜单',
      icon: '🔗',
      sort: 600,
      contentType: 'external',
      target: 'https://example.com/orders',
    });
    expect(menuRes.status).toBe(200);
    const menuId = menuRes.body.data.id as number;
    const updateMenu = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`), appAdmin.token).send({
      name: '外链菜单（改）',
    });
    expect(updateMenu.status).toBe(200);
    const removeMenu = await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`), appAdmin.token);
    expect(removeMenu.status).toBe(200);
    for (const url of ['/api/users', '/api/roles', '/api/buttons', '/api/forms']) {
      const denied = await withAuth(app.httpRequest().get(url), appAdmin.token);
      expect(denied.status, url).toBe(403);
    }

    // 按钮管理（button-manage）
    const orderMenu = await createExternalMenu('订单管理');
    const listButtons = await withAuth(app.httpRequest().get('/api/buttons'), buttonAdmin.token);
    expect(listButtons.status).toBe(200);
    const buttonRes = await withAuth(app.httpRequest().post('/api/buttons'), buttonAdmin.token).send({
      menuId: orderMenu.id,
      name: '导出',
      code: 'order:export',
    });
    expect(buttonRes.status).toBe(200);
    const buttonId = buttonRes.body.data.id as number;
    const updateButton = await withAuth(app.httpRequest().put(`/api/buttons/${buttonId}`), buttonAdmin.token).send({
      name: '导出 Excel',
    });
    expect(updateButton.status).toBe(200);
    const removeButton = await withAuth(app.httpRequest().delete(`/api/buttons/${buttonId}`), buttonAdmin.token);
    expect(removeButton.status).toBe(200);
    for (const url of ['/api/users', '/api/roles', '/api/menus', '/api/depts/tree', '/api/forms']) {
      const denied = await withAuth(app.httpRequest().get(url), buttonAdmin.token);
      expect(denied.status, url).toBe(403);
    }

    // 表单设计（form-design）
    const listForms = await withAuth(app.httpRequest().get('/api/forms'), formAdmin.token);
    expect(listForms.status).toBe(200);
    const formRes = await withAuth(app.httpRequest().post('/api/forms'), formAdmin.token).send({
      name: '请假单',
      fields: [{ name: 'reason', label: '事由', type: 'input' }],
    });
    expect(formRes.status).toBe(200);
    const createdFormId = formRes.body.data.id as number;
    const detailForm = await withAuth(app.httpRequest().get(`/api/forms/${createdFormId}`), formAdmin.token);
    expect(detailForm.status).toBe(200);
    const updateForm = await withAuth(app.httpRequest().put(`/api/forms/${createdFormId}`), formAdmin.token).send({
      name: '请假申请单',
    });
    expect(updateForm.status).toBe(200);
    const removeForm = await withAuth(app.httpRequest().delete(`/api/forms/${createdFormId}`), formAdmin.token);
    expect(removeForm.status).toBe(200);
    for (const url of ['/api/users', '/api/roles', '/api/menus', '/api/buttons', '/api/depts/tree']) {
      const denied = await withAuth(app.httpRequest().get(url), formAdmin.token);
      expect(denied.status, url).toBe(403);
    }
  });

  test('表单菜单授权：可读取目标表单定义（运行时打开表单窗口），但不可管理表单定义', async () => {
    const otherFormRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '其他表单',
      fields: [{ name: 'memo', label: '备注', type: 'input' }],
    });
    expect(otherFormRes.status).toBe(200);
    const otherFormId = otherFormRes.body.data.id as number;

    const formMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '报销申请',
      icon: '📝',
      sort: 200,
      contentType: 'form',
      target: String(formId),
    });
    expect(formMenuRes.status).toBe(200);
    const formMenu = formMenuRes.body.data as MenuItemBody;

    const runner = await userWithMenuIds('form-runner', [formMenu.id]);
    const mine = await withAuth(app.httpRequest().get('/api/menus/mine'), runner.token);
    expect(mine.status).toBe(200);
    expect((mine.body.data as MenuItemBody[]).map((menu) => menu.id)).toEqual([formMenu.id]);

    const detail = await withAuth(app.httpRequest().get(`/api/forms/${formId}`), runner.token);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ id: formId, name: '报销单' });

    const otherDetail = await withAuth(app.httpRequest().get(`/api/forms/${otherFormId}`), runner.token);
    expect(otherDetail.status).toBe(403);

    const list = await withAuth(app.httpRequest().get('/api/forms'), runner.token);
    expect(list.status).toBe(403);
    const update = await withAuth(app.httpRequest().put(`/api/forms/${formId}`), runner.token).send({ name: '改名' });
    expect(update.status).toBe(403);
    const remove = await withAuth(app.httpRequest().delete(`/api/forms/${formId}`), runner.token);
    expect(remove.status).toBe(403);

    // 运行时记录写接口：携带表单菜单 X-Menu-Id（表单菜单入口菜单权限即可，无需 add/edit/delete 按钮）→ 成功
    const record = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), runner.token)
      .set('X-Menu-Id', String(formMenu.id))
      .send({ title: '出差报销' });
    expect(record.status).toBe(200);
    const recordId = (record.body.data as RecordBody).id;
    const recordUpdate = await withAuth(app.httpRequest().put(`/api/forms/${formId}/records/${recordId}`), runner.token)
      .set('X-Menu-Id', String(formMenu.id))
      .send({ title: '出差报销（改）' });
    expect(recordUpdate.status).toBe(200);
    const recordDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`),
      runner.token,
    ).set('X-Menu-Id', String(formMenu.id));
    expect(recordDelete.status).toBe(200);
    // 缺少 X-Menu-Id 的写操作 403
    const recordNoHeader = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), runner.token).send({
      title: '无请求头',
    });
    expect(recordNoHeader.status).toBe(403);
  });

  test('授权候选项接口：角色/用户/组织/按钮/菜单各自的 options 需对应菜单权限并返回所需数据', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    const buttonRes = await withAuth(app.httpRequest().post('/api/buttons')).send({
      menuId: orderMenu.id,
      name: '导出',
      code: 'order:export',
    });
    expect(buttonRes.status).toBe(200);
    const buttonId = buttonRes.body.data.id as number;
    const role = await createRole('客服角色', { menuIds: [menuIdByCode['profile']], buttonIds: [buttonId] });

    const roleAdmin = await userWithMenu('role-admin', 'role-manage');
    const userAdmin = await userWithMenu('user-admin', 'user-manage');
    const orgAdmin = await userWithMenu('org-admin', 'org-manage');
    const appAdmin = await userWithMenu('app-admin', 'app-manage');
    const buttonAdmin = await userWithMenu('button-admin', 'button-manage');

    // 角色管理授权候选项：全部菜单 + 旧按钮目录（16 个标准按钮定义 + 1 个自定义按钮；内置应用固定按钮在授权树中）
    const grantOptions = await withAuth(app.httpRequest().get('/api/roles/grant-options'), roleAdmin.token);
    expect(grantOptions.status).toBe(200);
    expect(grantOptions.body.data.menus.map((menu: MenuItemBody) => menu.name)).toContain('订单管理');
    expect(grantOptions.body.data.menus).toHaveLength(14);
    expect(grantOptions.body.data.buttons).toHaveLength(17);
    expect(grantOptions.body.data.buttons).toContainEqual(
      expect.objectContaining({
        menuId: orderMenu.id,
        name: '导出',
        code: 'order:export',
      }),
    );

    // 用户管理候选项：部门树 + 角色列表
    const userOptions = await withAuth(app.httpRequest().get('/api/users/options'), userAdmin.token);
    expect(userOptions.status).toBe(200);
    const roleOptions = userOptions.body.data.roles as Array<{ id: number; name: string }>;
    expect(roleOptions).toContainEqual({ id: role.id, name: '客服角色' });
    expect(roleOptions.map((option) => option.name)).toContain('user-admin-role');
    expect(userOptions.body.data.depts).toHaveLength(1);
    expect(userOptions.body.data.depts[0]).toMatchObject({ name: '总部', parentId: null });
    expect(Array.isArray(userOptions.body.data.depts[0].children)).toBe(true);

    // 组织架构候选项：用户列表（供设置部门负责人）
    const deptOptions = await withAuth(app.httpRequest().get('/api/depts/options'), orgAdmin.token);
    expect(deptOptions.status).toBe(200);
    const optionUsers = deptOptions.body.data.users as UserOptionBody[];
    expect(optionUsers.find((user) => user.username === 'admin')).toMatchObject({ id: adminId, name: '超级管理员' });
    expect(optionUsers.some((user) => user.username === 'org-admin')).toBe(true);

    // 按钮管理候选项：全部菜单
    const buttonOptions = await withAuth(app.httpRequest().get('/api/buttons/options'), buttonAdmin.token);
    expect(buttonOptions.status).toBe(200);
    expect(buttonOptions.body.data.menus).toHaveLength(14);
    expect(buttonOptions.body.data.menus.map((menu: MenuItemBody) => menu.name)).toContain('订单管理');

    // 应用管理候选项：表单列表（供新建表单类菜单选择目标表单）
    const menuOptions = await withAuth(app.httpRequest().get('/api/menus/options'), appAdmin.token);
    expect(menuOptions.status).toBe(200);
    expect(menuOptions.body.data.forms).toEqual([{ id: formId, name: '报销单' }]);

    // 跨模块调用 option 接口同样 403
    const crossDenied = await withAuth(app.httpRequest().get('/api/roles/grant-options'), userAdmin.token);
    expect(crossDenied.status).toBe(403);
    const crossDenied2 = await withAuth(app.httpRequest().get('/api/users/options'), roleAdmin.token);
    expect(crossDenied2.status).toBe(403);
  });

  test('admin 绕过角色限制：未分配任何角色也可访问全部系统管理 API（即使被分配了无权限角色）', async () => {
    const urls = [
      '/api/users',
      '/api/users/options',
      '/api/depts/tree',
      '/api/depts/options',
      '/api/roles',
      '/api/roles/grant-options',
      '/api/menus',
      '/api/menus/options',
      '/api/buttons',
      '/api/buttons/options',
      '/api/forms',
      `/api/forms/${formId}`,
    ];
    for (const url of urls) {
      const res = await withAuth(app.httpRequest().get(url));
      expect(res.status, url).toBe(200);
      expect(res.body.code, url).toBe(0);
    }

    // 给 admin 分配一个没有任何菜单权限的角色，admin 依然可访问全部系统管理 API
    const emptyRole = await createRole('空权限角色', { menuIds: [], buttonIds: [] });
    const assignRes = await withAuth(app.httpRequest().put(`/api/users/${adminId}`)).send({
      roleIds: [emptyRole.id],
    });
    expect(assignRes.status).toBe(200);
    expect(assignRes.body.data).toMatchObject({ roleIds: [emptyRole.id], isSuperAdmin: true });

    for (const url of urls) {
      const res = await withAuth(app.httpRequest().get(url));
      expect(res.status, url).toBe(200);
    }
    const me = await withAuth(app.httpRequest().get('/api/auth/me'));
    expect(me.body.data).toMatchObject({ isSuperAdmin: true });
    expect((me.body.data.menuCodes as string[]).length).toBe(13);
  });
});
