import { ApiError } from '../../../lib/api_response.ts';
import { normalizeFieldValue, quoteIdentifier, type FormField, type FormFieldType } from './schema.ts';

/**
 * 业务记录结构化筛选（视图数据查询共用）：
 * - 运算符白名单按字段类型区分（eq/ne/contains/gt/gte/lt/lte/between）；
 * - 字段必须存在于表单字段元数据中（白名单校验），值按字段类型规范化；
 * - 生成参数化 SQL 片段（列名来自已校验元数据并加反引号，值一律走占位符）。
 */
export const FILTER_OPERATORS = ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

const OPERATORS_BY_FIELD_TYPE: Record<FormFieldType, readonly FilterOperator[]> = {
  input: ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'],
  textarea: ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'],
  serial: ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'],
  date: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'],
  datetime: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'],
  radio: ['eq', 'ne'],
  select: ['eq', 'ne'],
  switch: ['eq', 'ne'],
  userSelect: ['eq', 'ne'],
  deptSelect: ['eq', 'ne'],
  relation: ['eq', 'ne'],
  checkbox: ['contains'],
  multiSelect: ['contains'],
};

/** 字段类型支持的筛选运算符（视图搜索项配置与数据查询共用） */
export function operatorsForFieldType(type: FormFieldType): readonly FilterOperator[] {
  return OPERATORS_BY_FIELD_TYPE[type] ?? [];
}

function isFilterOperator(value: unknown): value is FilterOperator {
  return typeof value === 'string' && (FILTER_OPERATORS as readonly string[]).includes(value);
}

/** 已校验/规范化的筛选条件：字段元数据 + 运算符 + 规范化后的值（between 为 [start, end]） */
export interface NormalizedRecordFilter {
  field: FormField;
  operator: FilterOperator;
  value: unknown;
  /** 列 SQL 引用（组合查询用于指定被 JOIN 表的列，如 `j0.\`customer_name\``）；缺省为字段名加反引号 */
  column?: string;
}

function normalizeScalarFilterValue(field: FormField, raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === '') {
    throw new ApiError(400, `字段「${field.label}」的筛选值不能为空`);
  }
  if (field.type === 'serial') {
    if (typeof raw !== 'string') {
      throw new ApiError(400, `字段「${field.label}」必须是字符串`);
    }
    return raw;
  }
  const value = normalizeFieldValue(field, raw);
  if (value === null) {
    throw new ApiError(400, `字段「${field.label}」的筛选值不能为空`);
  }
  return value;
}

function normalizeContainsValue(field: FormField, raw: unknown): string {
  if (typeof raw !== 'string' || raw === '') {
    throw new ApiError(400, `字段「${field.label}」的筛选值不能为空`);
  }
  if (
    (field.type === 'checkbox' || field.type === 'multiSelect') &&
    !field.options.some((item) => item.value === raw)
  ) {
    throw new ApiError(400, `字段「${field.label}」的值不在可选项中`);
  }
  return raw;
}

function normalizeFilterValue(field: FormField, operator: FilterOperator, raw: unknown): unknown {
  if (operator === 'contains') {
    return normalizeContainsValue(field, raw);
  }
  if (operator === 'between') {
    if (!Array.isArray(raw) || raw.length !== 2) {
      throw new ApiError(400, `字段「${field.label}」的筛选值必须是包含两个值的数组`);
    }
    return [normalizeScalarFilterValue(field, raw[0]), normalizeScalarFilterValue(field, raw[1])];
  }
  return normalizeScalarFilterValue(field, raw);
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
      value: normalizeFilterValue(field, entry.operator, entry.value),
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
      case 'contains': {
        if (filter.field.type === 'checkbox' || filter.field.type === 'multiSelect') {
          clauses.push(`JSON_CONTAINS(${column}, JSON_QUOTE(?))`);
          params.push(filter.value);
        } else {
          clauses.push(`${column} LIKE ?`);
          params.push(`%${escapeLikePattern(String(filter.value))}%`);
        }
        break;
      }
      default:
        throw new ApiError(400, '筛选条件格式错误');
    }
  }
  return { sql: clauses.join(' AND '), params };
}
