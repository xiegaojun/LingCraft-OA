import type {
  FormField,
  FormFieldType,
  ViewApiMethod,
  ViewColumnFormat,
  ViewControlType,
  ViewFilterOperator,
  ViewSourceType,
} from '@/types/api';

/**
 * 视图配置规则（与服务端 view 模块的白名单保持一致）：
 * 运算符按字段类型支持 eq/ne/contains/gt/gte/lt/lte/between；控件缺省按字段类型推导。
 */
export const VIEW_FILTER_OPERATORS: ViewFilterOperator[] = [
  'eq',
  'ne',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
];

const OPERATORS_BY_FIELD_TYPE: Record<FormFieldType, ViewFilterOperator[]> = {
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

export function operatorsForFieldType(type: FormFieldType | undefined): ViewFilterOperator[] {
  return type ? [...OPERATORS_BY_FIELD_TYPE[type]] : [...VIEW_FILTER_OPERATORS];
}

export const OPERATOR_LABELS: Record<ViewFilterOperator, string> = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  between: '介于',
};

export const VIEW_COLUMN_FORMATS: ViewColumnFormat[] = ['none', 'date', 'option', 'switch', 'relation'];

export const FORMAT_LABELS: Record<ViewColumnFormat, string> = {
  none: '无',
  date: '日期格式',
  option: '选项文本',
  switch: '开关',
  relation: '关联字段标题',
};

export const VIEW_CONTROL_TYPES: ViewControlType[] = ['input', 'number', 'select', 'date', 'datetime', 'switch'];

export const CONTROL_LABELS: Record<ViewControlType, string> = {
  input: '文本框',
  number: '数字框',
  select: '下拉选择',
  date: '日期选择',
  datetime: '日期时间选择',
  switch: '开关',
};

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

export function defaultControlForField(field: FormField | undefined): ViewControlType {
  return field ? DEFAULT_CONTROLS_BY_FIELD_TYPE[field.type] : 'input';
}

export const VIEW_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/** 视图数据源类型（与服务端 view 模块保持一致） */
export const VIEW_SOURCE_TYPES: ViewSourceType[] = ['single', 'join', 'api'];

export const VIEW_SOURCE_LABELS: Record<ViewSourceType, string> = {
  single: '单个表单',
  join: '组合多个表单',
  api: '自定义 API',
};

/** 自定义 API 数据源的请求方法与列格式化白名单 */
export const VIEW_API_METHODS: ViewApiMethod[] = ['GET', 'POST'];

export const API_COLUMN_FORMATS: ViewColumnFormat[] = ['none', 'date', 'switch'];

/** 自定义 API 数据源的搜索控件（无表单选项元数据，不提供下拉选择） */
export const API_SEARCH_CONTROLS: ViewControlType[] = ['input', 'number', 'date', 'datetime', 'switch'];

export const DEFAULT_API_TIMEOUT_MS = 5000;
