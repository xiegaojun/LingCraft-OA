import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface AdminRow {
  id: number;
  username: string;
  name: string;
  password_hash: string;
  status: string;
  is_builtin: number;
}

interface MenuRow {
  id: number;
  name: string;
  code: string;
  sort: number;
  is_builtin: number;
}

const SELECT_ADMIN = 'SELECT id, username, name, password_hash, status, is_builtin FROM sys_user WHERE username = ?';
const SELECT_MENUS = 'SELECT id, name, code, sort, is_builtin FROM sys_menu ORDER BY sort ASC, id ASC';

/**
 * 独立测试文件（独立进程）：同进程内不重复清库，仅模拟「关闭后再启动一次」。
 */
describe('启动引导：重复启动不重复种子（Seam A）', () => {
  test('空库第一次启动种子 admin 与 11 个内置菜单；第二次启动不重复种子且已有数据保持不变', async () => {
    await resetTestDatabase();

    // 第一次启动：空库 → 建表并种子 admin/123456 与 11 个内置菜单
    const firstApp = await bootTestApp();
    let adminAfterFirstBoot: AdminRow;
    let menusAfterFirstBoot: MenuRow[];
    try {
      const admins = await queryRows<AdminRow>(SELECT_ADMIN, ['admin']);
      expect(admins).toHaveLength(1);
      adminAfterFirstBoot = admins[0];

      menusAfterFirstBoot = await queryRows<MenuRow>(SELECT_MENUS);
      expect(menusAfterFirstBoot).toHaveLength(11);
    } finally {
      await closeTestApp(firstApp);
    }

    // 夹具：模拟管理员在两次启动之间修改了内置菜单的名称与排序（内置菜可改名/改排序）
    await executeSql("UPDATE sys_menu SET name = '应用管理（改）', sort = 999 WHERE code = 'app-manage'");

    // 第二次启动（模拟进程重启）：数据库保留，不再种子也不覆盖已有菜单
    const secondApp = await bootTestApp();
    try {
      const admins = await queryRows<AdminRow>(SELECT_ADMIN, ['admin']);
      expect(admins).toHaveLength(1);
      expect(Number(admins[0].id)).toBe(Number(adminAfterFirstBoot.id));
      expect(admins[0].password_hash).toBe(adminAfterFirstBoot.password_hash);
      expect(admins[0].name).toBe(adminAfterFirstBoot.name);
      expect(Number(admins[0].is_builtin)).toBe(1);

      const [{ total }] = await queryRows<{ total: number }>('SELECT COUNT(*) AS total FROM sys_user');
      expect(Number(total)).toBe(1);

      const menusAfterSecondBoot = await queryRows<MenuRow>(
        'SELECT id, name, code, sort, is_builtin FROM sys_menu ORDER BY id ASC',
      );
      expect(menusAfterSecondBoot).toHaveLength(11);
      const expectedById = [...menusAfterFirstBoot].sort((a, b) => Number(a.id) - Number(b.id));
      expect(menusAfterSecondBoot.map((menu) => Number(menu.id))).toEqual(expectedById.map((menu) => Number(menu.id)));
      const renamed = menusAfterSecondBoot.find((menu) => menu.code === 'app-manage');
      expect(renamed).toMatchObject({ name: '应用管理（改）', sort: 999 });
      expect(
        menusAfterSecondBoot
          .filter((menu) => menu.code !== 'app-manage')
          .every((menu) => expectedById.find((item) => item.code === menu.code)?.name === menu.name),
      ).toBe(true);

      // 重启后 admin/123456 仍可登录
      const res = await secondApp.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' });
      expect(res.status).toBe(200);
      expect(res.body.data.user).toMatchObject({ username: 'admin', isSuperAdmin: true });
    } finally {
      await closeTestApp(secondApp);
    }
  });
});
