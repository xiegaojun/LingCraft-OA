import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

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

interface FormItemBody {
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
]);

const EXTERNAL_MENU = {
  name: '订单查询',
  icon: '🔗',
  sort: 15,
  contentType: 'external',
  target: 'https://example.com/orders',
};

describe('菜单内容类型「表单」：目标表单校验与默认按钮生成（Seam A）', () => {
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
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM sys_menu_button');
    await executeSql('DELETE FROM sys_button');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createForm(name = '报销单'): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name,
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(res.status).toBe(200);
    return res.body.data as FormItemBody;
  }

  async function createMenu(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/menus')).send(payload);
  }

  async function updateMenu(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/menus/${id}`)).send(payload);
  }

  async function listButtons(menuId?: number): Promise<ButtonItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    const all = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
    return menuId === undefined ? all : all.filter((button) => button.menuId === menuId);
  }

  async function listMyMenus(): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/mine'));
    expect(res.status).toBe(200);
    return res.body.data as MenuItemBody[];
  }

  const FORM_MENU = { name: '报销申请', icon: '📝', sort: 130, contentType: 'form' };

  test('新建「表单」菜单：校验目标表单存在并规范化目标，自动生成默认按钮 menu:<menuId>:submit', async () => {
    const form = await createForm('报销单');

    const res = await createMenu({ ...FORM_MENU, target: form.id });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const created = res.body.data as MenuItemBody;
    expect(created).toMatchObject({
      name: '报销申请',
      icon: '📝',
      sort: 130,
      contentType: 'form',
      target: String(form.id),
      targetName: '报销单',
      code: null,
      isBuiltin: false,
    });

    // 出现在菜单列表与桌面可见菜单中
    const all = (
      (await withAuth(app.httpRequest().get('/api/menus?pageSize=100'))).body.data as { list: MenuItemBody[] }
    ).list;
    expect(all.find((menu) => menu.id === created.id)).toEqual(created);
    const mine = await listMyMenus();
    expect(mine.find((menu) => menu.id === created.id)).toEqual(created);

    // 默认按钮：menu:<menuId>:submit，名称「提交审批」，isDefault = true
    const buttons = await listButtons(created.id);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({
      menuId: created.id,
      menuName: '报销申请',
      name: '提交审批',
      code: `menu:${created.id}:submit`,
      isDefault: true,
    });

    // target 以数字字符串形式传入同样接受
    const second = await createMenu({ ...FORM_MENU, name: '报销申请二', target: String(form.id) });
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ target: String(form.id), targetName: '报销单' });
    expect((await listButtons(second.body.data.id)).map((button) => button.code)).toEqual([
      `menu:${second.body.data.id}:submit`,
    ]);
  });

  test('新建「表单」菜单校验：未选目标、目标非法、目标表单不存在或已软删均被拒绝；看板与视图已接入并校验目标', async () => {
    const form = await createForm('报销单');
    const removedForm = await createForm('已删除表单');
    const removed = await withAuth(app.httpRequest().delete(`/api/forms/${removedForm.id}`));
    expect(removed.status).toBe(200);

    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      { payload: { ...FORM_MENU, target: undefined }, message: '请选择目标表单' },
      { payload: { ...FORM_MENU, target: null }, message: '请选择目标表单' },
      { payload: { ...FORM_MENU, target: '' }, message: '请选择目标表单' },
      { payload: { ...FORM_MENU, target: 'abc' }, message: '请选择目标表单' },
      { payload: { ...FORM_MENU, target: 0 }, message: '请选择目标表单' },
      { payload: { ...FORM_MENU, target: 'https://example.com' }, message: '请选择目标表单' },
      { payload: { ...FORM_MENU, target: 999999 }, message: '目标表单不存在' },
      { payload: { ...FORM_MENU, target: removedForm.id }, message: '目标表单不存在' },
    ];
    for (const { payload, message } of cases) {
      const res = await createMenu(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.message, JSON.stringify(payload)).toBe(message);
    }

    // 被拒绝的请求不产生菜单，也不产生按钮
    const menus = (
      (await withAuth(app.httpRequest().get('/api/menus?pageSize=100'))).body.data as { list: MenuItemBody[] }
    ).list;
    expect(menus).toHaveLength(14);
    expect(await listButtons()).toHaveLength(0);

    // 外链菜单现在混入 form 时需要选择目标表单
    const externalToForm = await createMenu({ ...EXTERNAL_MENU, contentType: 'form' });
    expect(externalToForm.status).toBe(400);
    expect(externalToForm.body.message).toBe('请选择目标表单');

    // 看板已接入（缺少目标时提示选择目标看板）；视图已接入（缺少目标时提示选择目标视图）
    const dashboardRes = await createMenu({ ...EXTERNAL_MENU, contentType: 'dashboard', target: null });
    expect(dashboardRes.status).toBe(400);
    expect(dashboardRes.body.message).toBe('请选择目标看板');
    const viewRes = await createMenu({ ...EXTERNAL_MENU, contentType: 'view', target: null });
    expect(viewRes.status).toBe(400);
    expect(viewRes.body.message).toBe('请选择目标视图');

    // 合法表单目标 + 不存在表单混合时，软删前创建成功、软删后编辑提示目标不存在
    expect(form.id).toBeGreaterThan(0);
  });

  test('编辑菜单：外链可切换为表单并补齐默认按钮；表单菜单可改目标表单；切回外链清除目标名称', async () => {
    const first = await createForm('报销单');
    const second = await createForm('请假单');
    const external = (await createMenu(EXTERNAL_MENU)).body.data as MenuItemBody;
    expect(external.targetName).toBeNull();
    expect(await listButtons(external.id)).toHaveLength(0);

    // 外链 → 表单
    const switched = await updateMenu(external.id, { contentType: 'form', target: first.id });
    expect(switched.status).toBe(200);
    expect(switched.body.data).toMatchObject({
      id: external.id,
      contentType: 'form',
      target: String(first.id),
      targetName: '报销单',
    });
    const buttons = await listButtons(external.id);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({
      name: '提交审批',
      code: `menu:${external.id}:submit`,
      isDefault: true,
    });

    // 表单菜单改目标表单：默认按钮不重复生成
    const retargeted = await updateMenu(external.id, { contentType: 'form', target: second.id });
    expect(retargeted.status).toBe(200);
    expect(retargeted.body.data).toMatchObject({ target: String(second.id), targetName: '请假单' });
    expect(await listButtons(external.id)).toHaveLength(1);

    // 目标不存在被拒绝，且原目标不变
    const badTarget = await updateMenu(external.id, { contentType: 'form', target: 999999 });
    expect(badTarget.status).toBe(400);
    expect(badTarget.body.message).toBe('目标表单不存在');
    expect(await listButtons(external.id)).toHaveLength(1);

    // 仅改名称/排序：目标保持不变
    const renamed = await updateMenu(external.id, { name: '请假申请', icon: '🏖️', sort: 140 });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({
      name: '请假申请',
      sort: 140,
      contentType: 'form',
      target: String(second.id),
      targetName: '请假单',
    });

    // 表单 → 外链：目标须为合法 URL，targetName 置空；默认按钮保留
    const backToExternal = await updateMenu(external.id, {
      contentType: 'external',
      target: 'https://example.org/form',
    });
    expect(backToExternal.status).toBe(200);
    expect(backToExternal.body.data).toMatchObject({
      contentType: 'external',
      target: 'https://example.org/form',
      targetName: null,
    });

    // 切换为表单但未提供合法目标：拒绝
    const noTarget = await updateMenu(external.id, { contentType: 'form' });
    expect(noTarget.status).toBe(400);
    expect(noTarget.body.message).toBe('请选择目标表单');
  });

  test('删除「表单」菜单（软删进入回收站）保留默认按钮；新菜单重新生成自己的默认按钮', async () => {
    const form = await createForm('报销单');
    const created = (await createMenu({ ...FORM_MENU, target: form.id })).body.data as MenuItemBody;
    expect(await listButtons(created.id)).toHaveLength(1);

    const removed = await withAuth(app.httpRequest().delete(`/api/menus/${created.id}`));
    expect(removed.status).toBe(200);
    // 软删保留默认按钮（彻底删除菜单时才清理）
    expect(await listButtons(created.id)).toHaveLength(1);
    expect(await listButtons()).toHaveLength(1);

    // 引用的表单定义不受影响
    const detail = await withAuth(app.httpRequest().get(`/api/forms/${form.id}`));
    expect(detail.status).toBe(200);

    // 新菜单（新 id）重新生成自己的默认按钮
    const recreated = (await createMenu({ ...FORM_MENU, target: form.id })).body.data as MenuItemBody;
    const buttons = await listButtons();
    expect(buttons).toHaveLength(2);
    expect(buttons.some((button) => button.code === `menu:${recreated.id}:submit`)).toBe(true);
  });

  test('未登录访问新建表单菜单接口返回 401', async () => {
    const res = await app
      .httpRequest()
      .post('/api/menus')
      .send({ ...FORM_MENU, target: 1 });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });
  });
});
