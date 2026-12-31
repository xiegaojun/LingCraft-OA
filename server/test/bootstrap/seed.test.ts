import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { bootTestApp, closeTestApp, queryRows, resetTestDatabase, TEST_DB_NAME } from '../helpers/database.ts';

interface SysUserRow {
  id: number;
  username: string;
  name: string;
  password_hash: string;
  status: string;
  is_builtin: number;
}

const SYS_USER_COLUMNS = [
  'id',
  'username',
  'name',
  'password_hash',
  'status',
  'is_builtin',
  'created_at',
  'updated_at',
];

describe('启动引导：空库自动建表与种子（Seam A）', () => {
  let app: MockApplication;

  beforeAll(async () => {
    await resetTestDatabase();
    app = await bootTestApp();
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  test('空库启动自动创建 sys_user 并种子 admin/123456（bcryptjs 哈希、内置超管）', async () => {
    const columns = await queryRows<{ column_name: string }>(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_user'`,
    );
    expect(columns.map((column) => column.column_name.toLowerCase())).toEqual(expect.arrayContaining(SYS_USER_COLUMNS));

    const users = await queryRows<SysUserRow>(
      'SELECT id, username, name, password_hash, status, is_builtin FROM sys_user',
    );
    expect(users).toHaveLength(1);
    const admin = users[0];
    expect(admin.username).toBe('admin');
    expect(admin.status).toBe('enabled');
    expect(Number(admin.is_builtin)).toBe(1);
    // 密码以 bcryptjs 哈希存储，不是明文
    expect(admin.password_hash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(admin.password_hash).not.toContain('123456');

    // 通过真实 HTTP 接口确认种子账号可登录且为内置超管
    const res = await app.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ username: 'admin', isSuperAdmin: true });
  });

  test('空库启动自动创建 sys_menu 并种子 14 个内置菜单（字段完整、按排序值排列；不含按钮管理、含回收站与发布管理）', async () => {
    const columns = await queryRows<{ column_name: string }>(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_menu'`,
    );
    expect(columns.map((column) => column.column_name.toLowerCase())).toEqual(
      expect.arrayContaining([
        'id',
        'name',
        'icon',
        'sort',
        'content_type',
        'target',
        'code',
        'is_builtin',
        'created_at',
        'updated_at',
      ]),
    );

    const menus = await queryRows<{
      name: string;
      icon: string;
      sort: number;
      content_type: string;
      code: string;
      is_builtin: number;
    }>('SELECT name, icon, sort, content_type, code, is_builtin FROM sys_menu ORDER BY sort ASC, id ASC');
    expect(menus.map((menu) => menu.name)).toEqual([
      '应用管理',
      '用户管理',
      '组织架构',
      '角色管理',
      '发布管理',
      '个人中心',
      '表单设计',
      '视图设计',
      '流程设计',
      '看板设计',
      '工作台',
      '文件管理',
      '设置',
      '回收站',
    ]);
    for (const menu of menus) {
      expect(Number(menu.is_builtin)).toBe(1);
      expect(menu.content_type).toBe('builtin');
      expect(menu.icon).toBeTruthy();
      expect(menu.code).toBeTruthy();
    }
    expect(new Set(menus.map((menu) => menu.code)).size).toBe(14);
    const sorts = menus.map((menu) => Number(menu.sort));
    expect([...sorts].sort((a, b) => a - b)).toEqual(sorts);
  });

  test('空库启动自动创建 sys_button 表（按钮元数据表）', async () => {
    const columns = await queryRows<{ column_name: string }>(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_button'`,
    );
    expect(columns.map((column) => column.column_name.toLowerCase())).toEqual(
      expect.arrayContaining(['id', 'menu_id', 'name', 'code', 'is_default', 'created_at', 'updated_at']),
    );
  });

  test('测试环境连接的是独立测试库（MYSQL_DATABASE_TEST 配置，默认 LingCraft-OA-test），而非开发库', async () => {
    expect(app.config.orm.database.toLowerCase()).toBe(TEST_DB_NAME.toLowerCase());
    const [row] = await queryRows<{ db: string }>('SELECT DATABASE() AS db');
    expect(row.db.toLowerCase()).toBe(TEST_DB_NAME.toLowerCase());
    // 与 server/test/helpers/database.ts 守卫同口径：*-test 后缀或并行波次按票隔离库
    expect(TEST_DB_NAME.toLowerCase()).toMatch(/-test$|^lingcraft-oa-v\d+-t\d+$/);
  });
});
