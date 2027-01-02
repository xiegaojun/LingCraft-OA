import { ApiError } from '../../../lib/api_response.ts';
import { CUSTOM_BUTTON_KEY_PATTERN } from '../../../lib/button_codes.ts';
import { parseEventScripts } from '../../../lib/script.ts';
import { requireObject } from '../../../lib/validation.ts';
import { assertFormulaSyntax } from './formula.ts';
import { normalizeChartNode, normalizeBooleanField, type FormChartLayoutNode } from './chart.ts';
import { normalizeMermaidNode, type FormMermaidLayoutNode } from './mermaid.ts';
import { normalizeDisplayNode, type FormDisplayLayoutNode } from './display.ts';
import type { FilterOperator } from '../../../lib/condition_value.ts';

/** 表单字段类型白名单（组件 → 物理列类型），与 GLOSSARY / Spec「表单」一节一致 */
export const FIELD_TYPES = [
  'input',
  'textarea',
  'password',
  'number',
  'rate',
  'slider',
  'colorPicker',
  'date',
  'datetime',
  'time',
  'dateRange',
  'timeRange',
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'cascader',
  'transfer',
  'tree',
  'treeSelect',
  'upload',
  'richText',
  'signaturePad',
  'switch',
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
  'serial',
  'hidden',
  'subform',
  'mention',
  'segmented',
  'autoId',
  'city',
  'tdtMap',
  'dataTable',
  'vxeTable',
  'dataSelect',
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
] as const;

export type FormFieldType = (typeof FIELD_TYPES)[number];

/** 字段类型 → 物理列类型（物理列默认允许 NULL，必填由应用层校验；弹窗选择器多选时由 columnTypeForField 改为 JSON） */
export const FIELD_COLUMN_TYPES: Record<FormFieldType, string> = {
  input: 'VARCHAR(255)',
  textarea: 'TEXT',
  password: 'VARCHAR(255)',
  number: 'DECIMAL(18,4)',
  rate: 'DECIMAL(6,2)',
  slider: 'DECIMAL(18,4)',
  colorPicker: 'VARCHAR(32)',
  date: 'DATE',
  datetime: 'DATETIME',
  time: 'TIME',
  dateRange: 'JSON',
  timeRange: 'JSON',
  radio: 'VARCHAR(64)',
  checkbox: 'JSON',
  select: 'VARCHAR(64)',
  multiSelect: 'JSON',
  cascader: 'JSON',
  transfer: 'JSON',
  tree: 'JSON',
  treeSelect: 'VARCHAR(64)',
  upload: 'JSON',
  richText: 'MEDIUMTEXT',
  signaturePad: 'MEDIUMTEXT',
  switch: 'TINYINT(1)',
  userSelect: 'BIGINT',
  deptSelect: 'BIGINT',
  userPicker: 'BIGINT',
  deptPicker: 'BIGINT',
  rolePicker: 'BIGINT',
  relation: 'BIGINT',
  serial: 'VARCHAR(64)',
  hidden: 'VARCHAR(255)',
  subform: 'JSON',
  mention: 'VARCHAR(255)',
  segmented: 'VARCHAR(64)',
  autoId: 'VARCHAR(64)',
  city: 'JSON',
  tdtMap: 'JSON',
  dataTable: 'JSON',
  vxeTable: 'JSON',
  dataSelect: 'VARCHAR(64)',
  tableForm: 'JSON',
  tableFormPro: 'JSON',
  nestedTableForm: 'JSON',
  nestedSubTableForm: 'JSON',
  infiniteTableForm: 'JSON',
};

/** 子表单子字段类型白名单（不含子表单本身：不可嵌套，ADR-0008） */
export const SUBFORM_FIELD_TYPES = [
  'input',
  'textarea',
  'number',
  'date',
  'datetime',
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'switch',
] as const;
export type SubFormFieldType = (typeof SUBFORM_FIELD_TYPES)[number];

/** 表格表单族字段类型（单列 JSON 行数组；共享子字段列元数据 subFields） */
export const ROW_TABLE_FIELD_TYPES: readonly FormFieldType[] = [
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
];

/** 嵌套表格表单类型（每行额外携带 nestedRows 数组，按 nestedSubFields 校验） */
export const NESTED_ROW_TABLE_FIELD_TYPES: readonly FormFieldType[] = ['nestedTableForm', 'nestedSubTableForm'];

/** 表格表单行配置（自定 schema：最小/最大行数、行号、行复制） */
export interface FormRowConfig {
  minRows: number;
  /** 最大行数（null 表示不限） */
  maxRows: number | null;
  showRowNumber: boolean;
  copyable: boolean;
}

/** 子表单子字段元数据（标签/列名/类型/必填/选项子集） */
export interface SubFormField {
  name: string;
  label: string;
  type: SubFormFieldType;
  required: boolean;
  options: FieldOption[];
}

/** 选项类字段（单选、多选、下拉单选、下拉多选、分段选择、弹窗选择、级联、穿梭框、树、树选择） */
export const OPTION_FIELD_TYPES: readonly FormFieldType[] = [
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'segmented',
  'dataSelect',
  'cascader',
  'transfer',
  'tree',
  'treeSelect',
];

/** 弹窗选择器字段（userPicker/deptPicker 默认单选可配多选；rolePicker 默认多选可配单选） */
export const PICKER_FIELD_TYPES: readonly FormFieldType[] = ['userPicker', 'deptPicker', 'rolePicker'];

/** 业务组件字段（用户选择、部门选择、关联表单、流水号、弹窗选择器）：值由后端校验/生成，不支持默认值 */
export const BUSINESS_FIELD_TYPES: readonly FormFieldType[] = [
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
  'serial',
];

export function isBusinessFieldType(type: FormFieldType): boolean {
  return BUSINESS_FIELD_TYPES.includes(type);
}

export function isPickerFieldType(type: FormFieldType): boolean {
  return PICKER_FIELD_TYPES.includes(type);
}

/** 弹窗选择器「带出字段」可用的源字段白名单（按选择器类型区分；不含密码等敏感字段） */
export const PICKER_CARRY_SOURCES: Record<'userPicker' | 'deptPicker' | 'rolePicker', readonly string[]> = {
  userPicker: ['name', 'username', 'phone', 'email', 'dept', 'roles', 'status'],
  deptPicker: ['name', 'parent', 'leader', 'sort'],
  rolePicker: ['name', 'remark'],
};

/** 可作为带出目标字段的字段类型（隐藏域或任意普通字段；不含业务组件/子表单/流水号） */
export const CARRY_TARGET_TYPES: readonly FormFieldType[] = [
  'input',
  'textarea',
  'number',
  'date',
  'datetime',
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'switch',
  'hidden',
];

/** 弹窗选择器带出字段映射：选中后把 source 指代的数据写入当前表单 target 字段 */
export interface PickerCarryOver {
  source: string;
  target: string;
}

/** 字段对应物理列类型：单选弹窗选择器 BIGINT，多选弹窗选择器（含多选角色）与多选弹窗选择为 JSON，其余按字段类型映射 */
export function columnTypeForField(field: Pick<FormField, 'type' | 'multiple'>): string {
  if (field.type === 'userPicker' || field.type === 'deptPicker' || field.type === 'rolePicker') {
    const multiple = field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true;
    if (multiple) {
      return 'JSON';
    }
  }
  if (field.type === 'dataSelect' && field.multiple === true) {
    return 'JSON';
  }
  return FIELD_COLUMN_TYPES[field.type];
}

/** 每张业务表自动携带的系统列（字段列名不得与之重名） */
export const SYSTEM_COLUMNS = [
  'id',
  'created_by',
  'created_at',
  'updated_by',
  'updated_at',
  'is_deleted',
  'deleted_by',
  'deleted_at',
  'flow_status',
  'flow_instance_id',
] as const;

/** 表名 / 列名标识符规则：小写字母开头，仅包含小写字母、数字与下划线 */
export const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
export const IDENTIFIER_MAX_LENGTH = 64;

/** 默认业务表名前缀：lc_form_<id> */
export const DEFAULT_TABLE_PREFIX = 'lc_form_';

/**
 * MySQL 保留字（用于表名与列名校验，小写比较）。
 * 覆盖 MySQL 8/9 的常见保留字，避免 CREATE TABLE 时因标识符未转义语义或语法冲突。
 */
export const MYSQL_RESERVED_WORDS: ReadonlySet<string> = new Set([
  'accessible',
  'add',
  'all',
  'alter',
  'analyze',
  'and',
  'as',
  'asc',
  'asensitive',
  'before',
  'between',
  'bigint',
  'binary',
  'blob',
  'both',
  'by',
  'call',
  'cascade',
  'case',
  'change',
  'char',
  'character',
  'check',
  'collate',
  'column',
  'condition',
  'constraint',
  'continue',
  'convert',
  'create',
  'cross',
  'cube',
  'cume_dist',
  'current_date',
  'current_time',
  'current_timestamp',
  'current_user',
  'cursor',
  'database',
  'databases',
  'day_hour',
  'day_microsecond',
  'day_minute',
  'day_second',
  'dec',
  'decimal',
  'declare',
  'default',
  'delayed',
  'delete',
  'dense_rank',
  'desc',
  'describe',
  'deterministic',
  'distinct',
  'distinctrow',
  'div',
  'double',
  'drop',
  'dual',
  'each',
  'else',
  'elseif',
  'empty',
  'enclosed',
  'escaped',
  'except',
  'exists',
  'exit',
  'explain',
  'false',
  'fetch',
  'first_value',
  'float',
  'float4',
  'float8',
  'for',
  'force',
  'foreign',
  'from',
  'fulltext',
  'function',
  'generated',
  'get',
  'grant',
  'group',
  'grouping',
  'groups',
  'having',
  'high_priority',
  'hour_microsecond',
  'hour_minute',
  'hour_second',
  'if',
  'ignore',
  'in',
  'index',
  'infile',
  'inner',
  'inout',
  'insensitive',
  'insert',
  'int',
  'int1',
  'int2',
  'int3',
  'int4',
  'int8',
  'integer',
  'intersect',
  'interval',
  'into',
  'io_after_gtids',
  'io_before_gtids',
  'is',
  'iterate',
  'join',
  'json_table',
  'key',
  'keys',
  'kill',
  'lag',
  'last_value',
  'lateral',
  'lead',
  'leading',
  'leave',
  'left',
  'like',
  'limit',
  'linear',
  'lines',
  'load',
  'localtime',
  'localtimestamp',
  'lock',
  'long',
  'longblob',
  'longtext',
  'loop',
  'low_priority',
  'master_bind',
  'master_ssl_verify_server_cert',
  'match',
  'maxvalue',
  'mediumblob',
  'mediumint',
  'mediumtext',
  'middleint',
  'minute_microsecond',
  'minute_second',
  'mod',
  'modifies',
  'natural',
  'not',
  'no_write_to_binlog',
  'nth_value',
  'ntile',
  'null',
  'numeric',
  'of',
  'on',
  'optimize',
  'optimizer_costs',
  'option',
  'optionally',
  'or',
  'order',
  'out',
  'outer',
  'outfile',
  'over',
  'partition',
  'percent_rank',
  'precision',
  'primary',
  'procedure',
  'purge',
  'range',
  'rank',
  'read',
  'reads',
  'read_write',
  'real',
  'recursive',
  'references',
  'regexp',
  'release',
  'rename',
  'repeat',
  'replace',
  'require',
  'resignal',
  'restrict',
  'return',
  'revoke',
  'right',
  'rlike',
  'row',
  'rows',
  'row_number',
  'schema',
  'schemas',
  'second_microsecond',
  'select',
  'sensitive',
  'separator',
  'set',
  'show',
  'signal',
  'smallint',
  'spatial',
  'specific',
  'sql',
  'sqlexception',
  'sqlstate',
  'sqlwarning',
  'sql_big_result',
  'sql_calc_found_rows',
  'sql_small_result',
  'ssl',
  'starting',
  'stored',
  'straight_join',
  'system',
  'table',
  'terminated',
  'then',
  'tinyblob',
  'tinyint',
  'tinytext',
  'to',
  'trailing',
  'trigger',
  'true',
  'undo',
  'union',
  'unique',
  'unlock',
  'unsigned',
  'update',
  'usage',
  'use',
  'using',
  'utc_date',
  'utc_time',
  'utc_timestamp',
  'values',
  'varbinary',
  'varchar',
  'varcharacter',
  'varying',
  'virtual',
  'when',
  'where',
  'while',
  'window',
  'with',
  'write',
  'xor',
  'year_month',
  'zerofill',
]);

export interface FieldOption {
  label: string;
  value: string;
}

export type FieldDefaultValue =
  | string
  | number
  | boolean
  | string[]
  | number[]
  | Array<string | number>
  | Record<string, string | number | boolean>
  | Array<Record<string, FieldDefaultValue>>
  | null;

/** 规范化后的字段元数据（前端设计器 JSON 仅作为来源，后端只存储并接受这些属性） */
export interface FormField {
  name: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  defaultValue: FieldDefaultValue;
  placeholder: string;
  options: FieldOption[];
  /** 隐藏/停用：运行时不显示、不接受输入，但保留物理列与历史数据（不删除列） */
  hidden: boolean;
  /** 关联表单：目标表单 id（仅 relation 字段携带） */
  targetFormId?: number;
  /** 流水号：前缀（仅 serial 字段携带，可为空串） */
  serialPrefix?: string;
  /** 弹窗选择器：是否多选（userPicker/deptPicker 默认单选可配多选；rolePicker 默认多选可配单选） */
  multiple?: boolean;
  /** 弹窗选择器：带出字段映射（源字段 → 目标字段，目标存在性/类型由 FormService 结合全量字段校验） */
  carryOver?: PickerCarryOver[];
  /** 子表单：嵌套子字段元数据（整列保存为 JSON 数组；不可嵌套子表单） */
  subFields?: SubFormField[];
  /** 组件事件脚本（事件名 → 用户脚本，如 change/click）；保存时仅做语法编译校验，不执行 */
  events?: Record<string, string>;
  /** 校验规则（长度/正则/自定义正则；必填仍由 required 控制） */
  rules?: FieldRule[];
  /** 组件样式（id/class/行内样式） */
  style?: FieldStyle;
  /** 自定义 props（透传给运行时控件，保留属性除外） */
  props?: Record<string, FieldCustomPropValue>;
  /** 字段联动：显隐（show/hide）与禁用（disable/enable）条件组（运算符使用统一 15 种语义；按顺序后条覆盖前条） */
  control?: FieldControl;
  /** 计算字段公式（安全表达式，不执行任意 JS；随字段值变化在运行时重新计算） */
  computed?: string;
  /** 数据表格配置（仅 dataTable / vxeTable 字段携带） */
  tableConfig?: FormTableConfig;
  /** 表格表单行配置（仅 tableForm 族字段携带） */
  rowConfig?: FormRowConfig;
  /** 嵌套表格表单：每行 nestedRows 的列元数据（仅 nestedTableForm / nestedSubTableForm 携带） */
  nestedSubFields?: SubFormField[];
}

/** 字段校验规则类型：v2 minLength/maxLength/pattern/custom + rule validate 白名单扩展（记录写入复用同一规则） */
export type FieldRuleType =
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  | 'custom'
  | 'len'
  | 'min'
  | 'max'
  | 'email'
  | 'url'
  | 'ip'
  | 'phone'
  | 'uppercase'
  | 'lowercase'
  | 'positive'
  | 'negative'
  | 'integer'
  | 'number'
  | 'float'
  | 'array'
  | 'string'
  | 'whitespace';

/** 字段校验规则：minLength/maxLength 针对字符串长度；pattern/custom 为正则表达式源码；扩展类型同 rule validate 语义 */
export interface FieldRule {
  type: FieldRuleType;
  value: number | string | boolean;
  message?: string;
}

/** 字段样式配置（空白项省略） */
export interface FieldStyle {
  id?: string;
  className?: string;
  style?: string;
}

export type FieldCustomPropValue = string | number | boolean;

/** 数据表格列配置（dataTable / vxeTable 共用，自定 schema） */
export interface FormTableColumn {
  field: string;
  label: string;
  width: number | null;
  sortable: boolean;
}

export type FormTableScalar = string | number | boolean | null;

/** 数据表格数据行（标量单元格；树表模式下 children 为子行数组） */
export type FormTableRow = { [key: string]: FormTableScalar | FormTableRow[] };

/** 数据表格配置（自定 schema：列、静态数据/接口地址、分页、选择、行键、树表） */
export interface FormTableConfig {
  columns: FormTableColumn[];
  rows: FormTableRow[];
  fetchUrl: string;
  /** 每页条数（0 表示不分页） */
  pageSize: number;
  selectable: 'none' | 'single' | 'multi';
  rowKey: string;
  tree: boolean;
}

/** 字段联动条件：运算符沿用统一 15 种语义（eq/ne/contains/.../isNull/notNull） */
export interface FieldCondition {
  field: string;
  operator: FilterOperator;
  value?: unknown;
}

/** 字段联动条件组：logic 缺省为 and */
export interface FieldConditionGroup {
  logic: 'and' | 'or';
  conditions: FieldCondition[];
}

export interface FieldControl {
  /** 显示：满足条件时显示，否则隐藏（规范动作 visible） */
  show?: FieldConditionGroup;
  /** 隐藏：满足条件时隐藏，否则显示（规范动作 hide） */
  hide?: FieldConditionGroup;
  /** 禁用：满足条件时禁用，否则启用（规范动作 disable） */
  disable?: FieldConditionGroup;
  /** 启用：满足条件时启用，否则禁用（规范动作 enable；旧 disabled/enabled 语义） */
  enable?: FieldConditionGroup;
}

/** 可作为控件自定义 props 的属性名（保留给运行时自身的属性会被拒绝） */
const RESERVED_CUSTOM_PROPS = new Set([
  'modelValue',
  'model-value',
  'value',
  'disabled',
  'key',
  'ref',
  'class',
  'style',
  'id',
  'data-testid',
  'on',
  'native',
  'onUpdate:modelValue',
]);
const FIELD_CONDITION_OPERATORS = [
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
export type { FilterOperator } from '../../../lib/condition_value.ts';

/** 计算字段允许的字段类型（标量/文本类；业务组件/子表单/上传等不支持公式计算） */
export const COMPUTED_ALLOWED_TYPES: readonly FormFieldType[] = [
  'input',
  'textarea',
  'password',
  'number',
  'rate',
  'slider',
  'colorPicker',
  'date',
  'datetime',
  'time',
  'radio',
  'select',
  'treeSelect',
  'switch',
  'hidden',
];

/**
 * 表单按钮配置（v3）：
 * - 标准/旧目录按钮引用：`{ buttonId, label, icon, visible, sort }`（buttonId 指向内置标准动作或旧按钮目录定义，兼容 v2）；
 * - 内联自定义按钮：`{ action: null, buttonId: 0, key, label, icon, buttonStyle, position, visible, sort, events: { click } }`
 *   —— 随表单保存，不进入旧按钮目录；权限码 `menu:<menuId>:custom:<key>`（按所属菜单按钮键授权），
 *   事件脚本为函数源码 `function onClick($inject){...}`（`$inject={api,ctx}`）。
 */
export interface FormButtonConfig {
  /** 标准动作键（仅内联配置显式动作时出现；常规目录引用为 undefined）或 null（内联自定义按钮） */
  action?: string | null;
  buttonId: number;
  /** 内联自定义按钮键（仅内联自定义按钮；表单内唯一，权限码 menu:<menuId>:custom:<key>） */
  key?: string;
  /** 本地显示名称覆盖（空串时使用按钮定义名称；内联自定义按钮必填） */
  label: string;
  /** 本地图标覆盖（Element 图标名，空串时使用按钮定义图标） */
  icon: string;
  /** 是否在表单运行时显示 */
  visible: boolean;
  /** 排序值（升序展示） */
  sort: number;
  /** 按钮样式（内联自定义按钮） */
  buttonStyle?: FormButtonStyle;
  /** 按钮位置（内联自定义按钮；缺省表单底部） */
  position?: FormButtonPosition;
  /** 内联自定义按钮事件脚本（仅 click，函数源码 `function onClick($inject){...}`） */
  events?: Record<string, string>;
}

/** 表单开关类配置解析：仅接受布尔值，未提供时返回 null（保留原值/默认值） */
export function parseBooleanFlag(value: unknown, fieldLabel: string): boolean | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'boolean') {
    throw new ApiError(400, `${fieldLabel}必须为布尔值`);
  }
  return value;
}

/** 按钮节点本地样式（映射 Element Plus 按钮类型） */
export const FORM_BUTTON_STYLES = ['default', 'primary', 'success', 'warning', 'danger', 'info'] as const;
export type FormButtonStyle = (typeof FORM_BUTTON_STYLES)[number];

/** 表单内联标准动作按钮动作键（固定内置语义：保存/保存草稿/提交审批/重置） */
export const FORM_STANDARD_BUTTON_ACTIONS = ['save', 'saveDraft', 'submit', 'reset'] as const;
export type FormStandardButtonAction = (typeof FORM_STANDARD_BUTTON_ACTIONS)[number];

export function isFormStandardButtonAction(value: unknown): value is FormStandardButtonAction {
  return typeof value === 'string' && (FORM_STANDARD_BUTTON_ACTIONS as readonly string[]).includes(value);
}

/** 按钮节点在表单内的位置：表单内联（布局节点原位）或表单底部动作区 */
export const FORM_BUTTON_POSITIONS = ['formInline', 'formFooter'] as const;
export type FormButtonPosition = (typeof FORM_BUTTON_POSITIONS)[number];

/** 字段组件支持的事件脚本名 */
export const FIELD_EVENT_NAMES = ['change', 'click'] as const;
/** 按钮节点支持的事件脚本名 */
export const BUTTON_EVENT_NAMES = ['click'] as const;
/** 表单级事件脚本名：保存成功后触发 onSubmit，重置后触发 onReset */
export const FORM_EVENT_NAMES = ['onSubmit', 'onReset'] as const;
export const FORM_LABEL_POSITIONS = ['top', 'left', 'right'] as const;
export const FORM_SIZES = ['small', 'default', 'large'] as const;

/** 提交/重置按钮配置：是否显示与文案（text 为空时使用默认文案） */
export interface FormActionButtonSetting {
  visible: boolean;
  text: string;
}

/** 表单级配置：标签位置/宽度、尺寸、隐藏必填星号、提交/重置按钮与表单事件脚本 */
export interface FormSettings {
  labelPosition: (typeof FORM_LABEL_POSITIONS)[number];
  labelWidth: string;
  size: (typeof FORM_SIZES)[number];
  hideRequiredAsterisk: boolean;
  submitButton: FormActionButtonSetting;
  resetButton: FormActionButtonSetting;
  events?: Record<string, string>;
}

export function defaultFormSettings(): FormSettings {
  return {
    labelPosition: 'top',
    labelWidth: '',
    size: 'default',
    hideRequiredAsterisk: false,
    submitButton: { visible: true, text: '' },
    resetButton: { visible: true, text: '' },
  };
}

/** 表单级配置规范化：未提供的键沿用 base（创建时为默认值，更新时为已存配置） */
export function normalizeFormSettings(raw: unknown, base: FormSettings = defaultFormSettings()): FormSettings {
  const settings: FormSettings = {
    labelPosition: base.labelPosition,
    labelWidth: base.labelWidth,
    size: base.size,
    hideRequiredAsterisk: base.hideRequiredAsterisk,
    submitButton: { ...base.submitButton },
    resetButton: { ...base.resetButton },
  };
  if (base.events) {
    settings.events = { ...base.events };
  }
  if (raw === undefined || raw === null) {
    return settings;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, '表单配置格式不正确');
  }
  const input = raw as Record<string, unknown>;
  if (input.labelPosition !== undefined && input.labelPosition !== null) {
    if (
      typeof input.labelPosition !== 'string' ||
      !(FORM_LABEL_POSITIONS as readonly string[]).includes(input.labelPosition)
    ) {
      throw new ApiError(400, `标签位置仅支持 ${FORM_LABEL_POSITIONS.join(' / ')}`);
    }
    settings.labelPosition = input.labelPosition as FormSettings['labelPosition'];
  }
  if (input.labelWidth !== undefined && input.labelWidth !== null) {
    if (typeof input.labelWidth !== 'string') {
      throw new ApiError(400, '标签宽度必须是字符串');
    }
    const width = input.labelWidth.trim();
    if (width !== '' && !/^(\d+(px|%)?|auto)$/.test(width)) {
      throw new ApiError(400, '标签宽度格式不正确，应为数字+px/% 或 auto');
    }
    settings.labelWidth = width;
  }
  if (input.size !== undefined && input.size !== null) {
    if (typeof input.size !== 'string' || !(FORM_SIZES as readonly string[]).includes(input.size)) {
      throw new ApiError(400, `表单尺寸仅支持 ${FORM_SIZES.join(' / ')}`);
    }
    settings.size = input.size as FormSettings['size'];
  }
  if (input.hideRequiredAsterisk !== undefined && input.hideRequiredAsterisk !== null) {
    if (typeof input.hideRequiredAsterisk !== 'boolean') {
      throw new ApiError(400, '隐藏必填星号必须为布尔值');
    }
    settings.hideRequiredAsterisk = input.hideRequiredAsterisk;
  }
  for (const key of ['submitButton', 'resetButton'] as const) {
    const value = input[key];
    if (value === undefined || value === null) {
      continue;
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new ApiError(400, `${key === 'submitButton' ? '提交' : '重置'}按钮配置格式不正确`);
    }
    const entry = value as Record<string, unknown>;
    const label = key === 'submitButton' ? '提交' : '重置';
    const next = { ...settings[key] };
    if (entry.visible !== undefined && entry.visible !== null) {
      if (typeof entry.visible !== 'boolean') {
        throw new ApiError(400, `${label}按钮显示配置必须为布尔值`);
      }
      next.visible = entry.visible;
    }
    if (entry.text !== undefined && entry.text !== null) {
      if (typeof entry.text !== 'string') {
        throw new ApiError(400, `${label}按钮文案必须是字符串`);
      }
      const text = entry.text.trim();
      if (text.length > 20) {
        throw new ApiError(400, `${label}按钮文案不能超过 20 个字符`);
      }
      next.text = text;
    }
    settings[key] = next;
  }
  if (input.events !== undefined && input.events !== null) {
    const events = parseEventScripts(input.events, {
      allowed: FORM_EVENT_NAMES,
      subject: '表单',
      eventKindLabel: '表单事件',
    });
    if (events) {
      settings.events = events;
    } else {
      delete settings.events;
    }
  }
  return settings;
}

/** 按钮业务组件布局节点（引用旧按钮目录定义/内置标准动作/内联自定义按钮，不建业务列） */
export interface FormButtonLayoutNode {
  type: 'button';
  /** 旧按钮目录定义 id（兼容 v2）；内联自定义按钮或标准动作节点为 0 */
  buttonId: number;
  /** 内置标准动作键（save/saveDraft/submit/reset；无则省略或 null） */
  action?: string | null;
  /** 内联自定义按钮键（权限码 menu:<menuId>:custom:<key>；仅内联自定义按钮） */
  key?: string;
  /** 本地显示名称覆盖（空串时使用按钮定义名称） */
  label: string;
  /** 本地图标覆盖（Element 图标名，空串时使用按钮定义图标） */
  icon: string;
  buttonStyle: FormButtonStyle;
  position: FormButtonPosition;
  events?: Record<string, string>;
}

/** 审批记录业务组件布局节点（只读：按当前记录展示流程进度与审批历史，不建业务列、不参与保存入参） */
export interface FormApprovalRecordLayoutNode {
  type: 'approvalRecord';
  /** 组件标题（默认「审批记录」） */
  title: string;
}

/** 辅助按钮节点（非业务数据：不建列、不入记录入参；点击可执行用户脚本） */
export interface FormAuxButtonItem {
  label: string;
  buttonStyle: FormButtonStyle;
  events?: Record<string, string>;
}

export interface FormAuxButtonLayoutNode extends FormAuxButtonItem {
  type: 'auxButton';
}

export interface FormAuxButtonGroupLayoutNode {
  type: 'auxButtonGroup';
  buttons: FormAuxButtonItem[];
}

/** 辅助展示节点类别与告警/标签类型 */
export const ALERT_TYPES = ['success', 'info', 'warning', 'error'] as const;
export type FormAlertType = (typeof ALERT_TYPES)[number];
export const TAG_TYPES = ['primary', 'success', 'info', 'warning', 'danger'] as const;
export type FormTagType = (typeof TAG_TYPES)[number];

/** 布局容器枚举白名单（fcFlex/fcFlex2/fcCell/fcInlineForm） */
export const FLEX_DIRECTIONS = ['row', 'column'] as const;
export type FormFlexDirection = (typeof FLEX_DIRECTIONS)[number];
export const FLEX_JUSTIFIES = ['start', 'center', 'end', 'between', 'around', 'evenly'] as const;
export type FormFlexJustify = (typeof FLEX_JUSTIFIES)[number];
export const FLEX_ALIGNS = ['start', 'center', 'end', 'stretch'] as const;
export type FormFlexAlign = (typeof FLEX_ALIGNS)[number];

/** 规范化后的布局节点（纯布局容器 + 字段引用 + 业务组件 + 布局容器/辅助展示节点，辅助节点不建业务列） */
export type FormLayoutNode =
  | { type: 'field'; name: string }
  | { type: 'group'; title: string; children: FormLayoutNode[] }
  | { type: 'grid'; cols: number; cells: FormLayoutNode[][] }
  | { type: 'tabs'; tabs: { label: string; children: FormLayoutNode[] }[] }
  | { type: 'collapse'; items: { title: string; children: FormLayoutNode[] }[] }
  | { type: 'table'; cols: number; cells: FormLayoutNode[] }
  | { type: 'steps'; steps: { title: string; children: FormLayoutNode[] }[] }
  | { type: 'dialog'; title: string; children: FormLayoutNode[] }
  | { type: 'drawer'; title: string; children: FormLayoutNode[] }
  | {
      type: 'flex';
      direction: FormFlexDirection;
      justify: FormFlexJustify;
      align: FormFlexAlign;
      wrap: boolean;
      gap: number;
      children: FormLayoutNode[];
    }
  | { type: 'flex2'; cols: number; gap: number; children: FormLayoutNode[] }
  | { type: 'cell'; span: number; children: FormLayoutNode[] }
  | { type: 'inlineForm'; gap: number; children: FormLayoutNode[] }
  | { type: 'value'; label: string; target: string }
  | { type: 'space'; size: number }
  | { type: 'text'; content: string }
  | { type: 'title'; content: string; level: number }
  | { type: 'divider'; content: string }
  | { type: 'alert'; title: string; description: string; alertType: FormAlertType }
  | { type: 'html'; content: string }
  | { type: 'tag'; content: string; tagType: FormTagType }
  | { type: 'image'; src: string; alt: string; width: number }
  | FormAuxButtonLayoutNode
  | FormAuxButtonGroupLayoutNode
  | FormButtonLayoutNode
  | FormApprovalRecordLayoutNode
  | FormChartLayoutNode
  | FormMermaidLayoutNode
  | FormDisplayLayoutNode;

const NAME_MAX_LENGTH = 64;
const OPTION_VALUE_MAX_LENGTH = 64;
const PLACEHOLDER_MAX_LENGTH = 255;
const SERIAL_PREFIX_MAX_LENGTH = 32;
const MAX_FIELDS = 100;
const MAX_GRID_COLS = 6;
const TEXT_MAX_LENGTH = 255;
const TEXTAREA_MAX_LENGTH = 65_535;
// DECIMAL(18,4) 的绝对值上限；99999999999999.9999 超出 JS number 精度（字面量会被舍入），用字符串构造保留原始意图
const MAX_NUMBER_ABS = Number('99999999999999.9999');

/** 解析表单 id（非正整数视为不存在） */
export function parseFormId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '表单不存在');
  }
  return id;
}

export function parseFormName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入表单名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `表单名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

/** 校验表名格式与保留字（唯一性由 FormService 结合元数据与物理表检查） */
export function parseTableName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '表名不能为空');
  }
  const tableName = value.trim();
  validateIdentifier(tableName, '表名');
  return tableName;
}

function validateIdentifier(identifier: string, subject: '表名' | '列名'): void {
  if (identifier.length > IDENTIFIER_MAX_LENGTH) {
    throw new ApiError(400, `${subject}「${identifier}」不能超过 ${IDENTIFIER_MAX_LENGTH} 个字符`);
  }
  if (!IDENTIFIER_PATTERN.test(identifier)) {
    throw new ApiError(400, `${subject}「${identifier}」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线`);
  }
  if (MYSQL_RESERVED_WORDS.has(identifier.toLowerCase())) {
    throw new ApiError(400, `${subject}「${identifier}」为 MySQL 保留字，请更换`);
  }
}

/**
 * 字段元数据规范化与校验：只读取白名单属性，未知属性（设计器的私有属性等）一律忽略。
 */
export function normalizeFields(input: unknown): FormField[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ApiError(400, '请至少添加一个字段');
  }
  if (input.length > MAX_FIELDS) {
    throw new ApiError(400, `字段数量不能超过 ${MAX_FIELDS} 个`);
  }
  const fields: FormField[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < input.length; index += 1) {
    const field = normalizeField(input[index], index + 1);
    if (seen.has(field.name)) {
      throw new ApiError(400, `列名「${field.name}」重复`);
    }
    if ((SYSTEM_COLUMNS as readonly string[]).includes(field.name)) {
      throw new ApiError(400, `列名「${field.name}」与系统列重名`);
    }
    if (MYSQL_RESERVED_WORDS.has(field.name.toLowerCase())) {
      throw new ApiError(400, `列名「${field.name}」为 MySQL 保留字，请更换`);
    }
    seen.add(field.name);
    fields.push(field);
  }
  return fields;
}

function normalizeField(raw: unknown, position: number): FormField {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `第 ${position} 个字段配置格式错误`);
  }
  const input = raw as Record<string, unknown>;

  const labelRaw = input.label;
  if (typeof labelRaw !== 'string' || !labelRaw.trim()) {
    throw new ApiError(400, `第 ${position} 个字段缺少中文标签`);
  }
  const label = labelRaw.trim();
  if (label.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `字段标签「${label}」不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }

  const nameRaw = input.name;
  if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
    throw new ApiError(400, `字段「${label}」缺少列名`);
  }
  const name = nameRaw.trim();
  validateIdentifier(name, '列名');

  const typeRaw = input.type;
  if (typeof typeRaw !== 'string' || !(FIELD_TYPES as readonly string[]).includes(typeRaw)) {
    throw new ApiError(400, `不支持的字段类型「${String(typeRaw ?? '')}」`);
  }
  const type = typeRaw as FormFieldType;

  // 隐藏域不渲染、不参与必填校验（即使入参标记必填也忽略）
  const required = type === 'hidden' ? false : input.required === true;

  let placeholder = '';
  if (input.placeholder !== undefined && input.placeholder !== null) {
    if (typeof input.placeholder !== 'string') {
      throw new ApiError(400, `字段「${label}」的占位提示必须是字符串`);
    }
    placeholder = input.placeholder.trim();
    if (placeholder.length > PLACEHOLDER_MAX_LENGTH) {
      throw new ApiError(400, `字段「${label}」的占位提示不能超过 ${PLACEHOLDER_MAX_LENGTH} 个字符`);
    }
  }

  const options = normalizeOptions(type, label, input.options);

  const field: FormField = {
    name,
    label,
    type,
    required,
    defaultValue: null,
    placeholder,
    options,
    hidden: input.hidden === true,
  };

  if (type === 'relation') {
    field.targetFormId = parseRelationTargetFormId(input.targetFormId, label);
  } else if (type === 'serial') {
    field.serialPrefix = parseSerialPrefix(input.serialPrefix, label);
  } else if (type === 'autoId') {
    field.serialPrefix = parseSerialPrefix(input.serialPrefix, label);
  } else if (isPickerFieldType(type)) {
    // 角色默认多选（显式 multiple=false 为单选）；用户/部门默认单选（显式 true 为多选）
    field.multiple = type === 'rolePicker' ? input.multiple !== false : input.multiple === true;
    const carryOver = parseCarryOver(input.carryOver, type as 'userPicker' | 'deptPicker' | 'rolePicker', label);
    if (carryOver.length > 0) {
      field.carryOver = carryOver;
    }
  } else if (type === 'subform') {
    field.subFields = normalizeSubFields(input.subFields, label);
  } else if (type === 'dataTable' || type === 'vxeTable') {
    field.tableConfig = normalizeTableConfig(input.tableConfig, label);
  } else if (type === 'dataSelect') {
    field.multiple = input.multiple === true;
  } else if (ROW_TABLE_FIELD_TYPES.includes(type)) {
    const subFields = normalizeSubFields(input.subFields, label);
    if (NESTED_ROW_TABLE_FIELD_TYPES.includes(type) && subFields.some((sub) => sub.name === 'nestedRows')) {
      throw new ApiError(400, `嵌套子表「${label}」的列名 nestedRows 为保留名，请更换`);
    }
    field.subFields = subFields;
    field.rowConfig = normalizeRowConfig(input.rowConfig, label);
    if (NESTED_ROW_TABLE_FIELD_TYPES.includes(type)) {
      field.nestedSubFields = normalizeNestedSubFields(input.nestedSubFields, label);
    }
  }

  const events = parseEventScripts(input.events, {
    allowed: FIELD_EVENT_NAMES,
    subject: `字段「${label}」`,
    eventKindLabel: '字段事件',
  });
  if (events) {
    field.events = events;
  }

  const rules = normalizeFieldRules(input.rules, label);
  if (rules.length > 0) {
    field.rules = rules;
  }
  const style = normalizeFieldStyle(input.style, label);
  if (style) {
    field.style = style;
  }
  const customProps = normalizeFieldProps(input.props, label);
  if (customProps) {
    field.props = customProps;
  }
  const control = normalizeFieldControl(input.control, label);
  if (control) {
    field.control = control;
  }
  if (input.computed !== undefined && input.computed !== null && input.computed !== '') {
    if (!COMPUTED_ALLOWED_TYPES.includes(type)) {
      throw new ApiError(400, `字段「${label}」的类型不支持公式计算`);
    }
    field.computed = assertFormulaSyntax(input.computed, `字段「${label}」公式`);
  }

  // 业务组件的值由后端校验/生成，不支持默认值（忽略入参）；子表单/表格表单无默认值
  if (
    !isBusinessFieldType(type) &&
    type !== 'subform' &&
    !ROW_TABLE_FIELD_TYPES.includes(type) &&
    input.defaultValue !== undefined &&
    input.defaultValue !== null
  ) {
    const defaultValue = normalizeFieldValue(field, input.defaultValue);
    if (!isFieldValueEmpty(field, defaultValue)) {
      field.defaultValue = defaultValue;
    } else if (type === 'switch' && typeof defaultValue === 'boolean') {
      field.defaultValue = defaultValue;
    }
  }
  return field;
}

const MAX_ROW_TABLE_ROWS = 200;

/** 表格表单行配置规范化：最小行数 0-100、最大行数 1-200（空/0 不限，且不小于最小行数）、行号与行复制开关 */
function normalizeRowConfig(raw: unknown, fieldLabel: string): FormRowConfig {
  const config: FormRowConfig = { minRows: 0, maxRows: null, showRowNumber: true, copyable: false };
  if (raw === undefined || raw === null) {
    return config;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `表格表单「${fieldLabel}」的行配置格式不正确`);
  }
  const input = raw as Record<string, unknown>;
  if (input.minRows !== undefined && input.minRows !== null) {
    if (
      typeof input.minRows !== 'number' ||
      !Number.isInteger(input.minRows) ||
      input.minRows < 0 ||
      input.minRows > 100
    ) {
      throw new ApiError(400, `表格表单「${fieldLabel}」的最小行数必须为 0-100 的整数`);
    }
    config.minRows = input.minRows;
  }
  if (input.maxRows !== undefined && input.maxRows !== null && input.maxRows !== '') {
    if (
      typeof input.maxRows !== 'number' ||
      !Number.isInteger(input.maxRows) ||
      input.maxRows < 1 ||
      input.maxRows > 200
    ) {
      throw new ApiError(400, `表格表单「${fieldLabel}」的最大行数必须为 1-200 的整数`);
    }
    config.maxRows = input.maxRows;
  }
  if (config.maxRows !== null && config.maxRows < config.minRows) {
    throw new ApiError(400, `表格表单「${fieldLabel}」的最大行数不能小于最小行数`);
  }
  if (input.showRowNumber !== undefined && input.showRowNumber !== null) {
    if (typeof input.showRowNumber !== 'boolean') {
      throw new ApiError(400, `表格表单「${fieldLabel}」的行号配置必须为布尔值`);
    }
    config.showRowNumber = input.showRowNumber;
  }
  if (input.copyable !== undefined && input.copyable !== null) {
    if (typeof input.copyable !== 'boolean') {
      throw new ApiError(400, `表格表单「${fieldLabel}」的行复制配置必须为布尔值`);
    }
    config.copyable = input.copyable;
  }
  return config;
}

/** 嵌套表格表单的嵌套列元数据：至少一个嵌套列，列规则与子表单子字段一致（仅允许一层嵌套） */
function normalizeNestedSubFields(raw: unknown, fieldLabel: string): SubFormField[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, `嵌套子表「${fieldLabel}」至少需要一个嵌套子列`);
  }
  return normalizeSubFields(raw, fieldLabel);
}

/** 表格表单行数组规范化：按子字段元数据逐行校验与规范化；嵌套类型同时校验每行 nestedRows */
function normalizeRowTableRows(
  label: string,
  field: FormField,
  raw: unknown,
  options: { skipRequired?: boolean },
): Array<Record<string, FieldDefaultValue>> {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」必须是数组`);
  }
  if (raw.length > MAX_ROW_TABLE_ROWS) {
    throw new ApiError(400, `表格表单「${label}」最多 ${MAX_ROW_TABLE_ROWS} 行`);
  }
  const config = field.rowConfig ?? { minRows: 0, maxRows: null, showRowNumber: true, copyable: false };
  if (!options.skipRequired && raw.length < config.minRows) {
    throw new ApiError(400, `表格表单「${label}」至少需要 ${config.minRows} 行`);
  }
  if (config.maxRows !== null && raw.length > config.maxRows) {
    throw new ApiError(400, `表格表单「${label}」最多 ${config.maxRows} 行`);
  }
  const subFields = field.subFields ?? [];
  const nestedSubFields = field.nestedSubFields;
  const rows: Array<Record<string, FieldDefaultValue>> = [];
  for (let rowIndex = 0; rowIndex < raw.length; rowIndex += 1) {
    const row = raw[rowIndex];
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new ApiError(400, `表格表单「${label}」第 ${rowIndex + 1} 行格式错误`);
    }
    const inputRow = row as Record<string, unknown>;
    const normalizedRow = normalizeRowTableFields(
      subFields,
      inputRow,
      `表格表单「${label}」第 ${rowIndex + 1} 行`,
      options,
    );
    if (nestedSubFields) {
      const rawNested = inputRow.nestedRows;
      let nestedRows: Array<Record<string, FieldDefaultValue>> = [];
      if (rawNested !== undefined && rawNested !== null) {
        if (!Array.isArray(rawNested)) {
          throw new ApiError(400, `嵌套子表「${label}」第 ${rowIndex + 1} 行的 nestedRows 必须为数组`);
        }
        if (rawNested.length > MAX_ROW_TABLE_ROWS) {
          throw new ApiError(400, `嵌套子表「${label}」最多 ${MAX_ROW_TABLE_ROWS} 行`);
        }
        nestedRows = rawNested.map((nestedRow, nestedIndex) => {
          if (!nestedRow || typeof nestedRow !== 'object' || Array.isArray(nestedRow)) {
            throw new ApiError(400, `嵌套子表「${label}」第 ${rowIndex + 1} 行第 ${nestedIndex + 1} 行格式错误`);
          }
          return normalizeRowTableFields(
            nestedSubFields,
            nestedRow as Record<string, unknown>,
            `嵌套子表「${label}」第 ${rowIndex + 1} 行第 ${nestedIndex + 1} 行`,
            options,
          );
        });
      }
      normalizedRow.nestedRows = nestedRows;
    }
    rows.push(normalizedRow);
  }
  return rows;
}

/** 按列元数据逐字段规范化一行（必填校验可随草稿跳过） */
function normalizeRowTableFields(
  subFields: SubFormField[],
  inputRow: Record<string, unknown>,
  prefix: string,
  options: { skipRequired?: boolean },
): Record<string, FieldDefaultValue> {
  const normalizedRow: Record<string, FieldDefaultValue> = {};
  for (const sub of subFields) {
    const pseudoField: FormField = {
      name: sub.name,
      label: sub.label,
      type: sub.type,
      required: sub.required,
      defaultValue: null,
      placeholder: '',
      options: sub.options,
      hidden: false,
    };
    let value: FieldDefaultValue;
    try {
      value = normalizeFieldValue(pseudoField, inputRow[sub.name], { skipRequired: options.skipRequired });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ApiError(400, `${prefix}字段「${sub.label}」：${detail}`);
    }
    if (!options.skipRequired && sub.required && isFieldValueEmpty(pseudoField, value)) {
      throw new ApiError(400, `${prefix}字段「${sub.label}」为必填项`);
    }
    normalizedRow[sub.name] = value;
  }
  return normalizedRow;
}

const MAX_SUBFIELDS = 20;
const MAX_FIELD_RULES = 10;
const MAX_CUSTOM_PROPS = 30;
const MAX_CONDITIONS = 10;
const MAX_TABLE_COLUMNS = 20;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_TOTAL_ROWS = 500;
const MAX_TABLE_ROW_DEPTH = 5;
const TABLE_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 数据表格配置规范化（自定 schema）：列/静态数据/接口地址/每页条数/选择模式/行键/树表 */
function normalizeTableConfig(raw: unknown, fieldLabel: string): FormTableConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `数据表格「${fieldLabel}」缺少表格配置（tableConfig）`);
  }
  const input = raw as Record<string, unknown>;
  if (!Array.isArray(input.columns) || input.columns.length === 0) {
    throw new ApiError(400, `数据表格「${fieldLabel}」至少需要配置一列`);
  }
  if (input.columns.length > MAX_TABLE_COLUMNS) {
    throw new ApiError(400, `数据表格「${fieldLabel}」的列数量不能超过 ${MAX_TABLE_COLUMNS} 个`);
  }
  const columns: FormTableColumn[] = [];
  const seenFields = new Set<string>();
  for (let index = 0; index < input.columns.length; index += 1) {
    const item = input.columns[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, `数据表格「${fieldLabel}」第 ${index + 1} 列配置格式错误`);
    }
    const entry = item as Record<string, unknown>;
    const field = typeof entry.field === 'string' ? entry.field.trim() : '';
    if (!field || field.length > 64 || !TABLE_FIELD_PATTERN.test(field)) {
      throw new ApiError(400, `数据表格「${fieldLabel}」第 ${index + 1} 列的字段名不合法`);
    }
    if (seenFields.has(field)) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的列「${field}」重复`);
    }
    seenFields.add(field);
    const columnLabel = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!columnLabel) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的列「${field}」缺少显示名称`);
    }
    if (columnLabel.length > NAME_MAX_LENGTH) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的列显示名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
    }
    let width: number | null = null;
    if (entry.width !== undefined && entry.width !== null && entry.width !== '') {
      if (typeof entry.width !== 'number' || !Number.isInteger(entry.width) || entry.width < 40 || entry.width > 600) {
        throw new ApiError(400, `数据表格「${fieldLabel}」的列宽必须为 40-600 的整数`);
      }
      width = entry.width;
    }
    let sortable = false;
    if (entry.sortable !== undefined && entry.sortable !== null) {
      if (typeof entry.sortable !== 'boolean') {
        throw new ApiError(400, `数据表格「${fieldLabel}」的列排序配置必须为布尔值`);
      }
      sortable = entry.sortable;
    }
    columns.push({ field, label: columnLabel, width, sortable });
  }

  let tree = false;
  if (input.tree !== undefined && input.tree !== null) {
    if (typeof input.tree !== 'boolean') {
      throw new ApiError(400, `数据表格「${fieldLabel}」的树表配置必须为布尔值`);
    }
    tree = input.tree;
  }
  if (tree && seenFields.has('children')) {
    throw new ApiError(400, `数据表格「${fieldLabel}」的树表列不能命名为 children`);
  }

  let rows: FormTableRow[] = [];
  if (input.rows !== undefined && input.rows !== null) {
    if (!Array.isArray(input.rows)) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的静态数据必须为数组`);
    }
    if (input.rows.length > MAX_TABLE_ROWS) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的静态数据不能超过 ${MAX_TABLE_ROWS} 行`);
    }
    const counter = { count: 0 };
    rows = input.rows.map((row) => normalizeTableRow(row, columns, tree, fieldLabel, 0, counter));
  }

  let fetchUrl = '';
  if (input.fetchUrl !== undefined && input.fetchUrl !== null) {
    if (typeof input.fetchUrl !== 'string') {
      throw new ApiError(400, `数据表格「${fieldLabel}」的数据接口地址必须是字符串`);
    }
    fetchUrl = input.fetchUrl.trim();
    if (fetchUrl !== '' && (fetchUrl.length > 500 || !/^(\/|https?:\/\/)/.test(fetchUrl))) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的数据接口地址不合法（需以 / 或 http(s):// 开头）`);
    }
  }

  let pageSize = 10;
  if (input.pageSize !== undefined && input.pageSize !== null && input.pageSize !== '') {
    if (
      typeof input.pageSize !== 'number' ||
      !Number.isInteger(input.pageSize) ||
      input.pageSize < 0 ||
      input.pageSize > 200
    ) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的每页条数必须为 0-200 的整数（0 表示不分页）`);
    }
    pageSize = input.pageSize;
  }

  let selectable: FormTableConfig['selectable'] = 'multi';
  if (input.selectable !== undefined && input.selectable !== null && input.selectable !== '') {
    if (input.selectable !== 'none' && input.selectable !== 'single' && input.selectable !== 'multi') {
      throw new ApiError(400, `数据表格「${fieldLabel}」不支持的选择模式「${String(input.selectable)}」`);
    }
    selectable = input.selectable;
  }

  let rowKey = '';
  if (input.rowKey !== undefined && input.rowKey !== null) {
    if (typeof input.rowKey !== 'string') {
      throw new ApiError(400, `数据表格「${fieldLabel}」的行键必须是字符串`);
    }
    rowKey = input.rowKey.trim();
  }
  if (rowKey === '') {
    rowKey = seenFields.has('id') ? 'id' : columns[0].field;
  } else if (!seenFields.has(rowKey)) {
    throw new ApiError(400, `数据表格「${fieldLabel}」的行键「${rowKey}」不在列配置中`);
  }

  return { columns, rows, fetchUrl, pageSize, selectable, rowKey, tree };
}

/** 单行规范化：仅保留列配置中的字段、值必须为标量；树表模式递归处理 children（限制层级与总行数） */
function normalizeTableRow(
  rawRow: unknown,
  columns: FormTableColumn[],
  tree: boolean,
  fieldLabel: string,
  depth: number,
  counter: { count: number },
): FormTableRow {
  if (depth > MAX_TABLE_ROW_DEPTH) {
    throw new ApiError(400, `数据表格「${fieldLabel}」的树表层级不能超过 ${MAX_TABLE_ROW_DEPTH} 层`);
  }
  if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
    throw new ApiError(400, `数据表格「${fieldLabel}」的数据行格式错误`);
  }
  counter.count += 1;
  if (counter.count > MAX_TABLE_TOTAL_ROWS) {
    throw new ApiError(400, `数据表格「${fieldLabel}」的数据总行数不能超过 ${MAX_TABLE_TOTAL_ROWS} 行`);
  }
  const entry = rawRow as Record<string, unknown>;
  const row: FormTableRow = {};
  for (const column of columns) {
    if (!Object.prototype.hasOwnProperty.call(entry, column.field)) {
      continue;
    }
    const value = entry[column.field];
    if (value === undefined || value === null) {
      row[column.field] = null;
    } else if (typeof value === 'string') {
      if (value.length > 500) {
        throw new ApiError(400, `数据表格「${fieldLabel}」的单元格文本不能超过 500 个字符`);
      }
      row[column.field] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      row[column.field] = value;
    } else if (typeof value === 'boolean') {
      row[column.field] = value;
    } else {
      throw new ApiError(400, `数据表格「${fieldLabel}」的单元格值必须为标量（字符串/数字/布尔/空）`);
    }
  }
  if (
    tree &&
    Object.prototype.hasOwnProperty.call(entry, 'children') &&
    entry.children !== undefined &&
    entry.children !== null
  ) {
    if (!Array.isArray(entry.children)) {
      throw new ApiError(400, `数据表格「${fieldLabel}」的子行 children 必须为数组`);
    }
    row.children = entry.children.map((child) =>
      normalizeTableRow(child, columns, tree, fieldLabel, depth + 1, counter),
    );
  }
  return row;
}

const BOOLEAN_FIELD_RULE_TYPES = new Set<FieldRuleType>([
  'email',
  'url',
  'ip',
  'phone',
  'uppercase',
  'lowercase',
  'positive',
  'negative',
  'integer',
  'number',
  'float',
  'array',
  'string',
  'whitespace',
]);

/** 校验规则规范化：长度为正整数，正则规则校验可编译（仅编译，不执行）；message 可选 */
function normalizeFieldRules(raw: unknown, label: string): FieldRule[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」的校验规则格式不正确，应为数组`);
  }
  if (raw.length > MAX_FIELD_RULES) {
    throw new ApiError(400, `字段「${label}」的校验规则不能超过 ${MAX_FIELD_RULES} 条`);
  }
  const rules: FieldRule[] = [];
  const allowedTypes = new Set<string>([
    'minLength',
    'maxLength',
    'pattern',
    'custom',
    'len',
    'min',
    'max',
    ...BOOLEAN_FIELD_RULE_TYPES,
  ]);
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, `字段「${label}」的校验规则格式不正确`);
    }
    const entry = item as Record<string, unknown>;
    const type = entry.type;
    if (typeof type !== 'string' || !allowedTypes.has(type)) {
      throw new ApiError(400, `字段「${label}」不支持的校验规则类型「${String(type ?? '')}」`);
    }
    let message = '';
    if (entry.message !== undefined && entry.message !== null) {
      if (typeof entry.message !== 'string') {
        throw new ApiError(400, `字段「${label}」的校验规则提示必须是字符串`);
      }
      message = entry.message.trim();
      if (message.length > 100) {
        throw new ApiError(400, `字段「${label}」的校验规则提示不能超过 100 个字符`);
      }
    }
    const ruleType = type as FieldRuleType;
    if (type === 'minLength' || type === 'maxLength') {
      const value = entry.value;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
        throw new ApiError(400, `字段「${label}」的长度校验必须为 1-65535 的整数`);
      }
      rules.push(message ? { type: ruleType, value, message } : { type: ruleType, value });
    } else if (type === 'pattern' || type === 'custom') {
      const pattern = typeof entry.value === 'string' ? entry.value : '';
      if (!pattern) {
        throw new ApiError(400, `字段「${label}」的正则校验不能为空`);
      }
      if (pattern.length > 500) {
        throw new ApiError(400, `字段「${label}」的正则表达式不能超过 500 个字符`);
      }
      try {
        void new RegExp(pattern);
      } catch {
        throw new ApiError(400, `字段「${label}」的正则表达式不合法`);
      }
      rules.push(message ? { type: ruleType, value: pattern, message } : { type: ruleType, value: pattern });
    } else if (type === 'len') {
      const value = entry.value;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535) {
        throw new ApiError(400, `字段「${label}」的长度校验必须为 0-65535 的整数`);
      }
      rules.push(message ? { type: ruleType, value, message } : { type: ruleType, value });
    } else if (type === 'min' || type === 'max') {
      const value = entry.value;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ApiError(400, `字段「${label}」的${type === 'min' ? '最小' : '最大'}值校验必须为数字`);
      }
      rules.push(message ? { type: ruleType, value, message } : { type: ruleType, value });
    } else {
      if (entry.value !== true) {
        throw new ApiError(400, `字段「${label}」的校验规则「${type}」配置不正确`);
      }
      rules.push(message ? { type: ruleType, value: true, message } : { type: ruleType, value: true });
    }
  }
  return rules;
}

const RULE_EMAIL_RE =
  /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
const RULE_URL_RE =
  /^(?!mailto:)(?:(?:http|https|ftp):\/\/)(?:\S+(?::\S*)?@)?(?:(?:(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z\u00a1-\uffff0-9]+-?)*[a-z\u00a1-\uffff0-9]+)(?:\.(?:[a-z\u00a1-\uffff0-9]+-?)*[a-z\u00a1-\uffff0-9]+)*(?:\.(?:[a-z\u00a1-\uffff]{2,})))|localhost)(?::\d{2,5})?(?:(\/|\?|#)[^\s]*)?$/i;
const RULE_IP_RE = /^(2(5[0-5]{1}|[0-4]\d{1})|[0-1]?\d{1,2})(\.(2(5[0-5]{1}|[0-4]\d{1})|[0-1]?\d{1,2})){3}$/;
const RULE_PHONE_RE = /^(?:(?:\+|00)86)?1[3-9]\d{9}$/;

/** 校验字段值是否满足规则（失败抛出 400；v2 长度/正则规则沿用仅字符串值口径，扩展类型按 rule validate 语义执行） */
function assertFieldRules(field: FormField, value: unknown): void {
  const rules = field.rules;
  if (!rules || rules.length === 0 || value === null || value === undefined) {
    return;
  }
  for (const rule of rules) {
    const passed = evaluateFieldRule(rule, value);
    if (passed === null) {
      continue;
    }
    if (!passed) {
      throw new ApiError(400, rule.message || `字段「${field.label}」不满足校验规则`);
    }
  }
}

function evaluateFieldRule(rule: FieldRule, value: unknown): boolean | null {
  const ruleValue = rule.value;
  switch (rule.type) {
    case 'minLength':
      if (typeof value !== 'string') {
        return null;
      }
      return value.length >= (ruleValue as number);
    case 'maxLength':
      if (typeof value !== 'string') {
        return null;
      }
      return value.length <= (ruleValue as number);
    case 'pattern':
    case 'custom':
      if (typeof value !== 'string') {
        return null;
      }
      return new RegExp(ruleValue as string).test(value);
    case 'len':
      if (typeof value !== 'string' && !Array.isArray(value)) {
        return null;
      }
      return value.length === (ruleValue as number);
    case 'min':
    case 'max': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        return null;
      }
      const numeric = Number(value);
      if (Number.isNaN(numeric)) {
        return false;
      }
      return rule.type === 'min' ? numeric >= (ruleValue as number) : numeric <= (ruleValue as number);
    }
    case 'email':
    case 'url':
    case 'ip':
    case 'phone':
    case 'uppercase':
    case 'lowercase':
    case 'whitespace': {
      if (typeof value !== 'string') {
        return null;
      }
      if (ruleValue === false) {
        return true;
      }
      if (rule.type === 'email') return RULE_EMAIL_RE.test(value);
      if (rule.type === 'url') return RULE_URL_RE.test(value);
      if (rule.type === 'ip') return RULE_IP_RE.test(value);
      if (rule.type === 'phone') return RULE_PHONE_RE.test(value);
      if (rule.type === 'uppercase') return /^[A-Z]*$/.test(value);
      if (rule.type === 'lowercase') return /^[a-z]*$/.test(value);
      return value.trim() !== '';
    }
    case 'positive':
    case 'negative':
    case 'integer':
    case 'number':
    case 'float': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        return null;
      }
      if (typeof value === 'string' && value.trim() === '') {
        return null;
      }
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) {
        return false;
      }
      if (rule.type === 'positive') return numeric > 0;
      if (rule.type === 'negative') return numeric < 0;
      if (rule.type === 'integer') return Number.isInteger(numeric);
      return true;
    }
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    default:
      return null;
  }
}

const SAFE_TOKEN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** 组件样式规范化：id / className / style 均为可选字符串；拒绝危险样式内容 */
function normalizeFieldStyle(raw: unknown, label: string): FieldStyle | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」的样式配置格式不正确`);
  }
  const input = raw as Record<string, unknown>;
  const style: FieldStyle = {};
  if (input.id !== undefined && input.id !== null && input.id !== '') {
    if (typeof input.id !== 'string' || !SAFE_TOKEN.test(input.id.trim()) || input.id.trim().length > 64) {
      throw new ApiError(400, `字段「${label}」的样式 id 不合法`);
    }
    style.id = input.id.trim();
  }
  if (input.className !== undefined && input.className !== null && input.className !== '') {
    const className = typeof input.className === 'string' ? input.className.trim() : '';
    if (!className || !/^[A-Za-z0-9_ -]+$/.test(className) || className.length > 128) {
      throw new ApiError(400, `字段「${label}」的样式 class 不合法`);
    }
    style.className = className;
  }
  if (input.style !== undefined && input.style !== null && input.style !== '') {
    if (typeof input.style !== 'string') {
      throw new ApiError(400, `字段「${label}」的行内样式必须是字符串`);
    }
    const styleText = input.style.trim();
    if (!styleText || styleText.length > 500 || /[<>{}]|expression\s*\(|javascript:|url\s*\(/i.test(styleText)) {
      throw new ApiError(400, `字段「${label}」的行内样式不合法`);
    }
    style.style = styleText;
  }
  return Object.keys(style).length > 0 ? style : null;
}

/** 自定义 props 规范化：键为合法属性名（非保留属性），值为字符串/数字/布尔 */
function normalizeFieldProps(raw: unknown, label: string): Record<string, FieldCustomPropValue> | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」的自定义属性格式不正确`);
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_CUSTOM_PROPS) {
    throw new ApiError(400, `字段「${label}」的自定义属性不能超过 ${MAX_CUSTOM_PROPS} 个`);
  }
  const props: Record<string, FieldCustomPropValue> = {};
  for (const [key, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(key) || RESERVED_CUSTOM_PROPS.has(key)) {
      throw new ApiError(400, `字段「${label}」的自定义属性名「${key}」不合法或为保留属性`);
    }
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      props[key] = value;
    } else if (typeof value === 'string') {
      if (value.length > 500) {
        throw new ApiError(400, `字段「${label}」的自定义属性「${key}」不能超过 500 个字符`);
      }
      props[key] = value;
    } else {
      throw new ApiError(400, `字段「${label}」的自定义属性「${key}」必须是字符串、数字或布尔值`);
    }
  }
  return Object.keys(props).length > 0 ? props : null;
}

/** 字段联动条件规范化：形状与运算符白名单校验（字段存在性与值规范化由 FormService 结合全量字段校验） */
function normalizeFieldControl(raw: unknown, label: string): FieldControl | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」的联动配置格式不正确`);
  }
  const input = raw as Record<string, unknown>;
  const control: FieldControl = {};
  for (const key of ['show', 'hide', 'disable', 'enable'] as const) {
    const rawGroup = input[key];
    if (rawGroup === undefined || rawGroup === null) {
      continue;
    }
    if (typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
      throw new ApiError(400, `字段「${label}」的联动条件格式不正确`);
    }
    const group = rawGroup as Record<string, unknown>;
    const logic = group.logic === undefined || group.logic === null ? 'and' : group.logic;
    if (logic !== 'and' && logic !== 'or') {
      throw new ApiError(400, `字段「${label}」的联动条件关系仅支持 and 或 or`);
    }
    const rawConditions = group.conditions;
    if (!Array.isArray(rawConditions) || rawConditions.length === 0) {
      throw new ApiError(400, `字段「${label}」的联动条件至少需要一条`);
    }
    if (rawConditions.length > MAX_CONDITIONS) {
      throw new ApiError(400, `字段「${label}」的联动条件不能超过 ${MAX_CONDITIONS} 条`);
    }
    const conditions: FieldCondition[] = [];
    for (const item of rawConditions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ApiError(400, `字段「${label}」的联动条件格式不正确`);
      }
      const entry = item as Record<string, unknown>;
      const field = typeof entry.field === 'string' ? entry.field.trim() : '';
      if (!field || !IDENTIFIER_PATTERN.test(field)) {
        throw new ApiError(400, `字段「${label}」的联动条件缺少合法的条件字段`);
      }
      const operator = entry.operator;
      if (typeof operator !== 'string' || !(FIELD_CONDITION_OPERATORS as readonly string[]).includes(operator)) {
        throw new ApiError(400, `字段「${label}」的联动条件运算符「${String(operator ?? '')}」不合法`);
      }
      const value = entry.value;
      if (value !== undefined && value !== null) {
        const scalar = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
        const list = Array.isArray(value) && value.length <= 50;
        if (!scalar && !list) {
          throw new ApiError(400, `字段「${label}」的联动条件值格式不正确`);
        }
      }
      const condition: FieldCondition = { field, operator: operator as FilterOperator };
      if (value !== undefined && value !== null) {
        condition.value = value;
      }
      conditions.push(condition);
    }
    control[key] = { logic, conditions };
  }
  return Object.keys(control).length > 0 ? control : null;
}

/** 子表单子字段元数据规范化与校验：至少 1 个、列名唯一且合法、类型白名单（不可嵌套子表单）、选项类须配置选项 */
function normalizeSubFields(raw: unknown, fieldLabel: string): SubFormField[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, `子表单「${fieldLabel}」至少需要一个子字段`);
  }
  if (raw.length > MAX_SUBFIELDS) {
    throw new ApiError(400, `子表单「${fieldLabel}」的子字段数量不能超过 ${MAX_SUBFIELDS} 个`);
  }
  const subFields: SubFormField[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, `子表单「${fieldLabel}」第 ${index + 1} 个子字段配置格式错误`);
    }
    const entry = item as Record<string, unknown>;
    const subLabelRaw = entry.label;
    if (typeof subLabelRaw !== 'string' || !subLabelRaw.trim()) {
      throw new ApiError(400, `子表单「${fieldLabel}」第 ${index + 1} 个子字段缺少中文标签`);
    }
    const subLabel = subLabelRaw.trim();
    if (subLabel.length > NAME_MAX_LENGTH) {
      throw new ApiError(400, `子表单「${fieldLabel}」的子字段标签「${subLabel}」不能超过 ${NAME_MAX_LENGTH} 个字符`);
    }
    const nameRaw = entry.name;
    if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
      throw new ApiError(400, `子表单「${fieldLabel}」的子字段「${subLabel}」缺少列名`);
    }
    const name = nameRaw.trim();
    validateIdentifier(name, '列名');
    if (seen.has(name)) {
      throw new ApiError(400, `子表单「${fieldLabel}」的子列名「${name}」重复`);
    }
    seen.add(name);
    const typeRaw = entry.type;
    if (typeof typeRaw !== 'string' || !(SUBFORM_FIELD_TYPES as readonly string[]).includes(typeRaw)) {
      throw new ApiError(400, `子表单「${fieldLabel}」的子字段「${subLabel}」不支持的类型「${String(typeRaw ?? '')}」`);
    }
    const type = typeRaw as SubFormFieldType;
    const options = normalizeOptions(type, `${fieldLabel}.${subLabel}`, entry.options);
    subFields.push({ name, label: subLabel, type, required: entry.required === true, options });
  }
  return subFields;
}

/** 弹窗选择器带出字段映射规范化：源字段须在对应选择器白名单内，目标列名非空（存在性/类型由 FormService 校验） */
function parseCarryOver(
  raw: unknown,
  type: 'userPicker' | 'deptPicker' | 'rolePicker',
  label: string,
): PickerCarryOver[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」的带出字段配置格式错误，应为数组`);
  }
  const allowedSources = PICKER_CARRY_SOURCES[type];
  const mapping: PickerCarryOver[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, `字段「${label}」的带出字段配置格式错误`);
    }
    const entry = item as Record<string, unknown>;
    const source = typeof entry.source === 'string' ? entry.source.trim() : '';
    const target = typeof entry.target === 'string' ? entry.target.trim() : '';
    if (!source || !allowedSources.includes(source)) {
      throw new ApiError(400, `字段「${label}」的带出源字段「${source}」不在允许范围`);
    }
    if (!target) {
      throw new ApiError(400, `字段「${label}」的带出目标字段不能为空`);
    }
    if (mapping.some((row) => row.source === source)) {
      throw new ApiError(400, `字段「${label}」的带出源字段「${source}」重复`);
    }
    mapping.push({ source, target });
  }
  return mapping;
}

/** 关联表单目标表单 id：必须是正整数 id（存在性由 FormService 结合元数据校验） */
function parseRelationTargetFormId(value: unknown, label: string): number {
  let id: number;
  if (typeof value === 'number') {
    id = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    id = Number(value.trim());
  } else {
    throw new ApiError(400, `关联表单字段「${label}」必须选择目标表单`);
  }
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new ApiError(400, `关联表单字段「${label}」必须选择目标表单`);
  }
  return id;
}

/** 流水号前缀：选填字符串，去除首尾空白后最长 32 个字符 */
function parseSerialPrefix(value: unknown, label: string): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `字段「${label}」的流水号前缀必须是字符串`);
  }
  const prefix = value.trim();
  if (prefix.length > SERIAL_PREFIX_MAX_LENGTH) {
    throw new ApiError(400, `字段「${label}」的流水号前缀不能超过 ${SERIAL_PREFIX_MAX_LENGTH} 个字符`);
  }
  return prefix;
}

function normalizeOptions(type: FormFieldType | SubFormFieldType, label: string, raw: unknown): FieldOption[] {
  if (type === 'mention') {
    // 提醒候选项（@ 提及对象）可选：未配置时不报错
    if (raw === undefined || raw === null) {
      return [];
    }
    if (!Array.isArray(raw)) {
      throw new ApiError(400, `字段「${label}」的提醒候选项格式不正确，应为数组`);
    }
    if (raw.length === 0) {
      return [];
    }
  } else if (!(OPTION_FIELD_TYPES as readonly string[]).includes(type)) {
    return [];
  } else if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, `选项类字段「${label}」至少需要一个选项`);
  }
  if (raw.length > 100) {
    throw new ApiError(400, `字段「${label}」的选项数量不能超过 100 个`);
  }
  const options: FieldOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, `字段「${label}」的选项格式错误`);
    }
    const entry = item as Record<string, unknown>;
    const optionLabel = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!optionLabel) {
      throw new ApiError(400, `字段「${label}」的选项缺少显示文本`);
    }
    if (optionLabel.length > NAME_MAX_LENGTH) {
      throw new ApiError(400, `字段「${label}」的选项显示文本不能超过 ${NAME_MAX_LENGTH} 个字符`);
    }
    let optionValue = '';
    if (typeof entry.value === 'string') {
      optionValue = entry.value.trim();
    } else if (typeof entry.value === 'number' && Number.isFinite(entry.value)) {
      optionValue = String(entry.value);
    }
    if (!optionValue) {
      throw new ApiError(400, `字段「${label}」的选项缺少值`);
    }
    if (optionValue.length > OPTION_VALUE_MAX_LENGTH) {
      throw new ApiError(400, `字段「${label}」的选项值不能超过 ${OPTION_VALUE_MAX_LENGTH} 个字符`);
    }
    if (seen.has(optionValue)) {
      throw new ApiError(400, `字段「${label}」的选项值「${optionValue}」重复`);
    }
    seen.add(optionValue);
    options.push({ label: optionLabel, value: optionValue });
  }
  return options;
}

/** 判断规范化后的值是否视为「空」：必填校验与默认值归一使用 */
export function isFieldValueEmpty(_field: FormField, value: unknown): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value === 'string') {
    return value.trim() === '';
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  return false;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
const TIME_PATTERN = /^(\d{2}):(\d{2}):(\d{2})$/;

/** 数值型字段（rate/slider）入参解析：接受有限数字或数字字符串 */
function parseFiniteNumberValue(raw: unknown, label: string): number {
  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '' && /^-?\d+(\.\d+)?$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    throw new ApiError(400, `字段「${label}」必须是数字`);
  }
  if (!Number.isFinite(value)) {
    throw new ApiError(400, `字段「${label}」必须是数字`);
  }
  return value;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * 按字段类型校验并规范化单个值（API 入参 / 默认值共用）。
 * 空串与 undefined/null 归一为 null；空数组原样返回（是否为空由必填校验判断）。
 * 返回 null 表示「未填写」。
 */
export function normalizeFieldValue(
  field: FormField,
  raw: unknown,
  options: { skipRequired?: boolean; skipRules?: boolean } = {},
): FieldDefaultValue {
  const value = normalizeBaseFieldValue(field, raw, options);
  if (!options.skipRules) {
    assertFieldRules(field, value);
  }
  return value;
}

/**
 * 按字段类型校验并规范化单个值（API 入参 / 默认值共用）。
 * 空串与 undefined/null 归一为 null；空数组原样返回（是否为空由必填校验判断）。
 * 返回 null 表示「未填写」。
 */
function normalizeBaseFieldValue(
  field: FormField,
  raw: unknown,
  options: { skipRequired?: boolean } = {},
): FieldDefaultValue {
  if (raw === undefined || raw === null) {
    return null;
  }
  const label = field.label;
  switch (field.type) {
    case 'input':
    case 'mention': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (raw.length > TEXT_MAX_LENGTH) {
        throw new ApiError(400, `字段「${label}」长度不能超过 ${TEXT_MAX_LENGTH} 个字符`);
      }
      return raw;
    }
    case 'autoId': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      const text = raw.trim();
      if (text === '') {
        return null;
      }
      if (text.length > 64) {
        throw new ApiError(400, `字段「${label}」长度不能超过 64 个字符`);
      }
      return text;
    }
    case 'city': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」省市区选择格式不正确，应为 6 位行政区划代码数组`);
      }
      if (raw.length === 0) {
        return [];
      }
      if (raw.length > 3) {
        throw new ApiError(400, `字段「${label}」省市区选择最多 3 级`);
      }
      const codes: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string' || !/^\d{6}$/.test(item.trim())) {
          throw new ApiError(400, `字段「${label}」省市区选择格式不正确，应为 6 位行政区划代码`);
        }
        codes.push(item.trim());
      }
      return codes;
    }
    case 'tdtMap': {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」地图选点经纬度格式不正确`);
      }
      const entry = raw as Record<string, unknown>;
      const lng = entry.lng;
      const lat = entry.lat;
      if (
        typeof lng !== 'number' ||
        typeof lat !== 'number' ||
        !Number.isFinite(lng) ||
        !Number.isFinite(lat) ||
        lng < -180 ||
        lng > 180 ||
        lat < -90 ||
        lat > 90
      ) {
        throw new ApiError(400, `字段「${label}」地图选点经纬度不合法（lng -180~180，lat -90~90）`);
      }
      const point: Record<string, string | number> = { lng, lat };
      if (entry.address !== undefined && entry.address !== null) {
        if (typeof entry.address !== 'string') {
          throw new ApiError(400, `字段「${label}」地图选点地址必须是字符串`);
        }
        const address = entry.address.trim();
        if (address.length > 255) {
          throw new ApiError(400, `字段「${label}」地图选点地址不能超过 255 个字符`);
        }
        if (address !== '') {
          point.address = address;
        }
      }
      return point;
    }
    case 'textarea': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (raw.length > TEXTAREA_MAX_LENGTH) {
        throw new ApiError(400, `字段「${label}」长度不能超过 ${TEXTAREA_MAX_LENGTH} 个字符`);
      }
      return raw;
    }
    case 'number': {
      let value: number;
      if (typeof raw === 'number') {
        value = raw;
      } else if (typeof raw === 'string' && raw.trim() !== '' && /^-?\d+(\.\d+)?$/.test(raw.trim())) {
        value = Number(raw.trim());
      } else {
        throw new ApiError(400, `字段「${label}」必须是数字`);
      }
      if (!Number.isFinite(value)) {
        throw new ApiError(400, `字段「${label}」必须是数字`);
      }
      if (Math.abs(value) > MAX_NUMBER_ABS) {
        throw new ApiError(400, `字段「${label}」超出数字范围（最多 14 位整数、4 位小数）`);
      }
      return Math.round(value * 10000) / 10000;
    }
    case 'date': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」日期格式不正确，应为 YYYY-MM-DD`);
      }
      const matched = DATE_PATTERN.exec(raw.trim());
      if (!matched || !isValidCalendarDate(Number(matched[1]), Number(matched[2]), Number(matched[3]))) {
        throw new ApiError(400, `字段「${label}」日期格式不正确，应为 YYYY-MM-DD`);
      }
      return `${matched[1]}-${matched[2]}-${matched[3]}`;
    }
    case 'datetime': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」日期时间格式不正确，应为 YYYY-MM-DD HH:mm:ss`);
      }
      const matched = DATETIME_PATTERN.exec(raw.trim());
      if (
        !matched ||
        !isValidCalendarDate(Number(matched[1]), Number(matched[2]), Number(matched[3])) ||
        Number(matched[4]) > 23 ||
        Number(matched[5]) > 59 ||
        Number(matched[6]) > 59
      ) {
        throw new ApiError(400, `字段「${label}」日期时间格式不正确，应为 YYYY-MM-DD HH:mm:ss`);
      }
      return `${matched[1]}-${matched[2]}-${matched[3]} ${matched[4]}:${matched[5]}:${matched[6]}`;
    }
    case 'radio':
    case 'select':
    case 'segmented': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (!field.options.some((option) => option.value === raw)) {
        throw new ApiError(400, `字段「${label}」的值不在可选项中`);
      }
      return raw;
    }
    case 'checkbox':
    case 'multiSelect': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」必须是数组`);
      }
      const values: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string') {
          throw new ApiError(400, `字段「${label}」的值不在可选项中`);
        }
        if (!field.options.some((option) => option.value === item)) {
          throw new ApiError(400, `字段「${label}」的值不在可选项中`);
        }
        if (!values.includes(item)) {
          values.push(item);
        }
      }
      return values;
    }
    case 'switch': {
      if (typeof raw !== 'boolean') {
        throw new ApiError(400, `字段「${label}」必须为布尔值`);
      }
      return raw;
    }
    case 'userSelect':
      return normalizeIdValue(raw, label, '用户 ID');
    case 'deptSelect':
      return normalizeIdValue(raw, label, '部门 ID');
    case 'userPicker':
      return field.multiple ? normalizeIdArray(raw, label, '用户') : normalizeIdValue(raw, label, '用户 ID');
    case 'deptPicker':
      return field.multiple ? normalizeIdArray(raw, label, '部门') : normalizeIdValue(raw, label, '部门 ID');
    case 'rolePicker':
      // 角色默认多选（显式 multiple=false 为单选）
      return field.multiple !== false ? normalizeIdArray(raw, label, '角色') : normalizeIdValue(raw, label, '角色 ID');
    case 'relation':
      return normalizeIdValue(raw, label, '关联记录 ID');
    case 'serial':
      // 流水号由后端在新增记录时生成，不接受客户端输入
      return null;
    case 'dataSelect': {
      if (field.multiple) {
        if (!Array.isArray(raw)) {
          throw new ApiError(400, `字段「${label}」必须是数组`);
        }
        const values: string[] = [];
        for (const item of raw) {
          if (typeof item !== 'string' || !field.options.some((option) => option.value === item)) {
            throw new ApiError(400, `字段「${label}」的值不在可选项中`);
          }
          if (!values.includes(item)) {
            values.push(item);
          }
        }
        return values;
      }
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (!field.options.some((option) => option.value === raw)) {
        throw new ApiError(400, `字段「${label}」的值不在可选项中`);
      }
      return raw;
    }
    case 'dataTable':
    case 'vxeTable': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」必须是数组`);
      }
      const keys: Array<string | number> = [];
      for (const item of raw) {
        let key: string | number;
        if (typeof item === 'string') {
          const text = item.trim();
          if (!text || text.length > 64) {
            throw new ApiError(400, `字段「${label}」的选中键格式不正确`);
          }
          key = text;
        } else if (typeof item === 'number' && Number.isFinite(item)) {
          key = item;
        } else {
          throw new ApiError(400, `字段「${label}」的选中键格式不正确`);
        }
        if (!keys.includes(key)) {
          keys.push(key);
        }
        if (keys.length > 200) {
          throw new ApiError(400, `字段「${label}」的选中键不能超过 200 个`);
        }
      }
      return keys;
    }
    case 'hidden': {
      // 隐藏域：不渲染，参与保存/回显（存字符串，数字/布尔转字符串）
      if (typeof raw === 'string') {
        if (raw === '') {
          return null;
        }
        if (raw.length > TEXT_MAX_LENGTH) {
          throw new ApiError(400, `字段「${label}」长度不能超过 ${TEXT_MAX_LENGTH} 个字符`);
        }
        return raw;
      }
      if (typeof raw === 'number' || typeof raw === 'boolean') {
        return String(raw);
      }
      throw new ApiError(400, `字段「${label}」必须是字符串`);
    }
    case 'password': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (raw.length > TEXT_MAX_LENGTH) {
        throw new ApiError(400, `字段「${label}」长度不能超过 ${TEXT_MAX_LENGTH} 个字符`);
      }
      return raw;
    }
    case 'rate': {
      const value = parseFiniteNumberValue(raw, label);
      if (value < 0 || value > 10) {
        throw new ApiError(400, `字段「${label}」评分必须在 0 到 10 之间`);
      }
      return Math.round(value * 100) / 100;
    }
    case 'slider': {
      const value = parseFiniteNumberValue(raw, label);
      if (Math.abs(value) > MAX_NUMBER_ABS) {
        throw new ApiError(400, `字段「${label}」超出数字范围（最多 14 位整数、4 位小数）`);
      }
      return Math.round(value * 10000) / 10000;
    }
    case 'colorPicker': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是颜色字符串`);
      }
      const text = raw.trim();
      if (text === '') {
        return null;
      }
      const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(text);
      const rgb =
        /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|0?\.\d+|1(?:\.0+)?)\s*)?\)$/.test(text) &&
        (() => {
          const matched = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(text)!;
          return matched.slice(1, 4).every((part) => Number(part) <= 255);
        })();
      if (!hex && !rgb) {
        throw new ApiError(400, `字段「${label}」颜色格式不正确，应为 #RGB/#RRGGBB/#RRGGBBAA 或 rgb()/rgba()`);
      }
      if (text.length > 32) {
        throw new ApiError(400, `字段「${label}」颜色文本不能超过 32 个字符`);
      }
      return text;
    }
    case 'time': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」时间格式不正确，应为 HH:mm:ss`);
      }
      const text = raw.trim();
      const matched = TIME_PATTERN.exec(text);
      if (!matched || Number(matched[1]) > 23 || Number(matched[2]) > 59 || Number(matched[3]) > 59) {
        throw new ApiError(400, `字段「${label}」时间格式不正确，应为 HH:mm:ss`);
      }
      return text;
    }
    case 'dateRange': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」日期区间格式不正确，应为 YYYY-MM-DD 数组`);
      }
      if (raw.length === 0) {
        return [];
      }
      if (raw.length !== 2) {
        throw new ApiError(400, `字段「${label}」日期区间必须包含开始与结束两个日期`);
      }
      const range = raw.map((item) => {
        if (typeof item !== 'string') {
          throw new ApiError(400, `字段「${label}」日期区间格式不正确，应为 YYYY-MM-DD`);
        }
        const matched = DATE_PATTERN.exec(item.trim());
        if (!matched || !isValidCalendarDate(Number(matched[1]), Number(matched[2]), Number(matched[3]))) {
          throw new ApiError(400, `字段「${label}」日期区间格式不正确，应为 YYYY-MM-DD`);
        }
        return `${matched[1]}-${matched[2]}-${matched[3]}`;
      });
      if (range[0] > range[1]) {
        throw new ApiError(400, `字段「${label}」日期区间的开始日期不能晚于结束日期`);
      }
      return range;
    }
    case 'timeRange': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」时间区间格式不正确，应为 HH:mm:ss 数组`);
      }
      if (raw.length === 0) {
        return [];
      }
      if (raw.length !== 2) {
        throw new ApiError(400, `字段「${label}」时间区间必须包含开始与结束两个时间`);
      }
      const range = raw.map((item) => {
        if (typeof item !== 'string') {
          throw new ApiError(400, `字段「${label}」时间区间格式不正确，应为 HH:mm:ss`);
        }
        const matched = TIME_PATTERN.exec(item.trim());
        if (!matched || Number(matched[1]) > 23 || Number(matched[2]) > 59 || Number(matched[3]) > 59) {
          throw new ApiError(400, `字段「${label}」时间区间格式不正确，应为 HH:mm:ss`);
        }
        return item.trim();
      });
      if (range[0] > range[1]) {
        throw new ApiError(400, `字段「${label}」时间区间的开始时间不能晚于结束时间`);
      }
      return range;
    }
    case 'cascader': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」必须是数组`);
      }
      const values: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string' || !field.options.some((option) => option.value === item)) {
          throw new ApiError(400, `字段「${label}」的值不在可选项中`);
        }
        values.push(item);
      }
      if (values.length > 3) {
        throw new ApiError(400, `字段「${label}」最多选择 3 级`);
      }
      return values;
    }
    case 'transfer':
    case 'tree': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」必须是数组`);
      }
      const values: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string' || !field.options.some((option) => option.value === item)) {
          throw new ApiError(400, `字段「${label}」的值不在可选项中`);
        }
        if (!values.includes(item)) {
          values.push(item);
        }
      }
      return values;
    }
    case 'treeSelect': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (!field.options.some((option) => option.value === raw)) {
        throw new ApiError(400, `字段「${label}」的值不在可选项中`);
      }
      return raw;
    }
    case 'upload': {
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」必须是文件数组`);
      }
      if (raw.length > 20) {
        throw new ApiError(400, `字段「${label}」最多上传 20 个文件`);
      }
      const files: Array<Record<string, FieldDefaultValue>> = [];
      const seenIds = new Set<number>();
      for (const item of raw) {
        let id = NaN;
        let name = '';
        let url = '';
        if (typeof item === 'number') {
          id = item;
        } else if (typeof item === 'string' && /^\d+$/.test(item.trim())) {
          id = Number(item.trim());
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          const entry = item as Record<string, unknown>;
          const rawId = entry.id ?? entry.fileId;
          id =
            typeof rawId === 'number'
              ? rawId
              : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
                ? Number(rawId.trim())
                : NaN;
          if (entry.name !== undefined && entry.name !== null) {
            if (typeof entry.name !== 'string' || entry.name.length > 255) {
              throw new ApiError(400, `字段「${label}」的文件名不合法`);
            }
            name = entry.name.trim();
          }
          if (entry.url !== undefined && entry.url !== null) {
            if (typeof entry.url !== 'string' || entry.url.length > 500 || entry.url.includes('<')) {
              throw new ApiError(400, `字段「${label}」的文件地址不合法`);
            }
            url = entry.url.trim();
          }
        }
        if (!Number.isSafeInteger(id) || id <= 0) {
          throw new ApiError(400, `字段「${label}」的文件项缺少有效的文件 ID`);
        }
        if (seenIds.has(id)) {
          continue;
        }
        seenIds.add(id);
        files.push({ id, name, url });
      }
      return files;
    }
    case 'richText': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」必须是字符串`);
      }
      if (raw === '') {
        return null;
      }
      if (raw.length > TEXTAREA_MAX_LENGTH) {
        throw new ApiError(400, `字段「${label}」长度不能超过 ${TEXTAREA_MAX_LENGTH} 个字符`);
      }
      return raw;
    }
    case 'signaturePad': {
      if (typeof raw !== 'string') {
        throw new ApiError(400, `字段「${label}」签名格式不正确`);
      }
      const text = raw.trim();
      if (text === '') {
        return null;
      }
      if (text.length > 1_000_000 || !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(text)) {
        throw new ApiError(400, `字段「${label}」签名格式不正确`);
      }
      return text;
    }
    case 'tableForm':
    case 'tableFormPro':
    case 'nestedTableForm':
    case 'nestedSubTableForm':
    case 'infiniteTableForm':
      return normalizeRowTableRows(label, field, raw, options);
    case 'subform': {
      // 子表单：JSON 数组，每行为 { 子列名: 值 }；按子字段元数据逐行校验与规范化（草稿跳过子字段必填校验）
      if (!Array.isArray(raw)) {
        throw new ApiError(400, `字段「${label}」必须是数组`);
      }
      const subFields = field.subFields ?? [];
      const rows: Array<Record<string, FieldDefaultValue>> = [];
      for (let rowIndex = 0; rowIndex < raw.length; rowIndex += 1) {
        const row = raw[rowIndex];
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          throw new ApiError(400, `子表单「${label}」第 ${rowIndex + 1} 行格式错误`);
        }
        const inputRow = row as Record<string, unknown>;
        const normalizedRow: Record<string, FieldDefaultValue> = {};
        for (const sub of subFields) {
          const pseudoField: FormField = {
            name: sub.name,
            label: sub.label,
            type: sub.type,
            required: sub.required,
            defaultValue: null,
            placeholder: '',
            options: sub.options,
            hidden: false,
          };
          let value: FieldDefaultValue;
          try {
            value = normalizeFieldValue(pseudoField, inputRow[sub.name], { skipRequired: options.skipRequired });
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new ApiError(400, `子表单「${label}」第 ${rowIndex + 1} 行字段「${sub.label}」：${detail}`);
          }
          if (!options.skipRequired && sub.required && isFieldValueEmpty(pseudoField, value)) {
            throw new ApiError(400, `子表单「${label}」第 ${rowIndex + 1} 行字段「${sub.label}」为必填项`);
          }
          normalizedRow[sub.name] = value;
        }
        rows.push(normalizedRow);
      }
      return rows;
    }
    default:
      throw new ApiError(400, `不支持的字段类型「${String(field.type)}」`);
  }
}

/** 业务组件 ID 值：正整数或纯数字字符串（规范化为数字）；空串视为未填写 */
function normalizeIdValue(raw: unknown, label: string, subject: string): number | null {
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text === '') {
      return null;
    }
    if (/^\d+$/.test(text)) {
      const value = Number(text);
      if (Number.isSafeInteger(value) && value > 0) {
        return value;
      }
    }
    throw new ApiError(400, `字段「${label}」必须是${subject}`);
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return raw;
  }
  throw new ApiError(400, `字段「${label}」必须是${subject}`);
}

/** 弹窗选择器多选：正整数 ID 数组（允许数字或纯数字字符串，去重保序）；空串视为未填写 */
function normalizeIdArray(raw: unknown, label: string, subject: string): number[] | null {
  if (typeof raw === 'string') {
    if (raw.trim() === '') {
      return null;
    }
    throw new ApiError(400, `字段「${label}」必须是${subject} ID 数组`);
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `字段「${label}」必须是${subject} ID 数组`);
  }
  const values: number[] = [];
  for (const item of raw) {
    let value: number;
    if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) {
      value = item;
    } else if (typeof item === 'string' && /^\d+$/.test(item.trim())) {
      value = Number(item.trim());
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new ApiError(400, `字段「${label}」必须是${subject} ID 数组`);
      }
    } else {
      throw new ApiError(400, `字段「${label}」必须是${subject} ID 数组`);
    }
    if (!values.includes(value)) {
      values.push(value);
    }
  }
  return values;
}

/** 校验业务记录入参对象（表单字段值） */
export function requireRecordPayload(input: unknown): Record<string, unknown> {
  return requireObject(input);
}

/**
 * 规范化布局 schema：接受 field/group/grid/tabs/button 节点，忽略未知属性；
 * 要求每个字段被布局引用且只引用一次；按钮节点引用的按钮定义须存在于全局按钮目录（`buttonIds`）。
 */
export function normalizeLayout(
  input: unknown,
  fields: FormField[],
  buttonIds: ReadonlySet<number> = new Set(),
): FormLayoutNode[] {
  const fieldNames = new Set(fields.map((field) => field.name));
  const referenced = new Set<string>();
  const nodes = normalizeLayoutNodes(input, fieldNames, referenced, buttonIds, '布局');
  for (const field of fields) {
    if (!referenced.has(field.name)) {
      throw new ApiError(400, `布局缺少字段「${field.name}」`);
    }
  }
  return nodes;
}

export function defaultLayout(fields: FormField[]): FormLayoutNode[] {
  return fields.map((field) => ({ type: 'field', name: field.name }));
}

function normalizeLayoutNodes(
  input: unknown,
  fieldNames: ReadonlySet<string>,
  referenced: Set<string>,
  buttonIds: ReadonlySet<number>,
  subject: string,
): FormLayoutNode[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, `${subject}格式错误，应为节点数组`);
  }
  return input.map((raw) => normalizeLayoutNode(raw, fieldNames, referenced, buttonIds, subject));
}

function normalizeLayoutNode(
  raw: unknown,
  fieldNames: ReadonlySet<string>,
  referenced: Set<string>,
  buttonIds: ReadonlySet<number>,
  subject: string,
): FormLayoutNode {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `${subject}节点格式错误`);
  }
  const input = raw as Record<string, unknown>;
  const type = input.type;
  switch (type) {
    case 'field': {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || !fieldNames.has(name)) {
        throw new ApiError(400, `布局引用了不存在的字段「${name}」`);
      }
      if (referenced.has(name)) {
        throw new ApiError(400, `布局中字段「${name}」重复出现`);
      }
      referenced.add(name);
      return { type: 'field', name };
    }
    case 'group': {
      let title = '';
      if (input.title !== undefined && input.title !== null) {
        if (typeof input.title !== 'string') {
          throw new ApiError(400, '分组标题必须是字符串');
        }
        title = input.title.trim();
        if (title.length > NAME_MAX_LENGTH) {
          throw new ApiError(400, `分组标题不能超过 ${NAME_MAX_LENGTH} 个字符`);
        }
      }
      const children = normalizeLayoutNodes(input.children ?? [], fieldNames, referenced, buttonIds, '分组');
      return { type: 'group', title, children };
    }
    case 'grid': {
      const cols = input.cols;
      if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 1 || cols > MAX_GRID_COLS) {
        throw new ApiError(400, `分栏列数必须在 1 到 ${MAX_GRID_COLS} 之间`);
      }
      if (!Array.isArray(input.cells) || input.cells.length !== cols) {
        throw new ApiError(400, `分栏单元格数量必须与列数（${cols}）一致`);
      }
      const cells = input.cells.map((cell) =>
        normalizeLayoutNodes(cell ?? [], fieldNames, referenced, buttonIds, '分栏'),
      );
      return { type: 'grid', cols, cells };
    }
    case 'tabs': {
      if (!Array.isArray(input.tabs) || input.tabs.length === 0) {
        throw new ApiError(400, '标签页至少需要一个标签');
      }
      const tabs = input.tabs.map((rawTab) => {
        if (!rawTab || typeof rawTab !== 'object' || Array.isArray(rawTab)) {
          throw new ApiError(400, '标签页节点格式错误');
        }
        const tab = rawTab as Record<string, unknown>;
        const label = typeof tab.label === 'string' ? tab.label.trim() : '';
        if (!label) {
          throw new ApiError(400, '标签页标签不能为空');
        }
        if (label.length > NAME_MAX_LENGTH) {
          throw new ApiError(400, `标签页标签不能超过 ${NAME_MAX_LENGTH} 个字符`);
        }
        const children = normalizeLayoutNodes(tab.children ?? [], fieldNames, referenced, buttonIds, '标签页');
        return { label, children };
      });
      return { type: 'tabs', tabs };
    }
    case 'collapse': {
      if (!Array.isArray(input.items) || input.items.length === 0) {
        throw new ApiError(400, '折叠面板至少需要一个面板');
      }
      if (input.items.length > 20) {
        throw new ApiError(400, '折叠面板的面板数量不能超过 20 个');
      }
      const items = input.items.map((rawItem) => {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
          throw new ApiError(400, '折叠面板节点格式错误');
        }
        const item = rawItem as Record<string, unknown>;
        let title = '面板';
        if (item.title !== undefined && item.title !== null && item.title !== '') {
          if (typeof item.title !== 'string') {
            throw new ApiError(400, '折叠面板标题必须是字符串');
          }
          const trimmed = item.title.trim();
          if (trimmed.length > NAME_MAX_LENGTH) {
            throw new ApiError(400, `折叠面板标题不能超过 ${NAME_MAX_LENGTH} 个字符`);
          }
          if (trimmed !== '') title = trimmed;
        }
        const children = normalizeLayoutNodes(item.children ?? [], fieldNames, referenced, buttonIds, '折叠面板');
        return { title, children };
      });
      return { type: 'collapse', items };
    }
    case 'table': {
      const cols = input.cols;
      if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 1 || cols > MAX_GRID_COLS) {
        throw new ApiError(400, `表格列数必须在 1 到 ${MAX_GRID_COLS} 之间`);
      }
      if (!Array.isArray(input.cells) || input.cells.length === 0) {
        throw new ApiError(400, '表格布局至少需要一个单元格');
      }
      if (input.cells.length > 100) {
        throw new ApiError(400, '表格布局的单元格数量不能超过 100 个');
      }
      const cells = input.cells.map((cell) => normalizeLayoutNode(cell, fieldNames, referenced, buttonIds, '表格布局'));
      return { type: 'table', cols, cells };
    }
    case 'steps': {
      if (!Array.isArray(input.steps) || input.steps.length === 0) {
        throw new ApiError(400, '分步表单至少需要一个步骤');
      }
      if (input.steps.length > 10) {
        throw new ApiError(400, '分步表单的步骤数量不能超过 10 个');
      }
      const steps = input.steps.map((rawStep, index) => {
        if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
          throw new ApiError(400, '步骤节点格式错误');
        }
        const step = rawStep as Record<string, unknown>;
        let title = `步骤${index + 1}`;
        if (step.title !== undefined && step.title !== null && step.title !== '') {
          if (typeof step.title !== 'string') {
            throw new ApiError(400, '步骤标题必须是字符串');
          }
          const trimmed = step.title.trim();
          if (trimmed.length > NAME_MAX_LENGTH) {
            throw new ApiError(400, `步骤标题不能超过 ${NAME_MAX_LENGTH} 个字符`);
          }
          if (trimmed !== '') {
            title = trimmed;
          }
        }
        const children = normalizeLayoutNodes(step.children ?? [], fieldNames, referenced, buttonIds, '分步表单');
        return { title, children };
      });
      return { type: 'steps', steps };
    }
    case 'dialog':
    case 'drawer': {
      const fallback = type === 'dialog' ? '弹窗' : '抽屉';
      let title = fallback;
      if (input.title !== undefined && input.title !== null) {
        if (typeof input.title !== 'string') {
          throw new ApiError(400, `${fallback}标题必须是字符串`);
        }
        const trimmed = input.title.trim();
        if (trimmed.length > NAME_MAX_LENGTH) {
          throw new ApiError(400, `${fallback}标题不能超过 ${NAME_MAX_LENGTH} 个字符`);
        }
        if (trimmed !== '') {
          title = trimmed;
        }
      }
      const children = normalizeLayoutNodes(input.children ?? [], fieldNames, referenced, buttonIds, fallback);
      return type === 'dialog' ? { type: 'dialog', title, children } : { type: 'drawer', title, children };
    }
    case 'value': {
      let label = '';
      if (input.label !== undefined && input.label !== null) {
        if (typeof input.label !== 'string') {
          throw new ApiError(400, '展示值标题必须是字符串');
        }
        label = input.label.trim();
        if (label.length > NAME_MAX_LENGTH) {
          throw new ApiError(400, `展示值标题不能超过 ${NAME_MAX_LENGTH} 个字符`);
        }
      }
      let target = '';
      if (input.target !== undefined && input.target !== null) {
        if (typeof input.target !== 'string') {
          throw new ApiError(400, '展示值目标字段必须是字符串');
        }
        target = input.target.trim();
        if (target.length > NAME_MAX_LENGTH) {
          throw new ApiError(400, `展示值目标字段不能超过 ${NAME_MAX_LENGTH} 个字符`);
        }
        if (target !== '' && !fieldNames.has(target)) {
          throw new ApiError(400, `展示值节点引用了不存在的字段「${target}」`);
        }
      }
      return { type: 'value', label, target };
    }
    case 'space': {
      let size = 20;
      if (input.size !== undefined && input.size !== null) {
        if (typeof input.size !== 'number' || !Number.isInteger(input.size) || input.size < 0 || input.size > 200) {
          throw new ApiError(400, '间距高度必须为 0-200 的整数');
        }
        size = input.size;
      }
      return { type: 'space', size };
    }
    case 'text': {
      const content = normalizeNodeText(input.content, '文本内容', 2000);
      return { type: 'text', content };
    }
    case 'title': {
      const content = normalizeNodeText(input.content, '标题内容', 200);
      let level = 3;
      if (input.level !== undefined && input.level !== null) {
        if (typeof input.level !== 'number' || !Number.isInteger(input.level) || input.level < 2 || input.level > 5) {
          throw new ApiError(400, '标题级别必须为 2-5 的整数');
        }
        level = input.level;
      }
      return { type: 'title', content, level };
    }
    case 'divider': {
      const content = normalizeNodeText(input.content, '分割线文本', 100);
      return { type: 'divider', content };
    }
    case 'alert': {
      const title = normalizeNodeText(input.title, '提示标题', 200) || '提示';
      const description = normalizeNodeText(input.description, '提示描述', 500);
      let alertType: FormAlertType = 'info';
      if (input.alertType !== undefined && input.alertType !== null && input.alertType !== '') {
        if (typeof input.alertType !== 'string' || !(ALERT_TYPES as readonly string[]).includes(input.alertType)) {
          throw new ApiError(400, `不支持的提示类型「${String(input.alertType)}」`);
        }
        alertType = input.alertType as FormAlertType;
      }
      return { type: 'alert', title, description, alertType };
    }
    case 'html': {
      const content = normalizeNodeText(input.content, 'HTML 内容', 20000);
      return { type: 'html', content };
    }
    case 'tag': {
      const content = normalizeNodeText(input.content, '标签内容', 200);
      let tagType: FormTagType = 'primary';
      if (input.tagType !== undefined && input.tagType !== null && input.tagType !== '') {
        if (typeof input.tagType !== 'string' || !(TAG_TYPES as readonly string[]).includes(input.tagType)) {
          throw new ApiError(400, `不支持的标签类型「${String(input.tagType)}」`);
        }
        tagType = input.tagType as FormTagType;
      }
      return { type: 'tag', content, tagType };
    }
    case 'image': {
      const src = typeof input.src === 'string' ? input.src.trim() : '';
      if (!src || src.length > 500 || !/^(https?:\/\/|\/|data:image\/)/.test(src)) {
        throw new ApiError(400, '图片地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
      }
      const alt = normalizeNodeText(input.alt, '图片说明', 100);
      let width = 100;
      if (input.width !== undefined && input.width !== null) {
        if (typeof input.width !== 'number' || !Number.isFinite(input.width) || input.width < 20 || input.width > 800) {
          throw new ApiError(400, '图片宽度必须为 20-800 的数字');
        }
        width = Math.round(input.width);
      }
      return { type: 'image', src, alt, width };
    }
    case 'auxButton': {
      const button = normalizeAuxButton(input, '辅助按钮节点');
      return { type: 'auxButton', ...button };
    }
    case 'auxButtonGroup': {
      if (!Array.isArray(input.buttons) || input.buttons.length === 0) {
        throw new ApiError(400, '按钮组至少需要一个按钮');
      }
      if (input.buttons.length > 10) {
        throw new ApiError(400, '按钮组最多包含 10 个按钮');
      }
      const buttons = input.buttons.map((item) => normalizeAuxButton(item, '按钮组节点'));
      return { type: 'auxButtonGroup', buttons };
    }
    case 'button':
      return normalizeButtonLayoutNode(input, buttonIds);
    case 'chart':
      return normalizeChartNode(input);
    case 'mermaid':
      return normalizeMermaidNode(input);
    case 'approvalRecord': {
      let title = '审批记录';
      if (input.title !== undefined && input.title !== null) {
        if (typeof input.title !== 'string') {
          throw new ApiError(400, '审批记录标题必须是字符串');
        }
        const trimmed = input.title.trim();
        if (trimmed.length > NAME_MAX_LENGTH) {
          throw new ApiError(400, `审批记录标题不能超过 ${NAME_MAX_LENGTH} 个字符`);
        }
        if (trimmed !== '') {
          title = trimmed;
        }
      }
      return { type: 'approvalRecord', title };
    }
    case 'flex': {
      let direction: FormFlexDirection = 'row';
      if (input.direction !== undefined && input.direction !== null && input.direction !== '') {
        if (typeof input.direction !== 'string' || !(FLEX_DIRECTIONS as readonly string[]).includes(input.direction)) {
          throw new ApiError(400, `不支持的弹性布局方向「${String(input.direction)}」`);
        }
        direction = input.direction as FormFlexDirection;
      }
      let justify: FormFlexJustify = 'start';
      if (input.justify !== undefined && input.justify !== null && input.justify !== '') {
        if (typeof input.justify !== 'string' || !(FLEX_JUSTIFIES as readonly string[]).includes(input.justify)) {
          throw new ApiError(400, `不支持的弹性水平对齐方式「${String(input.justify)}」`);
        }
        justify = input.justify as FormFlexJustify;
      }
      let align: FormFlexAlign = 'stretch';
      if (input.align !== undefined && input.align !== null && input.align !== '') {
        if (typeof input.align !== 'string' || !(FLEX_ALIGNS as readonly string[]).includes(input.align)) {
          throw new ApiError(400, `不支持的弹性垂直对齐方式「${String(input.align)}」`);
        }
        align = input.align as FormFlexAlign;
      }
      const wrap = normalizeBooleanField(input.wrap, true, '弹性布局', '换行');
      const gap = readLayoutInt(input.gap, 12, 0, 64, '弹性布局的间距必须为 0-64 的整数');
      const children = normalizeLayoutNodes(input.children ?? [], fieldNames, referenced, buttonIds, '弹性布局');
      return { type: 'flex', direction, justify, align, wrap, gap, children };
    }
    case 'flex2': {
      const cols = readLayoutInt(input.cols, 2, 1, MAX_GRID_COLS, `等分弹性布局的列数必须为 1-${MAX_GRID_COLS} 的整数`);
      const gap = readLayoutInt(input.gap, 12, 0, 64, '等分弹性布局的间距必须为 0-64 的整数');
      const children = normalizeLayoutNodes(input.children ?? [], fieldNames, referenced, buttonIds, '等分弹性布局');
      return { type: 'flex2', cols, gap, children };
    }
    case 'cell': {
      const span = readLayoutInt(input.span, 12, 1, 24, '布局单元的占比必须为 1-24 的整数');
      const children = normalizeLayoutNodes(input.children ?? [], fieldNames, referenced, buttonIds, '布局单元');
      return { type: 'cell', span, children };
    }
    case 'inlineForm': {
      const gap = readLayoutInt(input.gap, 12, 0, 64, '行内表单的间距必须为 0-64 的整数');
      const children = normalizeLayoutNodes(input.children ?? [], fieldNames, referenced, buttonIds, '行内表单');
      return { type: 'inlineForm', gap, children };
    }
    default: {
      const displayNode = normalizeDisplayNode(typeof type === 'string' ? type : '', input, fieldNames);
      if (displayNode) {
        return displayNode;
      }
      throw new ApiError(400, `不支持的布局节点类型「${String(type ?? '')}」`);
    }
  }
}

/**
 * 按钮布局节点规范化（旧字段/布局保存路径与 rule 派生布局读模型共用）：
 * - 内联标准动作按钮（`action` ∈ save/saveDraft/submit/reset）：不引用目录定义，buttonId 为 0；
 * - 内联自定义按钮（`key`）：按钮键合法且表单内唯一由上层校验，buttonId 为 0，可带点击事件脚本（旧脚本体）；
 * - 旧目录按钮引用（`buttonId`）：兼容 v2，须引用存在的按钮定义。
 */
function normalizeButtonLayoutNode(
  input: Record<string, unknown>,
  buttonIds: ReadonlySet<number>,
): FormButtonLayoutNode {
  let label = normalizeButtonNodeText(input.label, '按钮名称');
  const icon = normalizeButtonNodeText(input.icon, '按钮图标');

  let buttonStyle: FormButtonStyle = 'default';
  if (input.buttonStyle !== undefined && input.buttonStyle !== null && input.buttonStyle !== '') {
    if (
      typeof input.buttonStyle !== 'string' ||
      !(FORM_BUTTON_STYLES as readonly string[]).includes(input.buttonStyle)
    ) {
      throw new ApiError(400, `不支持的按钮样式「${String(input.buttonStyle)}」`);
    }
    buttonStyle = input.buttonStyle as FormButtonStyle;
  }

  let position: FormButtonPosition = 'formInline';
  if (input.position !== undefined && input.position !== null && input.position !== '') {
    if (typeof input.position !== 'string' || !(FORM_BUTTON_POSITIONS as readonly string[]).includes(input.position)) {
      throw new ApiError(400, `不支持的按钮位置「${String(input.position)}」`);
    }
    position = input.position as FormButtonPosition;
  }

  const events = parseEventScripts(input.events, {
    allowed: BUTTON_EVENT_NAMES,
    subject: '按钮节点',
    eventKindLabel: '按钮事件',
  });

  const rawAction = input.action;
  const rawKey = typeof input.key === 'string' ? input.key.trim() : '';
  if (rawAction !== undefined && rawAction !== null && rawAction !== '') {
    if (!isFormStandardButtonAction(rawAction)) {
      throw new ApiError(400, `不支持的按钮动作「${String(rawAction)}」`);
    }
    if (label === '') {
      label = rawAction;
    }
    const node: FormButtonLayoutNode = {
      type: 'button',
      buttonId: 0,
      action: rawAction,
      label,
      icon,
      buttonStyle,
      position,
    };
    if (events) {
      node.events = events;
    }
    return node;
  }
  if (rawKey !== '') {
    if (!CUSTOM_BUTTON_KEY_PATTERN.test(rawKey)) {
      throw new ApiError(
        400,
        `按钮键「${rawKey}」格式不正确，须以字母开头，仅含字母/数字/下划线/连字符且不超过 32 个字符`,
      );
    }
    if (label === '') {
      throw new ApiError(400, `自定义按钮「${rawKey}」名称不能为空`);
    }
    const node: FormButtonLayoutNode = {
      type: 'button',
      buttonId: 0,
      key: rawKey,
      label,
      icon,
      buttonStyle,
      position,
    };
    if (events) {
      node.events = events;
    }
    return node;
  }

  const rawId = input.buttonId;
  const buttonId =
    typeof rawId === 'number'
      ? rawId
      : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
        ? Number(rawId.trim())
        : NaN;
  if (!Number.isSafeInteger(buttonId) || buttonId <= 0) {
    throw new ApiError(400, '按钮节点缺少有效的按钮 ID');
  }
  if (!buttonIds.has(buttonId)) {
    throw new ApiError(400, `布局引用了不存在的按钮（ID：${buttonId}）`);
  }

  const node: FormButtonLayoutNode = { type: 'button', buttonId, label, icon, buttonStyle, position };
  if (events) {
    node.events = events;
  }
  return node;
}

/** 布局节点文本内容规范化：未提供按空串处理；非字符串/超长 400 */
function normalizeNodeText(value: unknown, label: string, maxLength: number): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `${label}必须是字符串`);
  }
  if (value.length > maxLength) {
    throw new ApiError(400, `${label}不能超过 ${maxLength} 个字符`);
  }
  return value;
}

/** 布局容器整数配置解析：未提供取默认值；非整数/越界 400 */
function readLayoutInt(value: unknown, fallback: number, min: number, max: number, message: string): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, message);
  }
  return value;
}

/** 辅助按钮（按钮/按钮组，不建业务列）：名称、样式与点击事件脚本 */
function normalizeAuxButton(raw: unknown, subject: string): FormAuxButtonItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `${subject}格式错误`);
  }
  const input = raw as Record<string, unknown>;
  const label = normalizeButtonNodeText(input.label, `${subject}名称`) || '按钮';
  let buttonStyle: FormButtonStyle = 'default';
  if (input.buttonStyle !== undefined && input.buttonStyle !== null && input.buttonStyle !== '') {
    if (
      typeof input.buttonStyle !== 'string' ||
      !(FORM_BUTTON_STYLES as readonly string[]).includes(input.buttonStyle)
    ) {
      throw new ApiError(400, `不支持的按钮样式「${String(input.buttonStyle)}」`);
    }
    buttonStyle = input.buttonStyle as FormButtonStyle;
  }
  const item: FormAuxButtonItem = { label, buttonStyle };
  const events = parseEventScripts(input.events, {
    allowed: BUTTON_EVENT_NAMES,
    subject,
    eventKindLabel: '按钮事件',
  });
  if (events) {
    item.events = events;
  }
  return item;
}

function normalizeButtonNodeText(value: unknown, fieldLabel: string): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `${fieldLabel}必须是字符串`);
  }
  const text = value.trim();
  if (text.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `${fieldLabel}不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return text;
}

/** 标识符反引号转义（表名/列名已通过白名单正则校验） */
export function quoteIdentifier(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``;
}

/** 按字段元数据生成业务表 CREATE TABLE 语句（含系统列） */
export function buildCreateTableSql(tableName: string, fields: FormField[]): string {
  const columns = fields.map((field) => `${quoteIdentifier(field.name)} ${columnTypeForField(field)} NULL`);
  const definitions = [
    '`id` BIGINT NOT NULL AUTO_INCREMENT',
    '`created_by` BIGINT NULL',
    '`created_at` DATETIME NOT NULL',
    '`updated_by` BIGINT NULL',
    '`updated_at` DATETIME NOT NULL',
    '`is_deleted` TINYINT(1) NOT NULL DEFAULT 0',
    '`deleted_by` BIGINT NULL',
    '`deleted_at` DATETIME NULL',
    "`flow_status` VARCHAR(32) NOT NULL DEFAULT 'none'",
    '`flow_instance_id` BIGINT NULL',
    ...columns,
    'PRIMARY KEY (`id`)',
  ];
  return `CREATE TABLE ${quoteIdentifier(tableName)} (\n  ${definitions.join(',\n  ')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
}
