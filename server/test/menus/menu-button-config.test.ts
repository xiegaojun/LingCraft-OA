import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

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
  isDefault: boolean;
}

interface RoleItemBody {
  id: number;
  menuIds: number[];
  buttonConfigIds: number[];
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

/**
 * v3（Issue #48）：菜单自身不再有按钮配置——菜单保存不生成/改写/清空菜单按钮配置，
 * 菜单按钮配置接口移除；旧按钮配置数据仅保留只读兼容（角色权限树聚合、视图运行时解析）与删除菜单级联清理。
 */
describe('菜单按钮配置移除：菜单保存不生成/清空按钮配置、接口移除与旧配置只读兼容（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let standardByCode: Map<string, ButtonItemBody>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const buttons = await listAllButtons();
    standardByCode = new Map(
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
    // 保留内置菜单的固定按钮配置，清理由测试创建的业务菜单配置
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
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    return (res.body.data as { buttons: ButtonItemBody[] }).buttons;
  }

  async function menuConfigRows(menuId: number): Promise<Array<{ id: number; buttonCode: string }>> {
    const rows = await queryRows<{ id: number; buttonCode: string }>(
      `SELECT c.id AS id, b.code AS buttonCode
       FROM sys_menu_button c JOIN sys_button b ON b.id = c.button_id
       WHERE c.owner_type = 'menu' AND c.owner_id = ? ORDER BY c.sort, c.id`,
      [menuId],
    );
    return rows.map((row) => ({ id: Number(row.id), buttonCode: row.buttonCode }));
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

  test('菜单保存不自动生成菜单按钮配置：外链/表单/视图菜单均无菜单按钮配置，旧客户端传入的 buttonConfigs 被忽略', async () => {
    const form = await createForm('报销单');
    const view = await createView('订单台账', form.id);
    const externalRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '订单查询',
      icon: '🔗',
      sort: 200,
      contentType: 'external',
      target: 'https://example.com/orders',
    });
    expect(externalRes.status).toBe(200);
    const formRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '报销申请',
      icon: '📝',
      sort: 210,
      contentType: 'form',
      target: form.id,
    });
    expect(formRes.status).toBe(200);
    const viewRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    expect(viewRes.status).toBe(200);
    for (const menu of [
      externalRes.body.data as MenuItemBody,
      formRes.body.data as MenuItemBody,
      viewRes.body.data as MenuItemBody,
    ]) {
      expect(await menuConfigRows(menu.id)).toEqual([]);
    }

    // 旧客户端仍可能提交 buttonConfigs：不再校验也不再写入菜单按钮配置（合法/非法内容均被忽略）
    const withLegacyPayload = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '带旧按钮配置的外链',
      icon: '🔗',
      sort: 230,
      contentType: 'external',
      target: 'https://example.com/legacy',
      buttonConfigs: [{ buttonId: 999999, label: '不存在按钮' }],
    });
    expect(withLegacyPayload.status).toBe(200);
    expect(await menuConfigRows((withLegacyPayload.body.data as MenuItemBody).id)).toEqual([]);

    // v1 兼容：表单/视图菜单仍保留默认按钮（menu:<menuId>:<action>），权限码与既有角色授权规则不变
    const formMenuId = (formRes.body.data as MenuItemBody).id;
    const formMenuButtons = (await listAllButtons()).filter((button) => button.menuId === formMenuId);
    expect(formMenuButtons.map((button) => button.code)).toEqual([`menu:${formMenuId}:submit`]);
    const viewMenuId = (viewRes.body.data as MenuItemBody).id;
    const viewMenuButtons = (await listAllButtons()).filter((button) => button.menuId === viewMenuId);
    expect(viewMenuButtons.map((button) => button.code)).toEqual([
      `menu:${viewMenuId}:add`,
      `menu:${viewMenuId}:edit`,
      `menu:${viewMenuId}:delete`,
    ]);
  });

  test('菜单保存不清空/不改写已有按钮配置（含固定按钮与旧菜单配置），仅改名称与切换内容类型均保持原配置', async () => {
    const form = await createForm('报销单');
    const view = await createView('订单台账', form.id);
    const created = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '订单列表',
      icon: '📋',
      sort: 220,
      contentType: 'view',
      target: view.id,
    });
    const menu = created.body.data as MenuItemBody;
    const addDef = standardByCode.get('action:add')!;
    const exportDef = standardByCode.get('action:export')!;
    // 旧按钮配置（历史菜单自身按钮配置）：只读兼容保留
    const legacyConfigId = await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menu.id,
      buttonId: addDef.id,
      label: '旧新增',
      sort: 10,
    });
    const legacyCustomId = await insertLegacyButton({
      name: '打印',
      code: 'order:print',
      type: 'custom',
      category: 'view',
      position: 'toolbar',
      sort: 30,
    });
    const legacyCustomConfigId = await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menu.id,
      buttonId: legacyCustomId,
      label: '打印单据',
      sort: 20,
    });
    expect(await menuConfigRows(menu.id)).toEqual([
      { id: legacyConfigId, buttonCode: 'action:add' },
      { id: legacyCustomConfigId, buttonCode: 'order:print' },
    ]);

    // 仅改名、显式传 buttonConfigs: [] 或切换内容类型，均不改写/清空已有配置
    for (const payload of [
      { name: '订单列表（改）' },
      { buttonConfigs: [] },
      { buttonConfigs: [{ buttonId: exportDef.id, label: '覆盖导出' }] },
      { name: '订单列表（再改）', contentType: 'form', target: form.id },
    ]) {
      const res = await withAuth(app.httpRequest().put(`/api/menus/${menu.id}`)).send(payload);
      expect(res.status, JSON.stringify(payload)).toBe(200);
    }
    expect(await menuConfigRows(menu.id)).toEqual([
      { id: legacyConfigId, buttonCode: 'action:add' },
      { id: legacyCustomConfigId, buttonCode: 'order:print' },
    ]);
    const labels = await queryRows<{ label: string | null }>(
      `SELECT label FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ? ORDER BY sort, id`,
      [menu.id],
    );
    expect(labels.map((row) => row.label)).toEqual(['旧新增', '打印单据']);

    // 内置应用固定按钮配置不受菜单保存影响（仍不可通过菜单保存改写/清空）
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const menuList = (menusRes.body.data as { list: MenuItemBody[] }).list;
    const appManage = menuList.find((item) => item.code === 'app-manage')!;
    const before = await menuConfigRows(appManage.id);
    expect(before.map((config) => config.buttonCode)).toEqual(['action:add', 'action:edit', 'action:delete']);
    const ignored = await withAuth(app.httpRequest().put(`/api/menus/${appManage.id}`)).send({
      name: '应用管理（改）',
      buttonConfigs: [{ buttonId: addDef.id, label: '改新增' }],
    });
    expect(ignored.status).toBe(200);
    expect((ignored.body.data as MenuItemBody).name).toBe('应用管理（改）');
    expect(await menuConfigRows(appManage.id)).toEqual(before);
    await withAuth(app.httpRequest().put(`/api/menus/${appManage.id}`)).send({ name: '应用管理' });
  });

  test('菜单按钮配置接口移除：按钮目录与按钮配置查询接口均返回 404', async () => {
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const menuList = (menusRes.body.data as { list: MenuItemBody[] }).list;
    const appManage = menuList.find((item) => item.code === 'app-manage')!;

    const catalogRes = await withAuth(app.httpRequest().get('/api/menus/button-catalog'));
    expect(catalogRes.status).toBe(404);
    expect(catalogRes.body).toMatchObject({ code: 404, data: null });
    const configsRes = await withAuth(app.httpRequest().get(`/api/menus/${appManage.id}/button-configs`));
    expect(configsRes.status).toBe(404);
    expect(configsRes.body).toMatchObject({ code: 404, data: null });
    const missingRes = await withAuth(app.httpRequest().get('/api/menus/999999/button-configs'));
    expect(missingRes.status).toBe(404);
  });

  test('删除菜单（软删）保留旧按钮配置、v1 菜单按钮与角色授权；彻底删除菜单时才级联清理（不删除全局内置按钮）', async () => {
    const form = await createForm();
    const view = await createView('订单台账', form.id);
    const created = await withAuth(app.httpRequest().post('/api/menus')).send({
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
    const addDef = standardByCode.get('action:add')!;
    const configId = await insertLegacyButtonConfig({
      ownerType: 'menu',
      ownerId: menu.id,
      buttonId: addDef.id,
      label: '新增',
      sort: 10,
    });

    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '视图角色',
      menuIds: [menu.id],
      buttonConfigIds: [configId],
      buttonIds: legacyButtons.map((button) => button.id),
    });
    expect(roleRes.status).toBe(200);
    const roleId = (roleRes.body.data as RoleItemBody).id;

    const removed = await withAuth(app.httpRequest().delete(`/api/menus/${menu.id}`));
    expect(removed.status).toBe(200);

    // 软删进入回收站：按钮配置、v1 菜单按钮与角色授权均保留（恢复菜单后可原样恢复）
    const configRows = await queryRows<{ count: number }>(
      `SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ?`,
      [menu.id],
    );
    expect(Number(configRows[0].count)).toBeGreaterThan(0);
    expect((await listAllButtons()).filter((button) => button.menuId === menu.id)).toHaveLength(3);
    const softDeleted = await queryRows<Record<string, unknown>>('SELECT is_deleted FROM sys_menu WHERE id = ?', [
      menu.id,
    ]);
    expect(Number(softDeleted[0].is_deleted)).toBe(1);

    // 全局内置标准按钮不受影响
    const remainingBuiltins = (await listAllButtons()).filter((button) => button.code.startsWith('action:'));
    expect(remainingBuiltins).toHaveLength(16);

    // 角色授权保留
    const roleDetail = await withAuth(app.httpRequest().get(`/api/roles/${roleId}`));
    expect(roleDetail.status).toBe(200);
    expect((roleDetail.body.data as RoleItemBody).menuIds).toEqual([menu.id]);
    expect((roleDetail.body.data as RoleItemBody).buttonConfigIds).toContain(configId);
    const links = await queryRows<{ count: number }>(
      'SELECT COUNT(*) AS count FROM sys_role_button WHERE role_id = ?',
      [roleId],
    );
    expect(Number(links[0].count)).toBeGreaterThan(0);

    // 彻底删除菜单：级联清理按钮配置、v1 菜单按钮与角色授权
    const purged = await withAuth(app.httpRequest().delete(`/api/recycle/builtin/menu/${menu.id}`));
    expect(purged.status).toBe(200);
    const configRowsAfter = await queryRows<{ count: number }>(
      `SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ?`,
      [menu.id],
    );
    expect(Number(configRowsAfter[0].count)).toBe(0);
    expect((await listAllButtons()).filter((button) => button.menuId === menu.id)).toEqual([]);
    const roleDetailAfter = await withAuth(app.httpRequest().get(`/api/roles/${roleId}`));
    expect((roleDetailAfter.body.data as RoleItemBody).menuIds).toEqual([]);
    expect((roleDetailAfter.body.data as RoleItemBody).buttonConfigIds).toEqual([]);
    expect((roleDetailAfter.body.data as RoleItemBody).buttonIds).toEqual([]);
  });
});
