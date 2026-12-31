import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface UserDeptRow {
  user_id: number;
  dept_id: number;
  is_primary: number;
}

/**
 * 独立测试文件（独立进程）：空库启动一次建表后关闭，模拟旧库（无 sys_user_dept、仅有 sys_user.dept_id），
 * 再启动两次验证启动迁移幂等。
 */
describe('启动引导：旧库 sys_user.dept_id 幂等迁移为用户-部门关系（Seam A）', () => {
  test('旧库启动迁移 sys_user.dept_id 到 sys_user_dept（主部门），重复启动不重复插入', async () => {
    await resetTestDatabase();

    // 第一次启动：建表 + 种子 admin/总部
    const firstApp = await bootTestApp();
    try {
      await firstApp.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' });
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：清空新关系表（旧数据仅有 sys_user.dept_id）
    const rootRows = await queryRows<{ id: number }>('SELECT id FROM sys_dept WHERE name = ? LIMIT 1', ['总部']);
    const rootDeptId = Number(rootRows[0].id);
    await executeSql('DELETE FROM sys_user_dept');
    await executeSql('DELETE FROM sys_dept_leader');
    // 模拟旧库缺列：sys_user 尚无 id_card / last_seen_at
    await executeSql('ALTER TABLE sys_user DROP COLUMN id_card, DROP COLUMN last_seen_at');
    const rootRowsAfter = await queryRows<{ id: number }>('SELECT id FROM sys_dept WHERE name = ? LIMIT 1', ['总部']);
    expect(Number(rootRowsAfter[0].id)).toBe(rootDeptId);
    // 模拟旧库部门负责人：仅有 sys_dept.leader_id，无 sys_dept_leader 关系
    const adminRows = await queryRows<{ id: number }>('SELECT id FROM sys_user WHERE username = ? LIMIT 1', ['admin']);
    const adminId = Number(adminRows[0].id);
    await executeSql('UPDATE sys_dept SET leader_id = ? WHERE id = ?', [adminId, rootDeptId]);
    await executeSql(
      `INSERT INTO sys_user (username, name, dept_id, password_hash, status, is_builtin, created_at, updated_at)
       SELECT 'legacy', '旧用户', ?, password_hash, 'enabled', 0, NOW(), NOW() FROM sys_user WHERE username = 'admin'`,
      [rootDeptId],
    );
    await executeSql(
      `INSERT INTO sys_user (username, name, dept_id, password_hash, status, is_builtin, created_at, updated_at)
       SELECT 'nodept', '无部门', NULL, password_hash, 'enabled', 0, NOW(), NOW() FROM sys_user WHERE username = 'admin'`,
    );

    // 第二次启动：realm.sync 重建表 + 启动迁移老数据
    const secondApp = await bootTestApp();
    try {
      const rows = await queryRows<UserDeptRow>(
        `SELECT ud.user_id, ud.dept_id, ud.is_primary
         FROM sys_user_dept ud JOIN sys_user u ON u.id = ud.user_id
         WHERE u.username IN ('admin', 'legacy') ORDER BY u.username ASC`,
      );
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => ({ deptId: Number(row.dept_id), isPrimary: Number(row.is_primary) }))).toEqual([
        { deptId: rootDeptId, isPrimary: 1 },
        { deptId: rootDeptId, isPrimary: 1 },
      ]);
      const nodept = await queryRows<UserDeptRow>(
        `SELECT ud.user_id, ud.dept_id, ud.is_primary FROM sys_user_dept ud
         JOIN sys_user u ON u.id = ud.user_id WHERE u.username = 'nodept'`,
      );
      expect(nodept).toHaveLength(0);

      // 旧库补齐 sys_user 新列（id_card / last_seen_at）
      const columns = await queryRows<{ column_name: string }>(
        `SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_user'`,
      );
      const columnNames = columns.map((column) => column.column_name.toLowerCase());
      expect(columnNames).toEqual(expect.arrayContaining(['id_card', 'last_seen_at']));

      // 旧库 sys_dept.leader_id 迁移为部门-负责人关系（幂等）
      const leaders = await queryRows<{ dept_id: number; user_id: number }>(
        'SELECT dept_id, user_id FROM sys_dept_leader ORDER BY id ASC',
      );
      expect(leaders.map((row) => ({ deptId: Number(row.dept_id), userId: Number(row.user_id) }))).toEqual([
        { deptId: rootDeptId, userId: adminId },
      ]);
      expect(adminId).toBeGreaterThan(0);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：幂等，不重复插入
    const thirdApp = await bootTestApp();
    try {
      const [{ total }] = await queryRows<{ total: number }>('SELECT COUNT(*) AS total FROM sys_user_dept');
      expect(Number(total)).toBe(2);
      const [{ leaderTotal }] = await queryRows<{ leaderTotal: number }>(
        'SELECT COUNT(*) AS leaderTotal FROM sys_dept_leader',
      );
      expect(Number(leaderTotal)).toBe(1);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
