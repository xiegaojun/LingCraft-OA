import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import ExcelJS from 'exceljs';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

interface ViewButtonBody {
  action: string | null;
  buttonId: number;
  label: string;
  icon: string;
  position: string;
  visible: boolean;
  sort: number;
  templateUrl: string;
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
  source: string;
  templateUrl: string | null;
}

interface ViewBody {
  id: number;
  name: string;
  sourceType: string;
  formId: number | null;
  columns: Array<{ field: string; title: string; visible: boolean; order: number; format: string }>;
  buttons: ViewButtonBody[];
}

interface ButtonOptionBody {
  buttonId: number;
  action: string;
  name: string;
  icon: string;
  position: string;
  default: boolean;
}

interface GrantButtonNode {
  configId: number;
  buttonId: number;
  name: string;
  label: string;
  code: string;
  buttonCode: string;
  ownerType: string;
}

interface GrantMenuNode {
  id: number;
  code: string | null;
  children: GrantButtonNode[];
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

const ORDER_FIELDS = [
  { name: 'title', label: '标题', type: 'input', required: true },
  { name: 'amount', label: '金额', type: 'number' },
  {
    name: 'status',
    label: '状态',
    type: 'select',
    options: [
      { label: '待处理', value: 'todo' },
      { label: '已完成', value: 'done' },
    ],
  },
  { name: 'done', label: '是否完成', type: 'switch' },
  { name: 'due_date', label: '截止日期', type: 'date' },
];

describe('视图标准按钮与导入导出（Seam A）', () => {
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

  async function createForm(name = '订单', fields: unknown[] = ORDER_FIELDS): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ name, fields });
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

  async function buttonOptions(): Promise<ButtonOptionBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/views/button-options'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { buttons: ButtonOptionBody[] }).buttons;
  }

  async function runtimeButtons(viewId: number, menuId?: number, token = adminToken): Promise<RuntimeButtonBody[]> {
    const qs = menuId === undefined ? '' : `?menuId=${menuId}`;
    const res = await withAuth(app.httpRequest().get(`/api/views/${viewId}/buttons${qs}`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { buttons: RuntimeButtonBody[] }).buttons;
  }

  async function createMenu(viewId: number, name = '订单台账'): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send({
      name,
      icon: '📋',
      sort: 30,
      contentType: 'view',
      target: String(viewId),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function grantOptions(): Promise<GrantMenuNode[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { tree: GrantMenuNode[] }).tree;
  }

  async function createRecord(formId: number, data: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(data);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  function binaryParser(
    res: NodeJS.ReadableStream & { setEncoding?: (encoding: string) => void },
    callback: (error: Error | null, body?: Buffer) => void,
  ): void {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    res.on('end', () => callback(null, Buffer.concat(chunks)));
  }

  async function exportView(viewId: number, token = adminToken, menuId?: number, filters?: unknown) {
    const search = new URLSearchParams();
    if (filters !== undefined) {
      search.set('filters', typeof filters === 'string' ? filters : JSON.stringify(filters));
    }
    const qs = search.toString();
    const request = app
      .httpRequest()
      .get(`/api/views/${viewId}/export${qs ? `?${qs}` : ''}`)
      .set('Authorization', `Bearer ${token}`);
    if (menuId !== undefined) {
      request.set('X-Menu-Id', String(menuId));
    }
    return request.buffer(true).parse(binaryParser);
  }

  async function parseWorkbook(res: { body: Buffer }): Promise<ExcelJS.Worksheet> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    return workbook.worksheets[0];
  }

  function sheetRows(sheet: ExcelJS.Worksheet): unknown[][] {
    const rows: unknown[][] = [];
    sheet.eachRow((row) => {
      rows.push(row.values instanceof Array ? row.values.slice(1) : Object.values(row.values));
    });
    return rows;
  }

  function jsonBody(res: { body?: unknown; text?: string }): { message: string } {
    const raw =
      res.body instanceof Buffer
        ? res.body.toString('utf8')
        : typeof res.text === 'string'
          ? res.text
          : JSON.stringify(res.body);
    return JSON.parse(raw) as { message: string };
  }

  async function buildXlsx(headers: string[], rows: unknown[][]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('数据');
    sheet.addRow(headers);
    for (const row of rows) {
      sheet.addRow(row);
    }
    const written = await workbook.xlsx.writeBuffer();
    return Buffer.isBuffer(written) ? written : Buffer.from(written as ArrayBuffer);
  }

  async function importView(
    viewId: number,
    content: Buffer,
    token = adminToken,
    menuId?: number,
    filename = 'import.xlsx',
  ) {
    let request = app
      .httpRequest()
      .post(`/api/views/${viewId}/import`)
      .set('Authorization', `Bearer ${token}`);
    if (menuId !== undefined) {
      request = request.set('X-Menu-Id', String(menuId));
    }
    return request.attach('file', content, {
      filename,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }

  async function importViewWithoutFile(viewId: number, token = adminToken, menuId?: number) {
    let request = app
      .httpRequest()
      .post(`/api/views/${viewId}/import`)
      .set('Authorization', `Bearer ${token}`);
    if (menuId !== undefined) {
      request = request.set('X-Menu-Id', String(menuId));
    }
    return request.field('note', 'no-file');
  }

  async function viewData(viewId: number, token = adminToken) {
    const res = await withAuth(app.httpRequest().get(`/api/views/${viewId}/data?pageSize=100`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { list: Array<Record<string, unknown> & { id: number }>; total: number };
  }

  async function createRoleWithUser(username: string, menuId: number, configIds: number[]): Promise<string> {
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: `${username}-role`,
      menuIds: [menuId],
      buttonConfigIds: configIds,
    });
    expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(200);
    const roleId = (roleRes.body.data as { id: number }).id;
    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds: [roleId],
    });
    expect(userRes.status, JSON.stringify(userRes.body)).toBe(200);
    const login = await loginAs(app, username, `${username}-pass`);
    return login.token;
  }

  test('固定标准按钮：button-options 返回 8 个固定按钮；新建视图默认带入前 4 个；模板地址仅导入模板可配并校验格式', async () => {
    const formId = await createForm();
    const options = await buttonOptions();
    expect(options.map((item) => item.action)).toEqual([
      'add',
      'edit',
      'delete',
      'view',
      'import',
      'importTemplate',
      'export',
      'batchDelete',
    ]);
    expect(options.map((item) => item.name)).toEqual([
      '新增',
      '编辑',
      '删除',
      '查看',
      '导入',
      '导入模板',
      '导出',
      '批量删除',
    ]);
    expect(options.map((item) => item.default)).toEqual([true, true, true, true, false, false, false, false]);
    expect(options.every((item) => Number.isInteger(item.buttonId) && item.buttonId > 0)).toBe(true);
    const optionByAction = new Map(options.map((item) => [item.action, item]));

    const defaultView = await createViewOk({ name: '默认按钮视图', formId });
    expect(defaultView.buttons).toEqual([
      {
        action: 'add',
        buttonId: optionByAction.get('add')!.buttonId,
        label: '',
        icon: '',
        position: 'toolbar',
        visible: true,
        sort: 10,
        templateUrl: '',
      },
      {
        action: 'edit',
        buttonId: optionByAction.get('edit')!.buttonId,
        label: '',
        icon: '',
        position: 'row',
        visible: true,
        sort: 20,
        templateUrl: '',
      },
      {
        action: 'delete',
        buttonId: optionByAction.get('delete')!.buttonId,
        label: '',
        icon: '',
        position: 'row',
        visible: true,
        sort: 30,
        templateUrl: '',
      },
      {
        action: 'view',
        buttonId: optionByAction.get('view')!.buttonId,
        label: '',
        icon: '',
        position: 'row',
        visible: true,
        sort: 40,
        templateUrl: '',
      },
    ]);

    const internalTemplate = '/files/123e4567-e89b-12d3-a456-426614174000';
    const configured = await createViewOk({
      name: '全按钮视图',
      formId,
      buttons: [
        { action: 'add', label: '新增订单', sort: 10 },
        { action: 'edit', sort: 20 },
        { action: 'delete', sort: 30 },
        { action: 'view', sort: 40 },
        { action: 'import', label: '导入数据', sort: 50 },
        { action: 'importTemplate', sort: 60, templateUrl: internalTemplate },
        { action: 'export', sort: 70 },
        { action: 'batchDelete', label: '批量删除', sort: 80 },
      ],
    });
    expect(configured.buttons.map((item) => [item.action, item.buttonId, item.templateUrl])).toEqual(
      options.map((item) => [
        item.action,
        item.buttonId,
        item.action === 'importTemplate' ? internalTemplate : '',
      ]),
    );
    expect(configured.buttons[4]).toMatchObject({ action: 'import', label: '导入数据', position: 'toolbar' });
    // 外部 URL 模板地址同样允许
    const external = await withAuth(app.httpRequest().put(`/api/views/${configured.id}`)).send({
      buttons: [{ action: 'importTemplate', templateUrl: 'https://example.com/tpl/order.xlsx' }],
    });
    expect(external.status, JSON.stringify(external.body)).toBe(200);
    expect((external.body.data as ViewBody).buttons[0]).toMatchObject({
      action: 'importTemplate',
      templateUrl: 'https://example.com/tpl/order.xlsx',
    });

    // 非法配置
    const invalidCases: Array<{ buttons: unknown; message: string }> = [
      { buttons: [{ action: 'unknownAction' }], message: '不支持' },
      { buttons: [{ action: 'add' }, { action: 'add' }], message: '重复' },
      { buttons: [{ action: 'export', templateUrl: internalTemplate }], message: '仅「导入模板」按钮支持配置模板地址' },
      {
        buttons: [{ action: 'importTemplate', templateUrl: 'javascript:alert(1)' }],
        message: '模板地址格式不正确',
      },
      {
        buttons: [{ action: 'importTemplate', templateUrl: '/files/not-a-uuid' }],
        message: '模板地址格式不正确',
      },
      {
        buttons: [{ action: 'importTemplate', templateUrl: 123 }],
        message: '模板地址必须为字符串',
      },
    ];
    for (const item of invalidCases) {
      const res = await createView({ name: '坏按钮视图', formId, buttons: item.buttons });
      expect(res.status, JSON.stringify(item.buttons)).toBe(400);
      expect(res.body.message, JSON.stringify(item.buttons)).toContain(item.message);
    }
  });

  test('兼容旧视图按钮配置与旧全局自定义按钮（只读）：旧存储 buttonId 规范化出 action；运行时可解析', async () => {
    const formId = await createForm();
    const options = await buttonOptions();
    const optionByAction = new Map(options.map((item) => [item.action, item]));
    const legacyCustomId = await insertLegacyButton({
      name: '批量处理',
      code: 'view:batchRun',
      icon: 'Cpu',
      category: 'view',
      position: 'toolbar',
      type: 'custom',
      script: 'api.refresh();',
    });
    const view = await createViewOk({ name: '旧配置视图', formId });
    // 模拟 #60 之前保存的旧按钮配置 JSON（只有 buttonId）
    const legacyStored = [
      { buttonId: optionByAction.get('add')!.buttonId, label: '新建', icon: '', position: 'toolbar', visible: true, sort: 10 },
      { buttonId: legacyCustomId, label: '批量处理', icon: 'Cpu', position: 'toolbar', visible: true, sort: 20 },
    ];
    await executeSql('UPDATE view_def SET buttons = ? WHERE id = ?', [JSON.stringify(legacyStored), view.id]);
    const detail = await withAuth(app.httpRequest().get(`/api/views/${view.id}`));
    expect(detail.status).toBe(200);
    expect((detail.body.data as ViewBody).buttons).toEqual([
      {
        action: 'add',
        buttonId: optionByAction.get('add')!.buttonId,
        label: '新建',
        icon: '',
        position: 'toolbar',
        visible: true,
        sort: 10,
        templateUrl: '',
      },
      {
        action: null,
        buttonId: legacyCustomId,
        label: '批量处理',
        icon: 'Cpu',
        position: 'toolbar',
        visible: true,
        sort: 20,
        templateUrl: '',
      },
    ]);
    const menuId = await createMenu(view.id, '旧配置台账');
    const buttons = await runtimeButtons(view.id, menuId);
    expect(buttons.map((item) => [item.label, item.action, item.code, item.type])).toEqual([
      ['新建', 'add', `menu:${menuId}:add`, 'standard'],
      ['批量处理', null, 'view:batchRun', 'custom'],
    ]);
    expect(buttons[1]).toMatchObject({ buttonId: legacyCustomId, script: 'api.refresh();' });

    // 旧菜单按钮配置（ownerType=menu）仍兼容追加
    const menuLegacyId = await insertLegacyButton({
      name: '旧菜单按钮',
      code: 'view:legacyMenu',
      position: 'toolbar',
      type: 'custom',
      script: 'api.message("legacy");',
    });
    await insertLegacyButtonConfig({ ownerType: 'menu', ownerId: menuId, buttonId: menuLegacyId, label: '旧菜单按钮', sort: 90 });
    const merged = await runtimeButtons(view.id, menuId);
    expect(merged.map((item) => item.code)).toContain('view:legacyMenu');

    // 旧配置视图再次保存（按新 action 配置）后仍正常
    const resaved = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
      buttons: [{ action: 'add', label: '新建' }, { action: 'import', label: '导入' }],
    });
    expect(resaved.status, JSON.stringify(resaved.body)).toBe(200);
    expect((resaved.body.data as ViewBody).buttons.map((item) => item.action)).toEqual(['add', 'import']);
  });

  test('运行时按钮权限：import/export/importTemplate 使用 menu:<menuId>:<动作>；批量删除与删除共用 menu:<menuId>:delete，角色树不单列批量删除', async () => {
    const formId = await createForm();
    const options = await buttonOptions();
    const optionByAction = new Map(options.map((item) => [item.action, item]));
    const view = await createViewOk({
      name: '权限按钮视图',
      formId,
      buttons: [
        { action: 'add', sort: 10 },
        { action: 'edit', sort: 20 },
        { action: 'delete', sort: 30 },
        { action: 'view', sort: 40 },
        { action: 'import', sort: 50 },
        { action: 'importTemplate', sort: 60, templateUrl: '/files/123e4567-e89b-12d3-a456-426614174000' },
        { action: 'export', sort: 70 },
        { action: 'batchDelete', sort: 80 },
      ],
    });
    const menuId = await createMenu(view.id, '权限台账');

    // 角色树聚合视图按钮配置：不单列批量删除（与删除共用权限码）
    const tree = await grantOptions();
    const menuNode = tree.find((node) => node.id === menuId)!;
    expect(menuNode.children.map((child) => [child.buttonCode, child.code])).toEqual([
      ['action:add', `menu:${menuId}:add`],
      ['action:edit', `menu:${menuId}:edit`],
      ['action:delete', `menu:${menuId}:delete`],
      ['action:view', `menu:${menuId}:view`],
      ['action:import', `menu:${menuId}:import`],
      ['action:importTemplate', `menu:${menuId}:importTemplate`],
      ['action:export', `menu:${menuId}:export`],
    ]);
    const configIdOf = (action: string): number =>
      menuNode.children.find((child) => child.buttonCode === `action:${action}`)!.configId;

    // admin 看到全部按钮：批量删除权限码与删除一致，导入模板带模板地址
    const allButtons = await runtimeButtons(view.id, menuId);
    expect(allButtons.map((item) => [item.action, item.code])).toEqual([
      ['add', `menu:${menuId}:add`],
      ['edit', `menu:${menuId}:edit`],
      ['delete', `menu:${menuId}:delete`],
      ['view', `menu:${menuId}:view`],
      ['import', `menu:${menuId}:import`],
      ['importTemplate', `menu:${menuId}:importTemplate`],
      ['export', `menu:${menuId}:export`],
      ['batchDelete', `menu:${menuId}:delete`],
    ]);
    expect(allButtons.find((item) => item.action === 'importTemplate')?.templateUrl).toBe(
      '/files/123e4567-e89b-12d3-a456-426614174000',
    );

    // 仅授予「删除」权限：运行时同时可见删除与批量删除（批量删除不需单独授权）
    const deleteOnlyToken = await createRoleWithUser('view-delete-user', menuId, [configIdOf('delete')]);
    const deleteOnlyButtons = await runtimeButtons(view.id, menuId, deleteOnlyToken);
    expect(deleteOnlyButtons.map((item) => item.action)).toEqual(['delete', 'batchDelete']);
    expect(deleteOnlyButtons.every((item) => item.code === `menu:${menuId}:delete`)).toBe(true);

    // 仅授予导入/导出/模板配置：运行时可见对应按钮
    const ioToken = await createRoleWithUser('view-io-user', menuId, [
      configIdOf('import'),
      configIdOf('export'),
      configIdOf('importTemplate'),
    ]);
    const ioButtons = await runtimeButtons(view.id, menuId, ioToken);
    expect(ioButtons.map((item) => item.action)).toEqual(['import', 'importTemplate', 'export']);
    expect(ioButtons.map((item) => item.code)).toEqual([
      `menu:${menuId}:import`,
      `menu:${menuId}:importTemplate`,
      `menu:${menuId}:export`,
    ]);
  });

  test('导出 xlsx：仅可见列且按列标题/顺序、值格式化，按当前筛选导出全部匹配行（跨分页），校验入口菜单与 export 按钮权限', async () => {
    const formId = await createForm('导出订单', [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'amount', label: '金额', type: 'number' },
      {
        name: 'status',
        label: '状态',
        type: 'select',
        options: [
          { label: '待处理', value: 'todo' },
          { label: '已完成', value: 'done' },
        ],
      },
      { name: 'done', label: '是否完成', type: 'switch' },
      { name: 'due_date', label: '截止日期', type: 'date' },
      { name: 'note', label: '备注', type: 'input' },
    ]);
    const view = await createViewOk({
      name: '订单导出视图',
      formId,
      pageSize: 20,
      columns: [
        { field: 'title', title: '标题', visible: true, order: 10 },
        { field: 'amount', title: '金额', visible: true, order: 20 },
        { field: 'status', title: '状态', visible: true, order: 30, format: 'option' },
        { field: 'done', title: '是否完成', visible: true, order: 40, format: 'switch' },
        { field: 'due_date', title: '截止日期', visible: true, order: 50, format: 'date', dateFormat: 'YYYY/MM/DD' },
        { field: 'note', title: '备注', visible: false, order: 60 },
      ],
      buttons: [
        { action: 'add', sort: 10 },
        { action: 'delete', sort: 20 },
        { action: 'export', sort: 30 },
      ],
    });
    for (let i = 1; i <= 105; i += 1) {
      await createRecord(formId, {
        title: `订单-${i}`,
        amount: i * 10,
        status: i % 2 === 0 ? 'done' : 'todo',
        done: i % 2 === 0,
        due_date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
        note: `备注-${i}`,
      });
    }

    // 全部匹配行（跨 100 条分页上限）：表头为可见列标题且按顺序，隐藏列不导出
    const allRes = await exportView(view.id);
    expect(allRes.status, JSON.stringify(allRes.body)).toBe(200);
    expect(allRes.headers['content-type']).toContain('spreadsheetml');
    expect(allRes.headers['content-disposition']).toContain('attachment');
    expect(allRes.headers['content-disposition']).toContain(encodeURIComponent('订单导出视图.xlsx'));
    expect(allRes.headers['x-content-type-options']).toBe('nosniff');
    const allRows = sheetRows(await parseWorkbook(allRes));
    expect(allRows).toHaveLength(106);
    expect(allRows[0]).toEqual(['标题', '金额', '状态', '是否完成', '截止日期']);
    expect(allRows[1]).toEqual(['订单-105', '1050', '待处理', '否', '2026/01/22']);
    expect(allRows[2]).toEqual(['订单-104', '1040', '已完成', '是', '2026/01/21']);
    expect(allRows[105]).toEqual(['订单-1', '10', '待处理', '否', '2026/01/02']);

    // 当前筛选条件：仅导出匹配行，且跨全部分页
    const filteredRes = await exportView(view.id, adminToken, undefined, [
      { field: 'status', operator: 'eq', value: 'done' },
    ]);
    expect(filteredRes.status, JSON.stringify(filteredRes.body)).toBe(200);
    const filteredRows = sheetRows(await parseWorkbook(filteredRes));
    expect(filteredRows).toHaveLength(53);
    expect(filteredRows[0]).toEqual(['标题', '金额', '状态', '是否完成', '截止日期']);
    expect(filteredRows[1]).toEqual(['订单-104', '1040', '已完成', '是', '2026/01/21']);
    expect(filteredRows[52]).toEqual(['订单-2', '20', '已完成', '是', '2026/01/03']);

    const badFilters = await exportView(view.id, adminToken, undefined, '{bad');
    expect(badFilters.status).toBe(400);
    expect(jsonBody(badFilters).message).toContain('筛选条件格式错误');

    // 权限：非 admin 必须带合法 X-Menu-Id 入口菜单，并拥有 menu:<menuId>:export 按钮权限
    const menuId = await createMenu(view.id, '导出菜单');
    const tree = await grantOptions();
    const menuNode = tree.find((node) => node.id === menuId)!;
    const exportConfigId = menuNode.children.find((child) => child.buttonCode === 'action:export')!.configId;

    const noButtonToken = await createRoleWithUser('view-export-none', menuId, []);
    const missingHeader = await exportView(view.id, noButtonToken);
    expect(missingHeader.status).toBe(403);
    expect(jsonBody(missingHeader).message).toContain('X-Menu-Id');

    const badMenu = await app
      .httpRequest()
      .get(`/api/views/${view.id}/export`)
      .set('Authorization', `Bearer ${noButtonToken}`)
      .set('X-Menu-Id', 'abc')
      .buffer(true)
      .parse(binaryParser);
    expect(badMenu.status).toBe(400);
    expect(jsonBody(badMenu).message).toContain('X-Menu-Id 不合法');

    const noPermission = await exportView(view.id, noButtonToken, menuId);
    expect(noPermission.status).toBe(403);
    expect(jsonBody(noPermission).message).toContain(`menu:${menuId}:export`);

    const formMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '表单入口',
      icon: '📄',
      sort: 40,
      contentType: 'form',
      target: String(formId),
    });
    expect(formMenuRes.status, JSON.stringify(formMenuRes.body)).toBe(200);
    const formMenuId = (formMenuRes.body.data as { id: number }).id;
    const wrongMenu = await exportView(view.id, noButtonToken, formMenuId);
    expect(wrongMenu.status).toBe(403);

    const exportToken = await createRoleWithUser('view-export-user', menuId, [exportConfigId]);
    const allowed = await exportView(view.id, exportToken, menuId, [
      { field: 'title', operator: 'eq', value: '订单-104' },
    ]);
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    const allowedRows = sheetRows(await parseWorkbook(allowed));
    expect(allowedRows).toHaveLength(2);
    expect(allowedRows[1]).toEqual(['订单-104', '1040', '已完成', '是', '2026/01/21']);
  });

  test('导入 xlsx：表头按标签/列名匹配，支持选项标签、多选分隔、开关、日期；全部通过整批新增（流水号服务端生成）', async () => {
    const formId = await createForm('导入订单', [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'amount', label: '金额', type: 'number' },
      {
        name: 'status',
        label: '状态',
        type: 'select',
        options: [
          { label: '待处理', value: 'todo' },
          { label: '已完成', value: 'done' },
        ],
      },
      {
        name: 'tags',
        label: '标签',
        type: 'multiSelect',
        options: [
          { label: '加急', value: 'urgent' },
          { label: '重要', value: 'important' },
        ],
      },
      { name: 'done', label: '是否完成', type: 'switch' },
      { name: 'due_date', label: '截止日期', type: 'date' },
      { name: 'order_no', label: '订单号', type: 'serial', serialPrefix: 'IMP-' },
    ]);
    const view = await createViewOk({ name: '导入订单视图', formId });
    const content = await buildXlsx(
      ['title', '金额', '状态', '标签', '是否完成', '截止日期', '订单号'],
      [
        ['导入一', 100, '已完成', '加急、重要', '是', '2026-02-01', 'IGNORED'],
        ['导入二', '20.5', '待处理', 'urgent,加急', 0, new Date(2026, 1, 2), 'IGNORED'],
      ],
    );

    const res = await importView(view.id, content);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ total: 2, imported: 2, errors: [] });

    const page = await viewData(view.id);
    expect(page.total).toBe(2);
    const byTitle = new Map(page.list.map((row) => [String(row.title), row]));
    const first = byTitle.get('导入一')!;
    const second = byTitle.get('导入二')!;
    expect(first).toMatchObject({
      amount: 100,
      status: 'done',
      tags: ['urgent', 'important'],
      done: true,
      due_date: '2026-02-01',
    });
    expect(second).toMatchObject({ amount: 20.5, status: 'todo', tags: ['urgent'], done: false, due_date: '2026-02-02' });
    expect(String(first.order_no)).toMatch(/^IMP-\d{12,}$/);
    expect(String(second.order_no)).toMatch(/^IMP-\d{12,}$/);
    expect(first.order_no).not.toBe(second.order_no);
    expect(first.order_no).not.toBe('IGNORED');
  });

  test('导入校验：存在错误行时整体不落库，列出全部错误行号与原因（必填/类型/选项/校验规则）', async () => {
    const formId = await createForm('校验订单', ORDER_FIELDS);
    const view = await createViewOk({ name: '校验订单视图', formId });
    const content = await buildXlsx(
      ['标题', '金额', '状态', '是否完成', '截止日期'],
      [
        ['合法行', 10, '待处理', '否', '2026-03-01'],
        ['', 20, '已完成', '是', '2026-03-02'],
        ['错误行', 'abc', '不存在', 'maybe', '2026-13-40'],
      ],
    );

    const res = await importView(view.id, content);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const data = res.body.data as { total: number; imported: number; errors: Array<{ row: number; message: string }> };
    expect(data.total).toBe(3);
    expect(data.imported).toBe(0);
    expect(data.errors.map((item) => item.row)).toEqual([3, 4]);
    const row3 = data.errors.find((item) => item.row === 3)!;
    expect(row3.message).toContain('字段「标题」为必填项');
    const row4 = data.errors.find((item) => item.row === 4)!;
    expect(row4.message).toContain('字段「金额」必须是数字');
    expect(row4.message).toContain('字段「状态」的值不在可选项中');
    expect(row4.message).toContain('字段「是否完成」必须为布尔值');
    expect(row4.message).toContain('字段「截止日期」日期格式不正确');

    // 合法行也不会被写入
    expect((await viewData(view.id)).total).toBe(0);
  });

  test('导入限制与权限：单表单限制（组合/API 视图禁用）、文件与表头校验、X-Menu-Id 与 import 按钮权限', async () => {
    const formId = await createForm('限制订单', [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'secret', label: '秘密', type: 'input', hidden: true },
    ]);
    const view = await createViewOk({
      name: '限制订单视图',
      formId,
      buttons: [
        { action: 'add', sort: 10 },
        { action: 'import', sort: 20 },
      ],
    });
    const validContent = await buildXlsx(['标题'], [['合法导入']]);

    // 无效文件 / 扩展名 / 缺少文件
    const invalidFile = await importView(view.id, Buffer.from('not-xlsx'), adminToken, undefined, 'bad.xlsx');
    expect(invalidFile.status).toBe(400);
    expect(jsonBody(invalidFile).message).toContain('不是有效的 Excel 文件');

    const wrongExt = await importView(view.id, validContent, adminToken, undefined, 'data.csv');
    expect(wrongExt.status).toBe(400);
    expect(jsonBody(wrongExt).message).toContain('.xlsx');

    const noFile = await importViewWithoutFile(view.id);
    expect(noFile.status).toBe(400);
    expect(jsonBody(noFile).message).toContain('请上传');

    // 表头校验：未知列 / 重复列 / 隐藏字段列 / 空数据行
    const unknownHeader = await importView(view.id, await buildXlsx(['不存在列'], [['x']]));
    expect(unknownHeader.status).toBe(400);
    expect(jsonBody(unknownHeader).message).toContain('无法匹配');

    const duplicateHeader = await importView(view.id, await buildXlsx(['标题', '标题'], [['a', 'b']]));
    expect(duplicateHeader.status).toBe(400);
    expect(jsonBody(duplicateHeader).message).toContain('重复');

    const hiddenHeader = await importView(view.id, await buildXlsx(['秘密'], [['x']]));
    expect(hiddenHeader.status).toBe(400);
    expect(jsonBody(hiddenHeader).message).toContain('已隐藏');

    const emptyRows = await importView(view.id, await buildXlsx(['标题'], []));
    expect(emptyRows.status).toBe(400);
    expect(jsonBody(emptyRows).message).toContain('没有数据行');

    // 单表单限制：组合视图与 API 视图禁用导入
    const joinViewRes = await createView({
      name: '组合视图',
      sourceType: 'join',
      formId,
      columns: [{ field: 'title', title: '标题' }],
    });
    expect(joinViewRes.status, JSON.stringify(joinViewRes.body)).toBe(200);
    const joinViewId = (joinViewRes.body.data as ViewBody).id;
    const joinImport = await importView(joinViewId, validContent);
    expect(joinImport.status).toBe(400);
    expect(jsonBody(joinImport).message).toContain('仅数据源为单表单的视图支持导入');

    const apiViewRes = await createView({
      name: 'API 视图',
      sourceType: 'api',
      apiConfig: { url: 'https://example.com/items', listPath: 'items' },
    });
    expect(apiViewRes.status, JSON.stringify(apiViewRes.body)).toBe(200);
    const apiViewId = (apiViewRes.body.data as ViewBody).id;
    const apiImport = await importView(apiViewId, validContent);
    expect(apiImport.status).toBe(400);
    expect(jsonBody(apiImport).message).toContain('仅数据源为单表单的视图支持导入');

    // 权限：非 admin 必须携带合法 X-Menu-Id 视图入口菜单并拥有 menu:<menuId>:import 按钮权限
    const menuId = await createMenu(view.id, '导入菜单');
    const tree = await grantOptions();
    const menuNode = tree.find((node) => node.id === menuId)!;
    const importConfigId = menuNode.children.find((child) => child.buttonCode === 'action:import')!.configId;

    const noButtonToken = await createRoleWithUser('view-import-none', menuId, []);
    const missingHeader = await importView(view.id, validContent, noButtonToken);
    expect(missingHeader.status).toBe(403);
    expect(jsonBody(missingHeader).message).toContain('X-Menu-Id');

    const noPermission = await importView(view.id, validContent, noButtonToken, menuId);
    expect(noPermission.status).toBe(403);
    expect(jsonBody(noPermission).message).toContain(`menu:${menuId}:import`);

    const importToken = await createRoleWithUser('view-import-user', menuId, [importConfigId]);
    const allowed = await importView(view.id, validContent, importToken, menuId);
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    expect(allowed.body.data).toEqual({ total: 1, imported: 1, errors: [] });
    const page = await viewData(view.id);
    expect(page.total).toBe(1);
    expect(page.list[0].title).toBe('合法导入');
  });
});
