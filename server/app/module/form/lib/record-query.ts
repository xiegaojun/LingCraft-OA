import { ApiError } from '../../../lib/api_response.ts';
import {
  FILTER_OPERATORS,
  isFilterOperator,
  isListOperator,
  isMultiValueField,
  isValuelessOperator,
  normalizeValueByOperator,
  operatorsForFieldType,
  type FilterOperator,
} from '../../../lib/condition_value.ts';
import { quoteIdentifier, type FormField } from './schema.ts';

/**
 * 业务记录结构化筛选（视图数据查询共用，运算符与值规范化来自共享库 server/app/lib/condition_value.ts）：
 * - 运算符白名单按字段类型区分（15 种运算符）；
 * - 字段必须存在于表单字段元数据中（白名单校验），值按字段类型规范化；
 * - 生成参数化 SQL 片段（列名来自已校验元数据并加反引号，值一律走占位符）；
 *   LIKE 模式转义 `%`/`_`/`\`；多选字段用 JSON_CONTAINS 及其否定；between 闭区间两参数；isNull/notNull 无参数。
 */
export { FILTER_OPERATORS, isFilterOperator, operatorsForFieldType, type FilterOperator };

/** 已校验/规范化的筛选条件：字段元数据 + 运算符 + 规范化后的值（between 为 [start, end]，in/notIn 为数组，isNull/notNull 为 null） */
export interface NormalizedRecordFilter {
  field: FormField;
  operator: FilterOperator;
  value: unknown;
  /** 列 SQL 引用（组合查询用于指定被 JOIN 表的列，如 `j0.\`customer_name\``）；缺省为字段名加反引号 */
  column?: string;
}

/**
 * 校验并规范化筛选条件数组：字段白名单（表单字段元数据）+ 运算符按类型白名单 + 值规范化。
 * `columnOf` 可为字段解析列 SQL 引用（组合查询中 `relation.target` 合成字段指向被 JOIN 表的列）。
 */
export function normalizeRecordFilters(
  raw: unknown,
  fields: FormField[],
  columnOf?: (field: FormField) => string,
): NormalizedRecordFilter[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, '筛选条件格式错误');
  }
  const fieldMap = new Map(fields.map((field) => [field.name, field]));
  return raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, '筛选条件格式错误');
    }
    const entry = item as Record<string, unknown>;
    const fieldName = typeof entry.field === 'string' ? entry.field.trim() : '';
    const field = fieldName ? fieldMap.get(fieldName) : undefined;
    if (!field) {
      throw new ApiError(400, `不支持的筛选字段「${fieldName || String(entry.field ?? '')}」`);
    }
    if (!isFilterOperator(entry.operator)) {
      throw new ApiError(400, `不支持的筛选运算符「${String(entry.operator ?? '')}」`);
    }
    if (!operatorsForFieldType(field.type).includes(entry.operator)) {
      throw new ApiError(400, `字段「${field.label}」不支持运算符「${entry.operator}」`);
    }
    const column = columnOf ? columnOf(field) : undefined;
    return {
      field,
      operator: entry.operator,
      value: normalizeValueByOperator(field, entry.operator, entry.value, '筛选值'),
      ...(column ? { column } : {}),
    };
  });
}

function toDbValue(field: FormField, value: unknown): unknown {
  if (field.type === 'switch') {
    return value ? 1 : 0;
  }
  return value;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 生成参数化 WHERE 片段（多个条件 AND；列名来自已校验元数据并加反引号，值全部走占位符） */
export function buildFilterClauses(filters: NormalizedRecordFilter[]): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  for (const filter of filters) {
    const column = filter.column ?? quoteIdentifier(filter.field.name);
    const multi = isMultiValueField(filter.field);
    if (isValuelessOperator(filter.operator)) {
      if (multi) {
        // 多选/复选：NULL 或空 JSON 数组均视为「为空」
        clauses.push(
          filter.operator === 'isNull'
            ? `(${column} IS NULL OR JSON_LENGTH(${column}) = 0)`
            : `(${column} IS NOT NULL AND JSON_LENGTH(${column}) > 0)`,
        );
      } else {
        clauses.push(filter.operator === 'isNull' ? `${column} IS NULL` : `${column} IS NOT NULL`);
      }
      continue;
    }
    if (isListOperator(filter.operator)) {
      const values = filter.value as unknown[];
      if (multi) {
        const anyMatch = `(${values.map(() => `JSON_CONTAINS(${column}, JSON_QUOTE(?))`).join(' OR ')})`;
        clauses.push(filter.operator === 'in' ? anyMatch : `NOT ${anyMatch}`);
        params.push(...values);
      } else {
        clauses.push(`${column} ${filter.operator === 'in' ? 'IN' : 'NOT IN'} (${values.map(() => '?').join(', ')})`);
        params.push(...values.map((value) => toDbValue(filter.field, value)));
      }
      continue;
    }
    switch (filter.operator) {
      case 'eq':
        clauses.push(`${column} = ?`);
        params.push(toDbValue(filter.field, filter.value));
        break;
      case 'ne':
        clauses.push(`${column} <> ?`);
        params.push(toDbValue(filter.field, filter.value));
        break;
      case 'gt':
        clauses.push(`${column} > ?`);
        params.push(toDbValue(filter.field, filter.value));
        break;
      case 'gte':
        clauses.push(`${column} >= ?`);
        params.push(toDbValue(filter.field, filter.value));
        break;
      case 'lt':
        clauses.push(`${column} < ?`);
        params.push(toDbValue(filter.field, filter.value));
        break;
      case 'lte':
        clauses.push(`${column} <= ?`);
        params.push(toDbValue(filter.field, filter.value));
        break;
      case 'between': {
        const [start, end] = filter.value as [unknown, unknown];
        clauses.push(`${column} BETWEEN ? AND ?`);
        params.push(toDbValue(filter.field, start), toDbValue(filter.field, end));
        break;
      }
      case 'contains':
      case 'notContains':
      case 'startsWith':
      case 'endsWith': {
        if (multi) {
          const expr = `JSON_CONTAINS(${column}, JSON_QUOTE(?))`;
          clauses.push(filter.operator === 'contains' ? expr : `NOT ${expr}`);
          params.push(filter.value);
        } else {
          const escaped = escapeLikePattern(String(filter.value));
          const pattern =
            filter.operator === 'startsWith'
              ? `${escaped}%`
              : filter.operator === 'endsWith'
                ? `%${escaped}`
                : `%${escaped}%`;
          clauses.push(filter.operator === 'notContains' ? `${column} NOT LIKE ?` : `${column} LIKE ?`);
          params.push(pattern);
        }
        break;
      }
      default:
        throw new ApiError(400, '筛选条件格式错误');
    }
  }
  return { sql: clauses.join(' AND '), params };
}
