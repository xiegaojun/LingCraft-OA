import fs from 'node:fs/promises';
import path from 'node:path';
import { hashSync } from 'bcryptjs';
import { afterAll, describe, expect, test } from 'vitest';
import { SERVER_DIR, bootTestApp, closeTestApp, executeSql, resetTestDatabase } from '../helpers/database.ts';
import { loginAsAdmin } from '../helpers/auth.ts';

/** 在测试库准备无 PK/无自增/varchar 时间列的旧残缺表夹具（仅作启动夹具准备，断言均走 HTTP 接口） */
async function createBrokenFixture(): Promise<void> {
  await resetTestDatabase();
  await executeSql(`
    CREATE TABLE \`sys_user\` (
      \`id\` int NULL,
      \`username\` varchar(50) NULL,
      \`name\` varchar(50) NULL,
      \`password_hash\` varchar(64) NULL,
      \`status\` varchar(50) NULL,
      \`is_builtin\` int NULL,
      \`dept_id\` int NULL,
      \`created_at\` varchar(50) NULL,
      \`updated_at\` varchar(50) NULL,
      \`last_seen_at\` varchar(50) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `);
  await executeSql(`
    CREATE TABLE \`sys_dept\` (
      \`id\` int NULL,
      \`name\` varchar(64) NULL,
      \`parent_id\` int NULL,
      \`sort\` int NULL,
      \`leader_id\` int NULL,
      \`created_at\` varchar(50) NULL,
      \`updated_at\` varchar(50) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `);
  await executeSql(`
    CREATE TABLE \`sys_user_dept\` (
      \`id\` int NULL,
      \`user_id\` int NULL,
      \`dept_id\` int NULL,
      \`is_primary\` int NULL,
      \`created_at\` varchar(50) NULL,
      \`updated_at\` varchar(50) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `);

  const passwordHash = hashSync('123456', 10);
  const users: Array<[number, string, number | null]> = [
    [101, 'admin', 11],
    [102, 'u102', 99],
    [103, 'u103', null],
    [104, 'u104', 13],
    [105, 'u105', 11],
  ];
  for (const [id, username, deptId] of users) {
    await executeSql(
      `INSERT INTO sys_user (id, username, name, password_hash, status, is_builtin, dept_id, created_at, updated_at, last_seen_at)
       VALUES (?, ?, ?, ?, 'enabled', ?, ?, '16/12/2026 17:08:22', '2026-12-22 21:36:10.026', '')`,
      [id, username, username, passwordHash, id === 101 ? 1 : 0, deptId],
    );
  }
  for (const [id, name] of [
    [11, '总部'],
    [12, '研发部'],
    [13, '市场部'],
  ]) {
    await executeSql(
      `INSERT INTO sys_dept (id, name, parent_id, sort, leader_id, created_at, updated_at)
       VALUES (?, ?, NULL, ?, NULL, '05/01/2025 08:09:10', '2026-01-02T03:04:05.006Z')`,
      [id, name, id],
    );
  }

  const relations: Array<[number, number, number, number]> = [
    [1001, 101, 11, 1],
    [1002, 101, 12, 0],
    [1003, 101, 12, 1],
    [1004, 102, 12, 1],
    [1005, 102, 13, 1],
  ];
  for (const [id, userId, deptId, isPrimary] of relations) {
    await executeSql(
      `INSERT INTO sys_user_dept (id, user_id, dept_id, is_primary, created_at, updated_at)
       VALUES (?, ?, ?, ?, '16/12/2026 17:08:22', '')`,
      [id, userId, deptId, isPrimary],
    );
  }
}

describe('核心表启动安全网治理后的 HTTP 接口行为（Seam A）', () => {
  let tempBackupRoot = '';

  afterAll(async () => {
    await resetTestDatabase();
    if (tempBackupRoot) {
      await fs.rm(tempBackupRoot, { recursive: true, force: true });
    }
  });

  test('Egg willReady 自动备份并治理残缺表：原 ID 数据可读、登录与增删用户接口正常且自增主键可用', async () => {
    await createBrokenFixture();
    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    await fs.mkdir(cacheRoot, { recursive: true });
    tempBackupRoot = await fs.mkdtemp(path.join(cacheRoot, 'lingcraft-schema-http-test-'));

    const app = await bootTestApp();
    try {
      // 治理后 admin 原密码可正常登录并调用受保护接口
      const { token } = await loginAsAdmin(app);
      const auth = <T extends { set(field: string, value: string): T }>(req: T): T =>
        req.set('Authorization', `Bearer ${token}`);

      const listRes = await auth(app.httpRequest().get('/api/users?pageSize=100'));
      expect(listRes.status).toBe(200);
      expect(listRes.body.code).toBe(0);
      const users = listRes.body.data.list as Array<{
        id: number;
        username: string;
        primaryDeptId: number | null;
      }>;
      expect(users.map((u) => u.id).sort((a, b) => a - b)).toEqual([101, 102, 103, 104, 105]);
      expect(users.find((u) => u.id === 101)?.username).toBe('admin');
      expect(users.find((u) => u.id === 102)?.primaryDeptId).toBe(12);

      // 自增 PK 与时间列治理完成后可经 HTTP 新增用户（新自增 ID 大于保留的最大旧 ID 105）
      const createRes = await auth(app.httpRequest().post('/api/users')).send({
        username: 'after_boot_harden',
        name: '治理后新用户',
        password: 'harden-pass-123',
      });
      expect(createRes.status).toBe(200);
      const createdId = Number(createRes.body.data.id);
      expect(createdId).toBeGreaterThan(105);

      const detailRes = await auth(app.httpRequest().get(`/api/users/${createdId}`));
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.username).toBe('after_boot_harden');

      const deleteRes = await auth(app.httpRequest().delete(`/api/users/${createdId}`));
      expect(deleteRes.status).toBe(200);
    } finally {
      await closeTestApp(app);
    }
  });
});
