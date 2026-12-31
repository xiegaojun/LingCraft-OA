import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashSync } from 'bcryptjs';
import mysql from 'mysql2/promise';
import { mm, type MockApplication } from '@eggjs/mock';

/** server/ 包根目录 */
export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Seam A / Seam B 使用的真实 MySQL 测试库，绝不触碰开发库或其它库 */
export const TEST_DB_NAME = process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test';

const connectionOptions = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || '123456',
  // MySQL 8+/9 caching_sha2_password：非 TLS 连接需显式允许获取服务端公钥
  allowPublicKeyRetrieval: true,
  // 与应用连接（config.default.ts）及业务表/测试库默认排序规则保持一致，避免 Collation mix（1267）
  charset: 'utf8mb4_unicode_ci',
};

function assertTestDatabase(name: string): void {
  // 与 scripts/reset-test-db.mjs 口径一致：*-test 后缀，或并行波次按票隔离库 lingcraft-oa-v<N>-t<NN>
  if (!/-test$/i.test(name) && !/^lingcraft-oa-v\d+-t\d+$/i.test(name)) {
    throw new Error(`[test-db] refusing to use non-test database "${name}"`);
  }
}

/** 清空测试库：删除 LingCraft-OA-test 中的全部表（可重复执行） */
export async function resetTestDatabase(): Promise<void> {
  assertTestDatabase(TEST_DB_NAME);
  const connection = await mysql.createConnection(connectionOptions);
  try {
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${TEST_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    await connection.query(`USE \`${TEST_DB_NAME}\``);
    // SHOW FULL TABLES 同时列出 VIEW：先 DROP VIEW 再 DROP TABLE（残留 VIEW 会让后续 mysqldump 报 1356）
    const [rows] = await connection.query('SHOW FULL TABLES');
    for (const row of rows as Record<string, string>[]) {
      const values = Object.values(row);
      const name = String(values[0]).replace(/`/g, '``');
      const isView = String(values[1] ?? '').toUpperCase() === 'VIEW';
      await connection.query(`DROP ${isView ? 'VIEW' : 'TABLE'} IF EXISTS \`${name}\``);
    }
  } finally {
    await connection.end();
  }
}

/** 直接查询测试库（仅用于夹具准备与观察持久化结果，业务断言通过 HTTP API 进行） */
export async function queryRows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  assertTestDatabase(TEST_DB_NAME);
  const connection = await mysql.createConnection({ ...connectionOptions, database: TEST_DB_NAME });
  try {
    const [rows] = await connection.query(sql, params);
    return rows as T[];
  } finally {
    await connection.end();
  }
}

/** 测试库元数据表集合（各表单/流程测试按需扩展）：其余表视为表单业务表，用例间清理 */
export const DEFAULT_METADATA_TABLES: ReadonlySet<string> = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
]);

/**
 * 清理业务表：DROP 测试库中不在 metadataTables 内的全部表（保留元数据表与种子数据）。
 * 表单用例 beforeEach 共用（各用例传入自己的 METADATA_TABLES 集合，如含 serial_counter）。
 */
export async function dropBusinessTables(metadataTables: ReadonlySet<string> = DEFAULT_METADATA_TABLES): Promise<void> {
  const tables = await queryRows<Record<string, string>>('SHOW TABLES');
  for (const row of tables) {
    const name = String(Object.values(row)[0]);
    if (!metadataTables.has(name)) {
      await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
    }
  }
}

/** 直接执行写语句（仅用于夹具准备/清理） */
export async function executeSql(sql: string, params: unknown[] = []): Promise<void> {
  assertTestDatabase(TEST_DB_NAME);
  const connection = await mysql.createConnection({ ...connectionOptions, database: TEST_DB_NAME });
  try {
    await connection.query(sql, params);
  } finally {
    await connection.end();
  }
}

/**
 * 启动真实 Egg 应用（不重置数据库；测试库配置由 config.unittest.ts 指定为 LingCraft-OA-test）。
 *
 * 约定：vitest 每个测试文件运行在独立进程中（fileParallelism: false + forks 隔离）。
 * 同一进程内 Leoric 模型类会在多次启动间缓存表结构状态，因此每个测试文件只应在文件开头
 * 调用一次 resetTestDatabase() / createTestApp()；「重复启动不重复种子」等需要二次启动的
 * 场景放在独立测试文件中，且二次启动前不重置数据库（和真实进程重启一致）。
 */
export async function bootTestApp(): Promise<MockApplication> {
  const app = mm.app({
    baseDir: SERVER_DIR,
    cache: false,
    coverage: false,
    clean: false,
  });
  await app.ready();
  return app;
}

/** 重置测试库后启动真实 Egg 应用（对应「空库启动」场景） */
export async function createTestApp(): Promise<MockApplication> {
  await resetTestDatabase();
  return bootTestApp();
}

export async function closeTestApp(app: MockApplication): Promise<void> {
  await app.close();
}

export interface InsertUserInput {
  username: string;
  password: string;
  name?: string;
  status?: 'enabled' | 'disabled';
  isBuiltin?: boolean;
}

/** 夹具：直接向 sys_user 插入一条用户（登录/鉴权测试用，如停用用户） */
export async function insertUser(input: InsertUserInput): Promise<number> {
  const passwordHash = hashSync(input.password, 10);
  await executeSql(
    `INSERT INTO sys_user (username, name, password_hash, status, is_builtin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
    [input.username, input.name ?? input.username, passwordHash, input.status ?? 'enabled', input.isBuiltin ? 1 : 0],
  );
  const rows = await queryRows<{ id: number }>('SELECT id FROM sys_user WHERE username = ?', [input.username]);
  return Number(rows[0].id);
}

/** 清理除内置账号（admin）以外的夹具用户 */
export async function deleteNonBuiltinUsers(): Promise<void> {
  await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
}

/**
 * 清理 RBAC 夹具：清空角色、角色-菜单/按钮授权、用户-角色关联，并删除非内置用户、非内置按钮与非内置菜单；
 * 保留 14 个内置菜单、admin、内置按钮定义（标准按钮 + 内置应用固定按钮定义）及其内置菜单固定按钮配置。
 */
export async function resetRbacFixtures(): Promise<void> {
  await executeSql('DELETE FROM sys_user_role');
  await executeSql('DELETE FROM sys_role_menu');
  await executeSql('DELETE FROM sys_role_button');
  await executeSql('DELETE FROM sys_role');
  await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
  await executeSql(
    `DELETE FROM sys_menu_button
     WHERE NOT (owner_type = 'menu' AND owner_id IN (SELECT id FROM sys_menu WHERE is_builtin = 1))`,
  );
  await executeSql('DELETE FROM sys_button WHERE NOT (builtin = 1 AND menu_id IS NULL)');
  await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
}

/**
 * 清理组织夹具：删除非内置用户与测试期间创建的部门，恢复种子「总部」为根部门，
 * 并让内置超管 admin 始终归属「总部」（清理用户-部门 / 部门-负责人关系后重建 admin 的主部门关系）。
 */
export async function resetOrgFixtures(): Promise<void> {
  await executeSql('DELETE FROM sys_user_dept');
  await executeSql('DELETE FROM sys_dept_leader');
  await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
  await executeSql('UPDATE sys_dept SET leader_id = NULL');
  await executeSql('DELETE FROM sys_dept WHERE name <> ?', ['总部']);
  const roots = await queryRows<{ id: number }>('SELECT id FROM sys_dept WHERE name = ? ORDER BY id ASC LIMIT 1', [
    '总部',
  ]);
  if (roots.length > 0) {
    const rootId = Number(roots[0].id);
    await executeSql('UPDATE sys_dept SET parent_id = NULL, sort = 10, leader_id = NULL WHERE id = ?', [rootId]);
    await executeSql('UPDATE sys_user SET dept_id = ? WHERE username = ?', [rootId, 'admin']);
    await executeSql(
      `INSERT INTO sys_user_dept (user_id, dept_id, is_primary, created_at, updated_at)
       SELECT id, ?, 1, NOW(), NOW() FROM sys_user WHERE username = ?`,
      [rootId, 'admin'],
    );
  }
}
