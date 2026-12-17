import { ApiError } from '../../../lib/api_response.ts';
import {
  FILTER_OPERATORS,
  operatorsForFieldType,
  type FilterOperator,
} from '../../form/lib/record-query.ts';
import type { FormField, FormFieldType } from '../../form/lib/schema.ts';

/**
 * 视图配置（GLOSSARY: 视图是面向列表页的查询定义：列配置、顶部搜索项与数据源）。
 * 列与搜索项均按数据源表单的字段元数据做白名单校验；未知属性忽略。
 */
export const VIEW_COLUMN_FORMATS = ['none', 'date', 'option', 'switch', 'relation'] as const;
export type ViewColumnFormat = (typeof VIEW_COLUMN_FORMATS)[number];

export const VIEW_CONTROL_TYPES = ['input', 'number', 'select', 'date', 'datetime', 'switch'] as const;
export type ViewControlType = (typeof VIEW_CONTROL_TYPES)[number];

export const VIEW_PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_VIEW_PAGE_SIZE = 20;

export interface ViewColumn {
  field: string;
  title: string;
  visible: boolean;
  order: number;
  width: number | null;
  format: ViewColumnFormat;
  /** 仅 format = 'date' 时生效的日期格式（YYYY/MM/DD/HH/mm/ss 组合），null 表示按字段类型默认 */
  dateFormat: string | null;
}

export interface ViewSearchItem {
  field: string;
  operator: FilterOperator;
  control: ViewControlType;
}

const DEFAULT_CONTROLS_BY_FIELD_TYPE: Record<FormFieldType, ViewControlType> = {
  input: 'input',
  textarea: 'input',
  number: 'number',
  date: 'date',
  datetime: 'datetime',
  radio: 'select',
  checkbox: 'select',
  select: 'select',
  multiSelect: 'select',
  switch: 'switch',
  userSelect: 'input',
  deptSelect: 'input',
  relation: 'input',
  serial: 'input',
};

const NAME_MAX_LENGTH = 64;
const TITLE_MAX_LENGTH = 64;
const WIDTH_MIN = 1;
const WIDTH_MAX = 2000;
const DATE_FORMAT_MAX_LENGTH = 32;
const DATE_FORMAT_PATTERN = /^(?:YYYY|MM|DD|HH|mm|ss|年|月|日|时|分|秒|[-/:.\sT])+$/;

export function requireViewObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
}

export function parseViewName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入视图名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `视图名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

/** 数据源表单 id：正整数或纯数字字符串 */
export function parseViewFormId(value: unknown): number {
  let id: number;
  if (typeof value === 'number') {
    id = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    id = Number(value.trim());
  } else {
    throw new ApiError(400, '请选择数据源表单');
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, '请选择数据源表单');
  }
  return id;
}

export function parseViewPageSize(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_VIEW_PAGE_SIZE;
  }
  const size = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(size) || !(VIEW_PAGE_SIZES as readonly number[]).includes(size)) {
    throw new ApiError(400, '分页大小仅支持 10、20、50、100');
  }
  return size;
}

/** 默认列配置：表单未隐藏字段按字段顺序全部显示，列标题取字段标签，格式化为「无」 */
export function defaultViewColumns(fields: FormField[]): ViewColumn[] {
  return fields
    .filter((field) => !field.hidden)
    .map((field, index) => ({
      field: field.name,
      title: field.label,
      visible: true,
      order: index,
      width: null,
      format: 'none' as const,
      dateFormat: null,
    }));
}

function parseColumnFormat(value: unknown, label: string): ViewColumnFormat {
  if (value === undefined || value === null) {
    return 'none';
  }
  if (typeof value !== 'string' || !(VIEW_COLUMN_FORMATS as readonly string[]).includes(value)) {
    throw new ApiError(400, `列「${label}」的格式化方式不支持`);
  }
  return value as ViewColumnFormat;
}

function parseColumnDateFormat(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `列「${label}」的日期格式不合法`);
  }
  const trimmed = value.trim();
  if (trimmed.length > DATE_FORMAT_MAX_LENGTH || !DATE_FORMAT_PATTERN.test(trimmed)) {
    throw new ApiError(400, `列「${label}」的日期格式不合法`);
  }
  return trimmed;
}

/** 校验并规范化列配置：字段必须存在于表单元数据且不重复；按 order 升序排列并规范化为 0..n-1 */
export function normalizeViewColumns(input: unknown, fields: FormField[]): ViewColumn[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, '视图列配置格式错误');
  }
  const fieldMap = new Map(fields.map((field) => [field.name, field]));
  const seen = new Set<string>();
  const parsed: Array<{ column: ViewColumn; index: number }> = [];
  input.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '视图列配置格式错误');
    }
    const item = raw as Record<string, unknown>;
    const fieldName = typeof item.field === 'string' ? item.field.trim() : '';
    const field = fieldName ? fieldMap.get(fieldName) : undefined;
    if (!field) {
      throw new ApiError(400, `列字段「${fieldName || String(item.field ?? '')}」不存在`);
    }
    if (seen.has(fieldName)) {
      throw new ApiError(400, `列字段「${fieldName}」重复`);
    }
    seen.add(fieldName);

    let title = field.label;
    if (item.title !== undefined && item.title !== null) {
      if (typeof item.title !== 'string') {
        throw new ApiError(400, `列「${field.label}」的列标题必须是字符串`);
      }
      const trimmed = item.title.trim();
      if (trimmed.length > TITLE_MAX_LENGTH) {
        throw new ApiError(400, `列「${field.label}」的列标题不能超过 ${TITLE_MAX_LENGTH} 个字符`);
      }
      if (trimmed) {
        title = trimmed;
      }
    }

    let visible = true;
    if (item.visible !== undefined && item.visible !== null) {
      if (typeof item.visible !== 'boolean') {
        throw new ApiError(400, `列「${field.label}」的显示配置必须为布尔值`);
      }
      visible = item.visible;
    }

    let order = index;
    if (item.order !== undefined && item.order !== null) {
      if (typeof item.order !== 'number' || !Number.isInteger(item.order)) {
        throw new ApiError(400, `列「${field.label}」的顺序必须是整数`);
      }
      order = item.order;
    }

    let width: number | null = null;
    if (item.width !== undefined && item.width !== null && item.width !== '') {
      if (
        typeof item.width !== 'number' ||
        !Number.isInteger(item.width) ||
        item.width < WIDTH_MIN ||
        item.width > WIDTH_MAX
      ) {
        throw new ApiError(400, `列「${field.label}」的宽度必须是 ${WIDTH_MIN}-${WIDTH_MAX} 的整数`);
      }
      width = item.width;
    }

    const format = parseColumnFormat(item.format, field.label);
    const dateFormat = parseColumnDateFormat(item.dateFormat, field.label);

    parsed.push({
      column: { field: fieldName, title, visible, order, width, format, dateFormat },
      index,
    });
  });
  parsed.sort((a, b) => a.column.order - b.column.order || a.index - b.index);
  return parsed.map((entry, position) => ({ ...entry.column, order: position }));
}

/** 校验并规范化搜索项：字段存在于表单字段元数据，运算符按字段类型白名单，控件缺省按字段类型推导 */
export function normalizeViewSearchItems(input: unknown, fields: FormField[]): ViewSearchItem[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, '视图搜索项配置格式错误');
  }
  const fieldMap = new Map(fields.map((field) => [field.name, field]));
  return input.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '视图搜索项配置格式错误');
    }
    const item = raw as Record<string, unknown>;
    const fieldName = typeof item.field === 'string' ? item.field.trim() : '';
    const field = fieldName ? fieldMap.get(fieldName) : undefined;
    if (!field) {
      throw new ApiError(400, `搜索项字段「${fieldName || String(item.field ?? '')}」不存在`);
    }
    const operator = item.operator;
    if (typeof operator !== 'string' || !(FILTER_OPERATORS as readonly string[]).includes(operator)) {
      throw new ApiError(400, `不支持的筛选运算符「${String(operator ?? '')}」`);
    }
    if (!operatorsForFieldType(field.type).includes(operator as FilterOperator)) {
      throw new ApiError(400, `字段「${field.label}」不支持运算符「${operator}」`);
    }
    let control = DEFAULT_CONTROLS_BY_FIELD_TYPE[field.type];
    if (item.control !== undefined && item.control !== null && item.control !== '') {
      if (typeof item.control !== 'string' || !(VIEW_CONTROL_TYPES as readonly string[]).includes(item.control)) {
        throw new ApiError(400, `搜索项字段「${field.label}」的控件「${String(item.control)}」不支持`);
      }
      control = item.control as ViewControlType;
    }
    return { field: fieldName, operator: operator as FilterOperator, control };
  });
}
