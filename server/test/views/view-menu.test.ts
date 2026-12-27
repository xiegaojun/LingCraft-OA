import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: string;
  target: string | null;
  targetName: string | null;
  code: string | null;
  isBuiltin: boolean;
}

interface ButtonItemBody {
  id: number;
  menuId: number;
  menuName: string;
  name: string;
  code: string;
  isDefault: boolean;
}

interface ViewItemBody {
  id: number;
  name: string;
  formId: number;
  formName: string | null;
}

interface RoleItemBody {
  id: number;
  name: string;
}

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
  'serial_counter',
]);

const FORM_PAYLOAD = {
  name: '订单',
  fields: [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
  ],
};

describe('菜单内容类型「视图」与记录动作的 X-Menu-Id 按钮权限校验（Seam A）', () => {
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
    await resetRbacFixtures();
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(name = '订单'): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ ...FORM_PAYLOAD, name });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createRecord(
    formId: number,
    data: Record<string, unknown>,
    options: { menuId?: unknown; token?: string } = {},
  ) {
    let req = withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), options.token);
    if (options.menuId !== undefined) req = req.set('X-Menu-Id', String(options.menuId));
    return req.send(data);
  }

  async function createView(name: string, formId: number): Promise<ViewItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/views')).send({ name, formId });
    expect(res.status).toBe(200);
    return res.body.data as ViewItemBody;
  }

  async function createMenu(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/menus')).send(payload);
  }

  async function listButtons(menuId: number): Promise<ButtonItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    const all = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
    return all.filter((button) => button.menuId === menuId);
  }

  async function createRole(name: string, payload: Record<string, unknown> = {}): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, ...payload });
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function updateRoleButtons(roleId: number, buttonIds: number[]): Promise<void> {
    const res = await withAuth(app.httpRequest().put(`/api/roles/${roleId}`)).send({ buttonIds });
    expect(res.status).toBe(200);
  }

  async function createUser(username: string, roleIds: number[]): Promise<void> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds,
    });
    expect(res.status).toBe(200);
  }

  test('新建「视图」菜单：校验目标视图存在并生成默认按钮 menu:<menuId>:add/edit/delete（幂等），options 返回视图候选项', async () => {
    const form = await createForm();
    const view = await createView('订单列表', form.id);

    // 缺少目标/目标不存在 → 400
    const noTarget = await createMenu({ name: '订单', icon: '📋', sort: 200, contentType: 'view' });
    expect(noTarget.status).toBe(400);
    expect(noTarget.body.message).toContain('请选择目标视图');
    const missingTarget = await createMenu({
      name: '订单',
      icon: '📋',
      sort: 200,
      contentType: 'view',
      target: 999999,
    });
    expect(missingTarget.status).toBe(400);
    expect(missingTarget.body.message).toContain('目标视图不存在');

    // 看板内容类型已接入：目标看板不存在时被拒
    const dashboard = await createMenu({
      name: '看板',
      icon: '📊',
      sort: 200,
      contentType: 'dashboard',
      target: '999999',
    });
    expect(dashboard.status).toBe(400);
    expect(dashboard.body.message).toBe('目标看板不存在');

    // 正常创建：目标规范化 + 默认按钮
    const created = await createMenu({ name: '订单台账', icon: '📋', sort: 200, contentType: 'view', target: view.id });
    expect(created.status).toBe(200);
    const menu = created.body.data as MenuItemBody;
    expect(menu).toMatchObject({
      name: '订单台账',
      contentType: 'view',
      target: String(view.id),
      targetName: '订单列表',
      code: null,
      isBuiltin: false,
    });
    const buttons = await listButtons(menu.id);
    expect(buttons.map((button) => [button.code, button.name, button.isDefault])).toEqual([
      [`menu:${menu.id}:add`, '新增', true],
      [`menu:${menu.id}:edit`, '编辑', true],
      [`menu:${menu.id}:delete`, '删除', true],
    ]);
    expect(buttons.every((button) => button.menuId === menu.id && button.menuName === '订单台账')).toBe(true);

    // 幂等：再次保存视图菜单不重复生成默认按钮
    const updated = await withAuth(app.httpRequest().put(`/api/menus/${menu.id}`)).send({
      name: '订单台账（改）',
      contentType: 'view',
      target: String(view.id),
    });
    expect(updated.status).toBe(200);
    expect((updated.body.data as MenuItemBody).targetName).toBe('订单列表');
    expect((await listButtons(menu.id)).map((button) => button.code)).toEqual([
      `menu:${menu.id}:add`,
      `menu:${menu.id}:edit`,
      `menu:${menu.id}:delete`,
    ]);

    // 编辑菜单仅改名（不提交 contentType/target）同样保持默认按钮
    const renamed = await withAuth(app.httpRequest().put(`/api/menus/${menu.id}`)).send({ name: '订单台账' });
    expect(renamed.status).toBe(200);
    expect((await listButtons(menu.id)).length).toBe(3);

    // 菜单列表显示目标名称；菜单选项包含视图候选项（表单 + 视图）
    const listRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const listed = (listRes.body.data as { list: MenuItemBody[] }).list.find((item) => item.id === menu.id);
    expect(listed?.targetName).toBe('订单列表');
    const optionsRes = await withAuth(app.httpRequest().get('/api/menus/options'));
    expect(optionsRes.status).toBe(200);
    expect(optionsRes.body.data.views).toEqual([{ id: view.id, name: '订单列表' }]);
    expect(optionsRes.body.data.forms).toEqual([{ id: form.id, name: '订单' }]);

    // 已软删的目标视图不可再被菜单引用
    const delView = await withAuth(app.httpRequest().delete(`/api/views/${view.id}`));
    expect(delView.status).toBe(200);
    const deletedViewMenu = await createMenu({
      name: '已删视图',
      icon: '📋',
      sort: 210,
      contentType: 'view',
      target: view.id,
    });
    expect(deletedViewMenu.status).toBe(400);
    expect(deletedViewMenu.body.message).toContain('目标视图不存在');

    // 切换表单菜单为视图菜单：生成视图默认按钮（原提交按钮保留）；删除菜单级联清理按钮
    const formMenuRes = await createMenu({
      name: '订单录入',
      icon: '📝',
      sort: 220,
      contentType: 'form',
      target: form.id,
    });
    expect(formMenuRes.status).toBe(200);
    const formMenu = formMenuRes.body.data as MenuItemBody;
    expect((await listButtons(formMenu.id)).map((button) => button.code)).toEqual([`menu:${formMenu.id}:submit`]);
    const otherView = await createView('订单列表二', form.id);
    const switched = await withAuth(app.httpRequest().put(`/api/menus/${formMenu.id}`)).send({
      contentType: 'view',
      target: otherView.id,
    });
    expect(switched.status).toBe(200);
    expect((switched.body.data as MenuItemBody).targetName).toBe('订单列表二');
    // 按钮定义目录按排序值升序返回：视图默认按钮（add/edit/delete，排序 10/20/30）在前、原表单提交按钮（排序 110）在后
    expect((await listButtons(formMenu.id)).map((button) => button.code)).toEqual([
      `menu:${formMenu.id}:add`,
      `menu:${formMenu.id}:edit`,
      `menu:${formMenu.id}:delete`,
      `menu:${formMenu.id}:submit`,
    ]);
    const delMenu = await withAuth(app.httpRequest().delete(`/api/menus/${formMenu.id}`));
    expect(delMenu.status).toBe(200);
    // 软删菜单保留默认按钮（彻底删除菜单时才清理）
    expect((await listButtons(formMenu.id)).map((button) => button.code)).toEqual([
      `menu:${formMenu.id}:add`,
      `menu:${formMenu.id}:edit`,
      `menu:${formMenu.id}:delete`,
      `menu:${formMenu.id}:submit`,
    ]);
  });

  test('视图菜单持有者：可读取视图定义、视图数据与主表单定义（视图运行时），不可管理视图或读取其他视图', async () => {
    const form = await createForm();
    const otherForm = await createForm('其他表单');
    const view = await createView('订单列表', form.id);
    const otherView = await createView('其他视图', otherForm.id);
    const menuRes = await createMenu({
      name: '订单台账',
      icon: '📋',
      sort: 200,
      contentType: 'view',
      target: String(view.id),
    });
    expect(menuRes.status).toBe(200);
    const menu = menuRes.body.data as MenuItemBody;

    const role = await createRole('view-only-role', { menuIds: [menu.id], buttonIds: [] });
    await createUser('view-only', [role.id]);
    const token = (await loginAs(app, 'view-only', 'view-only-pass')).token;

    // /api/menus/mine 仅返回该视图菜单
    const mine = await withAuth(app.httpRequest().get('/api/menus/mine'), token);
    expect(mine.status).toBe(200);
    expect((mine.body.data as MenuItemBody[]).map((item) => item.id)).toEqual([menu.id]);
    expect((mine.body.data as MenuItemBody[])[0]).toMatchObject({
      contentType: 'view',
      target: String(view.id),
      targetName: '订单列表',
    });

    // 视图运行时所需读取接口可用：视图定义、视图数据、主表单定义
    const viewDetail = await withAuth(app.httpRequest().get(`/api/views/${view.id}`), token);
    expect(viewDetail.status).toBe(200);
    expect(viewDetail.body.data).toMatchObject({ id: view.id, name: '订单列表', formId: form.id });
    const viewData = await withAuth(app.httpRequest().get(`/api/views/${view.id}/data`), token);
    expect(viewData.status).toBe(200);
    expect(viewData.body.data).toMatchObject({ list: [], total: 0, page: 1, pageSize: 10 });
    const formDetail = await withAuth(app.httpRequest().get(`/api/forms/${form.id}`), token);
    expect(formDetail.status).toBe(200);
    expect(formDetail.body.data).toMatchObject({ id: form.id, name: '订单' });

    // 其他视图/表单不可读；视图管理接口（列表/候选项/增删改）仍 403
    expect((await withAuth(app.httpRequest().get(`/api/views/${otherView.id}`), token)).status).toBe(403);
    expect((await withAuth(app.httpRequest().get(`/api/views/${otherView.id}/data`), token)).status).toBe(403);
    expect((await withAuth(app.httpRequest().get(`/api/forms/${otherForm.id}`), token)).status).toBe(403);
    for (const check of [
      { method: 'get' as const, url: '/api/views' },
      { method: 'get' as const, url: '/api/views/options' },
      { method: 'post' as const, url: '/api/views' },
      { method: 'put' as const, url: `/api/views/${view.id}` },
      { method: 'delete' as const, url: `/api/views/${view.id}` },
    ]) {
      const res = await withAuth(app.httpRequest()[check.method](check.url), token).send({
        name: 'x',
        formId: form.id,
      });
      expect(res.status, `${check.method.toUpperCase()} ${check.url}`).toBe(403);
    }
  });

  test('记录动作 X-Menu-Id 校验：写接口必填 X-Menu-Id；视图入口需按钮权限、表单入口需菜单权限、入口不匹配 403、admin 绕过', async () => {
    const form = await createForm();
    const otherForm = await createForm('其他表单');
    const view = await createView('订单列表', form.id);
    const otherView = await createView('其他视图', otherForm.id);
    const menuRes = await createMenu({
      name: '订单台账',
      icon: '📋',
      sort: 200,
      contentType: 'view',
      target: String(view.id),
    });
    expect(menuRes.status).toBe(200);
    const menu = menuRes.body.data as MenuItemBody;
    const buttons = await listButtons(menu.id);
    const buttonByAction = new Map(buttons.map((button) => [button.code.split(':').pop()!, button]));
    const otherMenuRes = await createMenu({
      name: '其他台账',
      icon: '📋',
      sort: 210,
      contentType: 'view',
      target: String(otherView.id),
    });
    expect(otherMenuRes.status).toBe(200);
    const otherMenu = otherMenuRes.body.data as MenuItemBody;
    const otherFormMenuRes = await createMenu({
      name: '其他表单录入',
      icon: '📝',
      sort: 220,
      contentType: 'form',
      target: otherForm.id,
    });
    expect(otherFormMenuRes.status).toBe(200);
    const otherFormMenu = otherFormMenuRes.body.data as MenuItemBody;

    const role = await createRole('view-runner-role', {
      menuIds: [menu.id, otherMenu.id, otherFormMenu.id],
      buttonIds: [],
    });
    await createUser('view-runner', [role.id]);
    const token = (await loginAs(app, 'view-runner', 'view-runner-pass')).token;

    // 初始 buttonCodes 为空
    const me = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(me.body.data).toMatchObject({ menuIds: [menu.id, otherMenu.id, otherFormMenu.id], buttonCodes: [] });

    // admin 先创建一条记录（用于后续越权编辑/删除校验）
    const seedCreate = await createRecord(form.id, { title: '种子记录', amount: 1 });
    expect(seedCreate.status).toBe(200);
    const recordId = (seedCreate.body.data as { id: number }).id;

    // 1) 写接口必填 X-Menu-Id：普通用户未携带 → 403（读接口仍仅需登录）
    const noHeaderCreate = await createRecord(form.id, { title: '缺少请求头' }, { token });
    expect(noHeaderCreate.status).toBe(403);
    expect(noHeaderCreate.body.code).toBe(403);
    expect(noHeaderCreate.body.message).toContain('X-Menu-Id');
    const noHeaderUpdate = await withAuth(
      app.httpRequest().put(`/api/forms/${form.id}/records/${recordId}`),
      token,
    ).send({
      title: '缺少请求头',
    });
    expect(noHeaderUpdate.status).toBe(403);
    expect(noHeaderUpdate.body.message).toContain('X-Menu-Id');
    const noHeaderDelete = await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${recordId}`), token);
    expect(noHeaderDelete.status).toBe(403);
    expect(noHeaderDelete.body.message).toContain('X-Menu-Id');
    const listRead = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`), token);
    expect(listRead.status).toBe(200);
    const detailRead = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${recordId}`), token);
    expect(detailRead.status).toBe(200);

    // 2) 视图菜单入口：无按钮权限时带 X-Menu-Id 的新增/编辑/删除一律 403，且不产生数据
    const deniedCreate = await createRecord(form.id, { title: '越权新增' }, { menuId: menu.id, token });
    expect(deniedCreate.status).toBe(403);
    expect(deniedCreate.body.code).toBe(403);
    expect(deniedCreate.body.message).toContain(`缺少按钮权限「menu:${menu.id}:add」`);
    const listAfterDenied = await withAuth(app.httpRequest().get(`/api/views/${view.id}/data`), token);
    expect(listAfterDenied.body.data.total).toBe(1);
    const deniedUpdate = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${recordId}`), token)
      .set('X-Menu-Id', String(menu.id))
      .send({ title: '越权修改' });
    expect(deniedUpdate.status).toBe(403);
    expect(deniedUpdate.body.message).toContain(`缺少按钮权限「menu:${menu.id}:edit」`);
    const deniedDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${form.id}/records/${recordId}`),
      token,
    ).set('X-Menu-Id', String(menu.id));
    expect(deniedDelete.status).toBe(403);
    expect(deniedDelete.body.message).toContain(`缺少按钮权限「menu:${menu.id}:delete」`);
    // 记录未被删除/修改
    const detailAfterDenied = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${recordId}`), token);
    expect(detailAfterDenied.status).toBe(200);
    expect(detailAfterDenied.body.data).toMatchObject({ title: '种子记录' });

    // 3) 形式为表单菜单但目标不是该表单 / 视图菜单但视图数据源不是该表单 → 403（入口不匹配）
    const mismatchFormMenu = await createRecord(form.id, { title: '错表单入口' }, { menuId: otherFormMenu.id, token });
    expect(mismatchFormMenu.status).toBe(403);
    expect(mismatchFormMenu.body.message).toContain('不是此表单的记录操作入口');
    const mismatchViewMenu = await createRecord(form.id, { title: '错视图入口' }, { menuId: otherMenu.id, token });
    expect(mismatchViewMenu.status).toBe(403);
    expect(mismatchViewMenu.body.message).toContain('不是此表单的记录操作入口');

    // 4) 授予 add：带 X-Menu-Id 新增成功；编辑/删除仍 403
    await updateRoleButtons(role.id, [buttonByAction.get('add')!.id]);
    const meWithAdd = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(meWithAdd.body.data.buttonCodes).toEqual([`menu:${menu.id}:add`]);
    const created = await createRecord(form.id, { title: '按钮新增', amount: 10 }, { menuId: menu.id, token });
    expect(created.status).toBe(200);
    const newRecordId = (created.body.data as { id: number }).id;
    expect(
      (
        await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${newRecordId}`), token)
          .set('X-Menu-Id', String(menu.id))
          .send({ title: '改' })
      ).status,
    ).toBe(403);
    expect(
      (
        await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${newRecordId}`), token).set(
          'X-Menu-Id',
          String(menu.id),
        )
      ).status,
    ).toBe(403);

    // 5) 授予 add + edit：带 X-Menu-Id 编辑成功；删除仍 403
    await updateRoleButtons(role.id, [buttonByAction.get('add')!.id, buttonByAction.get('edit')!.id]);
    const updated = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${newRecordId}`), token)
      .set('X-Menu-Id', String(menu.id))
      .send({ title: '按钮编辑' });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ title: '按钮编辑' });
    expect(
      (
        await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${newRecordId}`), token).set(
          'X-Menu-Id',
          String(menu.id),
        )
      ).status,
    ).toBe(403);

    // 6) 授予 add + edit + delete：带 X-Menu-Id 删除成功（软删，列表排除、详情 404）
    await updateRoleButtons(role.id, [
      buttonByAction.get('add')!.id,
      buttonByAction.get('edit')!.id,
      buttonByAction.get('delete')!.id,
    ]);
    const deleted = await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${newRecordId}`), token).set(
      'X-Menu-Id',
      String(menu.id),
    );
    expect(deleted.status).toBe(200);
    expect((await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${newRecordId}`), token)).status).toBe(
      404,
    );
    const dataAfterDelete = await withAuth(app.httpRequest().get(`/api/views/${view.id}/data`), token);
    expect(dataAfterDelete.body.data.total).toBe(1);
    expect((dataAfterDelete.body.data as { list: Array<{ id: number }> }).list[0].id).toBe(recordId);

    // 7) 有按钮权限但无该菜单权限：带 X-Menu-Id 仍 403；不带 X-Menu-Id 也 403（缺少请求头）
    const buttonOnlyRole = await createRole('button-only-role', {
      menuIds: [],
      buttonIds: buttons.map((button) => button.id),
    });
    await createUser('button-only', [buttonOnlyRole.id]);
    const buttonOnlyToken = (await loginAs(app, 'button-only', 'button-only-pass')).token;
    const buttonOnlyWithoutHeader = await withAuth(
      app.httpRequest().post(`/api/forms/${form.id}/records`),
      buttonOnlyToken,
    ).send({
      title: '仅登录',
    });
    expect(buttonOnlyWithoutHeader.status).toBe(403);
    expect(buttonOnlyWithoutHeader.body.message).toContain('X-Menu-Id');
    const buttonOnlyWithMenu = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`), buttonOnlyToken)
      .set('X-Menu-Id', String(menu.id))
      .send({ title: '缺菜单权限' });
    expect(buttonOnlyWithMenu.status).toBe(403);
    expect(buttonOnlyWithMenu.body.message).toContain('无权限访问');

    // 8) 非法 / 不存在的 X-Menu-Id
    const badHeader = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`), token)
      .set('X-Menu-Id', 'abc')
      .send({ title: 'x' });
    expect(badHeader.status).toBe(400);
    expect(badHeader.body.message).toContain('X-Menu-Id');
    const unknownMenu = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`), token)
      .set('X-Menu-Id', '999999')
      .send({ title: 'x' });
    expect(unknownMenu.status).toBe(403);

    // 9) 表单菜单入口：菜单权限即可（表单菜单无 add/edit/delete 按钮），带 X-Menu-Id 新增/编辑/删除均成功
    const formMenuRes = await createMenu({
      name: '订单录入',
      icon: '📝',
      sort: 230,
      contentType: 'form',
      target: form.id,
    });
    expect(formMenuRes.status).toBe(200);
    const formMenu = formMenuRes.body.data as MenuItemBody;
    const formRunnerRole = await createRole('form-runner-role', { menuIds: [formMenu.id], buttonIds: [] });
    await createUser('form-runner', [formRunnerRole.id]);
    const formRunnerToken = (await loginAs(app, 'form-runner', 'form-runner-pass')).token;
    const formCreated = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`), formRunnerToken)
      .set('X-Menu-Id', String(formMenu.id))
      .send({ title: '表单入口新增' });
    expect(formCreated.status).toBe(200);
    const formRecordId = (formCreated.body.data as { id: number }).id;
    const formUpdated = await withAuth(
      app.httpRequest().put(`/api/forms/${form.id}/records/${formRecordId}`),
      formRunnerToken,
    )
      .set('X-Menu-Id', String(formMenu.id))
      .send({ title: '表单入口编辑' });
    expect(formUpdated.status).toBe(200);
    expect(formUpdated.body.data).toMatchObject({ title: '表单入口编辑' });
    const formDeleted = await withAuth(
      app.httpRequest().delete(`/api/forms/${form.id}/records/${formRecordId}`),
      formRunnerToken,
    ).set('X-Menu-Id', String(formMenu.id));
    expect(formDeleted.status).toBe(200);

    // 10) admin 绕过：不带 X-Menu-Id 可写；携带任意 X-Menu-Id 亦绕过按钮权限校验
    const adminCreate = await createRecord(form.id, { title: '管理员新增' });
    expect(adminCreate.status).toBe(200);
    const adminRecordId = (adminCreate.body.data as { id: number }).id;
    const adminUpdate = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${adminRecordId}`))
      .set('X-Menu-Id', '999999')
      .send({ title: '管理员修改' });
    expect(adminUpdate.status).toBe(200);
    const adminDelete = await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${adminRecordId}`)).set(
      'X-Menu-Id',
      '999999',
    );
    expect(adminDelete.status).toBe(200);
  });
});
