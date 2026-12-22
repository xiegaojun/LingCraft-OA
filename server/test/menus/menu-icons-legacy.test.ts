import { describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface MenuRow {
  id: number;
  name: string;
  icon: string;
  icon_type: string;
}

/**
 * 旧库兼容：旧版 sys_menu 无 icon_type 列，realm.sync 不会改已存在的表；
 * 启动钩子幂等补齐 icon_type（默认 text），旧数据经 API 读取缺省 iconType=text。
 */
describe('启动引导：旧库 sys_menu 幂等补齐图标类型列（Seam A）', () => {
  test('旧库缺少 icon_type 时启动自动补列（默认 text），旧菜单可正常读取与编辑', async () => {
    await resetTestDatabase();

    // 第一次启动建表并种子内置菜单，随后模拟旧库：删除 icon_type 列
    const firstApp = await bootTestApp();
    try {
      await executeSql('ALTER TABLE sys_menu DROP COLUMN icon_type');
      const columns = await queryRows<{ column_name: string }>(
        `SELECT COLUMN_NAME AS column_name
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_menu'`,
      );
      expect(columns.map((column) => column.column_name.toLowerCase())).not.toContain('icon_type');
    } finally {
      await closeTestApp(firstApp);
    }

    // 第二次启动：幂等补列 icon_type VARCHAR(16) NOT NULL DEFAULT 'text'
    const secondApp: MockApplication = await bootTestApp();
    try {
      const columns = await queryRows<{ column_name: string; column_default: string | null }>(
        `SELECT COLUMN_NAME AS column_name, COLUMN_DEFAULT AS column_default
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_menu' AND COLUMN_NAME = 'icon_type'`,
      );
      expect(columns).toHaveLength(1);
      expect(String(columns[0].column_default)).toBe('text');

      const menus = await queryRows<MenuRow>('SELECT id, name, icon, icon_type FROM sys_menu ORDER BY sort ASC');
      expect(menus).toHaveLength(14);
      for (const menu of menus) {
        expect(menu.icon_type).toBe('text');
      }

      // 旧菜单经 API 读取按 text 返回，并可编辑为 Element 图标
      const { token } = await loginAsAdmin(secondApp);
      const listRes = await secondApp
        .httpRequest()
        .get('/api/menus?pageSize=100')
        .set('Authorization', `Bearer ${token}`);
      expect(listRes.status).toBe(200);
      const list = (listRes.body.data as { list: Array<{ id: number; iconType: string; code: string | null }> }).list;
      expect(list.every((menu) => menu.iconType === 'text')).toBe(true);
      const appManage = list.find((menu) => menu.code === 'app-manage');
      expect(appManage).toBeTruthy();

      const updateRes = await secondApp
        .httpRequest()
        .put(`/api/menus/${appManage!.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ icon: 'Grid', iconType: 'element' });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data).toMatchObject({ icon: 'Grid', iconType: 'element' });
    } finally {
      await closeTestApp(secondApp);
    }
  });
});
