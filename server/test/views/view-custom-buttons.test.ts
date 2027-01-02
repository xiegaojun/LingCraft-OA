import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface ViewButtonBody {
  action: string | null;
  buttonId: number;
  key?: string;
  label: string;
  icon: string;
  position: string;
  visible: boolean;
  sort: number;
  templateUrl: string;
  events?: Record<string, string>;
}

interface ViewBody {
  id: number;
  name: string;
  buttons: ViewButtonBody[];
}

interface RuntimeButtonBody {
  configId: number;
  buttonId: number;
  key: string | null;
  label: string;
  icon: string;
  code: string;
  type: string;
  action: string | null;
  script: string | null;
  events: Record<string, string> | null;
  position: string;
  sort: number;
  source: string;
  templateUrl: string | null;
}

interface GrantButtonNode {
  configId: number;
  buttonId: number;
  name: string;
  label: string;
  type: string;
  code: string;
  buttonCode: string;
  ownerType: string;
  ownerId: number;
  icon: string;
}

interface GrantMenuNode {
  id: number;
  children: GrantButtonNode[];
}

const CLICK_SCRIPT = [
  'function onClick($inject) {',
  '  const api = $inject.api;',
  '  const ctx = $inject.ctx;',
  "  api.message('ok ' + ctx.menuId);",
  '}',
].join('\n');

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

describe('视图内联自定义按钮与事件配置（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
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
    await executeSql('DELETE FROM sys_role_button');
    await executeSql('DELETE FROM sys_role_menu');
    await executeSql('DELETE FROM sys_user_role');
    await executeSql('DELETE FROM sys_role');
    await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
    await executeSql('DELETE FROM sys_button WHERE builtin = 0');
    await executeSql('DELETE FROM sys_button WHERE is_default = 1 AND menu_id IS NOT NULL');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '自定义按钮表单',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createView(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/views')).send(payload);
  }

  async function createViewOk(payload: Record<string, unknown>): Promise<ViewBody> {
    const res = await createView(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as ViewBody;
  }

  async function createMenu(viewId: number, name = '自定义按钮台账'): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send({
      name,
      icon: '📋',
      sort: 40,
      contentType: 'view',
      target: String(viewId),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function runtimeButtons(viewId: number, menuId?: number, token = adminToken): Promise<RuntimeButtonBody[]> {
    const qs = menuId === undefined ? '' : `?menuId=${menuId}`;
    const res = await withAuth(app.httpRequest().get(`/api/views/${viewId}/buttons${qs}`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { buttons: RuntimeButtonBody[] }).buttons;
  }

  async function grantOptions(): Promise<GrantMenuNode[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { tree: GrantMenuNode[] }).tree;
  }

  test('内联自定义按钮：随视图保存/读取/替换，名称、图标、位置与 click 事件校验', async () => {
    const formId = await createForm();
    const view = await createViewOk({
      name: '内联按钮视图',
      formId,
      buttons: [
        { action: 'add', sort: 10 },
        {
          action: null,
          key: 'summary',
          label: '选中汇总',
          icon: 'Printer',
          position: 'toolbar',
          visible: true,
          sort: 20,
          events: { click: CLICK_SCRIPT },
        },
      ],
    });
    expect(view.buttons[1]).toEqual({
      action: null,
      buttonId: 0,
      key: 'summary',
      label: '选中汇总',
      icon: 'Printer',
      position: 'toolbar',
      visible: true,
      sort: 20,
      templateUrl: '',
      events: { click: CLICK_SCRIPT },
    });
    expect(view.buttons[0]).toMatchObject({ action: 'add', position: 'toolbar' });

    // 详情与列表回读一致
    const detail = await withAuth(app.httpRequest().get(`/api/views/${view.id}`));
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect((detail.body.data as ViewBody).buttons).toEqual(view.buttons);

    // 未提供按钮键时由服务端自动生成视图内唯一键
    const generated = await createViewOk({
      name: '自动键视图',
      formId,
      buttons: [
        { action: null, label: '按钮甲', events: { click: CLICK_SCRIPT } },
        { action: null, label: '按钮乙', position: 'row', events: { click: CLICK_SCRIPT } },
      ],
    });
    expect(generated.buttons.map((button) => button.key)).toEqual(['custom1', 'custom2']);
    expect(generated.buttons[1]).toMatchObject({ label: '按钮乙', position: 'row', visible: true, icon: '' });

    // 编辑：整体替换按钮配置，同键保留、事件可更新、可删除
    const updated = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
      buttons: [
        {
          action: null,
          key: 'summary',
          label: '汇总已改',
          icon: 'Star',
          position: 'row',
          visible: false,
          sort: 5,
          events: { click: 'function onClick($inject) {\n  $inject.api.message("v2");\n}' },
        },
      ],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect((updated.body.data as ViewBody).buttons).toEqual([
      {
        action: null,
        buttonId: 0,
        key: 'summary',
        label: '汇总已改',
        icon: 'Star',
        position: 'row',
        visible: false,
        sort: 5,
        templateUrl: '',
        events: { click: 'function onClick($inject) {\n  $inject.api.message("v2");\n}' },
      },
    ]);
    const cleared = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
      buttons: [{ action: null, key: 'summary', label: '无事件按钮' }],
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect((cleared.body.data as ViewBody).buttons[0]).toMatchObject({ key: 'summary', events: {} });

    // 非法配置 400
    const invalidCases: Array<{ buttons: unknown; message: string }> = [
      {
        buttons: [
          { action: null, key: 'dup', label: '甲' },
          { action: null, key: 'dup', label: '乙' },
        ],
        message: '重复',
      },
      { buttons: [{ action: null, key: '1bad', label: '甲' }], message: '不合法' },
      { buttons: [{ action: null, key: 'ok', label: '' }], message: '名称不能为空' },
      { buttons: [{ action: null, key: 'ok', label: 'x'.repeat(65) }], message: '不能超过 64 个字符' },
      { buttons: [{ action: null, key: 'ok', label: '甲', position: 'formFooter' }], message: '位置不支持' },
      { buttons: [{ action: null, key: 'ok', label: '甲', events: 'x' }], message: '事件格式不正确' },
      {
        buttons: [{ action: null, key: 'ok', label: '甲', events: { click: CLICK_SCRIPT, change: CLICK_SCRIPT } }],
        message: '不支持的按钮事件「change」',
      },
      { buttons: [{ action: null, key: 'ok', label: '甲', events: { click: 123 } }], message: '脚本格式不正确' },
      {
        buttons: [{ action: null, key: 'ok', label: '甲', events: { click: 'const x = 1;' } }],
        message: '完整函数形式 function onClick($inject){...}，不支持只写裸语句体',
      },
      {
        buttons: [
          { action: null, key: 'ok', label: '甲', events: { click: 'function onClick($inject) {\n  const = ;\n}' } },
        ],
        message: '语法错误',
      },
      {
        buttons: [{ action: null, key: 'ok', label: '甲', events: { click: 'function onClick($inject) {' } }],
        message: 'function onClick($inject)',
      },
      {
        buttons: [{ action: null, key: 'ok', label: '甲', templateUrl: 'https://example.com/a.xlsx' }],
        message: '不支持配置模板地址',
      },
    ];
    for (const item of invalidCases) {
      const res = await createView({ name: '坏自定义按钮视图', formId, buttons: item.buttons });
      expect(res.status, JSON.stringify(item.buttons)).toBe(400);
      expect(res.body.message, JSON.stringify(item.buttons)).toContain(item.message);
    }
  });

  test('运行与权限：内联自定义按钮权限码 menu:<menuId>:custom:<key>，角色树展示授权并按权限显隐', async () => {
    const formId = await createForm();
    const asyncScript = 'async function onClick($inject) {\n  await $inject.api.refresh();\n}';
    const view = await createViewOk({
      name: '权限内联按钮视图',
      formId,
      buttons: [
        { action: 'add', sort: 10 },
        {
          action: null,
          key: 'summary',
          label: '选中汇总',
          icon: 'Printer',
          position: 'toolbar',
          visible: true,
          sort: 20,
          events: { click: CLICK_SCRIPT },
        },
        {
          action: null,
          key: 'rowAct',
          label: '行处理',
          icon: 'Operation',
          position: 'row',
          visible: true,
          sort: 30,
          events: { click: asyncScript },
        },
        {
          action: null,
          key: 'hidden',
          label: '隐藏按钮',
          position: 'toolbar',
          visible: false,
          sort: 40,
          events: { click: CLICK_SCRIPT },
        },
      ],
    });
    const menuId = await createMenu(view.id);

    // admin：运行时返回标准按钮 + 可见的自定义按钮（隐藏按钮不返回）
    const adminButtons = await runtimeButtons(view.id, menuId);
    expect(
      adminButtons.map((button) => [
        button.label,
        button.type,
        button.action,
        button.position,
        button.code,
        button.key,
      ]),
    ).toEqual([
      ['新增', 'standard', 'add', 'toolbar', `menu:${menuId}:add`, null],
      ['选中汇总', 'custom', null, 'toolbar', `menu:${menuId}:custom:summary`, 'summary'],
      ['行处理', 'custom', null, 'row', `menu:${menuId}:custom:rowAct`, 'rowAct'],
    ]);
    expect(adminButtons[1]).toMatchObject({
      icon: 'Printer',
      script: null,
      events: { click: CLICK_SCRIPT },
      source: 'view',
    });
    expect(adminButtons[1].buttonId).toBeGreaterThan(0);
    expect(adminButtons[2].events?.click).toBe(asyncScript);
    expect(adminButtons.some((button) => button.key === 'hidden')).toBe(false);

    // 旧按钮目录不包含内联自定义按钮的内部定义行
    const catalogRes = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(catalogRes.status).toBe(200);
    const catalogCodes = (catalogRes.body.data as { buttons: Array<{ code: string }> }).buttons.map((b) => b.code);
    expect(catalogCodes.some((code) => code.startsWith('custom:view:'))).toBe(false);

    // 角色授权树：视图菜单下聚合标准按钮与内联自定义按钮
    const tree = await grantOptions();
    const menuNode = tree.find((node) => node.id === menuId)!;
    const customNodes = menuNode.children.filter((child) => child.type === 'custom');
    expect(
      customNodes.map((child) => [
        child.label,
        child.code,
        child.buttonCode,
        child.ownerType,
        child.ownerId,
        child.icon,
      ]),
    ).toEqual([
      ['选中汇总', `menu:${menuId}:custom:summary`, `custom:view:${view.id}:summary`, 'view', view.id, 'Printer'],
      ['行处理', `menu:${menuId}:custom:rowAct`, `custom:view:${view.id}:rowAct`, 'view', view.id, 'Operation'],
      ['隐藏按钮', `menu:${menuId}:custom:hidden`, `custom:view:${view.id}:hidden`, 'view', view.id, ''],
    ]);
    const addNode = menuNode.children.find((child) => child.buttonCode === 'action:add')!;
    expect(addNode.code).toBe(`menu:${menuId}:add`);

    // 仅授予「新增」与「选中汇总」：运行时按权限过滤，/api/auth/me 含新权限码
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '内联按钮角色',
      menuIds: [menuId],
      buttonConfigIds: [addNode.configId, customNodes[0].configId],
    });
    expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(200);
    const roleId = (roleRes.body.data as { id: number }).id;
    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'inline-btn-user',
      name: 'inline-btn-user',
      password: 'inline-btn-pass',
      roleIds: [roleId],
    });
    expect(userRes.status, JSON.stringify(userRes.body)).toBe(200);
    const login = await loginAs(app, 'inline-btn-user', 'inline-btn-pass');
    const userButtons = await runtimeButtons(view.id, menuId, login.token);
    expect(userButtons.map((button) => [button.label, button.code])).toEqual([
      ['新增', `menu:${menuId}:add`],
      ['选中汇总', `menu:${menuId}:custom:summary`],
    ]);
    const meRes = await withAuth(app.httpRequest().get('/api/auth/me'), login.token);
    expect(meRes.status).toBe(200);
    const buttonCodes = (meRes.body.data as { buttonCodes: string[] }).buttonCodes;
    expect(buttonCodes).toContain(`menu:${menuId}:custom:summary`);
    expect(buttonCodes).not.toContain(`menu:${menuId}:custom:rowAct`);

    // 删除自定义按钮后：授权树不再出现该节点，角色授权行清理
    const removed = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
      buttons: [{ action: 'add', sort: 10 }],
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const treeAfter = await grantOptions();
    const menuAfter = treeAfter.find((node) => node.id === menuId)!;
    expect(menuAfter.children.some((child) => child.type === 'custom')).toBe(false);
    const roleDetail = await withAuth(app.httpRequest().get(`/api/roles/${roleId}`));
    expect(roleDetail.status).toBe(200);
    expect((roleDetail.body.data as { buttonConfigIds: number[] }).buttonConfigIds).not.toContain(
      customNodes[0].configId,
    );
  });
});
