import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';
import { singleApprovalDefinition } from '../flows/fixtures.ts';

interface MenuItemBody {
  id: number;
  name: string;
  contentType: string;
  target: string | null;
  code: string | null;
  isBuiltin: boolean;
}

interface ButtonItemBody {
  id: number;
  menuId: number | null;
  name: string;
  code: string;
  type: string;
  builtin: boolean;
}

interface MenuButtonConfigBody {
  id: number;
  buttonId: number;
  buttonCode: string;
  label: string;
  ownerType: string;
}

interface RoleItemBody {
  id: number;
  name: string;
  menuIds: number[];
  buttonConfigIds: number[];
  buttonIds: number[];
}

interface MeBody {
  menuIds: number[];
  menuCodes: string[];
  buttonCodes: string[];
}

interface GrantButtonNode {
  key: string;
  nodeType: 'button';
  id: number;
  configId: number;
  menuId: number;
  buttonId: number;
  name: string;
  label: string;
  type: string;
  code: string;
  buttonCode: string;
  ownerType: string;
  ownerId: number;
}

interface GrantMenuNode {
  key: string;
  nodeType: 'menu';
  id: number;
  name: string;
  code: string | null;
  icon: string;
  iconType: string;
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
  'flow_def',
  'flow_instance',
  'flow_task',
  'flow_approval_record',
  'flow_cc_record',
  'flow_route',
]);

const FORM_PAYLOAD = {
  name: '报销单',
  fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
};

describe('两层按钮模型：角色按钮配置授权、有效权限码与 v1 兼容（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let builtinsByCode: Map<string, ButtonItemBody>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const res = await withAuth(app.httpRequest().get('/api/buttons?pageSize=100'));
    expect(res.status).toBe(200);
    const list = (res.body.data as { list: ButtonItemBody[] }).list;
    builtinsByCode = new Map(list.filter((button) => button.code.startsWith('action:')).map((b) => [b.code, b]));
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
    await executeSql('DELETE FROM flow_def');
    await executeSql('DELETE FROM flow_instance');
    await executeSql('DELETE FROM flow_task');
    await executeSql('DELETE FROM flow_approval_record');
    await executeSql('DELETE FROM flow_cc_record');
    await executeSql('DELETE FROM flow_route');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(name = '报销单'): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ ...FORM_PAYLOAD, name });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createView(name: string, formId: number): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/views')).send({ name, formId });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createMenu(payload: Record<string, unknown>): Promise<MenuItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as MenuItemBody;
  }

  /** 旧按钮配置（sys_menu_button ownerType=menu）持久化数据（v3 已移除菜单按钮配置接口） */
  async function listMenuConfigs(menuId: number): Promise<MenuButtonConfigBody[]> {
    return queryRows<MenuButtonConfigBody>(
      `SELECT c.id AS id, c.button_id AS buttonId, b.code AS buttonCode, COALESCE(c.label, b.name) AS label,
              c.owner_type AS ownerType
       FROM sys_menu_button c JOIN sys_button b ON b.id = c.button_id
       WHERE c.owner_type = 'menu' AND c.owner_id = ? ORDER BY c.sort, c.id`,
      [menuId],
    );
  }

  /** 夹具：为菜单写入旧按钮配置（覆盖标准按钮动作定义），返回配置 id */
  async function seedMenuConfig(menuId: number, actionCode: string, label: string, sort: number): Promise<number> {
    const def = builtinsByCode.get(actionCode);
    if (!def) throw new Error(`missing standard button ${actionCode}`);
    return insertLegacyButtonConfig({ ownerType: 'menu', ownerId: menuId, buttonId: def.id, label, sort });
  }

  async function createCustomButton(payload: Record<string, unknown>): Promise<ButtonItemBody> {
    const input = {
      type: 'custom',
      category: 'view',
      position: 'toolbar',
      icon: 'Printer',
      visible: true,
      ...payload,
    } as {
      name: string;
      code: string;
      menuId?: number | null;
      type?: string;
      category?: 'form' | 'view' | 'flow' | 'menu';
      position?: 'toolbar' | 'row' | 'formFooter' | 'formInline' | 'flowAction';
      icon?: string;
      visible?: boolean;
      script?: string | null;
      sort?: number;
    };
    const id = await insertLegacyButton({
      menuId: input.menuId ?? null,
      name: input.name,
      code: input.code,
      type: input.type === 'standard' ? 'standard' : 'custom',
      category: input.category ?? 'view',
      position: input.position ?? 'toolbar',
      icon: input.icon ?? '',
      visible: input.visible !== false,
      script: input.script ?? null,
      sort: input.sort ?? 0,
    });
    return {
      id,
      menuId: input.menuId ?? null,
      name: input.name,
      code: input.code,
      type: input.type ?? 'custom',
      builtin: false,
    };
  }

  async function createRole(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/roles')).send(payload);
  }

  async function createUserWithRole(username: string, roleId: number): Promise<string> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass-1`,
      roleIds: [roleId],
    });
    expect(res.status).toBe(200);
    const login = await loginAs(app, username, `${username}-pass-1`);
    return login.token;
  }

  async function fetchMe(token: string): Promise<MeBody> {
    const res = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(res.status).toBe(200);
    return res.body.data as MeBody;
  }

  test('POST/PUT /api/roles 保存按钮配置 id 集合：响应/列表/详情同步 buttonConfigIds 与兼容 buttonIds', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const viewMenu = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    const addDefId = builtinsByCode.get('action:add')!.id;
    const editDefId = builtinsByCode.get('action:edit')!.id;
    // 旧菜单按钮配置（历史数据只读兼容）：新增/编辑
    const addConfigId = await seedMenuConfig(viewMenu.id, 'action:add', '新增', 10);
    const editConfigId = await seedMenuConfig(viewMenu.id, 'action:edit', '编辑', 20);
    const configs = await listMenuConfigs(viewMenu.id);
    const addConfig = configs.find((config) => config.id === addConfigId)!;
    const editConfig = configs.find((config) => config.id === editConfigId)!;

    const createdRes = await createRole({
      name: '视图新增员',
      menuIds: [viewMenu.id],
      buttonConfigIds: [editConfig.id, addConfig.id],
    });
    expect(createdRes.status).toBe(200);
    const created = createdRes.body.data as RoleItemBody;
    expect(created).toMatchObject({
      menuIds: [viewMenu.id],
      buttonConfigIds: [addConfig.id, editConfig.id].sort((a, b) => a - b),
      buttonIds: [addDefId, editDefId].sort((a, b) => a - b),
    });

    const list = await withAuth(app.httpRequest().get('/api/roles?pageSize=100'));
    expect(list.status).toBe(200);
    expect((list.body.data as { list: RoleItemBody[] }).list[0]).toEqual(created);
    const detail = await withAuth(app.httpRequest().get(`/api/roles/${created.id}`));
    expect(detail.body.data).toEqual(created);

    // 编辑：仅提交 buttonConfigIds 时整体替换；同时提交 v1 buttonIds 时取并集
    const updated = await withAuth(app.httpRequest().put(`/api/roles/${created.id}`)).send({
      buttonConfigIds: [addConfig.id],
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({
      buttonConfigIds: [addConfig.id],
      buttonIds: [addDefId],
    });
    const merged = await withAuth(app.httpRequest().put(`/api/roles/${created.id}`)).send({
      buttonConfigIds: [addConfig.id],
      buttonIds: [editDefId],
    });
    expect(merged.status).toBe(200);
    expect((merged.body.data as RoleItemBody).buttonConfigIds).toEqual(
      [addConfig.id, editConfig.id].sort((a, b) => a - b),
    );

    // 校验：不存在的按钮配置 → 400；流程按钮配置不参与角色按钮授权 → 400
    const missing = await createRole({ name: '坏配置', buttonConfigIds: [999999] });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe(400);
    const custom = await createCustomButton({ name: '流程同意扩展', code: 'flow:extraApprove', category: 'flow' });
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('flow', 1, ?, NULL, NULL, NULL, 1, 0, NOW(), NOW())`,
      [custom.id],
    );
    const flowConfigRows = await queryRows<{ id: number }>(
      `SELECT id FROM sys_menu_button WHERE owner_type = 'flow' ORDER BY id DESC LIMIT 1`,
    );
    const flowConfigId = Number(flowConfigRows[0].id);
    const flowRole = await createRole({ name: '流程按钮角色', buttonConfigIds: [flowConfigId] });
    expect(flowRole.status).toBe(400);
    expect(flowRole.body.message).toBe('流程按钮不参与角色按钮授权');
  });

  test('标准按钮有效权限码为 menu:<menuId>:<动作键>；自定义按钮有效权限码为定义 code，多菜单引用去重', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const menuA = await createMenu({
      name: '订单列表A',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    const menuB = await createMenu({
      name: '订单列表B',
      icon: '📋',
      sort: 221,
      contentType: 'view',
      target: view.id,
    });
    const custom = await createCustomButton({ name: '打印', code: 'order:print' });
    // 两个菜单都引用同一个自定义按钮定义（各自旧菜单按钮配置）
    await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuA.id,
      buttonId: builtinsByCode.get('action:add')!.id,
      label: '新增单据',
      sort: 10,
    });
    await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuA.id,
      buttonId: custom.id,
      label: '打印单据',
      sort: 20,
    });
    await insertLegacyButtonConfig({ ownerType: 'menu', ownerId: menuB.id, buttonId: custom.id, sort: 10 });
    const configsA = await listMenuConfigs(menuA.id);
    const configsB = await listMenuConfigs(menuB.id);
    const addConfigA = configsA.find((config) => config.buttonCode === 'action:add')!;
    const printConfigA = configsA.find((config) => config.buttonCode === 'order:print')!;
    const printConfigB = configsB.find((config) => config.buttonCode === 'order:print')!;

    const roleA = await createRole({
      name: '打印与新增',
      menuIds: [menuA.id],
      buttonConfigIds: [addConfigA.id, printConfigA.id],
    });
    expect(roleA.status).toBe(200);
    const tokenA = await createUserWithRole('printer-a', roleA.body.data.id as number);
    expect(await fetchMe(tokenA)).toMatchObject({
      menuIds: [menuA.id],
      buttonCodes: [`menu:${menuA.id}:add`, 'order:print'],
    });

    // 仅授予另一菜单引用同一自定义定义的配置：同样获得定义 code，且只出现一次
    const roleB = await createRole({
      name: '另一菜单打印',
      menuIds: [menuB.id],
      buttonConfigIds: [printConfigB.id],
    });
    expect(roleB.status).toBe(200);
    const tokenB = await createUserWithRole('printer-b', roleB.body.data.id as number);
    expect((await fetchMe(tokenB)).buttonCodes).toEqual(['order:print']);
  });

  async function createUser(
    username: string,
    extra: Record<string, unknown> = {},
  ): Promise<{ id: number; token: string }> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass-1`,
      ...extra,
    });
    expect(res.status).toBe(200);
    const login = await loginAs(app, username, `${username}-pass-1`);
    return { id: res.body.data.id as number, token: login.token };
  }

  test('GET /api/roles/grant-options 返回菜单→按钮配置授权树：聚合菜单自身与目标视图/表单定义配置，排除流程按钮', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const menuA = await createMenu({
      name: '订单列表A',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    const menuB = await createMenu({
      name: '订单列表B',
      icon: '📋',
      sort: 221,
      contentType: 'view',
      target: view.id,
    });
    const formMenu = await createMenu({
      name: '报销录入',
      icon: '📝',
      sort: 222,
      contentType: 'form',
      target: form.id,
    });
    const custom = await createCustomButton({ name: '打印', code: 'order:print' });
    await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuA.id,
      buttonId: builtinsByCode.get('action:add')!.id,
      label: '新增单据',
      sort: 10,
    });
    await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menuA.id,
      buttonId: custom.id,
      label: '打印单据',
      sort: 20,
    });
    // 目标视图定义上配置的按钮：聚合到所有指向该视图的菜单
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('view', ?, ?, '导出视图', NULL, NULL, 1, 50, NOW(), NOW())`,
      [view.id, builtinsByCode.get('action:export')!.id],
    );
    const viewExportRows = await queryRows<{ id: number }>(
      `SELECT id FROM sys_menu_button WHERE owner_type = 'view' AND owner_id = ? ORDER BY id DESC LIMIT 1`,
      [view.id],
    );
    const viewExportConfigId = Number(viewExportRows[0].id);
    // 目标表单定义上配置的按钮：聚合到指向该表单的菜单
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('form', ?, ?, '表单导入', NULL, NULL, 1, 5, NOW(), NOW())`,
      [form.id, builtinsByCode.get('action:import')!.id],
    );
    // 流程按钮配置（ownerType=flow）不参与角色按钮授权，也不出现在授权树
    const flowOnly = await createCustomButton({ name: '流程专用', code: 'flow:only' });
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('flow', 1, ?, '流程专用', NULL, NULL, 1, 0, NOW(), NOW())`,
      [flowOnly.id],
    );

    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status).toBe(200);
    const data = res.body.data as { tree: GrantMenuNode[]; menus: unknown[]; buttons: unknown[] };
    // v1 兼容字段仍保留
    expect(Array.isArray(data.menus)).toBe(true);
    expect(Array.isArray(data.buttons)).toBe(true);

    const nodeA = data.tree.find((node) => node.id === menuA.id)!;
    expect(nodeA).toMatchObject({
      key: `menu:${menuA.id}`,
      nodeType: 'menu',
      id: menuA.id,
      name: '订单列表A',
      code: null,
      icon: '📋',
      iconType: 'text',
    });
    expect(nodeA.children.map((child) => child.label)).toEqual(['新增单据', '打印单据', '导出视图']);
    const addConfig = nodeA.children.find((child) => child.buttonCode === 'action:add')!;
    expect(addConfig).toMatchObject({
      key: `button:${menuA.id}:${addConfig.configId}`,
      nodeType: 'button',
      id: addConfig.configId,
      menuId: menuA.id,
      buttonId: builtinsByCode.get('action:add')!.id,
      name: '新增',
      label: '新增单据',
      type: 'standard',
      code: `menu:${menuA.id}:add`,
      buttonCode: 'action:add',
      ownerType: 'menu',
      ownerId: menuA.id,
    });
    const customNode = nodeA.children.find((child) => child.buttonCode === 'order:print')!;
    expect(customNode).toMatchObject({
      name: '打印',
      label: '打印单据',
      type: 'custom',
      code: 'order:print',
    });
    const viewExportNode = nodeA.children.find((child) => child.configId === viewExportConfigId)!;
    expect(viewExportNode).toMatchObject({
      label: '导出视图',
      type: 'standard',
      code: `menu:${menuA.id}:export`,
      buttonCode: 'action:export',
      ownerType: 'view',
      ownerId: view.id,
    });

    // 同一视图配置在另一指向该视图的菜单下按该菜单上下文生成有效权限码
    const nodeB = data.tree.find((node) => node.id === menuB.id)!;
    expect(nodeB.children.find((child) => child.configId === viewExportConfigId)).toMatchObject({
      label: '导出视图',
      code: `menu:${menuB.id}:export`,
      menuId: menuB.id,
    });

    // 表单定义配置聚合到表单菜单
    const formNode = data.tree.find((node) => node.id === formMenu.id)!;
    expect(formNode.children.map((child) => child.label)).toContain('表单导入');
    expect(formNode.children.find((child) => child.label === '表单导入')).toMatchObject({
      ownerType: 'form',
      ownerId: form.id,
      code: `menu:${formMenu.id}:import`,
      buttonCode: 'action:import',
    });

    // 流程按钮不出现
    const allChildren = data.tree.flatMap((node) => node.children);
    expect(allChildren.some((child) => child.ownerType === 'flow')).toBe(false);
    expect(allChildren.some((child) => child.buttonCode === 'flow:only')).toBe(false);
  });

  test('运行时校验：视图记录写操作按按钮配置授权放行/403（兼容 v1 权限码），表单提交审批按 submit 按钮配置校验', async () => {
    const form = await createForm('订单');
    const view = await createView('订单视图', form.id);
    const viewMenu = await createMenu({
      name: '订单台账',
      icon: '📋',
      sort: 230,
      contentType: 'view',
      target: view.id,
    });
    // 旧菜单按钮配置（历史数据只读兼容）：新增/编辑/删除
    const addConfigId = await seedMenuConfig(viewMenu.id, 'action:add', '新增', 10);
    const editConfigId = await seedMenuConfig(viewMenu.id, 'action:edit', '编辑', 20);
    const deleteConfigId = await seedMenuConfig(viewMenu.id, 'action:delete', '删除', 30);
    const addConfig = { id: addConfigId };
    const editConfig = { id: editConfigId };
    const deleteConfig = { id: deleteConfigId };

    const runRole = async (username: string, configIds: number[]): Promise<string> => {
      const roleRes = await createRole({
        name: `${username}-role`,
        menuIds: [viewMenu.id],
        buttonConfigIds: configIds,
      });
      expect(roleRes.status).toBe(200);
      const user = await createUser(username, { roleIds: [roleRes.body.data.id] });
      return user.token;
    };
    const operator = await runRole('view-operator', [addConfig.id]);

    const createRes = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`), operator)
      .set('X-Menu-Id', String(viewMenu.id))
      .send({ title: '按钮新增' });
    expect(createRes.status).toBe(200);
    const recordId = (createRes.body.data as { id: number }).id;
    const deniedUpdate = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${recordId}`), operator)
      .set('X-Menu-Id', String(viewMenu.id))
      .send({ title: '未授权编辑' });
    expect(deniedUpdate.status).toBe(403);
    expect(deniedUpdate.body.message).toContain(`缺少按钮权限「menu:${viewMenu.id}:edit」`);
    const deniedDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${form.id}/records/${recordId}`),
      operator,
    ).set('X-Menu-Id', String(viewMenu.id));
    expect(deniedDelete.status).toBe(403);
    expect(deniedDelete.body.message).toContain(`缺少按钮权限「menu:${viewMenu.id}:delete」`);

    const roleId = Number(
      (
        (await withAuth(app.httpRequest().get('/api/roles?pageSize=100'))).body.data as {
          list: Array<{ id: number; name: string }>;
        }
      ).list.find((role) => role.name === 'view-operator-role')!.id,
    );
    const grant = await withAuth(app.httpRequest().put(`/api/roles/${roleId}`)).send({
      buttonConfigIds: [addConfig.id, editConfig.id],
    });
    expect(grant.status).toBe(200);
    const updated = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${recordId}`), operator)
      .set('X-Menu-Id', String(viewMenu.id))
      .send({ title: '按钮编辑' });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ title: '按钮编辑' });
    const stillDenied = await withAuth(
      app.httpRequest().delete(`/api/forms/${form.id}/records/${recordId}`),
      operator,
    ).set('X-Menu-Id', String(viewMenu.id));
    expect(stillDenied.status).toBe(403);

    const grantAll = await withAuth(app.httpRequest().put(`/api/roles/${roleId}`)).send({
      buttonConfigIds: [addConfig.id, editConfig.id, deleteConfig.id],
    });
    expect(grantAll.status).toBe(200);
    const deleted = await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${recordId}`), operator).set(
      'X-Menu-Id',
      String(viewMenu.id),
    );
    expect(deleted.status).toBe(200);

    // 表单「提交审批」按菜单的 submit 按钮配置授权校验
    const approver = await createUser('flow-approver');
    const flowRes = await withAuth(app.httpRequest().post('/api/flows')).send({
      name: '订单审批',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id], '部门审批'),
    });
    expect(flowRes.status).toBe(200);
    const formMenu = await createMenu({
      name: '订单录入',
      icon: '📝',
      sort: 231,
      contentType: 'form',
      target: form.id,
    });
    const submitConfigId = await seedMenuConfig(formMenu.id, 'action:submit', '提交审批', 10);
    const submitConfig = { id: submitConfigId };
    const applicantRole = await createRole({
      name: '申请人角色',
      menuIds: [formMenu.id],
      buttonConfigIds: [submitConfig.id],
    });
    expect(applicantRole.status).toBe(200);
    const applicant = await createUser('flow-applicant', { roleIds: [applicantRole.body.data.id] });
    const applicantRecordRes = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`), applicant.token)
      .set('X-Menu-Id', String(formMenu.id))
      .send({ title: '申请单' });
    expect(applicantRecordRes.status).toBe(200);
    const applicantRecordId = (applicantRecordRes.body.data as { id: number }).id;
    const submitted = await withAuth(app.httpRequest().post('/api/flows/submit'), applicant.token)
      .set('X-Menu-Id', String(formMenu.id))
      .send({ formId: form.id, recordId: applicantRecordId });
    expect(submitted.status).toBe(200);

    const noButtonRole = await createRole({ name: '无按钮申请人', menuIds: [formMenu.id] });
    expect(noButtonRole.status).toBe(200);
    const noButtonUser = await createUser('flow-nobutton', { roleIds: [noButtonRole.body.data.id] });
    const noButtonRecordRes = await withAuth(
      app.httpRequest().post(`/api/forms/${form.id}/records`),
      noButtonUser.token,
    )
      .set('X-Menu-Id', String(formMenu.id))
      .send({ title: '无按钮申请' });
    expect(noButtonRecordRes.status).toBe(200);
    const deniedSubmit = await withAuth(app.httpRequest().post('/api/flows/submit'), noButtonUser.token)
      .set('X-Menu-Id', String(formMenu.id))
      .send({ formId: form.id, recordId: (noButtonRecordRes.body.data as { id: number }).id });
    expect(deniedSubmit.status).toBe(403);
    expect(deniedSubmit.body.message).toContain(`menu:${formMenu.id}:submit`);
  });

  test('v1 兼容：buttonIds 授权旧默认按钮映射到菜单按钮配置并保留 menu:<menuId>:<action> 权限码；无法映射的旧行仍按定义 code 生效', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const viewMenu = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    // v1 默认按钮（menu:<menuId>:add/edit/delete）仍保留在 /api/buttons?menuId=
    const legacyRes = await withAuth(app.httpRequest().get(`/api/buttons?menuId=${viewMenu.id}&pageSize=100`));
    const legacyButtons = (legacyRes.body.data as { list: ButtonItemBody[] }).list;
    const legacyAdd = legacyButtons.find((button) => button.code === `menu:${viewMenu.id}:add`)!;
    expect(legacyAdd).toBeTruthy();

    const roleRes = await createRole({
      name: '旧视图角色',
      menuIds: [viewMenu.id],
      buttonIds: [legacyAdd.id],
    });
    expect(roleRes.status).toBe(200);
    const role = roleRes.body.data as RoleItemBody;
    expect(role.buttonConfigIds.length).toBe(1);
    const token = await createUserWithRole('legacy-viewer', role.id);
    expect((await fetchMe(token)).buttonCodes).toEqual([`menu:${viewMenu.id}:add`]);

    // 全局目录自定义按钮未配置到任何菜单：按 v1 buttonIds 授权保留旧行，仍返回定义 code
    const orphan = await createCustomButton({ name: '独立打印', code: 'global:print' });
    const orphanRole = await createRole({
      name: '独立按钮角色',
      buttonIds: [orphan.id],
    });
    expect(orphanRole.status).toBe(200);
    expect((orphanRole.body.data as RoleItemBody).buttonConfigIds).toEqual([]);
    expect((orphanRole.body.data as RoleItemBody).buttonIds).toEqual([orphan.id]);
    const orphanToken = await createUserWithRole('orphan-user', orphanRole.body.data.id as number);
    expect((await fetchMe(orphanToken)).buttonCodes).toEqual(['global:print']);
  });
});
