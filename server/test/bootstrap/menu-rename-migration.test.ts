import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface MenuRow {
  id: number;
  name: string;
  code: string;
}

/**
 * 独立测试文件（独立进程）：验证启动迁移把旧默认名称「流程中心」更新为「工作台」。
 * 策略：仅当内置菜单 flow-center 的名称仍是旧默认「流程中心」时更新；管理员自定义过的名称保持不变。
 */
describe('启动引导：内置菜单改名迁移（流程中心 → 工作台）（Seam A）', () => {
  test('旧库默认名「流程中心」启动后更新为「工作台」；自定义名称保持不变；code 与 id 不变', async () => {
    await resetTestDatabase();

    // 第一次启动：空库种子流程中心为「工作台」
    const firstApp = await bootTestApp();
    let flowCenterId: number;
    try {
      const [menu] = await queryRows<MenuRow>('SELECT id, name, code FROM sys_menu WHERE code = ?', ['flow-center']);
      expect(menu).toMatchObject({ name: '工作台', code: 'flow-center' });
      flowCenterId = Number(menu.id);
    } finally {
      await closeTestApp(firstApp);
    }

    // 夹具：模拟旧库（升级前种子写的是旧默认名「流程中心」）
    await executeSql("UPDATE sys_menu SET name = '流程中心' WHERE code = 'flow-center'");

    // 第二次启动：旧默认名迁移为「工作台」，id/code 保持不变
    const secondApp = await bootTestApp();
    try {
      const [menu] = await queryRows<MenuRow>('SELECT id, name, code FROM sys_menu WHERE code = ?', ['flow-center']);
      expect(menu).toMatchObject({ name: '工作台', code: 'flow-center' });
      expect(Number(menu.id)).toBe(flowCenterId);
    } finally {
      await closeTestApp(secondApp);
    }

    // 夹具：模拟管理员自定义内置菜单名称（非旧默认名）
    await executeSql("UPDATE sys_menu SET name = '我的审批台' WHERE code = 'flow-center'");

    // 第三次启动：自定义名称保持不变（不覆盖用户改名）
    const thirdApp = await bootTestApp();
    try {
      const [menu] = await queryRows<MenuRow>('SELECT id, name, code FROM sys_menu WHERE code = ?', ['flow-center']);
      expect(menu).toMatchObject({ name: '我的审批台', code: 'flow-center' });
      expect(Number(menu.id)).toBe(flowCenterId);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
