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
      { buttons: [{ action: null, key: 'dup', label: '甲' }, { action: null, key: 'dup', label: '乙' }], message: '重复' },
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
      { buttons: [{ action: null, key: 'ok', label: '甲', events: { click: 'const x = 1;' } }], message: 'function onClick($inject)' },
      {
        buttons: [{ action: null, key: 'ok', label: '甲', events: { click: 'function onClick($inject) {\n  const = ;\n}' } }],
        message: '语法错误',
      },
      {
        buttons: [{ action: null, key: 'ok', label: '甲', events: { click: 'function onClick($inject) {' } }],
        message: 'function onClick($inject)',
      },
      { buttons: [{ action: null, key: 'ok', label: '甲', templateUrl: 'https://example.com/a.xlsx' }], message: '不支持配置模板地址' },
    ];
    for (const item of invalidCases) {
      const res = await createView({ name: '坏自定义按钮视图', formId, buttons: item.buttons });
      expect(res.status, JSON.stringify(item.buttons)).toBe(400);
      expect(res.body.message, JSON.stringify(item.buttons)).toContain(item.message);
    }
  });
});

void loginAs;
