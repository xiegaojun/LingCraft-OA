import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface MenuRow {
  id: number;
  name: string;
  icon: string;
  icon_type: string;
  code: string;
}

/**
 * 独立测试文件（独立进程）：验证启动迁移把旧默认 emoji/Element 图标种子升级为扁平彩色 SVG 图标（票 #76）。
 * 策略：仅当内置菜单图标仍等于旧默认种子时更新为 iconType=svg 新图标；管理员自定义过的图标保持不变；
 * 迁移幂等（升级后图标为 svg 键，不再匹配旧默认值，重复启动不再改写），id/code 不变。
 */
describe('启动引导：内置菜单图标迁移（旧 emoji/Element 种子 → 扁平彩色 SVG）（Seam A）', () => {
  test('旧默认 emoji/Element 图标启动后升级为 svg；自定义图标保持不变；重复启动幂等；id/code 不变', async () => {
    await resetTestDatabase();

    // 第一次启动：空库种子内置菜单为扁平彩色 svg 图标
    const firstApp = await bootTestApp();
    let appManageId: number;
    let releaseId: number;
    let userManageId: number;
    try {
      const rows = await queryRows<MenuRow>(
        'SELECT id, name, icon, icon_type, code FROM sys_menu WHERE code IN (?, ?, ?)',
        ['app-manage', 'release-manage', 'user-manage'],
      );
      const appManage = rows.find((row) => row.code === 'app-manage')!;
      const release = rows.find((row) => row.code === 'release-manage')!;
      const userManage = rows.find((row) => row.code === 'user-manage')!;
      expect(appManage).toMatchObject({ icon: 'app', icon_type: 'svg' });
      expect(release).toMatchObject({ icon: 'release', icon_type: 'svg' });
      expect(userManage).toMatchObject({ icon: 'user', icon_type: 'svg' });
      appManageId = Number(appManage.id);
      releaseId = Number(release.id);
      userManageId = Number(userManage.id);
    } finally {
      await closeTestApp(firstApp);
    }

    // 夹具：模拟旧库（升级前种子写的是旧默认 emoji / Element 图标）
    await executeSql("UPDATE sys_menu SET icon = '🧩', icon_type = 'text' WHERE code = 'app-manage'");
    await executeSql("UPDATE sys_menu SET icon = 'Promotion', icon_type = 'element' WHERE code = 'release-manage'");
    await executeSql("UPDATE sys_menu SET icon = '⚙️', icon_type = 'text' WHERE code = 'settings'");
    // 夹具：模拟管理员自定义内置菜单图标（非旧默认值）
    await executeSql("UPDATE sys_menu SET icon = '🌟', icon_type = 'text' WHERE code = 'user-manage'");

    // 第二次启动：旧默认图标迁移为 svg，自定义图标保持不变，id/code 不变
    const secondApp = await bootTestApp();
    try {
      const rows = await queryRows<MenuRow>(
        'SELECT id, name, icon, icon_type, code FROM sys_menu WHERE code IN (?, ?, ?, ?)',
        ['app-manage', 'release-manage', 'settings', 'user-manage'],
      );
      const appManage = rows.find((row) => row.code === 'app-manage')!;
      const release = rows.find((row) => row.code === 'release-manage')!;
      const settings = rows.find((row) => row.code === 'settings')!;
      const userManage = rows.find((row) => row.code === 'user-manage')!;
      expect(appManage).toMatchObject({ icon: 'app', icon_type: 'svg' });
      expect(Number(appManage.id)).toBe(appManageId);
      expect(release).toMatchObject({ icon: 'release', icon_type: 'svg' });
      expect(Number(release.id)).toBe(releaseId);
      expect(settings).toMatchObject({ icon: 'setting', icon_type: 'svg' });
      // 自定义图标不被覆盖
      expect(userManage).toMatchObject({ icon: '🌟', icon_type: 'text' });
      expect(Number(userManage.id)).toBe(userManageId);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：迁移幂等（已是 svg 不再改写），自定义图标仍保持不变
    const thirdApp = await bootTestApp();
    try {
      const rows = await queryRows<MenuRow>('SELECT id, icon, icon_type, code FROM sys_menu WHERE code IN (?, ?, ?)', [
        'app-manage',
        'release-manage',
        'user-manage',
      ]);
      const appManage = rows.find((row) => row.code === 'app-manage')!;
      const release = rows.find((row) => row.code === 'release-manage')!;
      const userManage = rows.find((row) => row.code === 'user-manage')!;
      expect(appManage).toMatchObject({ icon: 'app', icon_type: 'svg' });
      expect(release).toMatchObject({ icon: 'release', icon_type: 'svg' });
      expect(userManage).toMatchObject({ icon: '🌟', icon_type: 'text' });
      // 全部 14 个内置菜单：除自定义的 user-manage 外均为 svg
      const all = await queryRows<MenuRow>('SELECT icon_type, code FROM sys_menu WHERE is_builtin = 1');
      expect(all).toHaveLength(14);
      for (const menu of all) {
        if (menu.code === 'user-manage') {
          expect(menu.icon_type).toBe('text');
        } else {
          expect(menu.icon_type).toBe('svg');
        }
      }
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
