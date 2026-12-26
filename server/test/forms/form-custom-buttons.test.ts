import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, queryRows, resetOrgFixtures } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

interface FormButtonBody {
  action?: string | null;
  buttonId: number;
  key?: string;
  label: string;
  icon: string;
  visible: boolean;
  sort: number;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
}

interface FormRuleButton {
  type: string;
  props?: Record<string, unknown>;
  on?: Record<string, string>;
}

interface FormLayoutButton {
  type: string;
  buttonId?: number;
  action?: string;
  key?: string;
  label?: string;
  icon?: string;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
}

interface FormBody {
  id: number;
  name: string;
  buttons: FormButtonBody[];
  rule: FormRuleButton[];
  layout: Array<FormLayoutButton & { type: string; name?: string }>;
  fields: Array<{ name: string; type: string }>;
}

interface GrantButtonNode {
  configId: number;
  buttonId: number;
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

interface CatalogButton {
  id: number;
  code: string;
  type: string;
}

const CLICK_SCRIPT = [
  'function onClick($inject) {',
  '  const api = $inject.api;',
  '  const ctx = $inject.ctx;',
  "  api.message('print ' + ctx.menuId);",
  '}',
].join('\n');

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
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
]);

describe('表单内联自定义按钮与旧按钮迁移（Seam A）', () => {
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
    await dropBusinessTables(METADATA_TABLES);
    await resetOrgFixtures();
    await queryRows('DELETE FROM form_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function catalog(): Promise<CatalogButton[]> {
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    return (res.body.data as { buttons: CatalogButton[] }).buttons;
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send({ name: '按钮表单', ...payload });
  }

  async function getForm(id: number): Promise<FormBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormBody;
  }

  test('按钮配置：内联自定义按钮校验/保存，旧目录自定义按钮自动转换为内联按钮', async () => {
    const buttons = await catalog();
    const submitId = buttons.find((button) => button.code === 'action:submit')!.id;
    const legacyCustomId = await insertLegacyButton({
      name: '打印',
      code: 'order:print',
      icon: 'Printer',
      category: 'form',
      position: 'formFooter',
      type: 'custom',
      script: 'api.message("旧按钮脚本");',
    });

    const created = await createForm({
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'note', label: '备注', type: 'textarea' },
      ],
      buttons: [
        { buttonId: submitId },
        {
          action: null,
          buttonId: 0,
          key: 'print',
          label: '打印',
          icon: 'Printer',
          visible: true,
          sort: 20,
          position: 'formFooter',
          buttonStyle: 'primary',
          events: { click: CLICK_SCRIPT },
        },
        { buttonId: legacyCustomId, label: '旧打印', icon: 'Printer', visible: false, sort: 30 },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const formId = (created.body.data as FormBody).id;
    const detail = await getForm(formId);
    expect(detail.buttons[0]).toMatchObject({ buttonId: submitId, label: '', icon: '', visible: true, sort: 10 });
    expect(detail.buttons[1]).toEqual({
      action: null,
      buttonId: 0,
      key: 'print',
      label: '打印',
      icon: 'Printer',
      visible: true,
      sort: 20,
      position: 'formFooter',
      buttonStyle: 'primary',
      events: { click: CLICK_SCRIPT },
    });
    const converted = detail.buttons[2];
    expect(converted).toMatchObject({
      action: null,
      buttonId: 0,
      key: 'order_print',
      label: '旧打印',
      icon: 'Printer',
      visible: false,
      sort: 30,
      position: 'formFooter',
      buttonStyle: 'default',
    });
    expect(converted.events?.click.startsWith('function onClick($inject)')).toBe(true);
    expect(converted.events?.click).toContain('const api = $inject.api;');
    expect(converted.events?.click).toContain('const ctx = $inject.ctx;');
    expect(converted.events?.click).toContain('api.message("旧按钮脚本");');

    const invalidCases: Array<{ buttons: unknown; message: string }> = [
      { buttons: [{ action: null, key: 'nope', icon: '' }], message: '名称不能为空' },
      { buttons: [{ action: null, key: '1bad', label: '坏键', events: {} }], message: '格式不正确' },
      {
        buttons: [
          { action: null, key: 'dup', label: '甲' },
          { action: null, key: 'dup', label: '乙' },
        ],
        message: '重复',
      },
      {
        buttons: [
          {
            action: null,
            key: 'badEvent',
            label: '坏事件',
            events: { dblclick: 'function onDblclick($inject) { }' },
          },
        ],
        message: '不支持的按钮事件「dblclick」',
      },
      {
        buttons: [
          { action: null, key: 'badSyntax', label: '坏语法', events: { click: 'function onClick($inject) { if ( }' } },
        ],
        message: '语法错误',
      },
      { buttons: [{ action: 'explode', key: 'x', label: '坏动作' }], message: '不支持的动作' },
      { buttons: [{ action: null, key: 'badStyle', label: '坏样式', buttonStyle: 'link' }], message: '按钮样式不支持' },
      { buttons: [{ action: null, key: 'badPos', label: '坏位置', position: 'toolbar' }], message: '位置不支持' },
    ];
    for (const item of invalidCases) {
      const res = await createForm({
        fields: [{ name: 'title', label: '标题', type: 'input' }],
        ...item,
      });
      expect(res.status, JSON.stringify(item)).toBe(400);
      expect(String(res.body.message)).toContain(item.message);
    }
  });

  test('lcButton 规则：内联自定义/标准动作/旧目录引用保存收口与布局派生', async () => {
    const buttons = await catalog();
    const saveId = buttons.find((button) => button.code === 'action:save')!.id;
    const legacyCustomId = await insertLegacyButton({
      name: '旧内联',
      code: 'order:legacyInline',
      icon: 'Printer',
      category: 'form',
      position: 'formInline',
      type: 'custom',
      script: "api.message('旧内联脚本');",
    });

    const created = await createForm({
      name: '规则按钮表单',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: { key: 'print', label: '打印', icon: 'Printer', buttonStyle: 'primary', position: 'formInline' },
          on: { click: '$FNX:const api = $inject.api; api.message("打印");' },
        },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: { buttonId: saveId, label: '保存单据', position: 'formFooter' },
        },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: { buttonId: legacyCustomId, label: '旧按钮', position: 'formInline' },
          on: { click: '$FNX:$inject.api.message("节点事件");' },
        },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: { action: 'submit', label: '提交审批', position: 'formFooter' },
        },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const formId = (created.body.data as FormBody).id;
    const detail = await getForm(formId);

    const printRule = detail.rule[1];
    expect(printRule.type).toBe('lcButton');
    expect(printRule.props).toMatchObject({
      key: 'print',
      label: '打印',
      icon: 'Printer',
      buttonStyle: 'primary',
      position: 'formInline',
    });
    expect(printRule.props).not.toHaveProperty('buttonId');
    expect(String(printRule.on?.click)).toContain('api.message("打印")');

    // 内置标准按钮目录引用保留 buttonId 只读兼容
    const saveRule = detail.rule[2];
    expect(saveRule.props).toMatchObject({ buttonId: saveId, label: '保存单据', position: 'formFooter' });
    expect(saveRule.props).not.toHaveProperty('action');

    const migratedRule = detail.rule[3];
    expect(migratedRule.props).toMatchObject({
      key: 'order_legacyInline',
      label: '旧按钮',
      // 旧目录引用未显式配 icon = 真无图标（不回退按钮定义图标 Printer）
      icon: '',
      position: 'formInline',
    });
    expect(migratedRule.props).not.toHaveProperty('buttonId');
    const click = String(migratedRule.on?.click ?? '');
    expect(click.startsWith('$FNX:')).toBe(true);
    expect(click).toContain("api.message('旧内联脚本');");
    expect(click).toContain('$inject.api.message("节点事件");');

    const actionRule = detail.rule[4];
    expect(actionRule.props).toMatchObject({ action: 'submit', label: '提交审批', position: 'formFooter' });
    expect(actionRule.props).not.toHaveProperty('buttonId');

    // 派生布局读模型：内联自定义 node 带 key/events、标准动作带 action、旧自定义引用已收口
    const layoutButtons = detail.layout.filter((node) => node.type === 'button');
    expect(layoutButtons).toHaveLength(4);
    expect(layoutButtons[0]).toMatchObject({
      type: 'button',
      buttonId: 0,
      key: 'print',
      label: '打印',
      icon: 'Printer',
      buttonStyle: 'primary',
      position: 'formInline',
    });
    expect(layoutButtons[0].events?.click).toBeTruthy();
    expect(layoutButtons[1]).toMatchObject({
      type: 'button',
      buttonId: saveId,
      label: '保存单据',
      position: 'formFooter',
    });
    expect(layoutButtons[2]).toMatchObject({ type: 'button', buttonId: 0, key: 'order_legacyInline' });
    expect(layoutButtons[3]).toMatchObject({
      type: 'button',
      buttonId: 0,
      action: 'submit',
      label: '提交审批',
      position: 'formFooter',
    });

    // 非法规则：缺少配置方式、键非法/重复、未知动作
    const invalidRules: Array<{ node: Record<string, unknown>; message: string }> = [
      { node: { type: 'lcButton', props: { label: '无配置' } }, message: '须选择标准动作' },
      { node: { type: 'lcButton', props: { key: '1bad', label: '坏键' } }, message: '格式不正确' },
      {
        node: { type: 'lcButton', props: { key: 'print', label: '重复键' } },
        message: '重复',
      },
      { node: { type: 'lcButton', props: { action: 'explode', label: '坏动作' } }, message: '不支持的按钮动作' },
      {
        node: { type: 'lcButton', props: { key: 'emptyLabel', label: '' } },
        message: '名称不能为空',
      },
    ];
    for (const [index, item] of invalidRules.entries()) {
      const nodes = [item.node];
      if (item.message === '重复') {
        nodes.push({ type: 'lcButton', props: { key: 'print', label: '重复键二' } });
      }
      const res = await createForm({
        name: `非法按钮规则${index}`,
        rule: [{ type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' }, ...nodes],
      });
      expect(res.status, JSON.stringify(item.node)).toBe(400);
      expect(String(res.body.message)).toContain(item.message);
    }
  });

  test('权限同步：内联按钮内部定义不进目录，角色树按菜单按钮键授权，移除后清理', async () => {
    const created = await createForm({
      name: '权限按钮表单',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: { key: 'inlineAct', label: '内联动作', icon: 'Star', position: 'formInline' },
          on: { click: '$FNX:$inject.api.message("ok");' },
        },
      ],
      buttons: [
        {
          action: null,
          key: 'print',
          label: '打印',
          icon: 'Printer',
          position: 'formFooter',
          buttonStyle: 'primary',
          visible: true,
          sort: 10,
          events: { click: CLICK_SCRIPT },
        },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const formId = (created.body.data as FormBody).id;
    const menuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '权限按钮菜单',
      icon: '📝',
      sort: 260,
      contentType: 'form',
      target: String(formId),
    });
    expect(menuRes.status, JSON.stringify(menuRes.body)).toBe(200);
    const menuId = (menuRes.body.data as { id: number }).id;

    // 旧按钮目录不包含表单内联按钮的内部定义行
    const catalogCodes = (await catalog()).map((button) => button.code);
    expect(catalogCodes.some((code) => code.startsWith('custom:form:'))).toBe(false);

    // 角色授权树：表单菜单下聚合两个内联自定义按钮
    const treeRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(treeRes.status).toBe(200);
    const tree = (treeRes.body.data as { tree: GrantMenuNode[] }).tree;
    const menuNode = tree.find((node) => node.id === menuId)!;
    const customNodes = menuNode.children.filter((child) => child.type === 'custom');
    expect(
      customNodes.map((child) => [child.label, child.code, child.buttonCode, child.ownerType, child.ownerId]),
    ).toEqual([
      ['打印', `menu:${menuId}:custom:print`, `custom:form:${formId}:print`, 'form', formId],
      ['内联动作', `menu:${menuId}:custom:inlineAct`, `custom:form:${formId}:inlineAct`, 'form', formId],
    ]);

    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '表单按钮角色',
      menuIds: [menuId],
      buttonConfigIds: [customNodes[0].configId],
    });
    expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(200);
    const roleId = (roleRes.body.data as { id: number }).id;
    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'form-inline-user',
      name: 'form-inline-user',
      password: 'form-inline-pass',
      roleIds: [roleId],
    });
    expect(userRes.status, JSON.stringify(userRes.body)).toBe(200);
    const login = await loginAs(app, 'form-inline-user', 'form-inline-pass');
    const meRes = await withAuth(app.httpRequest().get('/api/auth/me'), login.token);
    const buttonCodes = (meRes.body.data as { buttonCodes: string[] }).buttonCodes;
    expect(buttonCodes).toContain(`menu:${menuId}:custom:print`);
    expect(buttonCodes).not.toContain(`menu:${menuId}:custom:inlineAct`);

    // 更新表单移除「打印」自定义按钮：授权配置行与角色授权清理，授权树不再出现
    const updated = await withAuth(app.httpRequest().put(`/api/forms/${formId}`)).send({
      buttons: [{ action: null, key: 'keep', label: '保留', events: {} }],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const treeAfter = (await withAuth(app.httpRequest().get('/api/roles/grant-options'))).body.data as {
      tree: GrantMenuNode[];
    };
    const menuAfter = treeAfter.tree.find((node) => node.id === menuId)!;
    expect(menuAfter.children.filter((child) => child.type === 'custom').map((child) => child.label)).toEqual([
      '保留',
      '内联动作',
    ]);
    const meAfter = await withAuth(app.httpRequest().get('/api/auth/me'), login.token);
    const codesAfter = (meAfter.body.data as { buttonCodes: string[] }).buttonCodes;
    expect(codesAfter).not.toContain(`menu:${menuId}:custom:print`);
    expect(codesAfter).not.toContain(`menu:${menuId}:custom:inlineAct`);
  });
});
