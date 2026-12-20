import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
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
  icon: string;
  category: string;
  position: string;
  visible: boolean;
  sort: number;
}

interface MenuButtonConfigBody {
  id: number;
  ownerType: string;
  ownerId: number;
  buttonId: number;
  buttonName: string;
  buttonCode: string;
  buttonIcon: string;
  buttonType: string;
  buttonBuiltin: boolean;
  label: string;
  icon: string;
  position: string;
  visible: boolean;
  sort: number;
}

interface RoleItemBody {
  id: number;
  menuIds: number[];
  buttonIds: number[];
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

describe('菜单按钮配置：默认按钮、配置持久化、级联清理与按钮目录（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let builtinsByCode: Map<string, ButtonItemBody>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const buttons = await listAllButtons();
    builtinsByCode = new Map(
      buttons.filter((button) => button.code.startsWith('action:')).map((button) => [button.code, button]),
    );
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
    // 保留内置菜单的固定按钮配置（内置应用固定按钮），清理由测试创建的业务菜单配置
    await executeSql(
      `DELETE FROM sys_menu_button WHERE NOT (owner_type = 'menu' AND owner_id IN (SELECT id FROM sys_menu WHERE is_builtin = 1))`,
    );
    await executeSql('DELETE FROM sys_button WHERE builtin = 0');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function listAllButtons(): Promise<ButtonItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/buttons?pageSize=100'));
    expect(res.status).toBe(200);
    return (res.body.data as { list: ButtonItemBody[] }).list;
  }

  async function createForm(name = '报销单'): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name,
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createView(name: string, formId: number): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/views')).send({ name, formId });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createMenu(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/menus')).send(payload);
  }

  async function updateMenu(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/menus/${id}`)).send(payload);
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

  async function listMenuConfigs(menuId: number): Promise<MenuButtonConfigBody[]> {
    const res = await withAuth(app.httpRequest().get(`/api/menus/${menuId}/button-configs`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return (res.body.data as { configs: MenuButtonConfigBody[] }).configs;
  }

  async function fetchCatalog(): Promise<ButtonItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/button-catalog'));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return (res.body.data as { buttons: ButtonItemBody[] }).buttons;
  }

  function builtin(code: string): ButtonItemBody {
    const found = builtinsByCode.get(code);
    if (!found) throw new Error(`builtin not found: ${code}`);
    return found;
  }

  test('视图菜单默认带入 新增/编辑/删除/查看；表单菜单默认带入 提交/保存/保存草稿；外链菜单无默认配置', async () => {
    const externalRes = await createMenu({
      name: '订单查询',
      icon: '🔗',
      sort: 200,
      contentType: 'external',
      target: 'https://example.com/orders',
    });
    expect(externalRes.status).toBe(200);
    expect(await listMenuConfigs(externalRes.body.data.id as number)).toEqual([]);

    const form = await createForm('报销单');
    const formMenuRes = await createMenu({
      name: '报销申请',
      icon: '📝',
      sort: 210,
      contentType: 'form',
      target: form.id,
    });
    expect(formMenuRes.status).toBe(200);
    const formMenu = formMenuRes.body.data as MenuItemBody;
    const formConfigs = await listMenuConfigs(formMenu.id);
    expect(formConfigs.map((config) => config.buttonCode)).toEqual([
      'action:submit',
      'action:save',
      'action:saveDraft',
    ]);
    expect(formConfigs.map((config) => config.label)).toEqual(['提交', '保存', '保存草稿']);
    for (const config of formConfigs) {
      expect(config).toMatchObject({
        ownerType: 'menu',
        ownerId: formMenu.id,
        buttonType: 'standard',
        buttonBuiltin: true,
        position: 'formFooter',
        visible: true,
      });
    }
    const sorts = formConfigs.map((config) => config.sort);
    expect([...sorts].sort((a, b) => a - b)).toEqual(sorts);

    const view = await createView('订单台账', form.id);
    const viewMenuRes = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    expect(viewMenuRes.status).toBe(200);
    const viewMenu = viewMenuRes.body.data as MenuItemBody;
    const viewConfigs = await listMenuConfigs(viewMenu.id);
    expect(viewConfigs.map((config) => config.buttonCode)).toEqual([
      'action:add',
      'action:edit',
      'action:delete',
      'action:view',
    ]);
    expect(viewConfigs.map((config) => config.label)).toEqual(['新增', '编辑', '删除', '查看']);
    expect(viewConfigs.map((config) => config.position)).toEqual(['toolbar', 'row', 'row', 'row']);

    // v1 兼容：自动生成的菜单按钮（menu:<menuId>:<action>）仍保留，保持既有权限码与授权行为
    const formMenuButtons = await withAuth(app.httpRequest().get(`/api/buttons?menuId=${formMenu.id}&pageSize=100`));
    expect(formMenuButtons.status).toBe(200);
    expect((formMenuButtons.body.data as { list: ButtonItemBody[] }).list.map((button) => button.code)).toEqual([
      `menu:${formMenu.id}:submit`,
    ]);
    const viewMenuButtons = await withAuth(app.httpRequest().get(`/api/buttons?menuId=${viewMenu.id}&pageSize=100`));
    expect(viewMenuButtons.status).toBe(200);
    expect((viewMenuButtons.body.data as { list: ButtonItemBody[] }).list.map((button) => button.code)).toEqual([
      `menu:${viewMenu.id}:add`,
      `menu:${viewMenu.id}:edit`,
      `menu:${viewMenu.id}:delete`,
    ]);
  });

  test('菜单保存按钮配置：自定义选择与本地名称/图标/位置/显隐/排序覆盖，保存后回显并替换默认配置', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const created = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    expect(created.status).toBe(200);
    const menu = created.body.data as MenuItemBody;
    expect(await listMenuConfigs(menu.id)).toHaveLength(4);

    // 目录候选项：包含内置标准按钮与自定义按钮（不包含 v1 遗留默认按钮）
    const custom = await createCustomButton({ name: '打印', code: 'order:print', script: 'api.print(ctx);' });
    const catalog = await fetchCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(17);
    expect(catalog.map((button) => button.code)).toEqual(
      expect.arrayContaining(['action:add', 'action:export', 'order:print']),
    );
    expect(catalog.some((button) => button.code === `menu:${menu.id}:add`)).toBe(false);

    const exportButton = builtin('action:export');
    const saved = await updateMenu(menu.id, {
      buttonConfigs: [
        {
          buttonId: exportButton.id,
          label: '导出报表',
          icon: 'Tickets',
          position: 'formInline',
          visible: false,
          sort: 5,
        },
        { buttonId: custom.id, label: '打印单据', icon: 'Printer', position: 'row', visible: true, sort: 15 },
      ],
    });
    expect(saved.status).toBe(200);

    const configs = await listMenuConfigs(menu.id);
    expect(configs).toHaveLength(2);
    expect(configs[0]).toMatchObject({
      buttonId: exportButton.id,
      buttonName: '导出',
      buttonCode: 'action:export',
      buttonIcon: 'Download',
      buttonType: 'standard',
      buttonBuiltin: true,
      label: '导出报表',
      icon: 'Tickets',
      position: 'formInline',
      visible: false,
      sort: 5,
      ownerType: 'menu',
      ownerId: menu.id,
    });
    expect(configs[1]).toMatchObject({
      buttonId: custom.id,
      buttonName: '打印',
      buttonCode: 'order:print',
      buttonType: 'custom',
      buttonBuiltin: false,
      label: '打印单据',
      icon: 'Printer',
      position: 'row',
      visible: true,
      sort: 15,
    });

    // 仅改名保存：已有按钮配置保持不变，不重新带入默认按钮
    const renamed = await updateMenu(menu.id, { name: '订单列表（改）' });
    expect(renamed.status).toBe(200);
    expect((await listMenuConfigs(menu.id)).map((config) => config.buttonCode)).toEqual([
      'action:export',
      'order:print',
    ]);
  });

  test('按钮配置校验：非法格式/不存在按钮/重复按钮/非法字段返回 400 且不覆盖已有配置', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const created = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    const menu = created.body.data as MenuItemBody;
    const before = await listMenuConfigs(menu.id);
    expect(before).toHaveLength(4);
    const exportButton = builtin('action:export');

    const cases: Array<{ buttonConfigs: unknown; message: string }> = [
      { buttonConfigs: 'x', message: '按钮配置格式不正确' },
      { buttonConfigs: [null], message: '按钮配置格式不正确' },
      { buttonConfigs: [{}], message: '按钮配置缺少按钮 ID' },
      { buttonConfigs: [{ buttonId: 'abc' }], message: '按钮配置缺少按钮 ID' },
      { buttonConfigs: [{ buttonId: 999999 }], message: '按钮不存在（ID：999999）' },
      {
        buttonConfigs: [{ buttonId: exportButton.id }, { buttonId: exportButton.id }],
        message: '按钮配置中存在重复按钮',
      },
      {
        buttonConfigs: [{ buttonId: exportButton.id, label: '名'.repeat(65) }],
        message: '按钮本地名称不能超过 64 个字符',
      },
      {
        buttonConfigs: [{ buttonId: exportButton.id, label: 123 }],
        message: '按钮本地名称格式不正确',
      },
      { buttonConfigs: [{ buttonId: exportButton.id, icon: 'BadIcon' }], message: '不存在的 Element 图标：BadIcon' },
      { buttonConfigs: [{ buttonId: exportButton.id, position: 'sidebar' }], message: '不支持的按钮位置' },
      { buttonConfigs: [{ buttonId: exportButton.id, visible: 'yes' }], message: '是否显示必须是布尔值' },
      { buttonConfigs: [{ buttonId: exportButton.id, sort: 1.5 }], message: '排序必须是整数' },
    ];
    for (const { buttonConfigs, message } of cases) {
      const res = await updateMenu(menu.id, { buttonConfigs });
      expect(res.status, JSON.stringify(buttonConfigs)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.message, JSON.stringify(buttonConfigs)).toBe(message);
    }
    expect(await listMenuConfigs(menu.id)).toEqual(before);

    // 新建菜单时的配置错误同样整体拒绝，不产生菜单
    const badCreate = await createMenu({
      name: '坏配置菜单',
      icon: '🔗',
      sort: 230,
      contentType: 'external',
      target: 'https://example.com/bad',
      buttonConfigs: [{ buttonId: 999999 }],
    });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body.message).toBe('按钮不存在（ID：999999）');
    const menus = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect((menus.body.data as { list: MenuItemBody[] }).list.some((item) => item.name === '坏配置菜单')).toBe(false);
  });

  test('新建菜单可显式传入按钮配置（含空数组）；无固定按钮的内置菜单可配置且可清空，带固定按钮的内置应用拒绝修改', async () => {
    const exportButton = builtin('action:export');
    const addButton = builtin('action:add');
    const viewButton = builtin('action:view');

    // 外链菜单无默认按钮，但显式传入配置后持久化
    const externalRes = await createMenu({
      name: '带按钮外链',
      icon: '🔗',
      sort: 230,
      contentType: 'external',
      target: 'https://example.com/with-buttons',
      buttonConfigs: [{ buttonId: exportButton.id, label: '导出数据', visible: true }],
    });
    expect(externalRes.status).toBe(200);
    const externalConfigs = await listMenuConfigs(externalRes.body.data.id as number);
    expect(externalConfigs).toHaveLength(1);
    expect(externalConfigs[0]).toMatchObject({ buttonCode: 'action:export', label: '导出数据' });

    // 视图菜单显式传空数组：不自动带入默认配置
    const form = await createForm();
    const view = await createView('空配置视图', form.id);
    const emptyViewRes = await createMenu({
      name: '空配置视图菜单',
      icon: '📋',
      sort: 240,
      contentType: 'view',
      target: view.id,
      buttonConfigs: [],
    });
    expect(emptyViewRes.status).toBe(200);
    expect(await listMenuConfigs(emptyViewRes.body.data.id as number)).toEqual([]);

    // 固定的内置应用（应用管理有固定按钮 新增/编辑/删除）：按钮配置不可增删改
    const menus = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const menuList = (menus.body.data as { list: MenuItemBody[] }).list;
    const appManage = menuList.find((menu) => menu.code === 'app-manage')!;
    expect((await listMenuConfigs(appManage.id)).map((config) => config.buttonCode)).toEqual([
      'action:add',
      'action:edit',
      'action:delete',
    ]);
    const fixedRejected = await updateMenu(appManage.id, {
      buttonConfigs: [{ buttonId: addButton.id, label: '新增应用' }],
    });
    expect(fixedRejected.status).toBe(400);
    expect(fixedRejected.body.message).toBe('内置应用固定按钮不可修改');
    expect((await listMenuConfigs(appManage.id)).map((config) => config.buttonCode)).toEqual([
      'action:add',
      'action:edit',
      'action:delete',
    ]);

    // 无固定按钮的内置菜单（设置）沿用旧菜单按钮配置行为：初始为空，可配置，仅改名称不清空，可清空为空
    const settingsMenu = menuList.find((menu) => menu.code === 'settings')!;
    expect(await listMenuConfigs(settingsMenu.id)).toEqual([]);

    const configured = await updateMenu(settingsMenu.id, {
      buttonConfigs: [
        { buttonId: addButton.id, label: '新增应用' },
        { buttonId: viewButton.id, visible: true },
      ],
    });
    expect(configured.status).toBe(200);
    const builtinMenus = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const settingsNow = (builtinMenus.body.data as { list: MenuItemBody[] }).list.find(
      (menu) => menu.code === 'settings',
    )!;
    expect(settingsNow.name).toBe('设置');
    const settingsConfigs = await listMenuConfigs(settingsMenu.id);
    expect(settingsConfigs.map((config) => config.buttonCode)).toEqual(['action:add', 'action:view']);
    expect(settingsConfigs[0]).toMatchObject({ label: '新增应用', icon: 'Plus', position: 'toolbar' });
    expect(settingsConfigs[1]).toMatchObject({ label: '查看', icon: 'View', position: 'row' });

    // 仅改名称：配置保持
    const renamed = await updateMenu(settingsMenu.id, { name: '设置' });
    expect(renamed.status).toBe(200);
    expect((await listMenuConfigs(settingsMenu.id)).map((config) => config.buttonCode)).toEqual([
      'action:add',
      'action:view',
    ]);

    // 清空配置（无固定按钮的内置菜单仍可清空）
    const cleared = await updateMenu(settingsMenu.id, { buttonConfigs: [] });
    expect(cleared.status).toBe(200);
    expect(await listMenuConfigs(settingsMenu.id)).toEqual([]);
  });

  test('删除菜单级联清理按钮配置、v1 菜单按钮与角色授权（不删除全局内置按钮）', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const created = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    const menu = created.body.data as MenuItemBody;
    const legacyButtons = (await listAllButtons()).filter((button) => button.menuId === menu.id);
    expect(legacyButtons.map((button) => button.code)).toEqual([
      `menu:${menu.id}:add`,
      `menu:${menu.id}:edit`,
      `menu:${menu.id}:delete`,
    ]);
    expect(await listMenuConfigs(menu.id)).toHaveLength(4);

    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '视图角色',
      menuIds: [menu.id],
      buttonIds: legacyButtons.map((button) => button.id),
    });
    expect(roleRes.status).toBe(200);
    const roleId = roleRes.body.data.id as number;

    const removed = await withAuth(app.httpRequest().delete(`/api/menus/${menu.id}`));
    expect(removed.status).toBe(200);

    const configsAfter = await withAuth(app.httpRequest().get(`/api/menus/${menu.id}/button-configs`));
    expect(configsAfter.status).toBe(404);
    expect(configsAfter.body.message).toBe('菜单不存在');
    const configRows = await queryRows<{ count: number }>(
      `SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ?`,
      [menu.id],
    );
    expect(Number(configRows[0].count)).toBe(0);
    expect((await listAllButtons()).filter((button) => button.menuId === menu.id)).toEqual([]);

    // 全局内置标准按钮不受级联影响
    const remainingBuiltins = (await listAllButtons()).filter((button) => button.code.startsWith('action:'));
    expect(remainingBuiltins).toHaveLength(16);

    // 角色授权被清理：菜单与按钮授权均移除
    const roleDetail = await withAuth(app.httpRequest().get(`/api/roles/${roleId}`));
    expect(roleDetail.status).toBe(200);
    expect((roleDetail.body.data as RoleItemBody).menuIds).toEqual([]);
    expect((roleDetail.body.data as RoleItemBody).buttonIds).toEqual([]);
    const links = await queryRows<{ count: number }>(
      'SELECT COUNT(*) AS count FROM sys_role_button WHERE role_id = ?',
      [roleId],
    );
    expect(Number(links[0].count)).toBe(0);
  });

  test('删除自定义按钮清理菜单配置与角色授权；内置按钮删除被拒绝且配置保留', async () => {
    const custom = await createCustomButton({ name: '打印', code: 'order:print' });
    const exportButton = builtin('action:export');
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const created = await createMenu({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
      buttonConfigs: [{ buttonId: custom.id }, { buttonId: exportButton.id }],
    });
    expect(created.status).toBe(200);
    const menu = created.body.data as MenuItemBody;

    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '打印角色',
      menuIds: [menu.id],
      buttonIds: [custom.id],
    });
    expect(roleRes.status).toBe(200);
    const roleId = roleRes.body.data.id as number;

    // 内置按钮删除被拒绝，已保存的按钮配置保持不变
    const builtinDelete = await withAuth(app.httpRequest().delete(`/api/buttons/${exportButton.id}`));
    expect(builtinDelete.status).toBe(400);
    expect(builtinDelete.body.message).toBe('内置按钮「导出」不可删除');
    expect((await listMenuConfigs(menu.id)).map((config) => config.buttonCode)).toEqual([
      'order:print',
      'action:export',
    ]);

    // 删除自定义按钮：清理其菜单按钮配置与角色授权
    const customDelete = await withAuth(app.httpRequest().delete(`/api/buttons/${custom.id}`));
    expect(customDelete.status).toBe(200);
    expect((await listMenuConfigs(menu.id)).map((config) => config.buttonCode)).toEqual(['action:export']);

    const configRows = await queryRows<{ count: number }>(
      'SELECT COUNT(*) AS count FROM sys_menu_button WHERE button_id = ?',
      [custom.id],
    );
    expect(Number(configRows[0].count)).toBe(0);

    const roleDetail = await withAuth(app.httpRequest().get(`/api/roles/${roleId}`));
    expect(roleDetail.status).toBe(200);
    expect((roleDetail.body.data as RoleItemBody).buttonIds).toEqual([]);
  });
});
