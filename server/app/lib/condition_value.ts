import { ApiError } from './api_response.ts';
import { normalizeFieldValue, type FormField, type FormFieldType } from '../module/form/lib/schema.ts';

/**
 * 共享条件运算符库（视图筛选 / 看板筛选 / 流程条件 / 自定义 API 视图共用，不复制副本）：
 * - 统一 15 种运算符：eq/ne/contains/notContains/startsWith/endsWith/gt/gte/lt/lte/between/isNull/notNull/in/notIn；
 * - 按字段类型白名单校验；
 * - 值规范化（between 为 [min, max] 闭区间两值；in/notIn 为非空数组；isNull/notNull 无值；
 *   contains/notContains 对多选/复选须为可选项值）。
 * noun 仅用于报错文案（视图/看板筛选「筛选值」，流程条件「条件值」），保持既有接口错误提示不变。
 */
export const FILTER_OPERATORS = [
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
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/**
 * 文本类字段（input/textarea/serial）支持的运算符。
 * gt/gte/lt/lte/between 不在 v2 白名单内，但 v1 文本类允许比较运算，保留以兼容已保存的旧配置
 * （读取/校验/查询仍可用；前端 view-rules 与之一致）。
 */
const TEXT_OPERATORS = [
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
] as const satisfies readonly FilterOperator[];
/** 数字与日期时间类字段支持的运算符 */
const NUMBER_DATE_OPERATORS = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'isNull',
  'notNull',
] as const satisfies readonly FilterOperator[];
/** 标量引用类（单选/下拉/用户/部门/关联表单等）支持的运算符 */
const SCALAR_REF_OPERATORS = [
  'eq',
  'ne',
  'in',
  'notIn',
  'isNull',
  'notNull',
] as const satisfies readonly FilterOperator[];
/** 多选/复选类字段支持的运算符 */
const MULTI_OPERATORS = [
  'contains',
  'notContains',
  'in',
  'notIn',
  'isNull',
  'notNull',
] as const satisfies readonly FilterOperator[];
/** 开关字段支持的运算符 */
const SWITCH_OPERATORS = ['eq', 'ne', 'isNull', 'notNull'] as const satisfies readonly FilterOperator[];

const OPERATORS_BY_FIELD_TYPE: Record<FormFieldType, readonly FilterOperator[]> = {
  input: TEXT_OPERATORS,
  textarea: TEXT_OPERATORS,
  serial: TEXT_OPERATORS,
  number: NUMBER_DATE_OPERATORS,
  date: NUMBER_DATE_OPERATORS,
  datetime: NUMBER_DATE_OPERATORS,
  radio: SCALAR_REF_OPERATORS,
  select: SCALAR_REF_OPERATORS,
  userSelect: SCALAR_REF_OPERATORS,
  deptSelect: SCALAR_REF_OPERATORS,
  userPicker: SCALAR_REF_OPERATORS,
  deptPicker: SCALAR_REF_OPERATORS,
  rolePicker: SCALAR_REF_OPERATORS,
  relation: SCALAR_REF_OPERATORS,
  hidden: TEXT_OPERATORS,
  // 子表单（ADR-0008 单列 JSON 数组）不参与视图筛选/看板筛选/流程条件：无可用运算符
  subform: [],
  checkbox: MULTI_OPERATORS,
  multiSelect: MULTI_OPERATORS,
  switch: SWITCH_OPERATORS,
  // v2 新增原子字段：文本/标量/数值类按语义归类；区间、多值 JSON 与上传/签名不参与结构化筛选
  password: TEXT_OPERATORS,
  richText: TEXT_OPERATORS,
  colorPicker: TEXT_OPERATORS,
  signaturePad: TEXT_OPERATORS,
  rate: NUMBER_DATE_OPERATORS,
  slider: NUMBER_DATE_OPERATORS,
  time: SCALAR_REF_OPERATORS,
  treeSelect: SCALAR_REF_OPERATORS,
  dateRange: [],
  timeRange: [],
  cascader: [],
  transfer: [],
  tree: [],
  upload: [],
};

/** 字段类型支持的运算符白名单（视图搜索项配置、数据筛选、看板、流程条件与前端规则表共用） */
export function operatorsForFieldType(type: FormFieldType): readonly FilterOperator[] {
  return OPERATORS_BY_FIELD_TYPE[type] ?? [];
}

export function isFilterOperator(value: unknown): value is FilterOperator {
  return typeof value === 'string' && (FILTER_OPERATORS as readonly string[]).includes(value);
}

/** 无值运算符：isNull（为空）/ notNull（不为空） */
export function isValuelessOperator(operator: FilterOperator): boolean {
  return operator === 'isNull' || operator === 'notNull';
}

/** 集合值运算符：in（属于）/ notIn（不属于），值为非空数组 */
export function isListOperator(operator: FilterOperator): boolean {
  return operator === 'in' || operator === 'notIn';
}

/** 多选/复选字段（JSON 数组列） */
export function isMultiValueField(field: FormField): boolean {
  return field.type === 'checkbox' || field.type === 'multiSelect';
}

function normalizeScalar(field: FormField, raw: unknown, noun: string): unknown {
  if (raw === undefined || raw === null || raw === '') {
    throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
  }
  if (field.type === 'serial') {
    if (typeof raw !== 'string') {
      throw new ApiError(400, `字段「${field.label}」必须是字符串`);
    }
    return raw;
  }
  const value = normalizeFieldValue(field, raw);
  if (value === null) {
    throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
  }
  return value;
}

/** 多选/复选的单个选项值：非空字符串且属于字段可选项 */
function normalizeOptionValue(field: FormField, raw: unknown, noun: string): string {
  if (typeof raw !== 'string' || raw === '') {
    throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
  }
  if (!field.options.some((option) => option.value === raw)) {
    throw new ApiError(400, `字段「${field.label}」的值不在可选项中`);
  }
  return raw;
}

/** 按字段类型与运算符校验并规范化比较值（无值运算符返回 null） */
export function normalizeValueByOperator(
  field: FormField,
  operator: FilterOperator,
  raw: unknown,
  noun: '条件值' | '筛选值',
): unknown {
  if (isValuelessOperator(operator)) {
    return null;
  }
  if (operator === 'between') {
    if (!Array.isArray(raw) || raw.length !== 2) {
      throw new ApiError(400, `字段「${field.label}」的${noun}必须是包含两个值的数组`);
    }
    return [normalizeScalar(field, raw[0], noun), normalizeScalar(field, raw[1], noun)];
  }
  if (isListOperator(operator)) {
    if (!Array.isArray(raw)) {
      throw new ApiError(400, `字段「${field.label}」的${noun}必须是数组`);
    }
    if (raw.length === 0) {
      throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
    }
    return raw.map((item) =>
      isMultiValueField(field) ? normalizeOptionValue(field, item, noun) : normalizeScalar(field, item, noun),
    );
  }
  if (isMultiValueField(field)) {
    // checkbox / multiSelect 的 contains / notContains：值为单个可选项值
    return normalizeOptionValue(field, raw, noun);
  }
  return normalizeScalar(field, raw, noun);
}
