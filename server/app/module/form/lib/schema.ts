import { ApiError } from '../../../lib/api_response.ts';
import { parseEventScripts } from '../../../lib/script.ts';
import { requireObject } from '../../../lib/validation.ts';

/** 表单字段类型白名单（组件 → 物理列类型），与 GLOSSARY / Spec「表单」一节一致 */
export const FIELD_TYPES = [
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
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
  'serial',
  'hidden',
  'subform',
] as const;

export type FormFieldType = (typeof FIELD_TYPES)[number];

/** 字段类型 → 物理列类型（物理列默认允许 NULL，必填由应用层校验；弹窗选择器多选时由 columnTypeForField 改为 JSON） */
export const FIELD_COLUMN_TYPES: Record<FormFieldType, string> = {
  input: 'VARCHAR(255)',
  textarea: 'TEXT',
  number: 'DECIMAL(18,4)',
  date: 'DATE',
  datetime: 'DATETIME',
  radio: 'VARCHAR(64)',
  checkbox: 'JSON',
  select: 'VARCHAR(64)',
  multiSelect: 'JSON',
  switch: 'TINYINT(1)',
  userSelect: 'BIGINT',
  deptSelect: 'BIGINT',
  userPicker: 'BIGINT',
  deptPicker: 'BIGINT',
  rolePicker: 'JSON',
  relation: 'BIGINT',
  serial: 'VARCHAR(64)',
  hidden: 'VARCHAR(255)',
  subform: 'JSON',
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

/** 子表单子字段元数据（标签/列名/类型/必填/选项子集） */
export interface SubFormField {
  name: string;
  label: string;
  type: SubFormFieldType;
  required: boolean;
  options: FieldOption[];
}

/** 选项类字段（单选、多选、下拉单选、下拉多选） */
export const OPTION_FIELD_TYPES: readonly FormFieldType[] = ['radio', 'checkbox', 'select', 'multiSelect'];

/** 弹窗选择器字段（userPicker/deptPicker 可单选或多选；rolePicker 固定多选） */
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

/** 字段对应物理列类型：单选弹窗选择器 BIGINT，多选（含 rolePicker）JSON，其余按字段类型映射 */
export function columnTypeForField(field: Pick<FormField, 'type' | 'multiple'>): string {
  if (field.type === 'rolePicker') {
    return 'JSON';
  }
  if ((field.type === 'userPicker' || field.type === 'deptPicker') && field.multiple === true) {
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
  string | number | boolean | string[] | number[] | Array<Record<string, FieldDefaultValue>> | null;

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
  /** 弹窗选择器：是否多选（userPicker/deptPicker 可配；rolePicker 固定为 true） */
  multiple?: boolean;
  /** 弹窗选择器：带出字段映射（源字段 → 目标字段，目标存在性/类型由 FormService 结合全量字段校验） */
  carryOver?: PickerCarryOver[];
  /** 子表单：嵌套子字段元数据（整列保存为 JSON 数组；不可嵌套子表单） */
  subFields?: SubFormField[];
  /** 组件事件脚本（事件名 → 用户脚本，如 change/click）；保存时仅做语法编译校验，不执行 */
  events?: Record<string, string>;
}

/** 表单按钮配置：引用全局按钮目录，可本地改名/图标/显隐/排序（ADR-0009 按钮定义+配置两层） */
export interface FormButtonConfig {
  buttonId: number;
  /** 本地显示名称覆盖（空串时使用按钮定义名称） */
  label: string;
  /** 本地图标覆盖（Element 图标名，空串时使用按钮定义图标） */
  icon: string;
  /** 是否在表单运行时显示 */
  visible: boolean;
  /** 排序值（升序展示） */
  sort: number;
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

/** 按钮节点在表单内的位置：表单内联（布局节点原位）或表单底部动作区 */
export const FORM_BUTTON_POSITIONS = ['formInline', 'formFooter'] as const;
export type FormButtonPosition = (typeof FORM_BUTTON_POSITIONS)[number];

/** 字段组件支持的事件脚本名 */
export const FIELD_EVENT_NAMES = ['change', 'click'] as const;
/** 按钮节点支持的事件脚本名 */
export const BUTTON_EVENT_NAMES = ['click'] as const;

/** 按钮业务组件布局节点（引用全局按钮目录，不建业务列） */
export interface FormButtonLayoutNode {
  type: 'button';
  buttonId: number;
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

/** 规范化后的布局节点（纯布局容器：分组 / 分栏 / 标签页 + 字段引用 + 按钮节点 + 审批记录组件） */
export type FormLayoutNode =
  | { type: 'field'; name: string }
  | { type: 'group'; title: string; children: FormLayoutNode[] }
  | { type: 'grid'; cols: number; cells: FormLayoutNode[][] }
  | { type: 'tabs'; tabs: { label: string; children: FormLayoutNode[] }[] }
  | FormButtonLayoutNode
  | FormApprovalRecordLayoutNode;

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
  } else if (isPickerFieldType(type)) {
    field.multiple = type === 'rolePicker' ? true : input.multiple === true;
    const carryOver = parseCarryOver(input.carryOver, type as 'userPicker' | 'deptPicker' | 'rolePicker', label);
    if (carryOver.length > 0) {
      field.carryOver = carryOver;
    }
  } else if (type === 'subform') {
    field.subFields = normalizeSubFields(input.subFields, label);
  }

  const events = parseEventScripts(input.events, {
    allowed: FIELD_EVENT_NAMES,
    subject: `字段「${label}」`,
    eventKindLabel: '字段事件',
  });
  if (events) {
    field.events = events;
  }

  // 业务组件的值由后端校验/生成，不支持默认值（忽略入参）；子表单无默认值
  if (
    !isBusinessFieldType(type) &&
    type !== 'subform' &&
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

const MAX_SUBFIELDS = 20;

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
  if (!(OPTION_FIELD_TYPES as readonly string[]).includes(type)) {
    return [];
  }
  if (!Array.isArray(raw) || raw.length === 0) {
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
  options: { skipRequired?: boolean } = {},
): FieldDefaultValue {
  if (raw === undefined || raw === null) {
    return null;
  }
  const label = field.label;
  switch (field.type) {
    case 'input': {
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
    case 'select': {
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
      return normalizeIdArray(raw, label, '角色');
    case 'relation':
      return normalizeIdValue(raw, label, '关联记录 ID');
    case 'serial':
      // 流水号由后端在新增记录时生成，不接受客户端输入
      return null;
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
    case 'button':
      return normalizeButtonLayoutNode(input, buttonIds);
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
    default:
      throw new ApiError(400, `不支持的布局节点类型「${String(type ?? '')}」`);
  }
}

/** 按钮布局节点规范化：引用存在的按钮定义，规范本地名称/图标/样式/位置与点击事件脚本 */
function normalizeButtonLayoutNode(
  input: Record<string, unknown>,
  buttonIds: ReadonlySet<number>,
): FormButtonLayoutNode {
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

  const label = normalizeButtonNodeText(input.label, '按钮名称');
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

  const node: FormButtonLayoutNode = { type: 'button', buttonId, label, icon, buttonStyle, position };
  const events = parseEventScripts(input.events, {
    allowed: BUTTON_EVENT_NAMES,
    subject: '按钮节点',
    eventKindLabel: '按钮事件',
  });
  if (events) {
    node.events = events;
  }
  return node;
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
    "`flow_status` VARCHAR(32) NOT NULL DEFAULT 'none'",
    '`flow_instance_id` BIGINT NULL',
    ...columns,
    'PRIMARY KEY (`id`)',
  ];
  return `CREATE TABLE ${quoteIdentifier(tableName)} (\n  ${definitions.join(',\n  ')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
}
