import { ApiError } from '../../../lib/api_response.ts';
import { FILTER_OPERATORS, operatorsForFieldType, type FilterOperator } from '../../form/lib/record-query.ts';
import type { FormField, FormFieldType } from '../../form/lib/schema.ts';
import { parseJsonPathTokens } from './json-path.ts';

/**
 * 视图配置（GLOSSARY: 视图是面向列表页的查询定义：列配置、顶部搜索项与数据源）。
 * 数据源支持三种类型：
 * - single：单个表单（列与搜索项按表单字段元数据做白名单校验）；
 * - join：组合多个表单（主表单 + 其关联表单字段自动 LEFT JOIN 被关联表单，被关联字段以 `relationField.targetField` 寻址）；
 * - api：自定义 API（由后端代理请求外部接口，列与搜索项为自定义字段键，搜索项映射到查询参数名）。
 * 未知属性忽略。
 */
export const VIEW_SOURCE_TYPES = ['single', 'join', 'api'] as const;
export type ViewSourceType = (typeof VIEW_SOURCE_TYPES)[number];

export const VIEW_COLUMN_FORMATS = ['none', 'date', 'option', 'switch', 'relation'] as const;
export type ViewColumnFormat = (typeof VIEW_COLUMN_FORMATS)[number];

/** 自定义 API 数据源列的格式化方式：无 / 日期格式 / 开关 */
export const API_COLUMN_FORMATS = ['none', 'date', 'switch'] as const;

/**
 * 搜索项控件类型：文本 / 数字 / 下拉单选 / 多选 / 日期 / 日期时间 / 开关 / 用户 / 部门 / 关联表单；
 * 缺省按字段在表单设计中的组件类型映射（见 DEFAULT_CONTROLS_BY_FIELD_TYPE），可手动覆盖为简单控件。
 */
export const VIEW_CONTROL_TYPES = [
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
] as const;
export type ViewControlType = (typeof VIEW_CONTROL_TYPES)[number];

/** 表格选择模式：无 / 单选 / 多选（缺省多选，兼容旧视图） */
export const VIEW_SELECTION_MODES = ['none', 'single', 'multi'] as const;
export type ViewSelectionMode = (typeof VIEW_SELECTION_MODES)[number];
export const DEFAULT_VIEW_SELECTION_MODE: ViewSelectionMode = 'multi';

/** 视图按钮位置：工具栏 / 行操作 */
export const VIEW_BUTTON_POSITIONS = ['toolbar', 'row'] as const;
export type ViewButtonPosition = (typeof VIEW_BUTTON_POSITIONS)[number];

/**
 * 视图标准按钮（v3 固定 8 个）：新增 / 编辑 / 删除 / 查看 / 导入 / 导入模板 / 导出 / 批量删除。
 * 批量删除与删除共用权限码 `menu:<menuId>:delete`（见 button_grants 的权限动作别名）。
 */
export const VIEW_STANDARD_ACTIONS = [
  'add',
  'edit',
  'delete',
  'view',
  'import',
  'importTemplate',
  'export',
  'batchDelete',
] as const;
export type ViewStandardAction = (typeof VIEW_STANDARD_ACTIONS)[number];

/** 新建视图默认带入的标准按钮（前 4 个） */
export const DEFAULT_VIEW_BUTTON_ACTIONS: readonly ViewStandardAction[] = ['add', 'edit', 'delete', 'view'];

export function isViewStandardAction(value: unknown): value is ViewStandardAction {
  return typeof value === 'string' && (VIEW_STANDARD_ACTIONS as readonly string[]).includes(value);
}

/**
 * 视图按钮配置：v3 视图标准按钮按固定动作键配置（action），本地可改名/图标/位置/显隐/排序；
 * label / icon 为空串表示使用按钮定义默认值；兼容旧配置的 buttonId 引用（旧全局自定义按钮只读兼容，action 为 null）。
 * 内联自定义按钮：action 为 null、buttonId 为 0，带视图内唯一按钮键 key（权限码 `menu:<menuId>:custom:<key>`）
 * 与事件脚本 events（仅 click，函数源码 `function onClick($inject){...}`）；随视图定义保存，无需全局按钮目录。
 * templateUrl 仅「导入模板」按钮可配置（站内文件链接 `/files/<uuid>` 或外部 http(s) URL）。
 */
export interface ViewButtonConfig {
  /** 标准按钮动作键（固定 8 个之一）；自定义按钮（内联或旧兼容）为 null */
  action: ViewStandardAction | null;
  /** 按钮定义 id（标准按钮为内置 action:<动作> 定义 id；旧兼容自定义按钮为旧目录按钮定义 id；内联自定义按钮为 0） */
  buttonId: number;
  /** 内联自定义按钮键（仅内联自定义按钮；视图内唯一，权限码 menu:<menuId>:custom:<key>） */
  key?: string;
  label: string;
  icon: string;
  position: ViewButtonPosition;
  visible: boolean;
  sort: number;
  /** 仅「导入模板」按钮可配置的模板地址；其它按钮为空串 */
  templateUrl: string;
  /** 内联自定义按钮事件脚本（仅内联自定义按钮；事件名 → 函数源码，仅 click） */
  events?: Record<string, string>;
}

/** 视图自定义按钮键：字母开头，可含字母/数字/下划线/连字符，最长 32 */
export const VIEW_CUSTOM_BUTTON_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

/** 旧按钮目录自定义按钮 code → 按钮键（非标识符字符替换为下划线，保证字母开头且 ≤32） */
export function sanitizeCustomButtonKey(source: string): string {
  let key = source.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+/, '');
  if (!key) {
    key = 'button';
  }
  if (!/^[A-Za-z]/.test(key)) {
    key = `btn_${key}`;
  }
  return key.slice(0, 32);
}

/** 在已用按钮键集合中生成唯一按钮键（冲突时追加 _2、_3…，仍满足 ≤32 与格式约束） */
export function uniqueCustomButtonKey(source: string, used: ReadonlySet<string>): string {
  const base = sanitizeCustomButtonKey(source);
  if (!used.has(base)) {
    return base;
  }
  for (let suffix = 2; ; suffix += 1) {
    const tail = `_${suffix}`;
    const candidate = `${base.slice(0, 32 - tail.length)}${tail}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
}

const FILE_UUID_PATTERN = /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 校验并规范化「导入模板」按钮的模板地址：允许空串、站内文件链接 `/files/<uuid>` 或外部 http(s) URL；
 * 其它格式一律 400。
 */
export function parseViewButtonTemplateUrl(value: unknown, buttonName: string): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `视图按钮配置「${buttonName}」的模板地址必须为字符串`);
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return '';
  }
  if (trimmed.length > 512) {
    throw new ApiError(400, `视图按钮配置「${buttonName}」的模板地址不能超过 512 个字符`);
  }
  if (FILE_UUID_PATTERN.test(trimmed)) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) {
      return trimmed;
    }
  } catch {
    // 非 URL，按格式错误处理
  }
  throw new ApiError(
    400,
    `视图按钮配置「${buttonName}」的模板地址格式不正确（仅支持 http(s) 链接或站内 /files/<uuid> 链接）`,
  );
}

/** 显式关联关系：主表字段 = 被关联表字段（LEFT JOIN），被关联表按别名寻址 `alias.field` */
export interface ViewJoin {
  /** 被关联表别名（合法标识符，不重复） */
  alias: string;
  /** 被关联表单 id */
  formId: number;
  /** 主表字段名（连接列） */
  leftField: string;
  /** 被关联表字段名（连接列，与主表字段等值） */
  rightField: string;
}

/** 关联关系别名：字母或下划线开头，可含数字与下划线，最长 32 */
export const VIEW_JOIN_ALIAS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const MAX_VIEW_JOINS = 20;

/** 表格选择模式：none / single / multi，缺省 multi（兼容旧配置） */
export function parseSelectionMode(value: unknown): ViewSelectionMode {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_VIEW_SELECTION_MODE;
  }
  if (typeof value === 'string' && (VIEW_SELECTION_MODES as readonly string[]).includes(value)) {
    return value as ViewSelectionMode;
  }
  throw new ApiError(400, `选择模式不支持「${String(value)}」`);
}

/**
 * 校验并规范化显式关联关系配置（结构校验；表单/字段存在性由 ViewService 结合元数据校验）：
 * alias 合法且不重复，formId 为正整数，leftField/rightField 非空。
 */
export function parseViewJoins(input: unknown): ViewJoin[] {
  if (input === undefined || input === null) {
    return [];
  }
  if (!Array.isArray(input)) {
    throw new ApiError(400, '关联关系配置格式错误');
  }
  if (input.length > MAX_VIEW_JOINS) {
    throw new ApiError(400, `关联关系数量不能超过 ${MAX_VIEW_JOINS} 个`);
  }
  const seen = new Set<string>();
  const joins: ViewJoin[] = [];
  input.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '关联关系配置格式错误');
    }
    const item = raw as Record<string, unknown>;
    const alias = typeof item.alias === 'string' ? item.alias.trim() : '';
    if (!alias) {
      throw new ApiError(400, `第 ${index + 1} 个关联关系的别名不能为空`);
    }
    if (!VIEW_JOIN_ALIAS_PATTERN.test(alias)) {
      throw new ApiError(400, `关联关系「${alias}」的别名不合法`);
    }
    if (seen.has(alias)) {
      throw new ApiError(400, `关联关系别名「${alias}」重复`);
    }
    seen.add(alias);
    const formId = typeof item.formId === 'number' ? item.formId : Number(String(item.formId ?? '').trim());
    if (!Number.isInteger(formId) || formId <= 0) {
      throw new ApiError(400, `关联关系「${alias}」未指定被关联表单`);
    }
    const leftField = typeof item.leftField === 'string' ? item.leftField.trim() : '';
    if (!leftField) {
      throw new ApiError(400, `关联关系「${alias}」未指定主表字段`);
    }
    const rightField = typeof item.rightField === 'string' ? item.rightField.trim() : '';
    if (!rightField) {
      throw new ApiError(400, `关联关系「${alias}」未指定被关联表字段`);
    }
    joins.push({ alias, formId, leftField, rightField });
  });
  return joins;
}

export const VIEW_PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_VIEW_PAGE_SIZE = 10;

export const API_METHODS = ['GET', 'POST'] as const;
export type ViewApiMethod = (typeof API_METHODS)[number];
export const DEFAULT_API_TIMEOUT_MS = 5000;
const API_TIMEOUT_MIN_MS = 100;
const API_TIMEOUT_MAX_MS = 30_000;

export interface ViewApiHeader {
  name: string;
  value: string;
}

/**
 * 自定义 API 数据源配置：
 * - GET 时 page/pageSize 与搜索参数以查询参数发送（between 以同名参数重复两次发送起始/结束值）；
 * - POST 时以 JSON 对象请求体发送（键名同上，between 值为 [start, end] 数组）；
 * - 列表与总数按 JSON Path 从响应 JSON 中提取；totalPath 为空时总数取列表长度。
 */
export interface ViewApiConfig {
  url: string;
  method: ViewApiMethod;
  headers: ViewApiHeader[];
  pageParam: string;
  pageSizeParam: string;
  listPath: string;
  totalPath: string | null;
  timeoutMs: number;
}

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
  /** 仅 API 数据源：搜索项显示名称（缺省为 field） */
  label?: string;
  /** 仅 API 数据源：映射到的查询参数名（缺省为 field） */
  param?: string;
}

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

const NAME_MAX_LENGTH = 64;
const TITLE_MAX_LENGTH = 64;
const WIDTH_MIN = 1;
const WIDTH_MAX = 2000;
const DATE_FORMAT_MAX_LENGTH = 32;
const DATE_FORMAT_PATTERN = /^(?:YYYY|MM|DD|HH|mm|ss|年|月|日|时|分|秒|[-/:.\sT])+$/;

const API_URL_MAX_LENGTH = 2048;
const API_JSON_PATH_MAX_LENGTH = 128;
const API_MAX_HEADERS = 30;
const API_HEADER_VALUE_MAX_LENGTH = 1024;
const API_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** API 数据源字段键（列/搜索项的 JSON 键名）：字母或下划线开头，可含数字、下划线、点、连字符 */
const API_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
/** API 查询参数名：可含方括号（如 filter[name]） */
const API_PARAM_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.[\]-]{0,63}$/;

/** 数据源类型：single / join / api，缺省为 single（兼容旧配置） */
export function parseViewSourceType(value: unknown, fallback: ViewSourceType = 'single'): ViewSourceType {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value === 'string' && (VIEW_SOURCE_TYPES as readonly string[]).includes(value)) {
    return value as ViewSourceType;
  }
  throw new ApiError(400, `数据源类型不支持「${String(value)}」`);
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
  return (
    fields
      // 子表单（ADR-0008）不参与视图列
      .filter((field) => !field.hidden && field.type !== 'subform')
      .map((field, index) => ({
        field: field.name,
        title: field.label,
        visible: true,
        order: index,
        width: null,
        format: 'none' as const,
        dateFormat: null,
      }))
  );
}

function parseColumnFormat(
  value: unknown,
  label: string,
  allowed: readonly ViewColumnFormat[] = VIEW_COLUMN_FORMATS,
): ViewColumnFormat {
  if (value === undefined || value === null) {
    return 'none';
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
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

/** 列配置通用部分（标题/显示/顺序/宽度/格式化/日期格式），fieldName 为已规范化的字段键，label 用于缺省标题与错误提示 */
function parseColumnBody(
  item: Record<string, unknown>,
  fieldName: string,
  label: string,
  index: number,
  allowedFormats: readonly ViewColumnFormat[],
): ViewColumn {
  let title = label;
  if (item.title !== undefined && item.title !== null) {
    if (typeof item.title !== 'string') {
      throw new ApiError(400, `列「${label}」的列标题必须是字符串`);
    }
    const trimmed = item.title.trim();
    if (trimmed.length > TITLE_MAX_LENGTH) {
      throw new ApiError(400, `列「${label}」的列标题不能超过 ${TITLE_MAX_LENGTH} 个字符`);
    }
    if (trimmed) {
      title = trimmed;
    }
  }

  let visible = true;
  if (item.visible !== undefined && item.visible !== null) {
    if (typeof item.visible !== 'boolean') {
      throw new ApiError(400, `列「${label}」的显示配置必须为布尔值`);
    }
    visible = item.visible;
  }

  let order = index;
  if (item.order !== undefined && item.order !== null) {
    if (typeof item.order !== 'number' || !Number.isInteger(item.order)) {
      throw new ApiError(400, `列「${label}」的顺序必须是整数`);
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
      throw new ApiError(400, `列「${label}」的宽度必须是 ${WIDTH_MIN}-${WIDTH_MAX} 的整数`);
    }
    width = item.width;
  }

  const format = parseColumnFormat(item.format, label, allowedFormats);
  const dateFormat = parseColumnDateFormat(item.dateFormat, label);
  return { field: fieldName, title, visible, order, width, format, dateFormat };
}

/** 列字段不存在时的自定义错误信息（组合表单用于说明具体原因）；返回 null 时使用默认文案 */
export type MissingFieldMessage = (displayName: string) => string | null;

/** 校验并规范化列配置：字段必须存在于表单元数据且不重复；按 order 升序排列并规范化为 0..n-1 */
export function normalizeViewColumns(
  input: unknown,
  fields: FormField[],
  missingMessage?: MissingFieldMessage,
): ViewColumn[] {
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
    const displayName = fieldName || String(item.field ?? '');
    const field = fieldName ? fieldMap.get(fieldName) : undefined;
    if (!field) {
      throw new ApiError(400, missingMessage?.(displayName) ?? `列字段「${displayName}」不存在`);
    }
    if (field.type === 'subform') {
      throw new ApiError(400, `列字段「${displayName}」不支持子表单`);
    }
    if (seen.has(fieldName)) {
      throw new ApiError(400, `列字段「${fieldName}」重复`);
    }
    seen.add(fieldName);
    parsed.push({
      column: parseColumnBody(item, fieldName, field.label, index, VIEW_COLUMN_FORMATS),
      index,
    });
  });
  parsed.sort((a, b) => a.column.order - b.column.order || a.index - b.index);
  return parsed.map((entry, position) => ({ ...entry.column, order: position }));
}

/** 校验并规范化搜索项：字段存在于表单字段元数据，运算符按字段类型白名单，控件缺省按字段类型推导 */
export function normalizeViewSearchItems(
  input: unknown,
  fields: FormField[],
  missingMessage?: MissingFieldMessage,
): ViewSearchItem[] {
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
    const displayName = fieldName || String(item.field ?? '');
    const field = fieldName ? fieldMap.get(fieldName) : undefined;
    if (!field) {
      throw new ApiError(400, missingMessage?.(displayName) ?? `搜索项字段「${displayName}」不存在`);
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

function parseApiHeaderList(input: unknown): ViewApiHeader[] {
  if (input === undefined || input === null) {
    return [];
  }
  if (!Array.isArray(input)) {
    throw new ApiError(400, '请求头格式错误');
  }
  if (input.length > API_MAX_HEADERS) {
    throw new ApiError(400, `请求头数量不能超过 ${API_MAX_HEADERS} 个`);
  }
  return input.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '请求头格式错误');
    }
    const item = raw as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || !API_HEADER_NAME_PATTERN.test(name)) {
      throw new ApiError(400, `第 ${index + 1} 个请求头名称不合法`);
    }
    const value = typeof item.value === 'string' ? item.value.trim() : '';
    if (value.length > API_HEADER_VALUE_MAX_LENGTH || /[\r\n]/.test(value)) {
      throw new ApiError(400, `请求头「${name}」的值不合法`);
    }
    if (!value) {
      throw new ApiError(400, `请求头「${name}」的值不能为空`);
    }
    return { name, value };
  });
}

function parseApiParamName(value: unknown, fallback: string, label: string): string {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value !== 'string' || !API_PARAM_PATTERN.test(value.trim())) {
    throw new ApiError(400, `${label}不合法`);
  }
  return value.trim();
}

function parseApiJsonPath(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, `${label}不能为空`);
  }
  const path = value.trim();
  if (path.length > API_JSON_PATH_MAX_LENGTH || !parseJsonPathTokens(path)) {
    throw new ApiError(400, `${label}不合法`);
  }
  return path;
}

/** 校验并规范化自定义 API 数据源配置（仅允许 http/https 地址） */
export function parseApiConfig(input: unknown): ViewApiConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请配置 API 数据源');
  }
  const raw = input as Record<string, unknown>;

  if (typeof raw.url !== 'string' || !raw.url.trim()) {
    throw new ApiError(400, '请填写 API 地址');
  }
  const url = raw.url.trim();
  if (url.length > API_URL_MAX_LENGTH) {
    throw new ApiError(400, `API 地址不能超过 ${API_URL_MAX_LENGTH} 个字符`);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new ApiError(400, 'API 地址格式不合法');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new ApiError(400, 'API 地址仅支持 http/https 协议');
  }

  let method: ViewApiMethod = 'GET';
  if (raw.method !== undefined && raw.method !== null && raw.method !== '') {
    if (
      typeof raw.method !== 'string' ||
      !(API_METHODS as readonly string[]).includes(raw.method.trim().toUpperCase())
    ) {
      throw new ApiError(400, '请求方法仅支持 GET、POST');
    }
    method = raw.method.trim().toUpperCase() as ViewApiMethod;
  }

  const headers = parseApiHeaderList(raw.headers);
  const pageParam = parseApiParamName(raw.pageParam, 'page', '页码参数名');
  const pageSizeParam = parseApiParamName(raw.pageSizeParam, 'pageSize', '分页大小参数名');
  const listPath = parseApiJsonPath(raw.listPath, '列表 JSON Path');
  const totalPath =
    raw.totalPath === undefined || raw.totalPath === null || raw.totalPath === ''
      ? null
      : parseApiJsonPath(raw.totalPath, '总数 JSON Path');

  let timeoutMs = DEFAULT_API_TIMEOUT_MS;
  if (raw.timeoutMs !== undefined && raw.timeoutMs !== null && raw.timeoutMs !== '') {
    if (
      typeof raw.timeoutMs !== 'number' ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < API_TIMEOUT_MIN_MS ||
      raw.timeoutMs > API_TIMEOUT_MAX_MS
    ) {
      throw new ApiError(400, `超时时间必须是 ${API_TIMEOUT_MIN_MS}-${API_TIMEOUT_MAX_MS} 的整数（毫秒）`);
    }
    timeoutMs = raw.timeoutMs;
  }

  return { url, method, headers, pageParam, pageSizeParam, listPath, totalPath, timeoutMs };
}

/** 校验并规范化自定义 API 数据源的列配置：字段键为自定义 JSON 键名，格式仅支持 none/date/switch */
export function normalizeApiColumns(input: unknown): ViewColumn[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, '视图列配置格式错误');
  }
  const seen = new Set<string>();
  const parsed: Array<{ column: ViewColumn; index: number }> = [];
  input.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '视图列配置格式错误');
    }
    const item = raw as Record<string, unknown>;
    const fieldName = typeof item.field === 'string' ? item.field.trim() : '';
    if (!fieldName) {
      throw new ApiError(400, '列字段不能为空');
    }
    if (!API_FIELD_PATTERN.test(fieldName)) {
      throw new ApiError(400, `列字段「${fieldName}」格式不合法`);
    }
    if (seen.has(fieldName)) {
      throw new ApiError(400, `列字段「${fieldName}」重复`);
    }
    seen.add(fieldName);
    parsed.push({
      column: parseColumnBody(item, fieldName, fieldName, index, API_COLUMN_FORMATS),
      index,
    });
  });
  parsed.sort((a, b) => a.column.order - b.column.order || a.index - b.index);
  return parsed.map((entry, position) => ({ ...entry.column, order: position }));
}

/**
 * 校验并规范化自定义 API 数据源的搜索项：字段键唯一，映射到查询参数名（缺省同字段键），
 * 运算符取全部筛选运算符白名单，控件缺省为文本框。
 */
export function normalizeApiSearchItems(input: unknown): ViewSearchItem[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, '视图搜索项配置格式错误');
  }
  const seen = new Set<string>();
  return input.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '视图搜索项配置格式错误');
    }
    const item = raw as Record<string, unknown>;
    const fieldName = typeof item.field === 'string' ? item.field.trim() : '';
    if (!fieldName) {
      throw new ApiError(400, '搜索项字段不能为空');
    }
    if (!API_FIELD_PATTERN.test(fieldName)) {
      throw new ApiError(400, `搜索项字段「${fieldName}」格式不合法`);
    }
    if (seen.has(fieldName)) {
      throw new ApiError(400, `搜索项字段「${fieldName}」重复`);
    }
    seen.add(fieldName);

    const operator = item.operator;
    if (typeof operator !== 'string' || !(FILTER_OPERATORS as readonly string[]).includes(operator)) {
      throw new ApiError(400, `不支持的筛选运算符「${String(operator ?? '')}」`);
    }
    let control: ViewControlType = 'input';
    if (item.control !== undefined && item.control !== null && item.control !== '') {
      if (typeof item.control !== 'string' || !(VIEW_CONTROL_TYPES as readonly string[]).includes(item.control)) {
        throw new ApiError(400, `搜索项字段「${fieldName}」的控件「${String(item.control)}」不支持`);
      }
      control = item.control as ViewControlType;
    }
    let label = fieldName;
    if (item.label !== undefined && item.label !== null && item.label !== '') {
      if (typeof item.label !== 'string') {
        throw new ApiError(400, `搜索项字段「${fieldName}」的标签必须是字符串`);
      }
      const trimmed = item.label.trim();
      if (trimmed.length > TITLE_MAX_LENGTH) {
        throw new ApiError(400, `搜索项字段「${fieldName}」的标签不能超过 ${TITLE_MAX_LENGTH} 个字符`);
      }
      if (trimmed) {
        label = trimmed;
      }
    }
    let param = fieldName;
    if (item.param !== undefined && item.param !== null && item.param !== '') {
      if (typeof item.param !== 'string' || !API_PARAM_PATTERN.test(item.param.trim())) {
        throw new ApiError(400, `搜索项字段「${fieldName}」的查询参数名不合法`);
      }
      param = item.param.trim();
    }
    return { field: fieldName, operator: operator as FilterOperator, control, label, param };
  });
}
