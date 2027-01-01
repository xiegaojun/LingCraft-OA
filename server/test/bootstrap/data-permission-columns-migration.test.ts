import { describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

type MockApp = Awaited<ReturnType<typeof bootTestApp>>;

const DATA_PERMISSION_TABLES = ['sys_user', 'sys_role', 'sys_dept'] as const;

interface ColumnMeta {
  isNullable: string;
  columnDefault: unknown;
}

/** 查询三张元数据表的 data_permission 列元数据（不存在时该表无条目） */
async function readDataPermissionColumns(): Promise<Map<string, ColumnMeta>> {
  const result = new Map<string, ColumnMeta>();
  for (const table of DATA_PERMISSION_TABLES) {
    const rows = await queryRows<{ column_name: string; is_nullable: string; column_default: unknown }>(
      `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable, COLUMN_DEFAULT AS column_default
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'data_permission'`,
      [table],
    );
    if (rows.length > 0) {
      result.set(table, { isNullable: rows[0].is_nullable, columnDefault: rows[0].column_default });
    }
  }
  return result;
}

function expectDefaultZeroColumn(meta: ColumnMeta | undefined): void {
  expect(meta).toBeDefined();
  expect(String(meta!.isNullable).toUpperCase()).toBe('NO');
  expect(String(meta!.columnDefault)).toBe('0');
}

/**
 * 独立测试文件（独立进程）：新库启动即有 data_permission 列；旧库（三张表缺该列）二次启动幂等补列、
 * 保留既有数据且默认 0；三次启动不重复加列、不改写已有配置值。
 */
describe('启动引导：数据权限开关列迁移（Seam A）', () => {
  test('新库建表带列默认 0；旧库补列幂等且不破坏既有数据', async () => {
    await resetTestDatabase();

    let roleId!: number;
    let userId!: number;
    let deptId!: number;
    let adminId!: number;

    // 第一次启动（新库）：模型自动建表，三张表均存在 data_permission NOT NULL DEFAULT 0
    const firstApp: MockApp = await bootTestApp();
    try {
      const columns = await readDataPermissionColumns();
      for (const table of DATA_PERMISSION_TABLES) {
        expectDefaultZeroColumn(columns.get(table));
      }

      const login = await loginAsAdmin(firstApp);
      adminId = login.body.data.user.id;
      const auth = { Authorization: `Bearer ${login.token}` };

      const roleRes = await firstApp.httpRequest().post('/api/roles').set(auth).send({ name: '旧库角色' });
      expect(roleRes.status).toBe(200);
      roleId = roleRes.body.data.id as number;

      const deptRes = await firstApp
        .httpRequest()
        .post('/api/depts')
        .set(auth)
        .send({ name: '旧库部门', parentId: null, sort: 20 });
      expect(deptRes.status).toBe(200);
      deptId = deptRes.body.data.id as number;

      const userRes = await firstApp
        .httpRequest()
        .post('/api/users')
        .set(auth)
        .send({ username: 'legacyuser', name: '旧库用户', password: 'legacy-123', deptId });
      expect(userRes.status).toBe(200);
      userId = userRes.body.data.id as number;
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：移除三张表的 data_permission 列（既有数据保留）
    for (const table of DATA_PERMISSION_TABLES) {
      await executeSql(`ALTER TABLE \`${table}\` DROP COLUMN \`data_permission\``);
    }
    expect((await readDataPermissionColumns()).size).toBe(0);

    // 第二次启动：幂等补列，既有数据保留且默认关闭
    const secondApp: MockApp = await bootTestApp();
    try {
      const columns = await readDataPermissionColumns();
      for (const table of DATA_PERMISSION_TABLES) {
        expectDefaultZeroColumn(columns.get(table));
      }
      const users = await queryRows<{ id: number; data_permission: number }>(
        'SELECT id, data_permission FROM `sys_user` WHERE id IN (?, ?) ORDER BY id ASC',
        [adminId, userId],
      );
      expect(users.map((row) => Number(row.id))).toEqual([adminId, userId].sort((a, b) => a - b));
      expect(users.every((row) => Number(row.data_permission) === 0)).toBe(true);

      const roles = await queryRows<{ id: number; name: string; data_permission: number }>(
        'SELECT id, name, data_permission FROM `sys_role` WHERE id = ?',
        [roleId],
      );
      expect(roles[0]).toMatchObject({ name: '旧库角色' });
      expect(Number(roles[0].data_permission)).toBe(0);

      const depts = await queryRows<{ id: number; name: string; data_permission: number }>(
        'SELECT id, name, data_permission FROM `sys_dept` WHERE id = ?',
        [deptId],
      );
      expect(depts[0]).toMatchObject({ name: '旧库部门' });
      expect(Number(depts[0].data_permission)).toBe(0);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：既有配置值保持不变（迁移不重写数据），列定义仍为默认 0
    await executeSql('UPDATE `sys_role` SET `data_permission` = 1 WHERE `id` = ?', [roleId]);
    const thirdApp: MockApp = await bootTestApp();
    try {
      const columns = await readDataPermissionColumns();
      for (const table of DATA_PERMISSION_TABLES) {
        expectDefaultZeroColumn(columns.get(table));
      }
      const roles = await queryRows<{ data_permission: number }>(
        'SELECT data_permission FROM `sys_role` WHERE id = ?',
        [roleId],
      );
      expect(Number(roles[0].data_permission)).toBe(1);
    } finally {
      await closeTestApp(thirdApp);
    }
  }, 180_000);
});
