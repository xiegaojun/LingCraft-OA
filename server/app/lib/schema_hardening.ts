import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 核心表物理结构治理（票 #69 切片 A）：
 * 只读预检 + 幂等治理（保留原 ID、去完全重复关系、合并多主部门、时间列转 DATETIME(3)、
 * id BIGINT AUTO_INCREMENT PK、password_hash VARCHAR(255)、索引补齐、collation 统一 utf8mb4_unicode_ci）。
 * 表名/列名仅来自本文件硬编码白名单；值一律参数化。
 */

export interface SchemaQueryable {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
}

export interface MysqlConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export const TARGET_COLLATION = 'utf8mb4_unicode_ci';

export const CORE_TABLES = [
  'sys_user',
  'sys_dept',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
] as const;

type CoreTableName = (typeof CORE_TABLES)[number];

const TIME_COLUMNS_BY_TABLE: Record<CoreTableName, readonly string[]> = {
  sys_user: ['created_at', 'updated_at', 'last_seen_at'],
  sys_dept: ['created_at', 'updated_at'],
  sys_user_dept: ['created_at', 'updated_at'],
  sys_dept_leader: ['created_at', 'updated_at'],
  sys_user_role: ['created_at', 'updated_at'],
  sys_role_menu: ['created_at', 'updated_at'],
  sys_role_button: ['created_at', 'updated_at'],
};

const CHARACTER_DATA_TYPES = new Set(['char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext']);

interface ColumnMeta {
  dataType: string;
  columnType: string;
  nullable: boolean;
  extra: string;
  columnKey: string;
  charMaxLength: number | null;
  collation: string | null;
}

interface IndexMeta {
  name: string;
  unique: boolean;
  columns: string[];
}

export interface TableInspection {
  exists: boolean;
  tableCollation: string | null;
  collationMismatch: boolean;
  hasPrimaryKey: boolean;
  primaryKeyColumns: string[];
  idAutoIncrement: boolean;
  idColumnType: string | null;
  columns: Record<string, ColumnMeta>;
  indexes: IndexMeta[];
  missingIndexes: string[];
  idNullCount: number;
  duplicateIdGroupCount: number;
  duplicateIdSamples: Array<{ id: unknown; count: number }>;
  nullUsernameCount: number;
  duplicateUsernameGroupCount: number;
  duplicateUsernames: Array<{ username: string; count: number }>;
  duplicateRelationGroupCount: number;
  duplicateRelationExtraRows: number;
  duplicateRelationSamples: Array<{ userId: unknown; deptId: unknown; count: number }>;
  multiPrimaryUserCount: number;
  multiPrimarySamples: Array<{ userId: unknown; count: number }>;
  issues: string[];
}

export interface InvalidTimestampGroup {
  table: string;
  column: string;
  count: number;
  samples: string[];
}

export interface SchemaInspectionReport {
  database: string | null;
  missingTables: string[];
  tables: Record<string, TableInspection>;
  invalidTimestamps: InvalidTimestampGroup[];
  pendingTimeValueCount: number;
  hardErrors: string[];
  hasHardErrors: boolean;
  needsHardening: boolean;
}

export interface HardeningResult {
  actions: string[];
  before: SchemaInspectionReport;
  after: SchemaInspectionReport;
}

interface TargetIndex {
  table: CoreTableName;
  columns: string[];
  unique: boolean;
}

const TARGET_INDEXES: TargetIndex[] = [
  { table: 'sys_user', columns: ['username'], unique: true },
  { table: 'sys_user', columns: ['status', 'id'], unique: false },
  { table: 'sys_user', columns: ['dept_id'], unique: false },
  { table: 'sys_dept', columns: ['parent_id'], unique: false },
  { table: 'sys_dept', columns: ['sort', 'id'], unique: false },
  { table: 'sys_user_dept', columns: ['user_id', 'dept_id'], unique: true },
  { table: 'sys_user_dept', columns: ['dept_id', 'user_id'], unique: false },
  { table: 'sys_dept_leader', columns: ['dept_id', 'user_id'], unique: false },
  { table: 'sys_dept_leader', columns: ['user_id'], unique: false },
  { table: 'sys_user_role', columns: ['user_id', 'role_id'], unique: false },
  { table: 'sys_user_role', columns: ['role_id', 'user_id'], unique: false },
  { table: 'sys_role_menu', columns: ['role_id', 'menu_id'], unique: false },
  { table: 'sys_role_button', columns: ['role_id', 'config_id'], unique: false },
  { table: 'sys_role_button', columns: ['role_id'], unique: false },
];

function quoteIdent(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``;
}

function rowsOf(result: [unknown, unknown]): Record<string, unknown>[] {
  return Array.isArray(result[0]) ? (result[0] as Record<string, unknown>[]) : [];
}

function indexNameFor(target: TargetIndex): string {
  const prefix = target.unique ? 'uniq' : 'idx';
  return `${prefix}_${target.table}_${target.columns.join('_')}`;
}

function sameOrderedColumns(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((col, idx) => col.toLowerCase() === b[idx].toLowerCase());
}

function isApplicableTargetIndex(target: TargetIndex, columns: Record<string, ColumnMeta>): boolean {
  if (target.table === 'sys_role_button' && target.columns.length === 1 && columns.config_id) {
    // (role_id, config_id) 已覆盖 (role_id) 左前缀，config_id 存在时无需单列索引
    return false;
  }
  return target.columns.every((col) => Boolean(columns[col]));
}

function findMatchingIndex(indexes: IndexMeta[], target: TargetIndex): IndexMeta | undefined {
  return indexes.find(
    (existing) => sameOrderedColumns(existing.columns, target.columns) && (!target.unique || existing.unique),
  );
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/**
 * 纯 JS 时间字符串解析（确定性，不用 MySQL STR_TO_DATE）：
 * - DD/MM/YYYY HH:mm:ss（可带毫秒、可无秒）
 * - YYYY-MM-DD HH:mm:ss[.SSS] 或 YYYY-MM-DDTHH:mm:ss[.SSS][Z|±hh:mm]
 * 空串/null → valid + value null；非法 → valid false；带时区规范化为 UTC 时间字符串。
 */
export function parseLegacyTimestamp(raw: string | null | undefined): { valid: boolean; value: string | null } {
  if (raw === null || raw === undefined) return { valid: true, value: null };
  const text = String(raw).trim();
  if (text === '') return { valid: true, value: null };

  let year: number;
  let month: number;
  let day: number;
  let hour: number;
  let minute: number;
  let second: number;
  let millisecond: number;
  let tz: string | null = null;

  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,6}))?)?)?$/.exec(text);
  const iso =
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      text,
    );

  if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
    hour = dmy[4] === undefined ? 0 : Number(dmy[4]);
    minute = dmy[5] === undefined ? 0 : Number(dmy[5]);
    second = dmy[6] === undefined ? 0 : Number(dmy[6]);
    millisecond = dmy[7] ? Number(dmy[7].padEnd(3, '0').slice(0, 3)) : 0;
  } else if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
    hour = iso[4] === undefined ? 0 : Number(iso[4]);
    minute = iso[5] === undefined ? 0 : Number(iso[5]);
    second = iso[6] === undefined ? 0 : Number(iso[6]);
    millisecond = iso[7] ? Number(iso[7].padEnd(3, '0').slice(0, 3)) : 0;
    tz = iso[8] ?? null;
  } else {
    return { valid: false, value: null };
  }

  if (year < 1000 || year > 9999 || month < 1 || month > 12) return { valid: false, value: null };
  if (day < 1 || day > daysInMonth(year, month)) return { valid: false, value: null };
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return { valid: false, value: null };
  }

  if (tz) {
    let offsetMinutes = 0;
    if (tz !== 'Z') {
      const sign = tz.startsWith('-') ? -1 : 1;
      const digits = tz.slice(1).replace(':', '');
      const offsetHour = Number(digits.slice(0, 2));
      const offsetMinute = Number(digits.slice(2, 4));
      if (offsetHour > 23 || offsetMinute > 59) return { valid: false, value: null };
      offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
    }
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - offsetMinutes * 60_000;
    const utc = new Date(utcMs);
    const normalized = `${pad(utc.getUTCFullYear(), 4)}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())} ${pad(
      utc.getUTCHours(),
    )}:${pad(utc.getUTCMinutes())}:${pad(utc.getUTCSeconds())}.${pad(utc.getUTCMilliseconds(), 3)}`;
    return { valid: true, value: normalized };
  }

  const normalized = `${pad(year, 4)}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}.${pad(
    millisecond,
    3,
  )}`;
  return { valid: true, value: normalized };
}

/** 只读预检：information_schema 结构现状 + 数据冲突与时间字符串统计 */
export async function inspectCoreSchema(conn: SchemaQueryable): Promise<SchemaInspectionReport> {
  const placeholders = CORE_TABLES.map(() => '?').join(', ');
  const dbRows = rowsOf(await conn.query('SELECT DATABASE() AS dbName'));
  const database = dbRows[0]?.dbName == null ? null : String(dbRows[0].dbName);

  const tableRows = rowsOf(
    await conn.query(
      `SELECT TABLE_NAME AS tableName, TABLE_COLLATION AS tableCollation
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders})`,
      [...CORE_TABLES],
    ),
  );
  const tableCollations = new Map<string, string | null>();
  for (const row of tableRows) {
    tableCollations.set(String(row.tableName), row.tableCollation == null ? null : String(row.tableCollation));
  }

  const columnRows = rowsOf(
    await conn.query(
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType,
              IS_NULLABLE AS isNullable, EXTRA AS extra, COLUMN_KEY AS columnKey,
              CHARACTER_MAXIMUM_LENGTH AS charMaxLength, COLLATION_NAME AS collationName, ORDINAL_POSITION AS ordinalPos
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders})
       ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`,
      [...CORE_TABLES],
    ),
  );

  const statRows = rowsOf(
    await conn.query(
      `SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique,
              SEQ_IN_INDEX AS seqInIndex, COLUMN_NAME AS columnName
       FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders})
       ORDER BY TABLE_NAME ASC, INDEX_NAME ASC, SEQ_IN_INDEX ASC`,
      [...CORE_TABLES],
    ),
  );

  const columnsByTable = new Map<string, Record<string, ColumnMeta>>();
  for (const table of CORE_TABLES) columnsByTable.set(table, {});
  for (const row of columnRows) {
    const table = String(row.tableName);
    const map = columnsByTable.get(table);
    if (!map) continue;
    map[String(row.columnName)] = {
      dataType: String(row.dataType).toLowerCase(),
      columnType: String(row.columnType).toLowerCase(),
      nullable: String(row.isNullable).toUpperCase() === 'YES',
      extra: String(row.extra ?? ''),
      columnKey: String(row.columnKey ?? ''),
      charMaxLength: row.charMaxLength == null ? null : Number(row.charMaxLength),
      collation: row.collationName == null ? null : String(row.collationName),
    };
  }

  const indexesByTable = new Map<string, IndexMeta[]>();
  const statGroups = new Map<string, Map<string, IndexMeta>>();
  for (const row of statRows) {
    const table = String(row.tableName);
    if (!statGroups.has(table)) statGroups.set(table, new Map());
    const group = statGroups.get(table)!;
    const indexName = String(row.indexName);
    if (!group.has(indexName)) {
      group.set(indexName, { name: indexName, unique: Number(row.nonUnique) === 0, columns: [] });
    }
    group.get(indexName)!.columns.push(String(row.columnName));
  }
  for (const [table, group] of statGroups) indexesByTable.set(table, [...group.values()]);

  const missingTables: string[] = [];
  const tables: Record<string, TableInspection> = {};
  const invalidTimestamps: InvalidTimestampGroup[] = [];
  const hardErrors: string[] = [];
  let needsHardening = false;
  let pendingTimeValueCount = 0;

  for (const table of CORE_TABLES) {
    const columns = columnsByTable.get(table) ?? {};
    const exists = tableCollations.has(table);
    if (!exists) {
      missingTables.push(table);
      tables[table] = {
        exists: false,
        tableCollation: null,
        collationMismatch: false,
        hasPrimaryKey: false,
        primaryKeyColumns: [],
        idAutoIncrement: false,
        idColumnType: null,
        columns: {},
        indexes: [],
        missingIndexes: [],
        idNullCount: 0,
        duplicateIdGroupCount: 0,
        duplicateIdSamples: [],
        nullUsernameCount: 0,
        duplicateUsernameGroupCount: 0,
        duplicateUsernames: [],
        duplicateRelationGroupCount: 0,
        duplicateRelationExtraRows: 0,
        duplicateRelationSamples: [],
        multiPrimaryUserCount: 0,
        multiPrimarySamples: [],
        issues: [],
      };
      continue;
    }

    const indexes = indexesByTable.get(table) ?? [];
    const primaryIndex = indexes.find((index) => index.name.toUpperCase() === 'PRIMARY');
    const primaryKeyColumns = primaryIndex?.columns ?? [];
    const hasPrimaryKey = primaryKeyColumns.length > 0;
    const idMeta = columns.id;
    const idAutoIncrement = Boolean(idMeta && idMeta.extra.toLowerCase().includes('auto_increment'));
    const tableCollation = tableCollations.get(table) ?? null;

    let collationMismatch = tableCollation !== TARGET_COLLATION;
    for (const meta of Object.values(columns)) {
      if (meta.collation && meta.collation !== TARGET_COLLATION) collationMismatch = true;
    }

    const info: TableInspection = {
      exists: true,
      tableCollation,
      collationMismatch,
      hasPrimaryKey,
      primaryKeyColumns,
      idAutoIncrement,
      idColumnType: idMeta?.columnType ?? null,
      columns,
      indexes,
      missingIndexes: [],
      idNullCount: 0,
      duplicateIdGroupCount: 0,
      duplicateIdSamples: [],
      nullUsernameCount: 0,
      duplicateUsernameGroupCount: 0,
      duplicateUsernames: [],
      duplicateRelationGroupCount: 0,
      duplicateRelationExtraRows: 0,
      duplicateRelationSamples: [],
      multiPrimaryUserCount: 0,
      multiPrimarySamples: [],
      issues: [],
    };

    if (!idMeta || !hasPrimaryKey || !primaryKeyColumns.some((col) => col.toLowerCase() === 'id')) {
      info.issues.push('id_missing_primary_key');
    }
    if (!idMeta || !idAutoIncrement) info.issues.push('id_not_auto_increment');
    if (idMeta && idMeta.dataType !== 'bigint') info.issues.push('id_not_bigint');
    if (collationMismatch) info.issues.push('collation_mismatch');

    if (idMeta) {
      const nullRows = rowsOf(
        await conn.query(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)} WHERE \`id\` IS NULL`),
      );
      info.idNullCount = Number(nullRows[0]?.cnt ?? 0);
      const dupCountRows = rowsOf(
        await conn.query(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT \`id\` FROM ${quoteIdent(table)} WHERE \`id\` IS NOT NULL GROUP BY \`id\` HAVING COUNT(*) > 1
           ) dup_ids`,
        ),
      );
      info.duplicateIdGroupCount = Number(dupCountRows[0]?.cnt ?? 0);
      if (info.duplicateIdGroupCount > 0) {
        const samples = rowsOf(
          await conn.query(
            `SELECT \`id\` AS id, COUNT(*) AS cnt FROM ${quoteIdent(table)}
             WHERE \`id\` IS NOT NULL GROUP BY \`id\` HAVING COUNT(*) > 1 ORDER BY \`id\` ASC LIMIT 10`,
          ),
        );
        info.duplicateIdSamples = samples.map((row) => ({ id: row.id, count: Number(row.cnt) }));
      }
      if (info.idNullCount > 0) {
        hardErrors.push(`${table}.id has ${info.idNullCount} NULL row(s)`);
      }
      if (info.duplicateIdGroupCount > 0) {
        hardErrors.push(
          `${table}.id has ${info.duplicateIdGroupCount} duplicate value group(s): ${info.duplicateIdSamples
            .map((item) => String(item.id))
            .join(', ')}`,
        );
      }
    }

    if (table === 'sys_user' && columns.username) {
      const nullUserRows = rowsOf(
        await conn.query(
          `SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)} WHERE \`username\` IS NULL OR \`username\` = ''`,
        ),
      );
      info.nullUsernameCount = Number(nullUserRows[0]?.cnt ?? 0);
      const dupUserCountRows = rowsOf(
        await conn.query(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT \`username\` FROM ${quoteIdent(table)}
             WHERE \`username\` IS NOT NULL AND \`username\` <> ''
             GROUP BY \`username\` HAVING COUNT(*) > 1
           ) dup_usernames`,
        ),
      );
      info.duplicateUsernameGroupCount = Number(dupUserCountRows[0]?.cnt ?? 0);
      if (info.duplicateUsernameGroupCount > 0) {
        const samples = rowsOf(
          await conn.query(
            `SELECT \`username\` AS username, COUNT(*) AS cnt FROM ${quoteIdent(table)}
             WHERE \`username\` IS NOT NULL AND \`username\` <> ''
             GROUP BY \`username\` HAVING COUNT(*) > 1 ORDER BY \`username\` ASC LIMIT 10`,
          ),
        );
        info.duplicateUsernames = samples.map((row) => ({ username: String(row.username), count: Number(row.cnt) }));
      }
      if (info.nullUsernameCount > 0) {
        hardErrors.push(`${table}.username has ${info.nullUsernameCount} NULL/empty row(s)`);
      }
      if (info.duplicateUsernameGroupCount > 0) {
        hardErrors.push(
          `${table}.username duplicate values: ${info.duplicateUsernames
            .map((item) => `${item.username} (count=${item.count})`)
            .join(', ')}`,
        );
      }
    }

    if (table === 'sys_user_dept' && columns.user_id && columns.dept_id && columns.is_primary) {
      const dupRelRows = rowsOf(
        await conn.query(
          `SELECT COUNT(*) AS groupCount, COALESCE(SUM(cnt - 1), 0) AS extraRows FROM (
             SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)} GROUP BY \`user_id\`, \`dept_id\` HAVING COUNT(*) > 1
           ) dup_rel`,
        ),
      );
      info.duplicateRelationGroupCount = Number(dupRelRows[0]?.groupCount ?? 0);
      info.duplicateRelationExtraRows = Number(dupRelRows[0]?.extraRows ?? 0);
      if (info.duplicateRelationGroupCount > 0) {
        const samples = rowsOf(
          await conn.query(
            `SELECT \`user_id\` AS userId, \`dept_id\` AS deptId, COUNT(*) AS cnt FROM ${quoteIdent(table)}
             GROUP BY \`user_id\`, \`dept_id\` HAVING COUNT(*) > 1 ORDER BY \`user_id\` ASC, \`dept_id\` ASC LIMIT 10`,
          ),
        );
        info.duplicateRelationSamples = samples.map((row) => ({
          userId: row.userId,
          deptId: row.deptId,
          count: Number(row.cnt),
        }));
      }

      const multiRows = rowsOf(
        await conn.query(
          `SELECT COUNT(*) AS users FROM (
             SELECT \`user_id\` FROM ${quoteIdent(table)} WHERE \`is_primary\` = 1 GROUP BY \`user_id\` HAVING COUNT(*) > 1
           ) multi_primary`,
        ),
      );
      info.multiPrimaryUserCount = Number(multiRows[0]?.users ?? 0);
      if (info.multiPrimaryUserCount > 0) {
        const samples = rowsOf(
          await conn.query(
            `SELECT \`user_id\` AS userId, COUNT(*) AS cnt FROM ${quoteIdent(table)}
             WHERE \`is_primary\` = 1 GROUP BY \`user_id\` HAVING COUNT(*) > 1 ORDER BY \`user_id\` ASC LIMIT 10`,
          ),
        );
        info.multiPrimarySamples = samples.map((row) => ({ userId: row.userId, count: Number(row.cnt) }));
      }
    }

    // 字符类型时间列的解析预检
    for (const timeCol of TIME_COLUMNS_BY_TABLE[table]) {
      const meta = columns[timeCol];
      if (!meta || !CHARACTER_DATA_TYPES.has(meta.dataType)) continue;
      info.issues.push(`time_column_not_datetime:${timeCol}`);
      const valueRows = rowsOf(
        await conn.query(`SELECT \`${timeCol}\` AS val, COUNT(*) AS cnt FROM ${quoteIdent(table)}
          WHERE \`${timeCol}\` IS NOT NULL GROUP BY \`${timeCol}\``),
      );
      let invalidCount = 0;
      const samples: string[] = [];
      for (const row of valueRows) {
        const rawValue = String(row.val);
        const parsed = parseLegacyTimestamp(rawValue);
        if (!parsed.valid) {
          invalidCount += Number(row.cnt ?? 0);
          if (samples.length < 10) samples.push(rawValue);
        } else if (parsed.value !== rawValue) {
          pendingTimeValueCount += Number(row.cnt ?? 0);
        }
      }
      if (invalidCount > 0) {
        invalidTimestamps.push({ table, column: timeCol, count: invalidCount, samples });
        hardErrors.push(`${table}.${timeCol} has ${invalidCount} invalid timestamp string(s): ${samples.join(', ')}`);
      }
    }

    if (table === 'sys_user' && columns.password_hash) {
      const length = columns.password_hash.charMaxLength;
      if (length === null || length < 255) info.issues.push('password_hash_too_short');
    }

    for (const target of TARGET_INDEXES) {
      if (target.table !== table || !isApplicableTargetIndex(target, columns)) continue;
      if (!findMatchingIndex(indexes, target)) {
        info.missingIndexes.push(`${target.unique ? 'UNIQUE ' : ''}(${target.columns.join(',')})`);
      }
    }

    if (
      info.issues.length > 0 ||
      info.missingIndexes.length > 0 ||
      info.duplicateRelationExtraRows > 0 ||
      info.multiPrimaryUserCount > 0
    ) {
      needsHardening = true;
    }
    tables[table] = info;
  }

  return {
    database,
    missingTables,
    tables,
    invalidTimestamps,
    pendingTimeValueCount,
    hardErrors,
    hasHardErrors: hardErrors.length > 0,
    needsHardening: needsHardening || hardErrors.length > 0,
  };
}

/**
 * 启动期毫秒级轻量检查（仅 1 次 information_schema 查询）：
 * 已存在核心表缺 id PK/auto_increment/bigint 或时间列非 datetime 或 password_hash 过短时返回 true。
 * 空库（sys_user 不存在）或已治理健康表返回 false。
 */
export async function isCoreSchemaBroken(conn: SchemaQueryable): Promise<boolean> {
  const rows = rowsOf(
    await conn.query(
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, DATA_TYPE AS dataType,
              CHARACTER_MAXIMUM_LENGTH AS charMaxLength, COLUMN_KEY AS columnKey, EXTRA AS extra
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${CORE_TABLES.map(() => '?').join(', ')})
         AND COLUMN_NAME IN ('id', 'created_at', 'updated_at', 'last_seen_at', 'password_hash')`,
      [...CORE_TABLES],
    ),
  );
  const grouped = new Map<string, Record<string, Record<string, unknown>>>();
  for (const row of rows) {
    const table = String(row.tableName);
    if (!grouped.has(table)) grouped.set(table, {});
    grouped.get(table)![String(row.columnName)] = row;
  }
  if (!grouped.has('sys_user')) return false;

  for (const [table, cols] of grouped) {
    const idCol = cols.id;
    if (
      !idCol ||
      String(idCol.dataType).toLowerCase() !== 'bigint' ||
      String(idCol.columnKey).toUpperCase() !== 'PRI' ||
      !String(idCol.extra).toLowerCase().includes('auto_increment')
    ) {
      return true;
    }
    for (const col of ['created_at', 'updated_at', 'last_seen_at']) {
      if (cols[col] && String(cols[col].dataType).toLowerCase() !== 'datetime') return true;
    }
    if (table === 'sys_user' && cols.password_hash && Number(cols.password_hash.charMaxLength ?? 0) < 255) {
      return true;
    }
  }
  return false;
}

async function runDmlTransaction(conn: SchemaQueryable, work: () => Promise<void>): Promise<void> {
  await conn.query('START TRANSACTION');
  try {
    await work();
    await conn.query('COMMIT');
  } catch (error) {
    try {
      await conn.query('ROLLBACK');
    } catch {
      // 连接若已断开，回滚失败不覆盖原始错误
    }
    throw error;
  }
}

function targetIndexesForTable(table: CoreTableName, columns: Record<string, ColumnMeta>): TargetIndex[] {
  return TARGET_INDEXES.filter((target) => target.table === table && isApplicableTargetIndex(target, columns));
}

/** 幂等治理：预检硬错误直接抛错且不执行任何 DDL/DML；成功执行后返回前后预检报告与执行动作列表 */
export async function applyCoreSchemaHardening(
  conn: SchemaQueryable,
  options: { logger?: (message: string) => void; beforeApply?: () => Promise<void> } = {},
): Promise<HardeningResult> {
  const log = (message: string) => options.logger?.(message);
  const before = await inspectCoreSchema(conn);
  if (before.hasHardErrors) {
    throw new Error(`[schema-hardening] 预检硬错误，已中止且未执行任何 DDL/DML：\n${before.hardErrors.join('\n')}`);
  }
  // 备份钩子只在只读预检确认无硬错误后执行，保证硬错误场景零备份文件、零 DDL/DML
  if (options.beforeApply) {
    await options.beforeApply();
  }

  const actions: string[] = [];
  const recordAction = (action: string) => {
    actions.push(action);
    log(action);
  };

  // 1. 数据修正（DDL 前小事务 DML）
  const userDept = before.tables.sys_user_dept;
  if (
    userDept?.exists &&
    userDept.columns.id &&
    userDept.columns.user_id &&
    userDept.columns.dept_id &&
    userDept.columns.is_primary
  ) {
    if (userDept.duplicateRelationExtraRows > 0) {
      await runDmlTransaction(conn, async () => {
        // 先把组内任一 is_primary=1 合并到保留行（最小 id），再删除多余行
        await conn.query(
          `UPDATE \`sys_user_dept\` t1
           INNER JOIN (
             SELECT \`user_id\`, \`dept_id\`, MIN(\`id\`) AS keep_id
             FROM \`sys_user_dept\`
             GROUP BY \`user_id\`, \`dept_id\`
             HAVING COUNT(*) > 1 AND MAX(\`is_primary\`) > 0
           ) k ON t1.\`id\` = k.keep_id
           SET t1.\`is_primary\` = ?`,
          [1],
        );
        await conn.query(
          `DELETE t1 FROM \`sys_user_dept\` t1
           INNER JOIN \`sys_user_dept\` t2
             ON t1.\`user_id\` = t2.\`user_id\` AND t1.\`dept_id\` = t2.\`dept_id\` AND t1.\`id\` > t2.\`id\``,
        );
      });
      recordAction(`sys_user_dept: merged & removed ${userDept.duplicateRelationExtraRows} duplicate relation row(s)`);
    }

    // 主部门唯一性归一：多主取最小 dept_id；单主同步 sys_user.dept_id；无主部门时提升匹配的 sys_user.dept_id
    const userTable = before.tables.sys_user;
    if (userTable?.exists && userTable.columns.dept_id) {
      const candidateUsers = rowsOf(
        await conn.query(
          `SELECT u.\`id\` AS userId, u.\`dept_id\` AS userDeptId
           FROM \`sys_user\` u
           WHERE EXISTS (SELECT 1 FROM \`sys_user_dept\` ud WHERE ud.\`user_id\` = u.\`id\`)`,
        ),
      );
      let normalizedCount = 0;
      await runDmlTransaction(conn, async () => {
        for (const row of candidateUsers) {
          const userId = Number(row.userId);
          const userDeptId = row.userDeptId === null || row.userDeptId === undefined ? null : Number(row.userDeptId);
          const deptRows = rowsOf(
            await conn.query(
              'SELECT `dept_id` AS deptId, `is_primary` AS isPrimary FROM `sys_user_dept` WHERE `user_id` = ?',
              [userId],
            ),
          );
          const allDeptIds = deptRows.map((item) => Number(item.deptId));
          const primaryDeptIds = deptRows
            .filter((item) => Number(item.isPrimary) === 1)
            .map((item) => Number(item.deptId));
          let chosenDeptId: number | null = null;
          if (primaryDeptIds.length > 0) {
            chosenDeptId = Math.min(...primaryDeptIds);
          } else if (userDeptId !== null && allDeptIds.includes(userDeptId)) {
            chosenDeptId = userDeptId;
          }
          if (chosenDeptId === null) continue;
          const flagsMatch =
            primaryDeptIds.length === 1 &&
            primaryDeptIds[0] === chosenDeptId &&
            deptRows.every((item) => (Number(item.deptId) === chosenDeptId) === (Number(item.isPrimary) === 1));
          const userDeptMatches = userDeptId === chosenDeptId;
          if (flagsMatch && userDeptMatches) continue;
          if (!flagsMatch) {
            await conn.query(
              'UPDATE `sys_user_dept` SET `is_primary` = CASE WHEN `dept_id` = ? THEN ? ELSE ? END WHERE `user_id` = ?',
              [chosenDeptId, 1, 0, userId],
            );
          }
          if (!userDeptMatches) {
            await conn.query('UPDATE `sys_user` SET `dept_id` = ? WHERE `id` = ?', [chosenDeptId, userId]);
          }
          normalizedCount += 1;
        }
      });
      if (normalizedCount > 0) {
        recordAction(`sys_user_dept: normalized primary department flags for ${normalizedCount} user(s)`);
      }
    }
  }

  // 时间字符串清洗 + ALTER DATETIME(3)
  for (const table of CORE_TABLES) {
    const info = before.tables[table];
    if (!info?.exists) continue;
    for (const timeCol of TIME_COLUMNS_BY_TABLE[table]) {
      const meta = info.columns[timeCol];
      if (!meta) continue;
      if (CHARACTER_DATA_TYPES.has(meta.dataType)) {
        const valueRows = rowsOf(
          await conn.query(
            `SELECT \`${timeCol}\` AS val, COUNT(*) AS cnt FROM ${quoteIdent(table)}
             WHERE \`${timeCol}\` IS NOT NULL GROUP BY \`${timeCol}\``,
          ),
        );
        const nonEmptyPairs: Array<[string, string]> = [];
        let hasBlank = false;
        for (const row of valueRows) {
          const rawValue = String(row.val);
          const parsed = parseLegacyTimestamp(rawValue);
          if (!parsed.valid) {
            throw new Error(`[schema-hardening] ${table}.${timeCol} invalid timestamp: ${rawValue}`);
          }
          if (parsed.value === null) {
            hasBlank = true;
          } else {
            nonEmptyPairs.push([rawValue, parsed.value]);
          }
        }
        await runDmlTransaction(conn, async () => {
          if (hasBlank) {
            await conn.query(`UPDATE ${quoteIdent(table)} SET \`${timeCol}\` = NULL WHERE TRIM(\`${timeCol}\`) = ?`, [
              '',
            ]);
          }
          for (let offset = 0; offset < nonEmptyPairs.length; offset += 200) {
            const batch = nonEmptyPairs.slice(offset, offset + 200);
            const whenClauses = batch.map(() => 'WHEN ? THEN ?').join(' ');
            const inPlaceholders = batch.map(() => '?').join(', ');
            const params: unknown[] = [];
            for (const [oldVal, newVal] of batch) params.push(oldVal, newVal);
            for (const [oldVal] of batch) params.push(oldVal);
            await conn.query(
              `UPDATE ${quoteIdent(table)} SET \`${timeCol}\` = CASE \`${timeCol}\` ${whenClauses} ELSE \`${timeCol}\` END
               WHERE \`${timeCol}\` IN (${inPlaceholders})`,
              params,
            );
          }
        });
        await conn.query(`ALTER TABLE ${quoteIdent(table)} MODIFY COLUMN \`${timeCol}\` DATETIME(3) NULL`);
        recordAction(`${table}: converted ${timeCol} from ${meta.columnType} to DATETIME(3)`);
      } else if (meta.dataType !== 'datetime' || meta.columnType !== 'datetime(3)') {
        // 已是 DATETIME 但精度不同则按需微调；DATETIME 已是目标类型时跳过
        if (meta.dataType !== 'datetime') {
          await conn.query(`ALTER TABLE ${quoteIdent(table)} MODIFY COLUMN \`${timeCol}\` DATETIME(3) NULL`);
          recordAction(`${table}: modified ${timeCol} (${meta.columnType}) to DATETIME(3)`);
        }
      }
    }

    // id 转 BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY
    if (info.columns.id) {
      const isTargetId =
        info.hasPrimaryKey &&
        info.primaryKeyColumns.length === 1 &&
        info.primaryKeyColumns[0].toLowerCase() === 'id' &&
        info.idAutoIncrement &&
        info.columns.id.dataType === 'bigint';
      if (!isTargetId) {
        if (!info.hasPrimaryKey) {
          await conn.query(
            `ALTER TABLE ${quoteIdent(table)} MODIFY COLUMN \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY`,
          );
        } else if (info.primaryKeyColumns.some((col) => col.toLowerCase() === 'id')) {
          await conn.query(`ALTER TABLE ${quoteIdent(table)} MODIFY COLUMN \`id\` BIGINT NOT NULL AUTO_INCREMENT`);
        } else {
          await conn.query(`ALTER TABLE ${quoteIdent(table)} MODIFY COLUMN \`id\` BIGINT NOT NULL AUTO_INCREMENT`);
        }
        recordAction(`${table}: modified id to BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY`);
      }
      const maxRows = rowsOf(await conn.query(`SELECT COALESCE(MAX(\`id\`), 0) AS maxId FROM ${quoteIdent(table)}`));
      const nextAutoIncrement = Math.max(1, Math.floor(Number(maxRows[0]?.maxId ?? 0)) + 1);
      await conn.query(`ALTER TABLE ${quoteIdent(table)} AUTO_INCREMENT = ${nextAutoIncrement}`);
    }

    if (table === 'sys_user' && info.columns.password_hash) {
      const pwd = info.columns.password_hash;
      if (pwd.charMaxLength === null || pwd.charMaxLength < 255) {
        const nullClause = pwd.nullable ? 'NULL' : 'NOT NULL';
        await conn.query(`ALTER TABLE \`sys_user\` MODIFY COLUMN \`password_hash\` VARCHAR(255) ${nullClause}`);
        recordAction('sys_user: widened password_hash to VARCHAR(255)');
      }
    }

    // 幂等索引补齐（按有序列组合判断，不只看索引名）
    const currentIndexes: IndexMeta[] = [...info.indexes];
    for (const target of targetIndexesForTable(table, info.columns)) {
      if (findMatchingIndex(currentIndexes, target)) continue;
      const indexName = indexNameFor(target);
      const colsSql = target.columns.map((col) => quoteIdent(col)).join(', ');
      await conn.query(
        `ALTER TABLE ${quoteIdent(table)} ADD ${target.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(indexName)} (${colsSql})`,
      );
      currentIndexes.push({ name: indexName, unique: target.unique, columns: [...target.columns] });
      recordAction(`${table}: added ${target.unique ? 'UNIQUE ' : ''}INDEX (${target.columns.join(', ')})`);
    }
  }

  // collation 统一放最后：仅当表或字符列 collation 不一致时执行一次 CONVERT TO
  const tablesNeedingCollation = await conn.query(
    `SELECT TABLE_NAME AS tableName, TABLE_COLLATION AS tableCollation
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${CORE_TABLES.map(() => '?').join(', ')})`,
    [...CORE_TABLES],
  );
  const mismatchedCollationTables = new Set<string>();
  for (const row of rowsOf(tablesNeedingCollation)) {
    if (String(row.tableCollation) !== TARGET_COLLATION) mismatchedCollationTables.add(String(row.tableName));
  }
  const charColRows = rowsOf(
    await conn.query(
      `SELECT TABLE_NAME AS tableName FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${CORE_TABLES.map(() => '?').join(', ')})
         AND COLLATION_NAME IS NOT NULL AND COLLATION_NAME <> ?
       GROUP BY TABLE_NAME`,
      [...CORE_TABLES, TARGET_COLLATION],
    ),
  );
  for (const row of charColRows) mismatchedCollationTables.add(String(row.tableName));
  for (const table of CORE_TABLES) {
    if (!mismatchedCollationTables.has(table)) continue;
    await conn.query(`ALTER TABLE ${quoteIdent(table)} CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    recordAction(`${table}: converted collation to ${TARGET_COLLATION}`);
  }

  const after = await inspectCoreSchema(conn);
  return { actions, before, after };
}

/** 调用 mysqldump 生成一致性全量备份；失败或文件为空抛错，绝不进入后续治理 */
export async function backupDatabaseWithMysqldump(
  config: MysqlConnectionConfig,
  backupDir: string,
): Promise<{ filePath: string; sizeBytes: number }> {
  await fs.mkdir(backupDir, { recursive: true });
  const safeDbName = config.database.replace(/[^A-Za-z0-9_-]/g, '_');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const filePath = path.resolve(
    backupDir,
    `schema-harden-${safeDbName}-${stamp}-${process.pid}-${Date.now() % 100000}.sql`,
  );

  const runDump = (extraArgs: string[]): Promise<{ code: number | null; stderr: string }> =>
    new Promise((resolve, reject) => {
      const stream = createWriteStream(filePath, { flags: 'w' });
      const args = [
        `--host=${config.host}`,
        `--port=${config.port}`,
        `--user=${config.user}`,
        '--protocol=TCP',
        '--single-transaction',
        '--skip-lock-tables',
        '--no-tablespaces',
        '--hex-blob',
        '--default-character-set=utf8mb4',
        ...extraArgs,
        config.database,
      ];
      const child = spawn('mysqldump', args, {
        env: { ...process.env, MYSQL_PWD: config.password },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      let streamError: Error | null = null;
      let settled = false;
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-8000);
      });
      child.stdout.pipe(stream);
      stream.on('error', (error) => {
        streamError = error;
      });
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        stream.destroy();
        reject(error);
      });
      child.on('close', (code) => {
        stream.end(() => {
          if (settled) return;
          settled = true;
          resolve({
            code: streamError ? 1 : code,
            stderr: streamError ? `${stderr}\n${String(streamError)}` : stderr,
          });
        });
      });
    });

  let attempt = await runDump(['--column-statistics=0']);
  if (attempt.code !== 0 && /column-statistics|unrecognized|unknown.*option/i.test(attempt.stderr)) {
    attempt = await runDump([]);
  }
  if (attempt.code !== 0) {
    await fs.rm(filePath, { force: true });
    throw new Error(`mysqldump 备份失败（exit=${attempt.code}），已中止治理：\n${attempt.stderr.slice(-2000)}`);
  }
  const stat = await fs.stat(filePath);
  if (stat.size === 0) {
    await fs.rm(filePath, { force: true });
    throw new Error('mysqldump 备份文件为空，已中止治理');
  }
  // 仅轮转本工具按严格白名单命名生成的备份文件，最多保留最新 5 份；轮转失败不影响已完成的备份与治理
  await rotateSchemaBackups(backupDir, safeDbName, 5).catch(() => undefined);
  return { filePath, sizeBytes: stat.size };
}

/** 仅清理 `schema-harden-<safeDb>-<14位时间戳>-<pid>-<rand>.sql` 白名单文件，按修改时间保留最新 keep 份 */
export async function rotateSchemaBackups(backupDir: string, safeDbName: string, keep = 5): Promise<string[]> {
  if (!/^[A-Za-z0-9_-]+$/.test(safeDbName)) {
    throw new Error('非法的数据库备份名前缀');
  }
  const escapedDb = safeDbName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^schema-harden-${escapedDb}-\\d{14}-\\d+-\\d+\\.sql$`);
  const entries = (await fs.readdir(backupDir)).filter((name) => pattern.test(name));
  const withStat: Array<{ name: string; mtimeMs: number }> = [];
  for (const name of entries) {
    const st = await fs.stat(path.join(backupDir, name));
    withStat.push({ name, mtimeMs: st.mtimeMs });
  }
  withStat.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const removed: string[] = [];
  for (const item of withStat.slice(Math.max(0, keep))) {
    await fs.unlink(path.join(backupDir, item.name));
    removed.push(item.name);
  }
  return removed;
}

/** 启动测试环境用库内临时备份表（保留原表结构定义 + 全量行），返回创建的备份表名列表 */
export async function backupCoreTablesInDatabase(conn: SchemaQueryable): Promise<string[]> {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const existing = rowsOf(
    await conn.query(
      `SELECT TABLE_NAME AS tableName FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${CORE_TABLES.map(() => '?').join(', ')})`,
      [...CORE_TABLES],
    ),
  );
  const existingNames = new Set(existing.map((row) => String(row.tableName)));
  const backupNames: string[] = [];
  try {
    for (const table of CORE_TABLES) {
      if (!existingNames.has(table)) continue;
      const backupName = `_harden_bak_${table}_${suffix}`;
      await conn.query(`CREATE TABLE ${quoteIdent(backupName)} LIKE ${quoteIdent(table)}`);
      await conn.query(`INSERT INTO ${quoteIdent(backupName)} SELECT * FROM ${quoteIdent(table)}`);
      backupNames.push(backupName);
    }
  } catch (error) {
    await dropHardeningBackupTables(conn, backupNames);
    throw error;
  }
  return backupNames;
}

export async function dropHardeningBackupTables(conn: SchemaQueryable, backupNames: readonly string[]): Promise<void> {
  for (const name of backupNames) {
    if (!/^_[a-z0-9_]+$/i.test(name) || !name.startsWith('_harden_bak_')) {
      throw new Error(`refusing to drop unexpected backup table name: ${name}`);
    }
    await conn.query(`DROP TABLE IF EXISTS ${quoteIdent(name)}`);
  }
}
