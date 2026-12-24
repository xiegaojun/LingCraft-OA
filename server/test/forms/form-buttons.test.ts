import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

interface FieldBody {
  name: string;
  label: string;
  type: string;
  events?: Record<string, string>;
}

interface LayoutNodeBody {
  type: string;
  name?: string;
  title?: string;
  buttonId?: number;
  label?: string;
  icon?: string;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
  children?: LayoutNodeBody[];
}

interface FormItemBody {
  id: number;
  name: string;
  fields: FieldBody[];
  layout: LayoutNodeBody[];
}

interface ButtonItemBody {
  id: number;
  name: string;
  code: string;
  type: string;
  builtin: boolean;
  script: string | null;
}

interface RuntimeButtonBody {
  configId: number;
  buttonId: number;
  label: string;
  icon: string;
  code: string;
  type: string;
  action: string | null;
  script: string | null;
  position: string;
  sort: number;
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

const PRINT_SCRIPT = 'api.message("打印");';

describe('表单按钮布局节点与组件事件脚本（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let builtinSaveId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    const list = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
    builtinSaveId = list.find((button) => button.code === 'action:save')!.id;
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
    await executeSql('DELETE FROM sys_user_role');
    await executeSql('DELETE FROM sys_role_button');
    await executeSql('DELETE FROM sys_role_menu');
    await executeSql('DELETE FROM sys_role');
    await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
    await executeSql(
      `DELETE FROM sys_menu_button WHERE owner_type <> 'menu' OR owner_id NOT IN (SELECT id FROM sys_menu WHERE is_builtin = 1)`,
    );
    await executeSql('DELETE FROM sys_button WHERE builtin = 0 OR menu_id IS NOT NULL');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createCustomButton(payload: Record<string, unknown>): Promise<ButtonItemBody> {
    const input = {
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'Printer',
      visible: true,
      ...payload,
    } as {
      name: string;
      code: string;
      type?: string;
      category?: 'form' | 'view' | 'flow' | 'menu';
      position?: 'toolbar' | 'row' | 'formFooter' | 'formInline' | 'flowAction';
      icon?: string;
      visible?: boolean;
      script?: string | null;
      sort?: number;
    };
    const id = await insertLegacyButton({
      menuId: null,
      name: input.name,
      code: input.code,
      type: input.type === 'standard' ? 'standard' : 'custom',
      category: input.category ?? 'form',
      position: input.position ?? 'formInline',
      icon: input.icon ?? '',
      visible: input.visible !== false,
      script: input.script ?? null,
      sort: input.sort ?? 0,
    });
    return {
      id,
      name: input.name,
      code: input.code,
      type: input.type ?? 'custom',
      builtin: false,
      script: input.script ?? null,
    };
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  async function updateForm(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${id}`)).send(payload);
  }

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status).toBe(200);
    return res.body.data as FormItemBody;
  }

  const TITLE_FIELD = { name: 'title', label: '标题', type: 'input', required: true };

  test('保存按钮布局节点与组件事件脚本：规范化、忽略未知属性、持久化并可编辑更新', async () => {
    const printButton = await createCustomButton({ name: '打印', code: 'order:print', script: PRINT_SCRIPT });
    const created = await createForm({
      name: '事件按钮表单',
      fields: [{ ...TITLE_FIELD, events: { change: 'api.message("标题已变更");' } }],
      layout: [
        { type: 'field', name: 'title' },
        {
          type: 'button',
          buttonId: printButton.id,
          label: '打印单据',
          icon: 'Printer',
          buttonStyle: 'primary',
          position: 'formFooter',
          events: { click: 'api.message("点击打印");' },
          unknownProp: 'ignored',
        },
        {
          type: 'group',
          title: '操作区',
          children: [{ type: 'button', buttonId: builtinSaveId }],
        },
      ],
    });
    expect(created.status).toBe(200);
    expect(created.body.code).toBe(0);
    const form = created.body.data as FormItemBody;
    expect(form.fields[0].events).toEqual({ change: 'api.message("标题已变更");' });
    expect(form.layout[1]).toEqual({
      type: 'button',
      buttonId: printButton.id,
      label: '打印单据',
      icon: 'Printer',
      buttonStyle: 'primary',
      position: 'formFooter',
      events: { click: 'api.message("点击打印");' },
    });
    expect(form.layout[1]).not.toHaveProperty('unknownProp');
    const nested = (form.layout[2].children ?? [])[0];
    expect(nested).toEqual({
      type: 'button',
      buttonId: builtinSaveId,
      label: '',
      icon: '',
      buttonStyle: 'default',
      position: 'formInline',
    });
    expect(nested).not.toHaveProperty('events');

    const detail = await getForm(form.id);
    expect(detail.layout).toEqual(form.layout);
    expect(detail.fields[0].events).toEqual({ change: 'api.message("标题已变更");' });

    const updated = await updateForm(form.id, {
      fields: [{ ...TITLE_FIELD, events: { change: 'api.message("新事件");', click: 'api.message("点击字段");' } }],
      layout: [
        { type: 'field', name: 'title' },
        {
          type: 'button',
          buttonId: printButton.id,
          label: '导出打印',
          icon: 'Tickets',
          buttonStyle: 'danger',
          position: 'formInline',
          events: { click: 'api.message("新点击");' },
        },
      ],
    });
    expect(updated.status).toBe(200);
    const after = await getForm(form.id);
    expect(after.fields[0].events).toEqual({ change: 'api.message("新事件");', click: 'api.message("点击字段");' });
    expect(after.layout[1]).toMatchObject({
      type: 'button',
      buttonId: printButton.id,
      label: '导出打印',
      icon: 'Tickets',
      buttonStyle: 'danger',
      position: 'formInline',
      events: { click: 'api.message("新点击");' },
    });
  });

  test('按钮节点结构校验：不存在的按钮/非法样式/位置/超长本地名称图标均返回 400', async () => {
    const fields = [TITLE_FIELD];
    const cases: Array<{ node: Record<string, unknown>; message: string }> = [
      { node: { type: 'button', buttonId: 999999 }, message: '布局引用了不存在的按钮（ID：999999）' },
      { node: { type: 'button' }, message: '按钮节点缺少有效的按钮 ID' },
      { node: { type: 'button', buttonId: 'abc' }, message: '按钮节点缺少有效的按钮 ID' },
      { node: { type: 'button', buttonId: builtinSaveId, buttonStyle: 'link' }, message: '不支持的按钮样式' },
      { node: { type: 'button', buttonId: builtinSaveId, position: 'toolbar' }, message: '不支持的按钮位置' },
      {
        node: { type: 'button', buttonId: builtinSaveId, label: '名'.repeat(65) },
        message: '按钮名称不能超过 64 个字符',
      },
      {
        node: { type: 'button', buttonId: builtinSaveId, label: 123 },
        message: '按钮名称必须是字符串',
      },
      {
        node: { type: 'button', buttonId: builtinSaveId, icon: 'ic'.repeat(33) },
        message: '按钮图标不能超过 64 个字符',
      },
      {
        node: { type: 'button', buttonId: builtinSaveId, events: 'x' },
        message: '按钮节点事件格式不正确',
      },
      {
        node: { type: 'button', buttonId: builtinSaveId, events: { submit: 'api.message(1);' } },
        message: '不支持的按钮事件「submit」',
      },
      {
        node: { type: 'button', buttonId: builtinSaveId, events: { click: 'if (' } },
        message: '按钮节点事件「click」脚本语法错误',
      },
      {
        node: { type: 'button', buttonId: builtinSaveId, events: { click: 123 } },
        message: '按钮节点事件「click」脚本格式不正确',
      },
    ];
    for (const item of cases) {
      const res = await createForm({
        name: '非法按钮节点',
        fields,
        layout: [{ type: 'field', name: 'title' }, item.node],
      });
      expect(res.status, JSON.stringify(item.node)).toBe(400);
      expect(res.body.message, JSON.stringify(item.node)).toContain(item.message);
    }
  });

  test('字段组件事件校验：仅支持 change/click，语法错误 400 拒绝且更新失败保留原定义', async () => {
    const cases: Array<{ events: unknown; message: string }> = [
      { events: 'x', message: '字段「标题」事件格式不正确' },
      { events: { submit: 'api.message(1);' }, message: '不支持的字段事件「submit」' },
      { events: { change: 123 }, message: '字段「标题」事件「change」脚本格式不正确' },
      { events: { change: 'if (' }, message: '字段「标题」事件「change」脚本语法错误' },
      { events: { click: 'const = ;' }, message: '字段「标题」事件「click」脚本语法错误' },
    ];
    for (const item of cases) {
      const res = await createForm({
        name: '非法事件表单',
        fields: [{ ...TITLE_FIELD, events: item.events }],
      });
      expect(res.status, JSON.stringify(item.events)).toBe(400);
      expect(res.body.message, JSON.stringify(item.events)).toContain(item.message);
    }

    const created = await createForm({
      name: '事件保留表单',
      fields: [{ ...TITLE_FIELD, events: { change: 'api.message("原事件");' } }],
    });
    expect(created.status).toBe(200);
    const form = created.body.data as FormItemBody;

    const badUpdate = await updateForm(form.id, {
      fields: [{ ...TITLE_FIELD, events: { change: 'function (' } }],
    });
    expect(badUpdate.status).toBe(400);
    expect(badUpdate.body.message).toContain('字段「标题」事件「change」脚本语法错误');
    const after = await getForm(form.id);
    expect(after.fields[0].events).toEqual({ change: 'api.message("原事件");' });
  });

  test('按钮目录接口（登录可读）与视图运行时自定义按钮（按授权过滤）', async () => {
    const printButton = await createCustomButton({ name: '打印', code: 'order:print', script: PRINT_SCRIPT });
    const hiddenButton = await createCustomButton({
      name: '隐藏动作',
      code: 'order:hidden',
      script: 'api.message(1);',
    });

    const adminCatalog = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(adminCatalog.status).toBe(200);
    const adminCodes = (adminCatalog.body.data as { buttons: ButtonItemBody[] }).buttons.map((b) => b.code);
    expect(adminCodes).toEqual(expect.arrayContaining(['action:save', 'order:print']));

    const plainRole = await withAuth(app.httpRequest().post('/api/roles')).send({ name: '普通角色', menuIds: [] });
    expect(plainRole.status).toBe(200);
    const plainUser = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'plain',
      name: '普通用户',
      password: 'plain-pass-1',
      roleIds: [plainRole.body.data.id],
    });
    expect(plainUser.status).toBe(200);
    const plainLogin = await loginAs(app, 'plain', 'plain-pass-1');
    const plainCatalog = await withAuth(app.httpRequest().get('/api/buttons/catalog'), plainLogin.token);
    expect(plainCatalog.status).toBe(200);
    expect((plainCatalog.body.data as { buttons: ButtonItemBody[] }).buttons.length).toBeGreaterThanOrEqual(18);

    const formRes = await createForm({ name: '视图按钮表单', fields: [TITLE_FIELD] });
    expect(formRes.status).toBe(200);
    const formId = (formRes.body.data as FormItemBody).id;
    const viewRes = await withAuth(app.httpRequest().post('/api/views')).send({ name: '视图按钮台账', formId });
    expect(viewRes.status).toBe(200);
    const viewId = (viewRes.body.data as { id: number }).id;
    const menuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '视图按钮菜单',
      icon: '📋',
      sort: 700,
      contentType: 'view',
      target: viewId,
    });
    expect(menuRes.status).toBe(200);
    const menuId = (menuRes.body.data as { id: number }).id;
    // 旧菜单按钮配置（历史数据只读兼容）：打印/隐藏动作/保存
    const printConfigId = await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuId,
      buttonId: printButton.id,
      label: '打印单据',
      icon: 'Printer',
      position: 'toolbar',
      visible: true,
      sort: 5,
    });
    await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuId,
      buttonId: hiddenButton.id,
      label: '隐藏动作',
      visible: false,
      sort: 6,
    });
    await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuId,
      buttonId: builtinSaveId,
      visible: true,
      sort: 7,
    });
    const printConfig = { id: printConfigId, buttonId: printButton.id };

    const viewOwned = await createCustomButton({
      name: '视图动作',
      code: 'order:viewAction',
      script: 'api.message(2);',
    });
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('view', ?, ?, '视图动作', NULL, NULL, 1, 8, NOW(), NOW())`,
      [viewId, viewOwned.id],
    );

    const adminRes = await withAuth(app.httpRequest().get(`/api/views/${viewId}/buttons?menuId=${menuId}`));
    expect(adminRes.status).toBe(200);
    const adminButtons = (adminRes.body.data as { buttons: RuntimeButtonBody[] }).buttons;
    // 视图默认按钮（新增/编辑/删除/查看）随统一运行时按钮列表返回；自定义按钮按排序值升序
    expect(adminButtons.filter((button) => button.type === 'standard').map((button) => button.action)).toEqual([
      'add',
      'edit',
      'delete',
      'view',
      'save',
    ]);
    expect(adminButtons.filter((button) => button.type === 'custom').map((button) => button.code)).toEqual([
      'order:print',
      'order:viewAction',
    ]);
    const printButtonItem = adminButtons.find((button) => button.code === 'order:print')!;
    expect(printButtonItem).toMatchObject({
      configId: printConfig.id,
      buttonId: printButton.id,
      label: '打印单据',
      icon: 'Printer',
      code: 'order:print',
      script: PRINT_SCRIPT,
      position: 'toolbar',
      sort: 5,
    });
    const viewOwnedItem = adminButtons.find((button) => button.code === 'order:viewAction')!;
    expect(viewOwnedItem).toMatchObject({
      buttonId: viewOwned.id,
      label: '视图动作',
      code: 'order:viewAction',
      script: 'api.message(2);',
    });

    const grantedRole = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '视图打印员',
      menuIds: [menuId],
      buttonConfigIds: [printConfig.id],
    });
    expect(grantedRole.status).toBe(200);
    const grantedUser = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'granter',
      name: '授权用户',
      password: 'granter-pass-1',
      roleIds: [grantedRole.body.data.id],
    });
    expect(grantedUser.status).toBe(200);
    const grantedToken = (await loginAs(app, 'granter', 'granter-pass-1')).token;
    const grantedRes = await withAuth(
      app.httpRequest().get(`/api/views/${viewId}/buttons?menuId=${menuId}`),
      grantedToken,
    );
    expect(grantedRes.status).toBe(200);
    expect((grantedRes.body.data as { buttons: RuntimeButtonBody[] }).buttons.map((button) => button.code)).toEqual([
      'order:print',
    ]);

    const menuOnlyRole = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '仅视图查看',
      menuIds: [menuId],
    });
    const menuOnlyUser = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'viewer',
      name: '查看用户',
      password: 'viewer-pass-1',
      roleIds: [menuOnlyRole.body.data.id],
    });
    expect(menuOnlyUser.status).toBe(200);
    const viewerToken = (await loginAs(app, 'viewer', 'viewer-pass-1')).token;
    const viewerRes = await withAuth(
      app.httpRequest().get(`/api/views/${viewId}/buttons?menuId=${menuId}`),
      viewerToken,
    );
    expect(viewerRes.status).toBe(200);
    expect((viewerRes.body.data as { buttons: RuntimeButtonBody[] }).buttons).toEqual([]);

    const deniedRes = await withAuth(
      app.httpRequest().get(`/api/views/${viewId}/buttons?menuId=${menuId}`),
      plainLogin.token,
    );
    expect(deniedRes.status).toBe(403);

    const viewOnlyRes = await withAuth(app.httpRequest().get(`/api/views/${viewId}/buttons`));
    expect(viewOnlyRes.status).toBe(200);
    expect(
      (viewOnlyRes.body.data as { buttons: RuntimeButtonBody[] }).buttons
        .filter((button) => button.type === 'custom')
        .map((button) => button.code),
    ).toEqual(['order:viewAction']);
  });
});
