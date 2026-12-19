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
 * 视图配置规则（与服务端 view 模块 / 共享条件库 server/app/lib/condition_value.ts 保持一致）：
 * 统一 15 种运算符按字段类型白名单支持；控件缺省按字段类型推导。
 */
export const VIEW_FILTER_OPERATORS: ViewFilterOperator[] = [
  'eq',
  'ne',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'isNull',
  'notNull',
  'in',
  'notIn',
];

// 文本类保留 gt/gte/lt/lte/between：兼容 v1 已保存的旧配置（与服务端 condition_value.ts 一致）
const TEXT_OPERATORS: ViewFilterOperator[] = [
  'eq',
  'ne',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in',
  'notIn',
  'isNull',
  'notNull',
];

const OPERATORS_BY_FIELD_TYPE: Record<FormFieldType, ViewFilterOperator[]> = {
  input: TEXT_OPERATORS,
  textarea: TEXT_OPERATORS,
  serial: TEXT_OPERATORS,
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'isNull', 'notNull'],
  date: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'isNull', 'notNull'],
  datetime: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'isNull', 'notNull'],
  radio: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  select: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  switch: ['eq', 'ne', 'isNull', 'notNull'],
  userSelect: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  deptSelect: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  userPicker: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  deptPicker: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  rolePicker: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  relation: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  checkbox: ['contains', 'notContains', 'in', 'notIn', 'isNull', 'notNull'],
  multiSelect: ['contains', 'notContains', 'in', 'notIn', 'isNull', 'notNull'],
  hidden: TEXT_OPERATORS,
  subform: [],
  password: TEXT_OPERATORS,
  richText: TEXT_OPERATORS,
  colorPicker: TEXT_OPERATORS,
  signaturePad: TEXT_OPERATORS,
  rate: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'isNull', 'notNull'],
  slider: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'isNull', 'notNull'],
  time: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  treeSelect: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  dateRange: [],
  timeRange: [],
  cascader: [],
  transfer: [],
  tree: [],
  upload: [],
};

export function operatorsForFieldType(type: FormFieldType | undefined): ViewFilterOperator[] {
  return type ? [...OPERATORS_BY_FIELD_TYPE[type]] : [...VIEW_FILTER_OPERATORS];
}

export const OPERATOR_LABELS: Record<ViewFilterOperator, string> = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  notContains: '不包含',
  startsWith: '开头是',
  endsWith: '结尾是',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  between: '介于',
  isNull: '为空',
  notNull: '不为空',
  in: '属于',
  notIn: '不属于',
};

/** 无值运算符：isNull（为空）/ notNull（不为空），筛选/条件值控件不渲染（提交时值为 null） */
export function isValuelessOperator(operator: ViewFilterOperator): boolean {
  return operator === 'isNull' || operator === 'notNull';
}

/** 集合值运算符：in（属于）/ notIn（不属于），值控件为多选（提交时值为数组） */
export function isListOperator(operator: ViewFilterOperator): boolean {
  return operator === 'in' || operator === 'notIn';
}

/** 区间运算符：between（介于），值控件为双控件（提交时值为 [min, max]） */
export function isBetweenOperator(operator: ViewFilterOperator): boolean {
  return operator === 'between';
}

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
  userPicker: 'input',
  deptPicker: 'input',
  rolePicker: 'input',
  relation: 'input',
  serial: 'input',
  hidden: 'input',
  subform: 'input',
  password: 'input',
  rate: 'number',
  slider: 'number',
  colorPicker: 'input',
  time: 'input',
  dateRange: 'date',
  timeRange: 'input',
  cascader: 'input',
  transfer: 'input',
  tree: 'input',
  treeSelect: 'input',
  upload: 'input',
  richText: 'input',
  signaturePad: 'input',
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
