import { describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  code: string | null;
}

interface GrantButtonNode {
  configId: number;
  code: string;
  label: string;
}

interface GrantMenuNode {
  code: string | null;
  children: GrantButtonNode[];
}

interface RoleItemBody {
  id: number;
  name: string;
  menuIds: number[];
  buttonConfigIds: number[];
}

interface MeBody {
  buttonCodes: string[];
}

/**
 * 启动同步与升级迁移（票 #47）：
 * - 旧库升级（固定按钮配置尚不存在）首启时为「已拥有某内置应用菜单权限」的角色授予该应用全部固定按钮，升级不缩小权限；
 * - 固定按钮配置不可增删改：被篡改的配置在重启后回归固定定义，多出的配置及其角色授权被清理；
 * - 同步与迁移幂等；管理员在升级后保存收窄的按钮授权，重启不会被自动授予覆盖。
 */
describe('启动引导：内置应用固定按钮同步、升级迁移与不可增删改（Seam A）', () => {
  test('旧库升级自动授予全部固定按钮、清理非固定配置，重复启动幂等且不覆盖保存后的收窄授权', async () => {
    await resetTestDatabase();

    let appManageId!: number;
    let userMenuId!: number;
    let roleAId!: number;
    let roleBId!: number;

    // 第一次启动（当前版本）：建表并创建两个角色，随后把库还原为升级前的按钮状态
    const firstApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const auth = { Authorization: `Bearer ${token}` };
      const menusRes = await firstApp.httpRequest().get('/api/menus?pageSize=100').set(auth);
      expect(menusRes.status).toBe(200);
      const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
      appManageId = menus.find((menu) => menu.code === 'app-manage')!.id;
      userMenuId = menus.find((menu) => menu.code === 'user-manage')!.id;

      const roleARes = await firstApp
        .httpRequest()
        .post('/api/roles')
        .set(auth)
        .send({ name: '应用管理员', menuIds: [appManageId] });
      expect(roleARes.status).toBe(200);
      roleAId = roleARes.body.data.id as number;
      const roleBRes = await firstApp
        .httpRequest()
        .post('/api/roles')
        .set(auth)
        .send({ name: '用户与应用管理员', menuIds: [userMenuId, appManageId] });
      expect(roleBRes.status).toBe(200);
      roleBId = roleBRes.body.data.id as number;

      const userRes = await firstApp
        .httpRequest()
        .post('/api/users')
        .set(auth)
        .send({ username: 'upgrade-user', name: '升级用户', password: 'upgrade-pass-1', roleIds: [roleAId] });
      expect(userRes.status).toBe(200);
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟升级前的旧库：内置应用菜单尚无固定按钮配置、角色仅有菜单授权（无按钮授权），
    // 且应用管理上曾配置过一个非固定的旧按钮（action:view）并授权给角色。
    await executeSql('DELETE FROM sys_role_button');
    await executeSql(
      `DELETE FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id IN (SELECT id FROM sys_menu WHERE is_builtin = 1)`,
    );
    const viewDefRows = await queryRows<{ id: number }>("SELECT id FROM sys_button WHERE code = 'action:view'");
    const viewDefId = Number(viewDefRows[0].id);
    await executeSql(
      `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
       VALUES ('menu', ?, ?, '旧自定义按钮', NULL, NULL, 1, 99, NOW(), NOW())`,
      [appManageId, viewDefId],
    );
    const extraRows = await queryRows<{ id: number }>(
      `SELECT id FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ? AND button_id = ? ORDER BY id DESC LIMIT 1`,
      [appManageId, viewDefId],
    );
    const extraConfigId = Number(extraRows[0].id);
    await executeSql(
      `INSERT INTO sys_role_button (role_id, button_id, config_id, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())`,
      [roleAId, viewDefId, extraConfigId],
    );

    // 第二次启动：同步固定按钮配置并为已有菜单授权的角色自动授予该应用全部固定按钮
    let appManageConfigIds!: number[];
    let userManageConfigIds!: number[];
    let extra2ConfigId!: number;
    let configCountBefore!: number;
    let grantCountBefore!: number;
    const secondApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(secondApp);
      const auth = { Authorization: `Bearer ${token}` };
      const grantRes = await secondApp.httpRequest().get('/api/roles/grant-options').set(auth);
      expect(grantRes.status).toBe(200);
      const tree = (grantRes.body.data as { tree: GrantMenuNode[] }).tree;
      const appNode = tree.find((node) => node.code === 'app-manage')!;
      const userNode = tree.find((node) => node.code === 'user-manage')!;
      expect(appNode.children.map((child) => child.code)).toEqual([
        `menu:${appManageId}:add`,
        `menu:${appManageId}:edit`,
        `menu:${appManageId}:delete`,
      ]);
      expect(userNode.children.map((child) => child.code)).toEqual([
        `menu:${userMenuId}:add`,
        `menu:${userMenuId}:edit`,
        `menu:${userMenuId}:delete`,
        `menu:${userMenuId}:resetPassword`,
        `menu:${userMenuId}:toggleStatus`,
      ]);
      appManageConfigIds = appNode.children.map((child) => child.configId);
      userManageConfigIds = userNode.children.map((child) => child.configId);
      // 旧的非固定配置已清理
      expect(appNode.children.some((child) => child.code === `menu:${appManageId}:view`)).toBe(false);

      const roleARes = await secondApp.httpRequest().get(`/api/roles/${roleAId}`).set(auth);
      expect(roleARes.status).toBe(200);
      expect((roleARes.body.data as RoleItemBody).buttonConfigIds).toEqual(
        [...appManageConfigIds].sort((a, b) => a - b),
      );
      const roleBRes = await secondApp.httpRequest().get(`/api/roles/${roleBId}`).set(auth);
      expect(roleBRes.status).toBe(200);
      expect((roleBRes.body.data as RoleItemBody).buttonConfigIds).toEqual(
        [...userManageConfigIds, ...appManageConfigIds].sort((a, b) => a - b),
      );

      // 旧配置及其授权已清除
      const extraRowsAfter = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_menu_button WHERE id = ?',
        [extraConfigId],
      );
      expect(Number(extraRowsAfter[0].count)).toBe(0);
      const danglingGrants = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_role_button WHERE config_id = ?',
        [extraConfigId],
      );
      expect(Number(danglingGrants[0].count)).toBe(0);

      // 升级后角色立即获得全部固定按钮权限码
      const { token: userToken } = await (async () => {
        const res = await secondApp
          .httpRequest()
          .post('/api/auth/login')
          .send({ username: 'upgrade-user', password: 'upgrade-pass-1' });
        expect(res.status).toBe(200);
        return { token: res.body.data.token as string };
      })();
      const meRes = await secondApp.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${userToken}`);
      expect(meRes.status).toBe(200);
      expect((meRes.body.data as MeBody).buttonCodes).toEqual([
        `menu:${appManageId}:add`,
        `menu:${appManageId}:edit`,
        `menu:${appManageId}:delete`,
      ]);

      // 管理员保存收窄（仅保留新增）：随后篡改固定配置（改名/隐藏/排序）并追加一个非固定配置
      const narrowed = await secondApp
        .httpRequest()
        .put(`/api/roles/${roleAId}`)
        .set(auth)
        .send({ buttonConfigIds: [appManageConfigIds[0]] });
      expect(narrowed.status).toBe(200);
      expect((narrowed.body.data as RoleItemBody).buttonConfigIds).toEqual([appManageConfigIds[0]]);

      await executeSql(
        `UPDATE sys_menu_button SET label = '被改名', icon = 'Key', position = 'row', visible = 0, sort = 999 WHERE id = ?`,
        [appManageConfigIds[0]],
      );
      await executeSql(
        `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
         VALUES ('menu', ?, ?, '多余配置', NULL, NULL, 1, 88, NOW(), NOW())`,
        [appManageId, viewDefId],
      );
      const extra2Rows = await queryRows<{ id: number }>(
        `SELECT id FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ? AND button_id = ? ORDER BY id DESC LIMIT 1`,
        [appManageId, viewDefId],
      );
      extra2ConfigId = Number(extra2Rows[0].id);
      await executeSql(
        `INSERT INTO sys_role_button (role_id, button_id, config_id, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())`,
        [roleAId, viewDefId, extra2ConfigId],
      );
      const configCountRows = await queryRows<{ count: number }>(
        `SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = 'menu'`,
      );
      configCountBefore = Number(configCountRows[0].count);
      const grantCountRows = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_role_button');
      grantCountBefore = Number(grantCountRows[0].count);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：篡改回归固定定义、多余配置与授权清理、收窄后的授权不被重新授予、同步幂等
    const thirdApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(thirdApp);
      const auth = { Authorization: `Bearer ${token}` };

      const addConfigRows = await queryRows<{
        label: string | null;
        icon: string | null;
        position: string | null;
        visible: number;
        sort: number;
      }>('SELECT label, icon, position, visible, sort FROM sys_menu_button WHERE id = ?', [appManageConfigIds[0]]);
      expect(addConfigRows[0]).toMatchObject({ label: null, icon: null, position: null, sort: 10 });
      expect(Number(addConfigRows[0].visible)).toBe(1);

      const extra2After = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_menu_button WHERE id = ?',
        [extra2ConfigId],
      );
      expect(Number(extra2After[0].count)).toBe(0);
      const extra2Grants = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_role_button WHERE config_id = ?',
        [extra2ConfigId],
      );
      expect(Number(extra2Grants[0].count)).toBe(0);

      const appConfigIds = await queryRows<{ id: number }>(
        `SELECT id FROM sys_menu_button WHERE owner_type = 'menu' AND owner_id = ? ORDER BY sort, id`,
        [appManageId],
      );
      expect(appConfigIds.map((row) => Number(row.id))).toEqual(appManageConfigIds);

      const roleARes = await thirdApp.httpRequest().get(`/api/roles/${roleAId}`).set(auth);
      expect(roleARes.status).toBe(200);
      expect((roleARes.body.data as RoleItemBody).buttonConfigIds).toEqual([appManageConfigIds[0]]);
      const roleBRes = await thirdApp.httpRequest().get(`/api/roles/${roleBId}`).set(auth);
      expect(roleBRes.status).toBe(200);
      expect((roleBRes.body.data as RoleItemBody).buttonConfigIds).toEqual(
        [...userManageConfigIds, ...appManageConfigIds].sort((a, b) => a - b),
      );

      // 重复启动不重复创建配置或授权
      const configCountAfterThird = await queryRows<{ count: number }>(
        `SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = 'menu'`,
      );
      const grantCountAfterThird = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_role_button');
      // 追加的非固定配置与其授权各清理一条，其余不重复创建
      expect(Number(configCountAfterThird[0].count)).toBe(configCountBefore - 1);
      expect(Number(grantCountAfterThird[0].count)).toBe(grantCountBefore - 1);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
