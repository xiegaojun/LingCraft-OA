import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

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

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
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
    await executeSql('DELETE FROM sys_button WHERE menu_id IS NOT NULL');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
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

  async function listMenuConfigs(menuId: number): Promise<MenuButtonConfigBody[]> {
    const res = await withAuth(app.httpRequest().get(`/api/menus/${menuId}/button-configs`));
    expect(res.status).toBe(200);
    return (res.body.data as { configs: MenuButtonConfigBody[] }).configs;
  }

  async function createCustomButton(payload: Record<string, unknown>): Promise<ButtonItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/buttons')).send({
      type: 'custom',
      category: 'view',
      position: 'toolbar',
      icon: 'Printer',
      visible: true,
      ...payload,
    });
    expect(res.status).toBe(200);
    return res.body.data as ButtonItemBody;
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
    const configs = await listMenuConfigs(viewMenu.id);
    const addConfig = configs.find((config) => config.buttonCode === 'action:add')!;
    const editConfig = configs.find((config) => config.buttonCode === 'action:edit')!;
    const addDefId = builtinsByCode.get('action:add')!.id;
    const editDefId = builtinsByCode.get('action:edit')!.id;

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
    // 两个菜单都引用同一个自定义按钮定义（各自菜单按钮配置）
    await withAuth(app.httpRequest().put(`/api/menus/${menuA.id}`)).send({
      buttonConfigs: [
        { buttonId: builtinsByCode.get('action:add')!.id, label: '新增单据' },
        { buttonId: custom.id, label: '打印单据' },
      ],
    });
    await withAuth(app.httpRequest().put(`/api/menus/${menuB.id}`)).send({
      buttonConfigs: [{ buttonId: custom.id }],
    });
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
