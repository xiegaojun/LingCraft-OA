import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { singleApprovalDefinition } from '../flows/fixtures.ts';

interface MenuItemBody {
  id: number;
  name: string;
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

interface RoleItemBody {
  id: number;
}

interface RecordBody {
  id: number;
  name?: string;
}

/**
 * 内置应用固定按钮后端校验（票 #47）：无对应按钮权限的非管理员调用内置应用写接口返回 403（缺少按钮权限码），
 * admin 不受限；设置与工作台维持仅菜单级；v3 移除按钮管理应用，旧按钮目录只读兼容。
 */
describe('内置应用固定按钮后端校验：按钮码 403、admin 绕过、设置/工作台仅菜单级（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let menuIdByCode: Record<string, number>;
  let treeByCode: Record<string, GrantMenuNode>;
  let sequence = 0;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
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

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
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

  function expectMissingButton(res: { status: number; body?: unknown }, menuCode: string, action: string): void {
    const body = res.body as { code: number; message: string; data: unknown };
    expect(res.status).toBe(403);
    expect(body.code).toBe(403);
    expect(body.data).toBeNull();
    expect(body.message).toBe(`无权限执行该操作（缺少按钮权限「${buttonCode(menuCode, action)}」）`);
  }

  /** 夹具：创建角色（菜单权限 + 指定内置应用固定按钮）并创建用户，返回其令牌 */
  async function userWithGrants(
    prefix: string,
    grants: Record<string, string[]>,
  ): Promise<{ token: string; userId: number; roleId: number }> {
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
    const roleId = (roleRes.body.data as RoleItemBody).id;
    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds: [roleId],
    });
    expect(userRes.status).toBe(200);
    const userId = userRes.body.data.id as number;
    const token = (await loginAs(app, username, `${username}-pass`)).token;
    return { token, userId, roleId };
  }

  async function adminCreateUser(username: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
    });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function adminCreateRole(name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, menuIds: [] });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function adminCreateForm(name = '权限表单'): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name,
      fields: [{ name: 'title', label: '标题', type: 'input' }],
    });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  function createMenu(token: string, name: string) {
    return withAuth(app.httpRequest().post('/api/menus'), token).send({
      name,
      icon: '🔗',
      sort: 700,
      contentType: 'external',
      target: `https://example.com/${encodeURIComponent(name)}`,
    });
  }

  test('应用管理：按 新增/编辑/删除 按钮码校验；仅菜单权限可读，admin 绕过', async () => {
    const adder = await userWithGrants('app-adder', { 'app-manage': ['add'] });
    const createdRes = await createMenu(adder.token, '外链甲');
    expect(createdRes.status).toBe(200);
    const menuId = (createdRes.body.data as MenuItemBody).id;

    // 读接口只需菜单权限
    expect((await withAuth(app.httpRequest().get('/api/menus?pageSize=100'), adder.token)).status).toBe(200);

    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/menus/${menuId}`), adder.token).send({ name: '外链甲改' }),
      'app-manage',
      'edit',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().delete(`/api/menus/${menuId}`), adder.token),
      'app-manage',
      'delete',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().post('/api/menus/batch-delete'), adder.token).send({ ids: [menuId] }),
      'app-manage',
      'delete',
    );

    const full = await userWithGrants('app-full', { 'app-manage': ['add', 'edit', 'delete'] });
    const created2 = await createMenu(full.token, '外链乙');
    expect(created2.status).toBe(200);
    const menu2Id = (created2.body.data as MenuItemBody).id;
    const updated = await withAuth(app.httpRequest().put(`/api/menus/${menu2Id}`), full.token).send({
      name: '外链乙改',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ name: '外链乙改' });
    const removed = await withAuth(app.httpRequest().delete(`/api/menus/${menu2Id}`), full.token);
    expect(removed.status).toBe(200);
    const created3 = await createMenu(full.token, '外链丙');
    const batchRemoved = await withAuth(app.httpRequest().post('/api/menus/batch-delete'), full.token).send({
      ids: [(created3.body.data as MenuItemBody).id],
    });
    expect(batchRemoved.status).toBe(200);

    // 无菜单权限 → 403 无权限访问「应用管理」
    const noMenu = await userWithGrants('app-nobody', {});
    const denied = await createMenu(noMenu.token, '越权');
    expect(denied.status).toBe(403);
    expect(denied.body.message).toBe('无权限访问「应用管理」');
  });

  test('用户管理：按 新增/编辑/重置密码/启用停用/删除 按钮码校验与细粒度组合', async () => {
    const targetId = await adminCreateUser('user-target-1');
    const adder = await userWithGrants('user-adder', { 'user-manage': ['add'] });
    const created = await withAuth(app.httpRequest().post('/api/users'), adder.token).send({
      username: 'created-by-adder',
      name: '新增成功',
      password: 'adder-pass-1',
    });
    expect(created.status).toBe(200);
    const createdId = created.body.data.id as number;
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/users/${createdId}`), adder.token).send({ name: '改姓名' }),
      'user-manage',
      'edit',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/users/${createdId}`), adder.token).send({ status: 'disabled' }),
      'user-manage',
      'toggleStatus',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().post(`/api/users/${createdId}/reset-password`), adder.token).send({
        password: 'reset-pass-1',
      }),
      'user-manage',
      'resetPassword',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().delete(`/api/users/${createdId}`), adder.token),
      'user-manage',
      'delete',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().post('/api/users/batch-delete'), adder.token).send({ ids: [createdId] }),
      'user-manage',
      'delete',
    );

    // 启用停用按钮只能启停，不能编辑资料；编辑按钮不能启停
    const toggler = await userWithGrants('user-toggler', { 'user-manage': ['toggleStatus'] });
    const toggled = await withAuth(app.httpRequest().put(`/api/users/${targetId}`), toggler.token).send({
      status: 'disabled',
    });
    expect(toggled.status).toBe(200);
    expect(toggled.body.data).toMatchObject({ status: 'disabled' });
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/users/${targetId}`), toggler.token).send({ name: '改名' }),
      'user-manage',
      'edit',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/users/${targetId}`), toggler.token).send({
        name: '同时改名',
        status: 'enabled',
      }),
      'user-manage',
      'edit',
    );

    const editor = await userWithGrants('user-editor', { 'user-manage': ['edit'] });
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/users/${targetId}`), editor.token).send({ status: 'enabled' }),
      'user-manage',
      'toggleStatus',
    );
    const edited = await withAuth(app.httpRequest().put(`/api/users/${targetId}`), editor.token).send({
      name: '编辑成功',
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ name: '编辑成功' });

    const resetter = await userWithGrants('user-resetter', { 'user-manage': ['resetPassword'] });
    const resetRes = await withAuth(
      app.httpRequest().post(`/api/users/${targetId}/reset-password`),
      resetter.token,
    ).send({ password: 'reset-pass-2' });
    expect(resetRes.status).toBe(200);

    const deleter = await userWithGrants('user-deleter', { 'user-manage': ['delete'] });
    const deleteRes = await withAuth(app.httpRequest().delete(`/api/users/${createdId}`), deleter.token);
    expect(deleteRes.status).toBe(200);
    const batchTargetId = await adminCreateUser('user-target-2');
    const batchRes = await withAuth(app.httpRequest().post('/api/users/batch-delete'), deleter.token).send({
      ids: [batchTargetId],
    });
    expect(batchRes.status).toBe(200);

    // admin 绕过按钮限制
    const adminReset = await withAuth(app.httpRequest().post(`/api/users/${targetId}/reset-password`)).send({
      password: 'admin-reset-1',
    });
    expect(adminReset.status).toBe(200);
  });

  test('组织架构：按 新增/编辑/删除 按钮码校验；「用户」按钮可授权并返回权限码', async () => {
    const adder = await userWithGrants('org-adder', { 'org-manage': ['add'] });
    const createdRes = await withAuth(app.httpRequest().post('/api/depts'), adder.token).send({ name: '权限部' });
    expect(createdRes.status).toBe(200);
    const deptId = createdRes.body.data.id as number;
    expect((await withAuth(app.httpRequest().get('/api/depts/tree'), adder.token)).status).toBe(200);
    expect((await withAuth(app.httpRequest().get('/api/depts/options'), adder.token)).status).toBe(200);
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/depts/${deptId}`), adder.token).send({ name: '权限部改' }),
      'org-manage',
      'edit',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().post(`/api/depts/${deptId}/move`), adder.token).send({ parentId: null }),
      'org-manage',
      'edit',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().delete(`/api/depts/${deptId}`), adder.token),
      'org-manage',
      'delete',
    );

    const full = await userWithGrants('org-full', { 'org-manage': ['add', 'edit', 'delete'] });
    const created2 = await withAuth(app.httpRequest().post('/api/depts'), full.token).send({ name: '完整部' });
    const dept2Id = created2.body.data.id as number;
    expect(
      (await withAuth(app.httpRequest().put(`/api/depts/${dept2Id}`), full.token).send({ name: '完整部改' })).status,
    ).toBe(200);
    expect(
      (await withAuth(app.httpRequest().post(`/api/depts/${dept2Id}/move`), full.token).send({ parentId: null }))
        .status,
    ).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/depts/${dept2Id}`), full.token)).status).toBe(200);

    const orgUser = await userWithGrants('org-user', { 'org-manage': ['user'] });
    const me = await withAuth(app.httpRequest().get('/api/auth/me'), orgUser.token);
    expect((me.body.data as { buttonCodes: string[] }).buttonCodes).toEqual([buttonCode('org-manage', 'user')]);
  });

  test('角色管理：按 新增/编辑/删除 按钮码校验', async () => {
    const targetRoleId = await adminCreateRole('权限目标角色');
    const adder = await userWithGrants('role-adder', { 'role-manage': ['add'] });
    expect((await withAuth(app.httpRequest().get('/api/roles?pageSize=100'), adder.token)).status).toBe(200);
    expect((await withAuth(app.httpRequest().get('/api/roles/grant-options'), adder.token)).status).toBe(200);
    const created = await withAuth(app.httpRequest().post('/api/roles'), adder.token).send({
      name: '子角色',
      menuIds: [],
    });
    expect(created.status).toBe(200);
    const createdId = created.body.data.id as number;
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/roles/${createdId}`), adder.token).send({ name: '子角色改' }),
      'role-manage',
      'edit',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().delete(`/api/roles/${createdId}`), adder.token),
      'role-manage',
      'delete',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().post('/api/roles/batch-delete'), adder.token).send({ ids: [createdId] }),
      'role-manage',
      'delete',
    );

    const editor = await userWithGrants('role-editor', { 'role-manage': ['edit'] });
    const edited = await withAuth(app.httpRequest().put(`/api/roles/${targetRoleId}`), editor.token).send({
      name: '权限目标角色改',
    });
    expect(edited.status).toBe(200);

    const deleter = await userWithGrants('role-deleter', { 'role-manage': ['delete'] });
    expect((await withAuth(app.httpRequest().delete(`/api/roles/${createdId}`), deleter.token)).status).toBe(200);
    const target2 = await adminCreateRole('权限目标角色二');
    const batch = await withAuth(app.httpRequest().post('/api/roles/batch-delete'), deleter.token).send({
      ids: [targetRoleId, target2],
    });
    expect(batch.status).toBe(200);
  });

  test('表单设计/视图设计/流程设计/看板设计：按 新增/编辑/删除 按钮码校验', async () => {
    const sharedFormId = await adminCreateForm('设计共享表单');
    const apps: Array<{
      code: string;
      label: string;
      create: (token: string) => Promise<{ status: number; body: { data: RecordBody } }>;
      update: (token: string, id: number) => Promise<{ status: number; body: { data: RecordBody } }>;
      remove: (token: string, id: number) => Promise<{ status: number }>;
      batchRemove: (token: string, id: number) => Promise<{ status: number }>;
      list: (token: string) => Promise<{ status: number }>;
      updatedName: string;
    }> = [
      {
        code: 'form-design',
        label: '表单',
        create: (token) =>
          withAuth(app.httpRequest().post('/api/forms'), token).send({
            name: `权限表单-${sequence}`,
            fields: [{ name: 'title', label: '标题', type: 'input' }],
          }),
        update: (token, id) =>
          withAuth(app.httpRequest().put(`/api/forms/${id}`), token).send({ name: `表单改名-${sequence}` }),
        remove: (token, id) => withAuth(app.httpRequest().delete(`/api/forms/${id}`), token),
        batchRemove: (token, id) =>
          withAuth(app.httpRequest().post('/api/forms/batch-delete'), token).send({ ids: [id] }),
        list: (token) => withAuth(app.httpRequest().get('/api/forms'), token),
        updatedName: '',
      },
      {
        code: 'view-design',
        label: '视图',
        create: (token) =>
          withAuth(app.httpRequest().post('/api/views'), token).send({
            name: `权限视图-${sequence}`,
            formId: sharedFormId,
          }),
        update: (token, id) =>
          withAuth(app.httpRequest().put(`/api/views/${id}`), token).send({ name: `视图改名-${sequence}` }),
        remove: (token, id) => withAuth(app.httpRequest().delete(`/api/views/${id}`), token),
        batchRemove: (token, id) =>
          withAuth(app.httpRequest().post('/api/views/batch-delete'), token).send({ ids: [id] }),
        list: (token) => withAuth(app.httpRequest().get('/api/views'), token),
        updatedName: '',
      },
      {
        code: 'flow-design',
        label: '流程',
        create: (token) =>
          withAuth(app.httpRequest().post('/api/flows'), token).send({
            name: `权限流程-${sequence}`,
            formId: sharedFormId,
            definition: singleApprovalDefinition([adminId]),
          }),
        update: (token, id) =>
          withAuth(app.httpRequest().put(`/api/flows/${id}`), token).send({
            name: `流程改名-${sequence}`,
            formId: sharedFormId,
            definition: singleApprovalDefinition([adminId]),
          }),
        remove: (token, id) => withAuth(app.httpRequest().delete(`/api/flows/${id}`), token),
        batchRemove: (token, id) =>
          withAuth(app.httpRequest().post('/api/flows/batch-delete'), token).send({ ids: [id] }),
        list: (token) => withAuth(app.httpRequest().get('/api/flows'), token),
        updatedName: '',
      },
      {
        code: 'dashboard-design',
        label: '看板',
        create: (token) =>
          withAuth(app.httpRequest().post('/api/dashboards'), token).send({ name: `权限看板-${sequence}`, charts: [] }),
        update: (token, id) =>
          withAuth(app.httpRequest().put(`/api/dashboards/${id}`), token).send({ name: `看板改名-${sequence}` }),
        remove: (token, id) => withAuth(app.httpRequest().delete(`/api/dashboards/${id}`), token),
        batchRemove: (token, id) =>
          withAuth(app.httpRequest().post('/api/dashboards/batch-delete'), token).send({ ids: [id] }),
        list: (token) => withAuth(app.httpRequest().get('/api/dashboards'), token),
        updatedName: '',
      },
    ];

    for (const item of apps) {
      sequence += 1;
      const adder = await userWithGrants(`${item.code}-adder`, { [item.code]: ['add'] });
      expect((await item.list(adder.token)).status, item.code).toBe(200);
      const created = await item.create(adder.token);
      expect(created.status, `${item.code} create`).toBe(200);
      const id = created.body.data.id;
      expectMissingButton(await item.update(adder.token, id), item.code, 'edit');
      expectMissingButton(await item.remove(adder.token, id), item.code, 'delete');
      expectMissingButton(await item.batchRemove(adder.token, id), item.code, 'delete');

      const full = await userWithGrants(`${item.code}-full`, { [item.code]: ['add', 'edit', 'delete'] });
      sequence += 1;
      const created2 = await item.create(full.token);
      expect(created2.status, `${item.code} full create`).toBe(200);
      const id2 = created2.body.data.id;
      const updated = await item.update(full.token, id2);
      expect(updated.status, `${item.code} update`).toBe(200);
      expect(updated.body.data.name, item.code).toContain('改名');
      expect((await item.remove(full.token, id2)).status, `${item.code} remove`).toBe(200);
      sequence += 1;
      const created3 = await item.create(full.token);
      expect((await item.batchRemove(full.token, created3.body.data.id)).status, `${item.code} batch`).toBe(200);
    }
  });

  function uploadFile(token: string, fields: Record<string, string>) {
    let req = app.httpRequest().post('/api/files/upload').set('Authorization', `Bearer ${token}`);
    for (const [key, value] of Object.entries(fields)) {
      req = req.field(key, value);
    }
    return req.attach('files', Buffer.from('fixed-button-file'), {
      filename: 'perm.txt',
      contentType: 'text/plain',
    });
  }

  test('文件管理：按 上传/新建文件夹/重命名/移动/删除 按钮码校验', async () => {
    // admin 准备用户文件夹供 source=file 上传
    const adminFolderRes = await withAuth(app.httpRequest().post('/api/files/folders')).send({ name: '权限根夹' });
    expect(adminFolderRes.status).toBe(200);
    const adminFolderId = adminFolderRes.body.data.id as number;

    const menuOnly = await userWithGrants('file-menu-only', { 'file-manage': [] });
    expect((await withAuth(app.httpRequest().get('/api/files/folders/tree'), menuOnly.token)).status).toBe(200);
    expect((await withAuth(app.httpRequest().get('/api/files'), menuOnly.token)).status).toBe(200);
    expectMissingButton(
      await withAuth(app.httpRequest().post('/api/files/folders'), menuOnly.token).send({ name: '无权新建' }),
      'file-manage',
      'createFolder',
    );
    expectMissingButton(
      await uploadFile(menuOnly.token, { source: 'file', folderId: String(adminFolderId) }),
      'file-manage',
      'upload',
    );

    const uploader = await userWithGrants('file-uploader', { 'file-manage': ['upload'] });
    const uploaded = await uploadFile(uploader.token, { source: 'file', folderId: String(adminFolderId) });
    expect(uploaded.status).toBe(200);
    const uploadedFileId = (uploaded.body.data as Array<{ id: number }>)[0].id;
    expectMissingButton(
      await withAuth(app.httpRequest().put(`/api/files/${uploadedFileId}`), uploader.token).send({ name: '改名.txt' }),
      'file-manage',
      'rename',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().post(`/api/files/${uploadedFileId}/move`), uploader.token).send({
        folderId: adminFolderId,
      }),
      'file-manage',
      'move',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().delete(`/api/files/${uploadedFileId}`), uploader.token),
      'file-manage',
      'delete',
    );

    // 完整按钮角色：新建/重命名/移动/删除文件夹与文件全部可用
    const full = await userWithGrants('file-full', {
      'file-manage': ['upload', 'createFolder', 'rename', 'move', 'delete'],
    });
    const folderA = await withAuth(app.httpRequest().post('/api/files/folders'), full.token).send({ name: '甲夹' });
    expect(folderA.status).toBe(200);
    const folderAId = folderA.body.data.id as number;
    const folderB = await withAuth(app.httpRequest().post('/api/files/folders'), full.token).send({ name: '乙夹' });
    expect(folderB.status).toBe(200);
    const folderBId = folderB.body.data.id as number;
    expect(
      (await withAuth(app.httpRequest().put(`/api/files/folders/${folderAId}`), full.token).send({ name: '甲夹改' }))
        .status,
    ).toBe(200);
    expect(
      (
        await withAuth(app.httpRequest().post(`/api/files/folders/${folderAId}/move`), full.token).send({
          parentId: folderBId,
        })
      ).status,
    ).toBe(200);
    const uploadedByFull = await uploadFile(full.token, { source: 'file', folderId: String(adminFolderId) });
    expect(uploadedByFull.status).toBe(200);
    const fileId = (uploadedByFull.body.data as Array<{ id: number }>)[0].id;
    expect(
      (await withAuth(app.httpRequest().put(`/api/files/${fileId}`), full.token).send({ name: '改名.txt' })).status,
    ).toBe(200);
    expect(
      (await withAuth(app.httpRequest().post(`/api/files/${fileId}/move`), full.token).send({ folderId: folderBId }))
        .status,
    ).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/files/${fileId}`), full.token)).status).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/files/folders/${folderAId}`), full.token)).status).toBe(200);

    // admin 绕过
    expect((await uploadFile(adminToken, { source: 'file', folderId: String(adminFolderId) })).status).toBe(200);
  });

  test('个人中心：按 保存资料/修改密码 按钮码校验（admin 绕过；读取仅需登录）', async () => {
    const profileMenuOnly = await userWithGrants('profile-menu-only', { profile: [] });
    const readRes = await withAuth(app.httpRequest().get('/api/profile'), profileMenuOnly.token);
    expect(readRes.status).toBe(200);
    expectMissingButton(
      await withAuth(app.httpRequest().put('/api/profile'), profileMenuOnly.token).send({ name: '无权保存' }),
      'profile',
      'saveProfile',
    );
    expectMissingButton(
      await withAuth(app.httpRequest().put('/api/profile/password'), profileMenuOnly.token).send({
        oldPassword: `${(readRes.body.data as { username: string }).username}-pass`,
        newPassword: 'new-pass-123',
      }),
      'profile',
      'changePassword',
    );

    const saver = await userWithGrants('profile-saver', { profile: ['saveProfile'] });
    const saved = await withAuth(app.httpRequest().put('/api/profile'), saver.token).send({ name: '保存成功' });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ name: '保存成功' });
    expectMissingButton(
      await withAuth(app.httpRequest().put('/api/profile/password'), saver.token).send({
        oldPassword: 'wrong-pass',
        newPassword: 'new-pass-123',
      }),
      'profile',
      'changePassword',
    );

    const changer = await userWithGrants('profile-changer', { profile: ['changePassword'] });
    const meBefore = await withAuth(app.httpRequest().get('/api/auth/me'), changer.token);
    const username = (meBefore.body.data as { username: string }).username;
    expectMissingButton(
      await withAuth(app.httpRequest().put('/api/profile'), changer.token).send({ name: '无权保存' }),
      'profile',
      'saveProfile',
    );
    const changed = await withAuth(app.httpRequest().put('/api/profile/password'), changer.token).send({
      oldPassword: `${username}-pass`,
      newPassword: `${username}-new-pass`,
    });
    expect(changed.status).toBe(200);

    // admin 绕过（保存后可恢复）
    const adminSaved = await withAuth(app.httpRequest().put('/api/profile')).send({ phone: '13900000000' });
    expect(adminSaved.status).toBe(200);
    await withAuth(app.httpRequest().put('/api/profile')).send({ phone: null });
  });

  test('设置与工作台维持仅菜单级（无按钮校验）；按钮管理应用已移除、旧按钮目录只读兼容', async () => {
    const settingsUser = await userWithGrants('settings-only', { settings: [] });
    expect((await withAuth(app.httpRequest().get('/api/settings'), settingsUser.token)).status).toBe(200);
    expect(
      (await withAuth(app.httpRequest().put('/api/settings'), settingsUser.token).send({ theme: 'light' })).status,
    ).toBe(200);
    const settingsMe = await withAuth(app.httpRequest().get('/api/auth/me'), settingsUser.token);
    expect((settingsMe.body.data as { buttonCodes: string[] }).buttonCodes).toEqual([]);

    const workbench = await userWithGrants('workbench-only', { 'flow-center': [] });
    expect((await withAuth(app.httpRequest().get('/api/flow-center/todo'), workbench.token)).status).toBe(200);
    expect((await withAuth(app.httpRequest().get('/api/flow-center/drafts'), workbench.token)).status).toBe(200);
    expect((await withAuth(app.httpRequest().get('/api/flow-center/started'), workbench.token)).status).toBe(200);
    const workbenchMe = await withAuth(app.httpRequest().get('/api/auth/me'), workbench.token);
    expect((workbenchMe.body.data as { buttonCodes: string[] }).buttonCodes).toEqual([]);

    // v3 移除按钮管理应用：不再存在 button-manage 菜单；旧目录列表/写接口均已移除，按钮定义只读目录仍仅需登录可读
    expect(menuIdByCode['button-manage']).toBeUndefined();
    expect((await withAuth(app.httpRequest().get('/api/buttons?pageSize=100'), settingsUser.token)).status).toBe(404);
    expect((await withAuth(app.httpRequest().get('/api/buttons/catalog'), settingsUser.token)).status).toBe(200);
    const created = await withAuth(app.httpRequest().post('/api/buttons'), settingsUser.token).send({
      type: 'custom',
      name: '旧目录按钮',
      code: 'legacy-compat:action',
    });
    expect(created.status).toBe(404);
  });
});
