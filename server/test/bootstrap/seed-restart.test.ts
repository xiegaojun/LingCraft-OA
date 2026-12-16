import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface AdminRow {
  id: number;
  username: string;
  name: string;
  password_hash: string;
  status: string;
  is_builtin: number;
}

const SELECT_ADMIN = 'SELECT id, username, name, password_hash, status, is_builtin FROM sys_user WHERE username = ?';

/**
 * 独立测试文件（独立进程）：同进程内不重复清库，仅模拟「关闭后再启动一次」。
 */
describe('启动引导：重复启动不重复种子（Seam A）', () => {
  test('空库第一次启动种子 admin；第二次启动不重复种子且已有 admin 保持不变', async () => {
    await resetTestDatabase();

    // 第一次启动：空库 → 建表并种子 admin/123456
    const firstApp = await bootTestApp();
    let adminAfterFirstBoot: AdminRow;
    try {
      const admins = await queryRows<AdminRow>(SELECT_ADMIN, ['admin']);
      expect(admins).toHaveLength(1);
      adminAfterFirstBoot = admins[0];
    } finally {
      await closeTestApp(firstApp);
    }

    // 第二次启动（模拟进程重启）：数据库保留，不再种子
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

      // 重启后 admin/123456 仍可登录
      const res = await secondApp.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' });
      expect(res.status).toBe(200);
      expect(res.body.data.user).toMatchObject({ username: 'admin', isSuperAdmin: true });
    } finally {
      await closeTestApp(secondApp);
    }
  });
});
