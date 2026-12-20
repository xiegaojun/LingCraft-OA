import { describe, expect, test } from 'vitest';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

interface RoleItemBody {
  id: number;
  menuIds: number[];
  buttonConfigIds: number[];
  buttonIds: number[];
}

/**
 * 启动迁移（票 #29）：既有角色-按钮授权（sys_role_button 旧行，只有 role_id/button_id）
 * 幂等补齐 config_id 列并映射到按钮配置：v1 默认按钮映射到菜单的内置动作配置，
 * v1 自定义菜单按钮补齐菜单按钮配置后映射；迁移后权限码保持 menu:<menuId>:<action> / 定义 code。
 */
describe('启动引导：旧库 sys_role_button 补列与角色按钮授权映射到按钮配置（Seam A）', () => {
  test('旧角色按钮授权启动后映射到按钮配置，权限码不回归且重复启动幂等', async () => {
    await resetTestDatabase();

    const ids = { formMenuId: 0, viewMenuId: 0, roleId: 0, legacyAddId: 0, legacyCustomId: 0 };

    // 第一次启动：建表并创建菜单、v1 按钮、角色与用户
    const firstApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const auth = { Authorization: `Bearer ${token}` };
      const formRes = await firstApp
        .httpRequest()
        .post('/api/forms')
        .set(auth)
        .send({ name: '旧报销单', fields: [{ name: 'title', label: '标题', type: 'input', required: true }] });
      expect(formRes.status).toBe(200);
      const formId = formRes.body.data.id as number;
      const viewRes = await firstApp.httpRequest().post('/api/views').set(auth).send({ name: '旧订单视图', formId });
      expect(viewRes.status).toBe(200);
      const viewId = viewRes.body.data.id as number;
      const formMenuRes = await firstApp.httpRequest().post('/api/menus').set(auth).send({
        name: '旧报销录入',
        icon: '📝',
        sort: 200,
        contentType: 'form',
        target: formId,
      });
      expect(formMenuRes.status).toBe(200);
      ids.formMenuId = formMenuRes.body.data.id as number;
      const viewMenuRes = await firstApp.httpRequest().post('/api/menus').set(auth).send({
        name: '旧订单台账',
        icon: '📋',
        sort: 210,
        contentType: 'view',
        target: viewId,
      });
      expect(viewMenuRes.status).toBe(200);
      ids.viewMenuId = viewMenuRes.body.data.id as number;

      const legacyButtonsRes = await firstApp
        .httpRequest()
        .get(`/api/buttons?menuId=${ids.viewMenuId}&pageSize=100`)
        .set(auth);
      expect(legacyButtonsRes.status).toBe(200);
      const legacyButtons = (legacyButtonsRes.body.data as { list: Array<{ id: number; code: string }> }).list;
      ids.legacyAddId = legacyButtons.find((button) => button.code === `menu:${ids.viewMenuId}:add`)!.id;

      ids.legacyCustomId = await insertLegacyButton({
        menuId: ids.formMenuId,
        name: '旧导出',
        code: 'legacy:export',
        type: 'custom',
        category: 'menu',
        position: 'toolbar',
      });

      const roleRes = await firstApp
        .httpRequest()
        .post('/api/roles')
        .set(auth)
        .send({
          name: '旧角色',
          menuIds: [ids.formMenuId, ids.viewMenuId],
        });
      expect(roleRes.status).toBe(200);
      ids.roleId = roleRes.body.data.id as number;
      const userRes = await firstApp
        .httpRequest()
        .post('/api/users')
        .set(auth)
        .send({
          username: 'olduser',
          name: '旧用户',
          password: 'olduser-pass-1',
          roleIds: [ids.roleId],
        });
      expect(userRes.status).toBe(200);
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：sys_role_button 还原为 v1 结构（无 config_id 列），仅保留旧按钮定义授权行；
    // v1 自定义菜单按钮当时尚未生成按钮配置（由迁移补齐）
    await executeSql('DELETE FROM sys_role_button');
    await executeSql('DELETE FROM sys_menu_button WHERE owner_type = ? AND owner_id = ? AND button_id = ?', [
      'menu',
      ids.formMenuId,
      ids.legacyCustomId,
    ]);
    await executeSql('ALTER TABLE sys_role_button DROP COLUMN config_id');
    for (const buttonId of [ids.legacyAddId, ids.legacyCustomId]) {
      await executeSql(
        'INSERT INTO sys_role_button (role_id, button_id, created_at, updated_at) VALUES (?, ?, NOW(), NOW())',
        [ids.roleId, buttonId],
      );
    }
    const configsBefore = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu_button');

    // 第二次启动：补列 + 映射到按钮配置
    const secondApp = await bootTestApp();
    try {
      const columns = await queryRows<{ column_name: string }>(
        `SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_role_button'`,
      );
      expect(columns.map((column) => column.column_name.toLowerCase())).toContain('config_id');

      const links = await queryRows<{ role_id: number; button_id: number; config_id: number | null }>(
        'SELECT role_id, button_id, config_id FROM sys_role_button ORDER BY id',
      );
      expect(links).toHaveLength(2);
      for (const link of links) {
        expect(link.config_id).not.toBeNull();
        expect(Number(link.role_id)).toBe(ids.roleId);
      }
      // 启动迁移为旧表单/视图菜单补齐默认按钮配置（表单 3 + 视图 4），并为 v1 自定义菜单按钮补齐一条菜单按钮配置
      const configsAfter = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu_button');
      expect(Number(configsAfter[0].count)).toBe(Number(configsBefore[0].count) + 3 + 4 + 1);

      const { token: adminToken } = await loginAsAdmin(secondApp);
      const roleDetail = await secondApp
        .httpRequest()
        .get(`/api/roles/${ids.roleId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(roleDetail.status).toBe(200);
      const role = roleDetail.body.data as RoleItemBody;
      expect(role.buttonConfigIds).toHaveLength(2);
      expect(role.buttonIds).toContain(ids.legacyCustomId);

      const { token } = await loginAs(secondApp, 'olduser', 'olduser-pass-1');
      const me = await secondApp.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(me.status).toBe(200);
      expect((me.body.data as { buttonCodes: string[] }).buttonCodes).toEqual([
        `menu:${ids.viewMenuId}:add`,
        'legacy:export',
      ]);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：迁移幂等，不重复映射或重复创建配置
    const configsAfterSecond = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu_button');
    const linksAfterSecond = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_role_button');
    const thirdApp = await bootTestApp();
    try {
      const configsAfterThird = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu_button');
      const linksAfterThird = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_role_button');
      expect(Number(configsAfterThird[0].count)).toBe(Number(configsAfterSecond[0].count));
      expect(Number(linksAfterThird[0].count)).toBe(Number(linksAfterSecond[0].count));
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
