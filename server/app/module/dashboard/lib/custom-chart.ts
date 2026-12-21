import { ApiError } from '../../../lib/api_response.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import type { FormField } from '../../form/lib/schema.ts';
import { formatDate, formatDateTime } from '../../form/lib/time.ts';

/**
 * 自定义图表（#65）单数据源配置辅助：
 * - 数据源字段白名单（可多列勾选；未隐藏且非子表单/表格表单族）；
 * - 可选排序（字段须在数据源字段白名单内，方向 asc|desc）与条数上限（1-1000，缺省 1000）；
 * - 原始行值规范化（数值/开关/多选数组/日期 YYYY-MM-DD/日期时间 YYYY-MM-DD HH:mm:ss）。
 */
export const CUSTOM_SOURCE_LIMIT_MAX = 1000;
export const CUSTOM_SOURCE_LIMIT_DEFAULT = 1000;
export const CUSTOM_SORT_ORDERS = ['asc', 'desc'] as const;
export type CustomSortOrder = (typeof CUSTOM_SORT_ORDERS)[number];

export interface DashboardCustomSort {
  field: string;
  order: CustomSortOrder;
}

/** 子表单/表格表单族（ADR-0008 单列 JSON 行数组）不参与看板取数，也不作为自定义图表原始行字段 */
const EXCLUDED_SOURCE_FIELD_TYPES = new Set([
  'subform',
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
]);

export function isCustomSourceFieldAllowed(field: FormField): boolean {
  return !field.hidden && !EXCLUDED_SOURCE_FIELD_TYPES.has(field.type);
}

/** 数据源字段白名单：非空字符串数组，字段须存在、未隐藏且类型允许，不允许重复 */
export function parseCustomFields(value: unknown, fields: FormField[]): string[] {
  if (value === undefined || value === null) {
    throw new ApiError(400, '请选择自定义图表的数据源字段');
  }
  if (!Array.isArray(value)) {
    throw new ApiError(400, '自定义图表的数据源字段格式错误');
  }
  if (value.length === 0) {
    throw new ApiError(400, '请选择自定义图表的数据源字段');
  }
  const byName = new Map(fields.map((field) => [field.name, field]));
  const selected: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ApiError(400, '自定义图表的数据源字段格式错误');
    }
    const name = raw.trim();
    if (selected.includes(name)) {
      throw new ApiError(400, `数据源字段「${name}」重复`);
    }
    const field = byName.get(name);
    if (!field) {
      throw new ApiError(400, `数据源字段「${name}」不存在`);
    }
    if (field.hidden) {
      throw new ApiError(400, `数据源字段「${field.label}」已隐藏`);
    }
    if (EXCLUDED_SOURCE_FIELD_TYPES.has(field.type)) {
      throw new ApiError(400, `字段「${field.label}」不支持作为数据源字段`);
    }
    selected.push(name);
  }
  return selected;
}

/** 可选排序：field 须在数据源字段白名单内；order 缺省 asc（asc|desc） */
export function parseCustomSort(value: unknown, selectedFields: string[]): DashboardCustomSort | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isPlainObject(value)) {
    throw new ApiError(400, '排序配置格式错误');
  }
  const rawField = value.field;
  if (rawField === undefined || rawField === null || rawField === '') {
    return undefined;
  }
  if (typeof rawField !== 'string') {
    throw new ApiError(400, '排序配置格式错误');
  }
  const field = rawField.trim();
  if (!selectedFields.includes(field)) {
    throw new ApiError(400, `排序字段「${field}」须在数据源字段中`);
  }
  if (value.order === undefined || value.order === null || value.order === '') {
    return { field, order: 'asc' };
  }
  if (typeof value.order !== 'string' || !(CUSTOM_SORT_ORDERS as readonly string[]).includes(value.order)) {
    throw new ApiError(400, '排序方向不合法');
  }
  return { field, order: value.order as CustomSortOrder };
}

/** 可选条数上限：1-1000 的整数，缺省 1000 */
export function parseCustomLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return CUSTOM_SOURCE_LIMIT_DEFAULT;
  }
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    num = Number(value.trim());
  } else {
    num = Number.NaN;
  }
  if (!Number.isInteger(num) || num < 1 || num > CUSTOM_SOURCE_LIMIT_MAX) {
    throw new ApiError(400, `条数上限必须是 1-${CUSTOM_SOURCE_LIMIT_MAX} 的整数`);
  }
  return num;
}

/** 原始行单元格值规范化（按字段类型：数值、开关布尔、多选数组、日期/日期时间字符串等） */
export function normalizeCustomCell(field: FormField, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (field.type) {
    case 'number':
    case 'rate':
    case 'slider': {
      const num = Number(value);
      return Number.isFinite(num) ? num : null;
    }
    case 'switch': {
      if (typeof value === 'boolean') {
        return value;
      }
      if (typeof value === 'string') {
        return value === '1' || value.toLowerCase() === 'true';
      }
      return Boolean(Number(value));
    }
    case 'checkbox':
    case 'multiSelect': {
      if (Array.isArray(value)) {
        return value;
      }
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value) as unknown;
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
      return [];
    }
    case 'date':
      return formatDate(value) ?? null;
    case 'datetime':
      return formatDateTime(value) ?? null;
    case 'serial':
      return String(value);
    case 'userPicker':
    case 'deptPicker':
    case 'rolePicker': {
      if (Array.isArray(value)) {
        return value.map((item) => Number(item));
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            return Array.isArray(parsed) ? parsed.map((item) => Number(item)) : [];
          } catch {
            return [];
          }
        }
        const num = Number(trimmed);
        return Number.isFinite(num) ? num : trimmed;
      }
      return value;
    }
    case 'userSelect':
    case 'deptSelect':
    case 'relation': {
      const num = Number(value);
      return Number.isFinite(num) ? num : null;
    }
    default:
      if (typeof value === 'bigint') {
        return Number(value);
      }
      if (value instanceof Date) {
        return value.toISOString();
      }
      return value;
  }
}

/** 按数据源字段白名单从原始数据库行提取 `{ 字段: 值 }` */
export function normalizeCustomRow(fields: FormField[], raw: Record<string, unknown>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const field of fields) {
    row[field.name] = normalizeCustomCell(field, raw[field.name]);
  }
  return row;
}

/** 自定义图表变量求值与占位符替换（变量区校验与表达式求值在后续切片补齐） */
export function evaluateCustomOption(
  config: { option: Record<string, unknown>; variables?: Record<string, unknown> },
  rows: Record<string, unknown>[],
  count: number,
): Record<string, unknown> {
  void rows;
  void count;
  return JSON.parse(JSON.stringify(config.option)) as Record<string, unknown>;
}
