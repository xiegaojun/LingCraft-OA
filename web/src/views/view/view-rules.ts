import type {
  FormField,
  FormFieldType,
  ViewApiMethod,
  ViewButtonPosition,
  ViewColumnFormat,
  ViewControlType,
  ViewFilterOperator,
  ViewSelectionMode,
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
  time: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'isNull', 'notNull'],
  treeSelect: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  dateRange: [],
  timeRange: [],
  cascader: [],
  transfer: [],
  tree: [],
  upload: [],
  mention: TEXT_OPERATORS,
  segmented: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  autoId: TEXT_OPERATORS,
  city: [],
  tdtMap: [],
  dataTable: [],
  vxeTable: [],
  dataSelect: ['eq', 'ne', 'in', 'notIn', 'isNull', 'notNull'],
  tableForm: [],
  tableFormPro: [],
  nestedTableForm: [],
  nestedSubTableForm: [],
  infiniteTableForm: [],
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

export const VIEW_CONTROL_TYPES: ViewControlType[] = [
  'input',
  'number',
  'select',
  'multiSelect',
  'date',
  'datetime',
  'switch',
  'user',
  'dept',
  'relation',
];

export const CONTROL_LABELS: Record<ViewControlType, string> = {
  input: '文本框',
  number: '数字框',
  select: '下拉选择',
  multiSelect: '多选下拉',
  date: '日期选择',
  datetime: '日期时间选择',
  switch: '开关',
  user: '用户选择',
  dept: '部门选择',
  relation: '关联表单',
};

const DEFAULT_CONTROLS_BY_FIELD_TYPE: Record<FormFieldType, ViewControlType> = {
  input: 'input',
  textarea: 'input',
  number: 'number',
  date: 'date',
  datetime: 'datetime',
  radio: 'select',
  checkbox: 'multiSelect',
  select: 'select',
  multiSelect: 'multiSelect',
  switch: 'switch',
  userSelect: 'user',
  deptSelect: 'dept',
  userPicker: 'user',
  deptPicker: 'dept',
  rolePicker: 'multiSelect',
  relation: 'relation',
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
  treeSelect: 'select',
  upload: 'input',
  richText: 'input',
  signaturePad: 'input',
  mention: 'input',
  segmented: 'select',
  autoId: 'input',
  city: 'input',
  tdtMap: 'input',
  dataTable: 'input',
  vxeTable: 'input',
  dataSelect: 'select',
  tableForm: 'input',
  tableFormPro: 'input',
  nestedTableForm: 'input',
  nestedSubTableForm: 'input',
  infiniteTableForm: 'input',
};

export function defaultControlForField(field: FormField | undefined): ViewControlType {
  return field ? DEFAULT_CONTROLS_BY_FIELD_TYPE[field.type] : 'input';
}

/** 表格选择模式（无 / 单选 / 多选） */
export const VIEW_SELECTION_MODES: ViewSelectionMode[] = ['multi', 'single', 'none'];

export const SELECTION_MODE_LABELS: Record<ViewSelectionMode, string> = {
  none: '无',
  single: '单选',
  multi: '多选',
};

/** 视图按钮位置：工具栏 / 行操作 */
export const VIEW_BUTTON_POSITIONS: ViewButtonPosition[] = ['toolbar', 'row'];

export const VIEW_BUTTON_POSITION_LABELS: Record<ViewButtonPosition, string> = {
  toolbar: '工具栏',
  row: '行操作',
};

/** 业务表系统字段（与服务端 form/lib/display-fields.ts 保持一致） */
export interface ViewSystemFieldDef {
  key: string;
  column: string;
  label: string;
  type: FormFieldType;
}

export const VIEW_SYSTEM_FIELDS: ViewSystemFieldDef[] = [
  { key: 'id', column: 'id', label: 'ID', type: 'number' },
  { key: 'createdAt', column: 'created_at', label: '创建时间', type: 'datetime' },
  { key: 'updatedAt', column: 'updated_at', label: '更新时间', type: 'datetime' },
  { key: 'createdBy', column: 'created_by', label: '创建人', type: 'number' },
  { key: 'updatedBy', column: 'updated_by', label: '更新人', type: 'number' },
  { key: 'flowStatus', column: 'flow_status', label: '流程状态', type: 'input' },
  { key: 'flowInstanceId', column: 'flow_instance_id', label: '流程实例', type: 'number' },
];

function syntheticField(name: string, label: string, type: FormFieldType): FormField {
  return {
    name,
    label,
    type,
    required: false,
    defaultValue: null,
    placeholder: '',
    options: [],
    hidden: false,
  };
}

/** 业务组件显示名称的附加键（与服务端 businessDisplayKey 一致） */
export function businessDisplayKeyOf(field: FormField): string | null {
  if (field.type === 'relation') {
    return `${field.name}Title`;
  }
  if (
    field.type === 'userSelect' ||
    field.type === 'deptSelect' ||
    field.type === 'userPicker' ||
    field.type === 'deptPicker' ||
    field.type === 'rolePicker'
  ) {
    // 角色默认多选（显式 multiple=false 为单选）；用户/部门默认单选
    const multiple = field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true;
    if (multiple) {
      return `${field.name}Names`;
    }
    return `${field.name}Name`;
  }
  return null;
}

/** 主表/被关联表的全部可配置字段（按 业务字段 / 派生显示字段 / 系统字段 分组）：隐藏与子表单字段不参与列配置 */
export interface TableFieldGroup {
  base: FormField[];
  derived: FormField[];
  system: FormField[];
  all: FormField[];
}

/**
 * 组装一张表的全量字段：
 * - prefix 为空为主表；显式关联传别名；旧兼容关联传关联字段名；
 * - labelPrefix 非空时加在字段标签前（旧兼容关联：`主字段标签 / `，与后端 joinedFields 标签一致）。
 */
export function tableFieldGroup(fields: FormField[], prefix = '', labelPrefix = ''): TableFieldGroup {
  const joinName = (name: string): string => (prefix ? `${prefix}.${name}` : name);
  const labelOf = (label: string): string => `${labelPrefix}${label}`;
  const base: FormField[] = [];
  const derived: FormField[] = [];
  for (const field of fields) {
    if (field.hidden || field.type === 'subform') {
      continue;
    }
    base.push(prefix ? { ...field, name: joinName(field.name), label: labelOf(field.label) } : field);
    const derivedKey = businessDisplayKeyOf(field);
    if (derivedKey) {
      const label = field.type === 'relation' ? `${field.label}标题` : `${field.label}名称`;
      derived.push(syntheticField(joinName(derivedKey), labelOf(label), 'input'));
    }
  }
  const system = VIEW_SYSTEM_FIELDS.map((def) => syntheticField(joinName(def.key), labelOf(def.label), def.type));
  return { base, derived, system, all: [...base, ...derived, ...system] };
}

/** 列字段下拉的分组（按表：主表 / 被关联表别名） */
export interface ViewFieldOptionGroup {
  key: string;
  label: string;
  fields: FormField[];
}

/** 数据源分组：主表 + 显式关联别名（或旧关联字段）；单表单仅主表 */
export function buildFieldGroups(options: {
  sourceType: ViewSourceType;
  mainForm: { name: string; fields: FormField[] } | null;
  joins?: Array<{ alias: string; formId: number | null }>;
  forms: Array<{ id: number; name: string; fields: FormField[] }>;
}): ViewFieldOptionGroup[] {
  const { sourceType, mainForm, joins = [], forms } = options;
  if (!mainForm) {
    return [];
  }
  const groups: ViewFieldOptionGroup[] = [
    { key: 'main', label: `主表：${mainForm.name}`, fields: tableFieldGroup(mainForm.fields).all },
  ];
  if (sourceType !== 'join') {
    return groups;
  }
  if (joins.length > 0) {
    for (const join of joins) {
      const target = forms.find((form) => form.id === join.formId);
      if (!target) {
        continue;
      }
      const alias = join.alias.trim();
      if (!alias) {
        continue;
      }
      const table = tableFieldGroup(target.fields, alias);
      groups.push({ key: `join:${alias}`, label: `被关联表：${alias}（${target.name}）`, fields: table.all });
    }
    return groups;
  }
  // 旧兼容：未配置显式关联时，经主表单关联表单字段自动 JOIN（relation.target 寻址）
  for (const field of mainForm.fields) {
    if (field.type !== 'relation' || field.hidden || !field.targetFormId) {
      continue;
    }
    const target = forms.find((form) => form.id === field.targetFormId);
    if (!target) {
      continue;
    }
    const table = tableFieldGroup(target.fields, field.name, `${field.label} / `);
    groups.push({
      key: `legacy:${field.name}`,
      label: `被关联表：${field.name}（${target.name}）`,
      fields: table.all,
    });
  }
  return groups;
}

export const VIEW_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
export const DEFAULT_VIEW_PAGE_SIZE = 10;

/**
 * 可排序列（标量列）字段类型：与服务端 form/lib/display-fields.ts 的 isSortableFormFieldType 保持一致；
 * 子表/表格表单、上传、富文本、签名、复杂 JSON（区间/级联/穿梭/树/地图等）不可排序；
 * 派生展示列（关联显示名、选择器姓名等）不在此判断范围，由列字段解析单独排除。
 */
const NON_SORTABLE_FIELD_TYPES: readonly FormFieldType[] = [
  'subform',
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
  'dataTable',
  'vxeTable',
  'upload',
  'richText',
  'signaturePad',
  'dateRange',
  'timeRange',
  'cascader',
  'transfer',
  'tree',
  'city',
  'tdtMap',
];

export function isSortableViewFieldType(type: FormFieldType | undefined): boolean {
  return type !== undefined && !NON_SORTABLE_FIELD_TYPES.includes(type);
}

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

/** 自定义 API 数据源的搜索控件（无表单选项元数据，不提供下拉选项；可用通用控件） */
export const API_SEARCH_CONTROLS: ViewControlType[] = [...VIEW_CONTROL_TYPES];

export const DEFAULT_API_TIMEOUT_MS = 5000;
