import { describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

/**
 * v3（Issue #48）移除内置应用「按钮管理」：旧库启动清理 button-manage 菜单及其菜单按钮配置、
 * v1 菜单内按钮与角色授权关系，其余内置菜单与固定按钮配置不受影响；重复启动幂等。
 */
describe('启动引导：移除按钮管理应用（button-manage 菜单与授权数据清理，Seam A）', () => {
  test('旧库残留的 button-manage 菜单、按钮配置、v1 按钮与角色授权在启动时清理，重复启动幂等', async () => {
    await resetTestDatabase();

    let buttonManageId = 0;
    let roleId = 0;
    let legacyButtonId = 0;
    let legacyConfigId = 0;

    // 第一次启动：建表并种子内置菜单/按钮
    const firstApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const auth = { Authorization: `Bearer ${token}` };
      const roleRes = await firstApp
        .httpRequest()
        .post('/api/roles')
        .set(auth)
        .send({ name: '旧按钮管理角色', menuIds: [] });
      expect(roleRes.status).toBe(200);
      roleId = roleRes.body.data.id as number;
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库残留：button-manage 内置菜单 + 菜单按钮配置 + v1 菜单内按钮 + 角色授权
    await executeSql(
      `INSERT INTO sys_menu (name, icon, icon_type, sort, content_type, target, code, is_builtin, created_at, updated_at)
       VALUES ('按钮管理', '🔘', 'text', 50, 'builtin', NULL, 'button-manage', 1, NOW(), NOW())`,
    );
    const menuRows = await queryRows<{ id: number }>("SELECT id FROM sys_menu WHERE code = 'button-manage'");
    buttonManageId = Number(menuRows[0].id);
    const standardAdd = await queryRows<{ id: number }>("SELECT id FROM sys_button WHERE code = 'action:add'");
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('menu', ?, ?, NULL, NULL, NULL, 1, 10, NOW(), NOW())`,
      [buttonManageId, Number(standardAdd[0].id)],
    );
    const configRows = await queryRows<{ id: number }>(
      "SELECT id FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ?",
      [buttonManageId],
    );
    legacyConfigId = Number(configRows[0].id);
    await executeSql(
      `INSERT INTO sys_button (menu_id, name, code, is_default, icon, category, position, visible, type, builtin, script, sort, created_at, updated_at)
       VALUES (?, '旧按钮导出', ?, 0, '', 'menu', 'toolbar', 1, 'custom', 0, NULL, 0, NOW(), NOW())`,
      [buttonManageId, `menu:${buttonManageId}:legacyExport`],
    );
    const buttonRows = await queryRows<{ id: number }>(
      'SELECT id FROM sys_button WHERE menu_id = ? ORDER BY id DESC LIMIT 1',
      [buttonManageId],
    );
    legacyButtonId = Number(buttonRows[0].id);
    await executeSql(
      'INSERT INTO sys_role_menu (role_id, menu_id, created_at, updated_at) VALUES (?, ?, NOW(), NOW())',
      [roleId, buttonManageId],
    );
    await executeSql(
      'INSERT INTO sys_role_button (role_id, button_id, config_id, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())',
      [roleId, legacyButtonId, legacyConfigId],
    );

    // 第二次启动：清理 button-manage 菜单及相关数据
    const secondApp = await bootTestApp();
    try {
      expect(await queryRows("SELECT id FROM sys_menu WHERE code = 'button-manage'")).toEqual([]);
      expect(await queryRows('SELECT id FROM sys_menu WHERE id = ?', [buttonManageId])).toEqual([]);
      expect(
        await queryRows('SELECT id FROM sys_menu_button WHERE owner_type = ? AND owner_id = ?', ['menu', buttonManageId]),
      ).toEqual([]);
      expect(await queryRows('SELECT id FROM sys_button WHERE menu_id = ?', [buttonManageId])).toEqual([]);
      expect(await queryRows('SELECT id FROM sys_role_menu WHERE menu_id = ?', [buttonManageId])).toEqual([]);
      expect(
        await queryRows('SELECT id FROM sys_role_button WHERE button_id = ? OR config_id = ?', [
          legacyButtonId,
          legacyConfigId,
        ]),
      ).toEqual([]);
      // 其余内置菜单与内置应用固定按钮配置不受影响
      const builtinMenus = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu WHERE is_builtin = 1');
      expect(Number(builtinMenus[0].count)).toBe(12);
      const fixedConfigs = await queryRows<{ count: number }>(
        `SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id IN (SELECT id FROM sys_menu WHERE is_builtin = 1)`,
      );
      expect(Number(fixedConfigs[0].count)).toBe(34);
      // 角色本身保留
      expect(await queryRows('SELECT id FROM sys_role WHERE id = ?', [roleId])).toHaveLength(1);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：幂等，无重复清理/种子变化
    const thirdApp = await bootTestApp();
    try {
      const menus = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu');
      expect(Number(menus[0].count)).toBe(12);
      const configs = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu_button');
      expect(Number(configs[0].count)).toBe(34);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
