import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { hashSync } from 'bcryptjs';
import {
  SERVER_DIR,
  bootTestApp,
  closeTestApp,
  executeSql,
  queryRows,
  resetTestDatabase,
} from '../helpers/database.ts';
import { isCoreSchemaBroken, rotateSchemaBackups } from '../../app/lib/schema_hardening.ts';
import { loginAsAdmin } from '../helpers/auth.ts';

const CLI_PATH = path.join(SERVER_DIR, 'scripts', 'harden-schema.mjs');
const TEST_DB = 'LingCraft-OA-test';

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: SERVER_DIR,
      env: { ...process.env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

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

async function columnInfo(table: string, column: string) {
  const rows = await queryRows<{
    dataType: string;
    columnType: string;
    extra: string;
    columnKey: string;
    charLength: number | null;
  }>(
    `SELECT DATA_TYPE AS dataType, COLUMN_TYPE AS columnType, EXTRA AS extra, COLUMN_KEY AS columnKey,
            CHARACTER_MAXIMUM_LENGTH AS charLength
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  return rows[0];
}

async function indexColumnLists(table: string): Promise<Array<{ unique: boolean; columns: string[] }>> {
  const rows = await queryRows<{ indexName: string; nonUnique: number; columnName: string }>(
    `SELECT INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique, COLUMN_NAME AS columnName
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
     ORDER BY INDEX_NAME ASC, SEQ_IN_INDEX ASC`,
    [table],
  );
  const grouped = new Map<string, { unique: boolean; columns: string[] }>();
  for (const row of rows) {
    const entry = grouped.get(row.indexName) ?? { unique: Number(row.nonUnique) === 0, columns: [] };
    entry.columns.push(row.columnName);
    grouped.set(row.indexName, entry);
  }
  return [...grouped.values()];
}

describe('核心表物理结构治理：CLI 预检与备份后治理（Seam A）', () => {
  let tempBackupRoot = '';
  let backupDir = '';

  beforeEach(async () => {
    if (!tempBackupRoot) {
      const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
      await fs.mkdir(cacheRoot, { recursive: true });
      tempBackupRoot = await fs.mkdtemp(path.join(cacheRoot, 'lingcraft-schema-test-'));
    }
    backupDir = path.join(tempBackupRoot, `case-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    await createBrokenFixture();
  });

  async function sqlFilesIn(dir: string): Promise<string[]> {
    try {
      return (await fs.readdir(dir)).filter((name) => name.endsWith('.sql'));
    } catch {
      return [];
    }
  }

  afterAll(async () => {
    await resetTestDatabase();
    if (tempBackupRoot) {
      await fs.rm(tempBackupRoot, { recursive: true, force: true });
    }
  });

  test('1. --check 只读识别缺 PK、非自增、重复关系与待转换时间列，退出码为 0 且不修改数据', async () => {
    const result = await runCli(['--check', '--database', TEST_DB]);
    expect(result.code).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.database).toBe(TEST_DB);
    expect(report.tables.sys_user.hasPrimaryKey).toBe(false);
    expect(report.tables.sys_user.idAutoIncrement).toBe(false);
    expect(report.tables.sys_user.idColumnType).toBe('int');
    expect(report.tables.sys_user.columns.created_at.dataType).toBe('varchar');
    expect(report.tables.sys_user_dept.duplicateRelationExtraRows).toBe(1);
    expect(report.tables.sys_user_dept.multiPrimaryUserCount).toBe(2);
    expect(report.invalidTimestamps).toEqual([]);
    expect(report.hasHardErrors).toBe(false);

    // --check 不做任何修改
    const idCol = await columnInfo('sys_user', 'id');
    expect(idCol.columnType).toBe('int');
    expect(idCol.columnKey).toBe('');
    const users = await queryRows<{ total: number }>('SELECT COUNT(*) AS total FROM sys_user');
    expect(Number(users[0].total)).toBe(5);
  });

  test('2. --apply 缺少或不匹配 --confirm-database 时拒绝执行且不改库、不生成备份', async () => {
    const missing = await runCli(['--apply', '--database', TEST_DB, '--backup-dir', backupDir]);
    expect(missing.code).not.toBe(0);

    const mismatched = await runCli([
      '--apply',
      '--database',
      TEST_DB,
      '--confirm-database',
      'LingCraft-OA',
      '--backup-dir',
      backupDir,
    ]);
    expect(mismatched.code).not.toBe(0);

    const idCol = await columnInfo('sys_user', 'id');
    expect(idCol.columnType).toBe('int');
    const relations = await queryRows<{ total: number }>('SELECT COUNT(*) AS total FROM sys_user_dept');
    expect(Number(relations[0].total)).toBe(5);
    await expect(fs.access(backupDir)).rejects.toThrow();
  });

  test('3. --apply 先备份再治理：保留原 ID/行数、PK/自增/索引/时间/密码列/collation 修复正确且幂等', async () => {
    // 额外两例：dept_id 指向非主部门时仍取最小主部门 ID；0 主部门时从既有部门关系提升
    await executeSql(
      `INSERT INTO sys_user (id, username, name, password_hash, status, is_builtin, dept_id, created_at, updated_at, last_seen_at)
       VALUES (106, 'u106', 'u106', 'hash', 'enabled', 0, 11, NOW(), NOW(), NULL),
              (107, 'u107', 'u107', 'hash', 'enabled', 0, 12, NOW(), NOW(), NULL)`,
    );
    for (const [id, userId, deptId, isPrimary] of [
      [1006, 106, 12, 1],
      [1007, 106, 13, 1],
      [1008, 107, 12, 0],
      [1009, 107, 13, 0],
    ]) {
      await executeSql(
        `INSERT INTO sys_user_dept (id, user_id, dept_id, is_primary, created_at, updated_at)
         VALUES (?, ?, ?, ?, NOW(), NOW())`,
        [id, userId, deptId, isPrimary],
      );
    }
    const args = ['--apply', '--database', TEST_DB, '--confirm-database', TEST_DB, '--backup-dir', backupDir];
    const first = await runCli(args);
    expect(first.code, first.stderr || first.stdout).toBe(0);

    // 备份文件生成且非空、含建表与数据
    const files = (await fs.readdir(backupDir)).filter((file) => file.endsWith('.sql'));
    expect(files).toHaveLength(1);
    const backupPath = path.join(backupDir, files[0]);
    const stat = await fs.stat(backupPath);
    expect(stat.size).toBeGreaterThan(0);
    const backupContent = await fs.readFile(backupPath, 'utf8');
    expect(backupContent).toContain('CREATE TABLE');
    expect(backupContent).toContain('u102');

    // id 转 BIGINT AUTO_INCREMENT PRIMARY KEY
    for (const table of ['sys_user', 'sys_dept', 'sys_user_dept']) {
      const idCol = await columnInfo(table, 'id');
      expect(idCol.dataType).toBe('bigint');
      expect(idCol.extra).toContain('auto_increment');
      expect(idCol.columnKey).toBe('PRI');
    }

    // 时间列转 datetime 且语义一致、空串 last_seen_at 变 NULL、password_hash 255
    for (const [table, col] of [
      ['sys_user', 'created_at'],
      ['sys_user', 'updated_at'],
      ['sys_user', 'last_seen_at'],
      ['sys_dept', 'created_at'],
      ['sys_user_dept', 'created_at'],
    ]) {
      const info = await columnInfo(table, col);
      expect(info.dataType).toBe('datetime');
    }
    const passwordCol = await columnInfo('sys_user', 'password_hash');
    expect(Number(passwordCol.charLength)).toBe(255);

    const adminTime = await queryRows<{ createdAt: string; updatedAt: string; lastSeenAt: string | null }>(
      `SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
              DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
              last_seen_at AS lastSeenAt
       FROM sys_user WHERE id = 101`,
    );
    expect(adminTime[0].createdAt).toBe('2026-12-16 17:08:22');
    expect(adminTime[0].updatedAt).toBe('2026-12-22 21:36:10');
    expect(adminTime[0].lastSeenAt).toBeNull();

    // collation 统一 utf8mb4_unicode_ci
    const collations = await queryRows<{ tableCollation: string }>(
      `SELECT TABLE_COLLATION AS tableCollation FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_user'`,
    );
    expect(collations[0].tableCollation).toBe('utf8mb4_unicode_ci');

    // 索引补齐（按有序列组合）
    const userIndexes = await indexColumnLists('sys_user');
    expect(userIndexes).toEqual(
      expect.arrayContaining([
        { unique: true, columns: ['username'] },
        { unique: false, columns: ['status', 'id'] },
        { unique: false, columns: ['dept_id'] },
      ]),
    );
    const relationIndexes = await indexColumnLists('sys_user_dept');
    expect(relationIndexes).toEqual(
      expect.arrayContaining([
        { unique: true, columns: ['user_id', 'dept_id'] },
        { unique: false, columns: ['dept_id', 'user_id'] },
      ]),
    );

    // 原 ID 与行数保持，完全重复关系去重且主部门规则正确
    const userIds = await queryRows<{ id: number }>('SELECT id FROM sys_user ORDER BY id');
    expect(userIds.map((row) => Number(row.id))).toEqual([101, 102, 103, 104, 105, 106, 107]);
    const deptIds = await queryRows<{ id: number }>('SELECT id FROM sys_dept ORDER BY id');
    expect(deptIds.map((row) => Number(row.id))).toEqual([11, 12, 13]);
    const relRows = await queryRows<{ id: number; user_id: number; dept_id: number; is_primary: number }>(
      'SELECT id, user_id, dept_id, is_primary FROM sys_user_dept ORDER BY id',
    );
    expect(relRows.map((row) => Number(row.id))).toEqual([1001, 1002, 1004, 1005, 1006, 1007, 1008, 1009]);
    expect(relRows.map((row) => [Number(row.user_id), Number(row.dept_id), Number(row.is_primary)])).toEqual([
      [101, 11, 1],
      [101, 12, 0],
      [102, 12, 1],
      [102, 13, 0],
      [106, 12, 1],
      [106, 13, 0],
      [107, 12, 1],
      [107, 13, 0],
    ]);
    const user106 = await queryRows<{ dept_id: number }>('SELECT dept_id FROM sys_user WHERE id = 106');
    expect(Number(user106[0].dept_id)).toBe(12); // 忽略旧 dept_id=11，取最小主部门 12
    const user107 = await queryRows<{ dept_id: number }>('SELECT dept_id FROM sys_user WHERE id = 107');
    expect(Number(user107[0].dept_id)).toBe(12); // 0 主部门按 sys_user.dept_id 提升
    const user102 = await queryRows<{ dept_id: number }>('SELECT dept_id FROM sys_user WHERE id = 102');
    expect(Number(user102[0].dept_id)).toBe(12);

    // 自增下界 > 现存最大 id（后续插入不冲突）
    await executeSql(
      `INSERT INTO sys_user (username, name, password_hash, status, is_builtin, created_at, updated_at)
       VALUES ('after_harden', '治理后新用户', 'hash', 'enabled', 0, NOW(), NOW())`,
    );
    const newUser = await queryRows<{ id: number }>(`SELECT id FROM sys_user WHERE username = 'after_harden'`);
    expect(Number(newUser[0].id)).toBeGreaterThan(107);

    // 再次执行幂等成功、行数不变
    const second = await runCli(args);
    expect(second.code, second.stderr || second.stdout).toBe(0);
    const relCount = await queryRows<{ total: number }>('SELECT COUNT(*) AS total FROM sys_user_dept');
    expect(Number(relCount[0].total)).toBe(8);
  });

  test('4. 硬错误（重复 username / 非法时间字符串）预检即中止：非 0 退出、列出明细、不执行修改', async () => {
    await executeSql(
      `INSERT INTO sys_user (id, username, name, password_hash, status, is_builtin, created_at, updated_at)
       VALUES (201, 'u102', '重复账号', 'hash', 'enabled', 0, NOW(), NOW())`,
    );
    const dupUser = await runCli([
      '--apply',
      '--database',
      TEST_DB,
      '--confirm-database',
      TEST_DB,
      '--backup-dir',
      backupDir,
    ]);
    expect(dupUser.code).not.toBe(0);
    expect(`${dupUser.stdout}\n${dupUser.stderr}`).toContain('u102');
    expect((await columnInfo('sys_user', 'id')).columnType).toBe('int');
    const afterDup = await queryRows<{ total: number }>('SELECT COUNT(*) AS total FROM sys_user');
    expect(Number(afterDup[0].total)).toBe(6);
    expect(await sqlFilesIn(backupDir)).toHaveLength(0);

    // 去掉重复 username，改测不可解析时间字符串
    await executeSql('DELETE FROM sys_user WHERE id = 201');
    await executeSql(`UPDATE sys_user SET created_at = 'not-a-date' WHERE id = 103`);
    const badTime = await runCli([
      '--apply',
      '--database',
      TEST_DB,
      '--confirm-database',
      TEST_DB,
      '--backup-dir',
      backupDir,
    ]);
    expect(badTime.code).not.toBe(0);
    expect(`${badTime.stdout}\n${badTime.stderr}`).toContain('not-a-date');
    expect((await columnInfo('sys_user', 'id')).columnType).toBe('int');
    const createdAtCol = await columnInfo('sys_user', 'created_at');
    expect(createdAtCol.dataType).toBe('varchar');
    const badTimeRows = await queryRows<{ total: number }>(`SELECT COUNT(*) AS total FROM sys_user`);
    expect(Number(badTimeRows[0].total)).toBe(5);
    expect(await sqlFilesIn(backupDir)).toHaveLength(0);
    const backupTables = await queryRows(
      `SELECT TABLE_NAME AS tableName FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '_harden_bak_%'`,
    );
    expect(backupTables).toHaveLength(0);
  });

  test('4b. 备份文件名安全与轮转：仅保留当前库最新 5 份，不误删其他文件或其他库备份', async () => {
    const dir = path.join(backupDir, 'rotate');
    await fs.mkdir(dir, { recursive: true });
    const safeDb = TEST_DB.replace(/[^A-Za-z0-9_-]/g, '_');
    const names: string[] = [];
    for (let i = 0; i < 7; i++) {
      const ts = `2026120100000${i}`.slice(0, 14);
      const name = `schema-harden-${safeDb}-${ts}-1234-${i}.sql`;
      names.push(name);
      const filePath = path.join(dir, name);
      await fs.writeFile(filePath, `-- dump ${i}`);
      const when = new Date(1_700_000_000_000 + i * 60_000);
      await fs.utimes(filePath, when, when);
    }
    await fs.writeFile(path.join(dir, 'other.sql'), '-- unrelated');
    await fs.writeFile(path.join(dir, `schema-harden-otherdb-20261201000001-1-0.sql`), '-- other db');

    await rotateSchemaBackups(dir, safeDb, 5);
    const remaining = (await fs.readdir(dir)).sort();
    expect(remaining).toEqual([...names.slice(2), 'other.sql', 'schema-harden-otherdb-20261201000001-1-0.sql'].sort());
    await expect(rotateSchemaBackups(dir, '../bad', 5)).rejects.toThrow();
  });

  test('4c. isCoreSchemaBroken 覆盖非 sys_user 核心表：sys_dept_leader 自增丢失触发快查并治理恢复、无备份表残留', async () => {
    await executeSql('DROP TABLE IF EXISTS sys_dept, sys_user_dept, sys_user, sys_dept_leader');
    await executeSql(`
      CREATE TABLE sys_user (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        username VARCHAR(64) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at DATETIME NOT NULL,
        updated_at DATETIME NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await executeSql(`
      CREATE TABLE sys_dept_leader (
        id BIGINT NOT NULL PRIMARY KEY,
        dept_id BIGINT NOT NULL,
        user_id BIGINT NOT NULL,
        created_at DATETIME NOT NULL,
        updated_at DATETIME NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const conn = await mysql.createConnection({
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '123456',
      database: TEST_DB,
      charset: 'utf8mb4_unicode_ci',
      allowPublicKeyRetrieval: true,
    });
    try {
      expect(await isCoreSchemaBroken(conn)).toBe(true);

      const applied = await runCli([
        '--apply',
        '--database',
        TEST_DB,
        '--confirm-database',
        TEST_DB,
        '--backup-dir',
        backupDir,
      ]);
      expect(applied.code, applied.stderr || applied.stdout).toBe(0);
      expect(await isCoreSchemaBroken(conn)).toBe(false);
    } finally {
      await conn.end();
    }

    const idCol = await columnInfo('sys_dept_leader', 'id');
    expect(idCol.dataType).toBe('bigint');
    expect(idCol.extra).toContain('auto_increment');
    expect(idCol.columnKey).toBe('PRI');
    expect(await sqlFilesIn(backupDir)).toHaveLength(1);
    const backupTables = await queryRows(
      `SELECT TABLE_NAME AS tableName FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '_harden_bak_%'`,
    );
    expect(backupTables).toHaveLength(0);
  });

  test('5. Egg willReady 启动安全网：自动备份并治理已存在的残缺表，迁移/种子/登录/接口正常且无备份表残留', async () => {
    // boot 前在测试库造好无 PK/无自增/varchar 时间列的旧表（不先调 createTestApp，让启动安全网处理）
    await createBrokenFixture();

    const app = await bootTestApp();
    try {
      for (const table of ['sys_user', 'sys_dept', 'sys_user_dept']) {
        const idCol = await columnInfo(table, 'id');
        expect(idCol.dataType).toBe('bigint');
        expect(idCol.extra).toContain('auto_increment');
        expect(idCol.columnKey).toBe('PRI');
      }
      expect((await columnInfo('sys_user', 'created_at')).dataType).toBe('datetime');
      expect(Number((await columnInfo('sys_user', 'password_hash')).charLength)).toBe(255);

      // 用户/部门原 ID 与行数不变；迁移补插的关系行拿到正常自增 ID
      const userIds = await queryRows<{ id: number }>('SELECT id FROM sys_user ORDER BY id');
      expect(userIds.map((row) => Number(row.id))).toEqual([101, 102, 103, 104, 105]);
      const deptIds = await queryRows<{ id: number }>('SELECT id FROM sys_dept ORDER BY id');
      expect(deptIds.map((row) => Number(row.id))).toEqual([11, 12, 13]);

      const preserved = await queryRows<{ id: number; is_primary: number }>(
        'SELECT id, is_primary FROM sys_user_dept WHERE id IN (1001, 1002, 1004, 1005) ORDER BY id',
      );
      expect(preserved.map((row) => [Number(row.id), Number(row.is_primary)])).toEqual([
        [1001, 1],
        [1002, 0],
        [1004, 1],
        [1005, 0],
      ]);
      const allLinks = await queryRows<{ id: number }>('SELECT id FROM sys_user_dept');
      expect(allLinks.every((row) => Number(row.id) > 0)).toBe(true);

      // 正常成功路径不残留 _harden_bak_* 临时备份表
      const backupTables = await queryRows(
        `SELECT TABLE_NAME AS tableName FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '_harden_bak_%'`,
      );
      expect(backupTables).toHaveLength(0);

      // 登录与受保护用户列表接口正常（经真实 HTTP API）
      const { token } = await loginAsAdmin(app);
      const listRes = await app.httpRequest().get('/api/users').set('Authorization', `Bearer ${token}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.code).toBe(0);
      const listed = listRes.body.data.list as Array<{ id: number; username: string }>;
      expect(listed.some((user) => Number(user.id) === 101 && user.username === 'admin')).toBe(true);
    } finally {
      await closeTestApp(app);
    }
  });
});
