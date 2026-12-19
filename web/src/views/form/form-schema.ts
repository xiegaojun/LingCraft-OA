import {
  BUSINESS_FIELD_TYPES,
  isBusinessFieldType,
  type FieldDefaultValue,
  type FieldOption,
  type FormButtonLayoutNode,
  type FormButtonPosition,
  type FormButtonStyle,
  type FormField,
  type FormFieldType,
  type FormFlexAlign,
  type FormFlexJustify,
  type FormItem,
  type FormLayoutNode,
} from '@/types/api';
import { FORM_BUTTON_POSITION_OPTIONS, FORM_BUTTON_STYLE_OPTIONS } from './form-buttons';
import {
  CHART_TYPE_LABELS,
  MERMAID_COMPONENT_NAMES,
  MERMAID_DIAGRAM_LABELS,
  MERMAID_DIAGRAM_TYPES,
  normalizeChartData,
  normalizeChartFlag,
  normalizeChartHeight,
  normalizeChartTitle,
  normalizeMermaidConfig,
  normalizeMermaidTheme,
  normalizeMermaidTitle,
  type ChartType,
  type MermaidDiagramType,
} from './chart-config';
import {
  DISPLAY_NODE_LABELS,
  DISPLAY_NODE_NAMES,
  detectDisplayNodeKind,
  isDisplayNodeKind,
  normalizeDisplayRuleNode,
} from './display-config';

export type DesignerRule = Record<string, any>;

export interface NormalizedFormSchema {
  fields: FormField[];
  layout: FormLayoutNode[];
}

/** 已保存字段的演进覆盖（改类型 / 隐藏停用），按列名匹配设计器画布中的字段 */
export interface FieldOverride {
  type?: FormFieldType;
  hidden?: boolean;
}

function isFormFieldType(value: unknown): value is FormFieldType {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FIELD_TYPE_LABELS, value);
}

export const FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  input: '单行文本',
  textarea: '多行文本',
  password: '密码框',
  number: '数字',
  rate: '评分',
  slider: '滑块',
  colorPicker: '颜色选择',
  date: '日期',
  datetime: '日期时间',
  time: '时间',
  dateRange: '日期区间',
  timeRange: '时间区间',
  radio: '单选',
  checkbox: '多选',
  select: '下拉单选',
  multiSelect: '下拉多选',
  cascader: '级联选择',
  transfer: '穿梭框',
  tree: '树形控件',
  treeSelect: '树选择',
  upload: '上传',
  richText: '富文本',
  signaturePad: '手写签名',
  switch: '开关',
  userSelect: '用户选择',
  deptSelect: '部门选择',
  userPicker: '用户选择器',
  deptPicker: '部门选择器',
  rolePicker: '角色选择器',
  relation: '关联表单',
  serial: '流水号',
  hidden: '隐藏域',
  subform: '子表单',
  mention: '提及输入',
  segmented: '分段选择',
  autoId: '编号生成',
  city: '省市区选择',
  tdtMap: '地图选点',
  dataTable: '数据表格',
  vxeTable: 'VXE 数据表格',
  dataSelect: '弹窗选择',
  tableForm: '表格表单',
  tableFormPro: '高级表格表单',
  nestedTableForm: '嵌套表格表单',
  nestedSubTableForm: '嵌套子表表单',
  infiniteTableForm: '无限行表格表单',
};

/** 表格表单族字段类型（共享子字段列元数据 subFields 与 JSON 行数组存储） */
export const ROW_TABLE_FIELD_TYPES: FormFieldType[] = [
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
];

/** 嵌套表格表单类型（每行额外携带 nestedRows） */
export const NESTED_ROW_TABLE_FIELD_TYPES: FormFieldType[] = ['nestedTableForm', 'nestedSubTableForm'];

/** 子表单子字段可选类型（不可嵌套子表单：选项不含 subform） */
export const SUBFORM_FIELD_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'input', label: '单行文本' },
  { value: 'textarea', label: '多行文本' },
  { value: 'number', label: '数字' },
  { value: 'date', label: '日期' },
  { value: 'datetime', label: '日期时间' },
  { value: 'radio', label: '单选' },
  { value: 'checkbox', label: '多选' },
  { value: 'select', label: '下拉单选' },
  { value: 'multiSelect', label: '下拉多选' },
  { value: 'switch', label: '开关' },
];

/** 子表单选项类子字段类型（需要配置选项） */
export const SUBFORM_OPTION_TYPES: readonly string[] = ['radio', 'checkbox', 'select', 'multiSelect'];

/** 弹窗选择器带出源字段候选项（与后端 PICKER_CARRY_SOURCES 白名单一致） */
export const PICKER_CARRY_SOURCE_OPTIONS: Record<
  'userPicker' | 'deptPicker' | 'rolePicker',
  Array<{ value: string; label: string }>
> = {
  userPicker: [
    { value: 'name', label: '姓名' },
    { value: 'username', label: '账号' },
    { value: 'phone', label: '手机' },
    { value: 'email', label: '邮箱' },
    { value: 'dept', label: '所属部门' },
    { value: 'roles', label: '角色' },
    { value: 'status', label: '状态' },
  ],
  deptPicker: [
    { value: 'name', label: '名称' },
    { value: 'parent', label: '上级' },
    { value: 'leader', label: '负责人' },
    { value: 'sort', label: '排序' },
  ],
  rolePicker: [
    { value: 'name', label: '名称' },
    { value: 'remark', label: '备注' },
  ],
};

/** 带出目标字段可选的字段类型（隐藏域或任意普通字段；不含业务组件/子表单/流水号） */
export const CARRY_TARGET_FIELD_TYPES: FormFieldType[] = [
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

export const OPTION_FIELD_TYPES: FormFieldType[] = [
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

const ATOMIC_RULE_TYPES = new Set([
  'input',
  'textarea',
  'password',
  'inputNumber',
  'rate',
  'slider',
  'colorPicker',
  'datePicker',
  'timePicker',
  'cascader',
  'upload',
  'elTransfer',
  'transfer',
  'tree',
  'elTreeSelect',
  'treeSelect',
  'fcEditor',
  'signaturePad',
  'radio',
  'checkbox',
  'select',
  'switch',
]);

/** 业务组件拖拽规则标识（_fc_drag_tag / _fc_drag_tag 缺失时回退读取 props.lcBizType）→ 字段类型 */
const BUSINESS_TAG_TYPES: Record<string, FormFieldType> = {
  lcUserSelect: 'userSelect',
  lcDeptSelect: 'deptSelect',
  lcUserPicker: 'userPicker',
  lcDeptPicker: 'deptPicker',
  lcRolePicker: 'rolePicker',
  lcRelation: 'relation',
  lcSerial: 'serial',
  lcHidden: 'hidden',
  lcSubform: 'subform',
  lcMention: 'mention',
  lcSegmented: 'segmented',
  lcId: 'autoId',
  lcCity: 'city',
  lcTdtMap: 'tdtMap',
  lcDataTable: 'dataTable',
  lcVxeDataTable: 'vxeTable',
  lcDataSelect: 'dataSelect',
  lcTableForm: 'tableForm',
  lcTableFormPro: 'tableFormPro',
  lcNestedTableForm: 'nestedTableForm',
  lcNestedSubTableForm: 'nestedSubTableForm',
  lcInfiniteTableForm: 'infiniteTableForm',
};

/** Pro 复刻字段类型标记（以 props.lcBizType 识别；不含布局/弹层节点） */
const PRO_FIELD_MARKERS = [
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
];

/** 以 lcBizType 标记识别为字段组件的类型（业务组件 + 隐藏域 + 子表单 + Pro 复刻字段） */
const BUSINESS_MARKER_TYPES = new Set<string>([...BUSINESS_FIELD_TYPES, 'hidden', 'subform', ...PRO_FIELD_MARKERS]);

function detectBusinessType(node: DesignerRule, tag: string): FormFieldType | null {
  if (BUSINESS_TAG_TYPES[tag]) {
    return BUSINESS_TAG_TYPES[tag];
  }
  const props = (node.props ?? {}) as Record<string, unknown>;
  const marker = props.lcBizType;
  if (typeof marker === 'string' && BUSINESS_MARKER_TYPES.has(marker)) {
    return marker as FormFieldType;
  }
  return null;
}

/** Pro 复刻-ECharts 图表组件拖拽规则标识 → 图表类型 */
const CHART_TAG_TYPES: Record<string, ChartType> = {
  lcLineChart: 'line',
  lcAreaChart: 'area',
  lcBarChart: 'bar',
  lcStripeChart: 'stripe',
  lcPieChart: 'pie',
  lcFunnelChart: 'funnel',
  lcGaugeChart: 'gauge',
  lcRadarChart: 'radar',
  lcScatterChart: 'scatter',
  lcCustomChart: 'custom',
};

/** 图表组件标记（props.lcBizType）：`<chartType>Chart` → 图表类型 */
const CHART_MARKER_TYPES: Record<string, ChartType> = {
  lineChart: 'line',
  areaChart: 'area',
  barChart: 'bar',
  stripeChart: 'stripe',
  pieChart: 'pie',
  funnelChart: 'funnel',
  gaugeChart: 'gauge',
  radarChart: 'radar',
  scatterChart: 'scatter',
  customChart: 'custom',
};

/** 图表类型 → 导出设计器规则时的拖拽规则标识与 lcBizType 标记 */
const CHART_NODE_TAGS: Record<ChartType, string> = {
  line: 'lcLineChart',
  area: 'lcAreaChart',
  bar: 'lcBarChart',
  stripe: 'lcStripeChart',
  pie: 'lcPieChart',
  funnel: 'lcFunnelChart',
  gauge: 'lcGaugeChart',
  radar: 'lcRadarChart',
  scatter: 'lcScatterChart',
  custom: 'lcCustomChart',
};

/** Mermaid 图表类型 → 拖拽规则标识 / lcBizType 标记（两者同名，如 lcFlowDiagram / flowDiagram） */
const MERMAID_TAG_TYPES: Record<string, MermaidDiagramType> = Object.fromEntries(
  MERMAID_DIAGRAM_TYPES.map((type) => [MERMAID_COMPONENT_NAMES[type], type]),
) as Record<string, MermaidDiagramType>;
const MERMAID_MARKER_TYPES: Record<string, MermaidDiagramType> = Object.fromEntries(
  MERMAID_DIAGRAM_TYPES.map((type) => [type, type]),
) as Record<string, MermaidDiagramType>;

function detectMermaidType(node: DesignerRule, tag: string): MermaidDiagramType | null {
  if (MERMAID_TAG_TYPES[tag]) {
    return MERMAID_TAG_TYPES[tag];
  }
  const props = (node.props ?? {}) as Record<string, unknown>;
  const marker = props.lcBizType;
  return typeof marker === 'string' && MERMAID_MARKER_TYPES[marker] ? MERMAID_MARKER_TYPES[marker] : null;
}

function detectChartType(node: DesignerRule, tag: string): ChartType | null {
  if (CHART_TAG_TYPES[tag]) {
    return CHART_TAG_TYPES[tag];
  }
  const props = (node.props ?? {}) as Record<string, unknown>;
  const marker = props.lcBizType;
  return typeof marker === 'string' && CHART_MARKER_TYPES[marker] ? CHART_MARKER_TYPES[marker] : null;
}

/** 展示类/非字段布局组件的 lcBizType 标记（设计器收集字段配置时跳过，不视为业务字段） */
export function isDisplayNodeBizType(bizType: string): boolean {
  return (
    bizType === 'button' ||
    bizType === 'approvalRecord' ||
    Object.prototype.hasOwnProperty.call(CHART_MARKER_TYPES, bizType) ||
    Object.prototype.hasOwnProperty.call(MERMAID_MARKER_TYPES, bizType) ||
    isDisplayNodeKind(bizType)
  );
}

const SERIAL_PREFIX_MAX_LENGTH = 32;

const GROUP_RULE_TYPES = new Set(['elCard']);
const GRID_RULE_TYPES = new Set(['fcRow', 'FcRow']);
const TABS_RULE_TYPES = new Set(['elTabs']);
const MAX_GRID_COLS = 6;

const FLEX_DIRECTIONS = ['row', 'column'] as const;
const FLEX_JUSTIFIES = ['start', 'center', 'end', 'between', 'around', 'evenly'] as const;
const FLEX_ALIGNS = ['start', 'center', 'end', 'stretch'] as const;

/** 布局容器整数配置解析（设计器 props 可能为数字或数字字符串） */
function readLayoutInt(value: unknown, fallback: number, min: number, max: number, message: string): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(message);
  }
  return parsed;
}

function readLayoutEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T, message: string): T {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new Error(message);
  }
  return value as T;
}

function readLayoutBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record['zh-cn'] === 'string') {
      return record['zh-cn'].trim();
    }
    for (const entry of Object.values(record)) {
      if (typeof entry === 'string' && entry.trim()) {
        return entry.trim();
      }
    }
  }
  return '';
}

function isOptionType(type: FormFieldType): boolean {
  return OPTION_FIELD_TYPES.includes(type);
}

/** 内置/自建拖拽规则标识 → 新增原子字段类型（开源组件补齐） */
const ATOMIC_TAG_TYPES: Record<string, FormFieldType> = {
  password: 'password',
  rate: 'rate',
  slider: 'slider',
  colorPicker: 'colorPicker',
  timePicker: 'time',
  timeRange: 'timeRange',
  dateRange: 'dateRange',
  cascader: 'cascader',
  upload: 'upload',
  elTransfer: 'transfer',
  transfer: 'transfer',
  tree: 'tree',
  elTreeSelect: 'treeSelect',
  treeSelect: 'treeSelect',
  fcEditor: 'richText',
  signaturePad: 'signaturePad',
};

function mapFieldType(rule: DesignerRule, label: string): FormFieldType {
  const type = String(rule.type ?? '');
  const props = (rule.props ?? {}) as Record<string, unknown>;
  switch (type) {
    case 'input': {
      const inputType = props.type;
      if (inputType === 'textarea') {
        return 'textarea';
      }
      if (inputType === 'password') {
        return 'password';
      }
      if (inputType === undefined || inputType === null || inputType === '' || inputType === 'text') {
        return 'input';
      }
      throw new Error(`字段「${label}」的输入框类型仅支持单行文本、多行文本或密码框，当前为「${String(inputType)}」`);
    }
    case 'textarea':
      return 'textarea';
    case 'inputNumber':
      return 'number';
    case 'rate':
      return 'rate';
    case 'slider':
      return 'slider';
    case 'colorPicker':
      return 'colorPicker';
    case 'timePicker':
      return props.isRange === true ? 'timeRange' : 'time';
    case 'datePicker': {
      const dateType = props.type;
      if (dateType === undefined || dateType === null || dateType === '' || dateType === 'date') {
        return 'date';
      }
      if (dateType === 'datetime') {
        return 'datetime';
      }
      if (dateType === 'daterange' || dateType === 'datetimerange') {
        return 'dateRange';
      }
      throw new Error(
        `字段「${label}」的日期类型仅支持「日期」「日期时间」或「日期区间」，当前为「${String(dateType)}」`,
      );
    }
    case 'cascader':
      return 'cascader';
    case 'upload':
      return 'upload';
    case 'elTransfer':
    case 'transfer':
      return 'transfer';
    case 'tree':
      return 'tree';
    case 'elTreeSelect':
    case 'treeSelect':
      return 'treeSelect';
    case 'fcEditor':
      return 'richText';
    case 'signaturePad':
      return 'signaturePad';
    case 'radio':
      return 'radio';
    case 'checkbox':
      return 'checkbox';
    case 'select':
      return props.multiple === true ? 'multiSelect' : 'select';
    case 'switch':
      return 'switch';
    default:
      throw new Error(`不支持的组件类型「${type || '未知'}」`);
  }
}

/** 选项类字段的选项来源：兼容开源组件把选项放在 props.options/props.data 的层级结构 */
function normalizeRuleOptions(rule: DesignerRule, type?: FormFieldType): FieldOption[] {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  let raw: unknown = rule.options;
  if (type === 'cascader' && !Array.isArray(raw)) {
    raw = props.options;
  }
  if ((type === 'transfer' || type === 'tree' || type === 'treeSelect') && !Array.isArray(raw)) {
    raw = props.data ?? props.options;
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  const options: FieldOption[] = [];
  const seen = new Set<string>();
  const collect = (items: unknown[]): void => {
    for (const item of items) {
      if (typeof item === 'string') {
        const text = item.trim();
        if (text && !seen.has(text)) {
          seen.add(text);
          options.push({ label: text, value: text });
        }
        continue;
      }
      if (!item || typeof item !== 'object') {
        continue;
      }
      const entry = item as Record<string, unknown>;
      const label = textOf(entry.label ?? entry.title ?? entry.name);
      const rawValue = entry.value ?? entry.key ?? entry.id ?? label;
      const value = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
      if ((label || value) && value && !seen.has(value)) {
        seen.add(value);
        options.push({ label: label || value, value });
      }
      if (Array.isArray(entry.children)) {
        collect(entry.children);
      }
    }
  };
  collect(raw);
  return options;
}

function normalizeRuleDefaultValue(rule: DesignerRule, field: FormField): FieldDefaultValue {
  const raw = rule.value;
  if (raw === undefined || raw === null) {
    return null;
  }
  const label = field.label || field.name;
  switch (field.type) {
    case 'switch': {
      if (typeof raw === 'boolean') {
        return raw;
      }
      if (typeof raw === 'string') {
        const text = raw.trim().toLowerCase();
        if (text === '') return null;
        if (text === 'true' || text === '1') return true;
        if (text === 'false' || text === '0') return false;
      }
      throw new Error(`字段「${label}」的默认值必须为 true 或 false`);
    }
    case 'number': {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return raw;
      }
      if (typeof raw === 'string') {
        const text = raw.trim();
        if (text === '') return null;
        if (/^-?\d+(\.\d+)?$/.test(text)) {
          return Number(text);
        }
      }
      throw new Error(`字段「${label}」的默认值必须为数字`);
    }
    case 'checkbox':
    case 'multiSelect': {
      if (Array.isArray(raw)) {
        return raw.map((item) => String(item).trim()).filter((item) => item !== '');
      }
      if (typeof raw === 'string') {
        return raw
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter((item) => item !== '');
      }
      throw new Error(`字段「${label}」的默认值需为英文逗号分隔的选项值`);
    }
    default: {
      if (typeof raw === 'number' || typeof raw === 'boolean') {
        return String(raw);
      }
      if (typeof raw === 'string') {
        return raw === '' ? null : raw;
      }
      throw new Error(`字段「${label}」的默认值格式不正确`);
    }
  }
}

function ruleToField(
  rule: DesignerRule,
  usedNames: Set<string>,
  overrides: Record<string, FieldOverride>,
  forcedType?: FormFieldType,
): FormField {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  const rawName = typeof rule.field === 'string' ? rule.field.trim() : '';
  const title = textOf(rule.title);
  const detectedType = forcedType ?? mapFieldType(rule, title || rawName || String(rule.type ?? ''));
  const label = title || FIELD_TYPE_LABELS[detectedType];
  if (!rawName) {
    throw new Error(`组件「${label}」缺少列名`);
  }
  if (usedNames.has(rawName)) {
    throw new Error(`列名「${rawName}」重复，请修改字段列名`);
  }
  usedNames.add(rawName);

  const override = overrides[rawName] ?? {};
  const type = isFormFieldType(override.type) ? override.type : detectedType;

  const required =
    Boolean(rule.$required) ||
    (Array.isArray(rule.validate) && rule.validate.some((item: any) => item && item.required));

  const field: FormField = {
    name: rawName,
    label,
    type,
    required,
    defaultValue: null,
    placeholder: typeof props.placeholder === 'string' ? props.placeholder : '',
    options: isOptionType(type) || type === 'mention' ? normalizeRuleOptions(rule, type) : [],
    hidden: override.hidden === true,
  };
  if (type === 'timeRange' || type === 'dateRange') {
    field.defaultValue = null;
  }

  if (type === 'relation') {
    const rawTarget = props.targetFormId;
    const targetId =
      typeof rawTarget === 'number'
        ? rawTarget
        : typeof rawTarget === 'string' && /^\d+$/.test(rawTarget.trim())
          ? Number(rawTarget.trim())
          : NaN;
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      throw new Error(`关联表单字段「${label}」必须选择目标表单`);
    }
    field.targetFormId = targetId;
  } else if (type === 'serial') {
    const rawPrefix = props.serialPrefix;
    if (rawPrefix !== undefined && rawPrefix !== null && typeof rawPrefix !== 'string') {
      throw new Error(`字段「${label}」的流水号前缀必须是字符串`);
    }
    const prefix = typeof rawPrefix === 'string' ? rawPrefix.trim() : '';
    if (prefix.length > SERIAL_PREFIX_MAX_LENGTH) {
      throw new Error(`字段「${label}」的流水号前缀不能超过 ${SERIAL_PREFIX_MAX_LENGTH} 个字符`);
    }
    field.serialPrefix = prefix;
  } else if (type === 'userPicker' || type === 'deptPicker') {
    field.multiple = props.multiple === true;
  } else if (type === 'rolePicker') {
    field.multiple = true;
  } else if (type === 'autoId') {
    const rawPrefix = props.prefix;
    if (rawPrefix !== undefined && rawPrefix !== null && typeof rawPrefix !== 'string') {
      throw new Error(`字段「${label}」的编号前缀必须是字符串`);
    }
    const prefix = typeof rawPrefix === 'string' ? rawPrefix.trim() : '';
    if (prefix.length > SERIAL_PREFIX_MAX_LENGTH) {
      throw new Error(`字段「${label}」的编号前缀不能超过 ${SERIAL_PREFIX_MAX_LENGTH} 个字符`);
    }
    field.serialPrefix = prefix;
  } else if (type === 'dataSelect') {
    field.multiple = props.multiple === true;
  } else if (type === 'dataTable' || type === 'vxeTable') {
    field.tableConfig = tableConfigFromRuleProps(props, label);
  } else if (ROW_TABLE_FIELD_TYPES.includes(type)) {
    field.rowConfig = rowConfigFromRuleProps(props, label);
  }

  // 业务组件的值由后端校验/生成，不支持默认值；子表单/表格表单无默认值（子字段在右侧配置）
  if (!isBusinessFieldType(type) && type !== 'subform' && !ROW_TABLE_FIELD_TYPES.includes(type)) {
    field.defaultValue = normalizeRuleDefaultValue(rule, field);
  }
  return field;
}

/** 解析设计器规则 props 中的 JSON 文本配置（空值取 fallback；非法 JSON 抛出可读错误） */
function parseRuleJsonProp(value: unknown, subject: string, fallback: unknown): unknown {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    return fallback;
  }
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${subject} JSON 格式不正确`);
  }
}

/** 数据表格规则 props → 表格配置（列/静态数据/接口地址/每页条数/选择模式/行键/树表）；后端保存时再次校验 */
function tableConfigFromRuleProps(
  props: Record<string, unknown>,
  label: string,
): NonNullable<FormField['tableConfig']> {
  const rawColumns = parseRuleJsonProp(props.tableColumns, `字段「${label}」的列配置`, []);
  if (!Array.isArray(rawColumns)) {
    throw new Error(`字段「${label}」的列配置必须为数组`);
  }
  if (rawColumns.length === 0) {
    throw new Error(`字段「${label}」至少需要配置一列`);
  }
  const columns = rawColumns.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`字段「${label}」第 ${index + 1} 列配置格式错误`);
    }
    const entry = raw as Record<string, unknown>;
    const field = typeof entry.field === 'string' ? entry.field.trim() : '';
    if (!field) {
      throw new Error(`字段「${label}」第 ${index + 1} 列缺少字段名`);
    }
    const colLabel = typeof entry.label === 'string' ? entry.label.trim() : '';
    return {
      field,
      label: colLabel || field,
      width: typeof entry.width === 'number' && Number.isFinite(entry.width) ? Math.round(entry.width) : null,
      sortable: entry.sortable === true,
    };
  });
  const rawRows = parseRuleJsonProp(props.tableRows, `字段「${label}」的静态数据`, []);
  if (!Array.isArray(rawRows)) {
    throw new Error(`字段「${label}」的静态数据必须为数组`);
  }
  let pageSize = 10;
  const rawPageSize = props.pageSize;
  if (rawPageSize !== undefined && rawPageSize !== null && rawPageSize !== '') {
    const parsed = typeof rawPageSize === 'number' ? rawPageSize : Number(rawPageSize);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 200) {
      throw new Error(`字段「${label}」的每页条数必须为 0-200 的整数`);
    }
    pageSize = parsed;
  }
  const selectable =
    props.selectable === 'none' || props.selectable === 'single' || props.selectable === 'multi'
      ? props.selectable
      : 'multi';
  const rawRowKey = typeof props.rowKey === 'string' ? props.rowKey.trim() : '';
  const rowKey = rawRowKey || (columns.some((column) => column.field === 'id') ? 'id' : columns[0].field);
  const fetchUrl = typeof props.fetchUrl === 'string' ? props.fetchUrl.trim() : '';
  return {
    columns,
    rows: rawRows as NonNullable<FormField['tableConfig']>['rows'],
    fetchUrl,
    pageSize,
    selectable,
    rowKey,
    tree: props.tree === true,
  };
}

/** 表格表单规则 props → 行配置（最小/最大行数、行号、行复制）；后端保存时再次校验 */
function rowConfigFromRuleProps(props: Record<string, unknown>, label: string): NonNullable<FormField['rowConfig']> {
  const readInteger = (value: unknown, subject: string): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(parsed)) {
      throw new Error(`字段「${label}」的${subject}必须为整数`);
    }
    return parsed;
  };
  const minRows = readInteger(props.minRows, '最小行数') ?? 0;
  if (minRows < 0 || minRows > 100) {
    throw new Error(`字段「${label}」的最小行数必须为 0-100 的整数`);
  }
  const rawMaxRows = readInteger(props.maxRows, '最大行数');
  const maxRows = rawMaxRows !== null && rawMaxRows > 0 ? rawMaxRows : null;
  if (maxRows !== null && maxRows < minRows) {
    throw new Error(`字段「${label}」的最大行数不能小于最小行数`);
  }
  return {
    minRows,
    maxRows,
    showRowNumber: props.showRowNumber !== false,
    copyable: props.copyable === true,
  };
}

/** 图表组件规则 → 规范化布局节点：标题/高度/开关取默认值，chartData JSON 按图表类型校验并规范化 */
function ruleToChartNode(rule: DesignerRule, chartType: ChartType): FormLayoutNode {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  const title = normalizeChartTitle(props.title);
  const subject = title ? `图表「${title}」` : `图表「${CHART_TYPE_LABELS[chartType]}」`;
  const rawData = parseRuleJsonProp(props.chartData, `${subject}的图表数据`, undefined);
  const data = normalizeChartData(chartType, rawData, subject);
  return {
    type: 'chart',
    chartType,
    title,
    height: normalizeChartHeight(props.height),
    showLegend: normalizeChartFlag(props.showLegend, true, '图例'),
    showLabel: normalizeChartFlag(props.showLabel, false, '标签'),
    smooth: normalizeChartFlag(props.smooth, true, '平滑'),
    doughnut: normalizeChartFlag(props.doughnut, false, '环形'),
    data,
  };
}

const MERMAID_CONTENT_MAX_LENGTH = 20_000;

/** Mermaid 组件规则 → 规范化布局节点：源码保真（仅校验非空/类型/长度）、config JSON 安全校验、主题白名单 */
function ruleToMermaidNode(rule: DesignerRule, diagramType: MermaidDiagramType): FormLayoutNode {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  const title = normalizeMermaidTitle(props.title);
  const subject = title ? `Mermaid 图表「${title}」` : `Mermaid 图表「${MERMAID_DIAGRAM_LABELS[diagramType]}」`;
  const content = props.content;
  if (content === undefined || content === null) {
    throw new Error(`${subject}的源码不能为空`);
  }
  if (typeof content !== 'string') {
    throw new Error(`${subject}的源码必须为字符串`);
  }
  if (content.trim() === '') {
    throw new Error(`${subject}的源码不能为空`);
  }
  if (content.length > MERMAID_CONTENT_MAX_LENGTH) {
    throw new Error(`${subject}的源码不能超过 ${MERMAID_CONTENT_MAX_LENGTH} 个字符`);
  }
  const rawConfig = parseRuleJsonProp(props.mermaidConfig, `${subject}的配置`, {});
  const config = normalizeMermaidConfig(rawConfig, subject);
  const theme = normalizeMermaidTheme(props.theme, subject);
  return { type: 'mermaid', diagramType, title, content, config, theme };
}

function normalizeRuleNode(
  rule: unknown,
  fields: FormField[],
  usedNames: Set<string>,
  overrides: Record<string, FieldOverride>,
): FormLayoutNode {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new Error('设计器数据格式错误，应为组件对象');
  }
  const node = rule as DesignerRule;
  const tag = typeof node._fc_drag_tag === 'string' ? node._fc_drag_tag : '';
  const type = String(node.type ?? '');

  const businessType = detectBusinessType(node, tag);
  if (businessType) {
    const field = ruleToField(node, usedNames, overrides, businessType);
    fields.push(field);
    return { type: 'field', name: field.name };
  }

  const props = (node.props ?? {}) as Record<string, unknown>;
  if (tag === 'lcButton' || props.lcBizType === 'button') {
    return ruleToButtonNode(node);
  }

  if (tag === 'lcApprovalRecord' || props.lcBizType === 'approvalRecord') {
    return ruleToApprovalRecordNode(node);
  }

  const chartType = detectChartType(node, tag);
  if (chartType) {
    return ruleToChartNode(node, chartType);
  }

  const mermaidType = detectMermaidType(node, tag);
  if (mermaidType) {
    return ruleToMermaidNode(node, mermaidType);
  }

  const displayKind = detectDisplayNodeKind(tag, props);
  if (displayKind) {
    return normalizeDisplayRuleNode(displayKind, props);
  }

  if (tag === 'lcStepForm' || props.lcLayout === 'steps') {
    const rawSteps = (Array.isArray(node.children) ? node.children : []).filter(
      (child: any) => child && typeof child === 'object',
    );
    if (rawSteps.length === 0) {
      throw new Error('分步表单至少需要一个步骤');
    }
    if (rawSteps.length > 10) {
      throw new Error('分步表单的步骤数量不能超过 10 个');
    }
    const steps = rawSteps.map((child: DesignerRule, index: number) => {
      const stepProps = (child.props ?? {}) as Record<string, unknown>;
      const stepTag = typeof child._fc_drag_tag === 'string' ? child._fc_drag_tag : '';
      if (stepTag !== 'lcStep' && stepProps.lcLayout !== 'step') {
        throw new Error('分步表单内仅支持放置「步骤」容器');
      }
      return {
        title: textOf(stepProps.title) || textOf(child.title) || `步骤${index + 1}`,
        children: normalizeRuleNodes(child.children, fields, usedNames, overrides),
      };
    });
    return { type: 'steps', steps };
  }

  if (tag === 'lcStep' || props.lcLayout === 'step') {
    throw new Error('步骤组件只能放在分步表单内');
  }

  if (tag === 'lcDialog' || props.lcLayout === 'dialog') {
    return {
      type: 'dialog',
      title: textOf(props.title) || textOf(node.title) || '弹窗',
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (tag === 'lcDrawer' || props.lcLayout === 'drawer') {
    return {
      type: 'drawer',
      title: textOf(props.title) || textOf(node.title) || '抽屉',
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (tag === 'lcFlex' || props.lcLayout === 'flex') {
    return {
      type: 'flex',
      direction: readLayoutEnum<'row' | 'column'>(
        props.direction,
        FLEX_DIRECTIONS,
        'row',
        `不支持的弹性布局方向「${String(props.direction)}」`,
      ),
      justify: readLayoutEnum<FormFlexJustify>(
        props.justify,
        FLEX_JUSTIFIES,
        'start',
        `不支持的弹性水平对齐方式「${String(props.justify)}」`,
      ),
      align: readLayoutEnum<FormFlexAlign>(
        props.align,
        FLEX_ALIGNS,
        'stretch',
        `不支持的弹性垂直对齐方式「${String(props.align)}」`,
      ),
      wrap: readLayoutBool(props.wrap, true),
      gap: readLayoutInt(props.gap, 12, 0, 64, '弹性布局的间距必须为 0-64 的整数'),
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (tag === 'lcFlex2' || props.lcLayout === 'flex2') {
    return {
      type: 'flex2',
      cols: readLayoutInt(props.cols, 2, 1, MAX_GRID_COLS, `等分弹性布局的列数必须为 1-${MAX_GRID_COLS} 的整数`),
      gap: readLayoutInt(props.gap, 12, 0, 64, '等分弹性布局的间距必须为 0-64 的整数'),
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (tag === 'lcCell' || props.lcLayout === 'cell') {
    return {
      type: 'cell',
      span: readLayoutInt(props.span, 12, 1, 24, '布局单元的占比必须为 1-24 的整数'),
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (tag === 'lcInlineForm' || props.lcLayout === 'inlineForm') {
    return {
      type: 'inlineForm',
      gap: readLayoutInt(props.gap, 12, 0, 64, '行内表单的间距必须为 0-64 的整数'),
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (tag === 'lcTable' || props.lcLayout === 'table') {
    const rawCols = props.cols;
    let cols = 2;
    if (rawCols !== undefined && rawCols !== null && rawCols !== '') {
      const parsed = Number(rawCols);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_GRID_COLS) {
        throw new Error(`表格布局列数必须在 1 到 ${MAX_GRID_COLS} 之间`);
      }
      cols = parsed;
    }
    const cells: FormLayoutNode[] = [];
    for (const child of Array.isArray(node.children) ? node.children : []) {
      if (!child || typeof child !== 'object') {
        continue;
      }
      cells.push(normalizeRuleNode(child, fields, usedNames, overrides));
    }
    if (cells.length === 0) {
      throw new Error('表格布局至少需要放置一个组件');
    }
    return { type: 'table', cols, cells };
  }

  if (GROUP_RULE_TYPES.has(type) || tag === 'lcGroup' || tag === 'elCard' || type === 'elCard') {
    const title = textOf(props.header) || textOf(node.title);
    return {
      type: 'group',
      title,
      children: normalizeRuleNodes(node.children, fields, usedNames, overrides),
    };
  }

  if (type === 'elCollapse' || tag === 'elCollapse') {
    const rawItems = Array.isArray(node.children) ? node.children : [];
    const panelNodes = rawItems.filter((child: any) => child && typeof child === 'object');
    if (panelNodes.length === 0) {
      throw new Error('折叠面板至少需要一个面板');
    }
    const items = panelNodes.map((child: DesignerRule, index: number) => {
      const panelProps = (child.props ?? {}) as Record<string, unknown>;
      const title = textOf(panelProps.title) || textOf(child.title) || `面板${index + 1}`;
      return {
        title,
        children: normalizeRuleNodes(child.children, fields, usedNames, overrides),
      };
    });
    return { type: 'collapse', items };
  }

  if (tag === 'space' || (type === 'div' && node.native === true && !hasTextChildren(node))) {
    const style = (node.style ?? {}) as Record<string, unknown>;
    const heightText = typeof style.height === 'string' ? style.height : '';
    const matched = /^(\d+)(px)?$/.exec(heightText.trim());
    let size = matched ? Number(matched[1]) : 20;
    if (!Number.isFinite(size) || size < 0) {
      size = 20;
    }
    size = Math.min(200, Math.round(size));
    return { type: 'space', size };
  }

  if (tag === 'lcValue' || props.lcBizType === 'value') {
    return {
      type: 'value',
      label: textOf(props.label) || textOf(node.title) || '展示值',
      target: textOf(props.target),
    };
  }

  const auxNode = normalizeAuxRuleNode(node, tag, type, props);
  if (auxNode) {
    return auxNode;
  }

  if (GRID_RULE_TYPES.has(type) || tag === 'fcRow') {
    const rawChildren = Array.isArray(node.children) ? node.children : [];
    const cols = rawChildren.filter(
      (child: any) => child && typeof child === 'object' && (child.type === 'col' || child._fc_drag_tag === 'col'),
    );
    if (cols.length === 0) {
      throw new Error('分栏组件至少需要包含一列字段');
    }
    if (cols.length > MAX_GRID_COLS) {
      throw new Error(`分栏最多支持 ${MAX_GRID_COLS} 列`);
    }
    const cells = cols.map((col: DesignerRule) => normalizeRuleNodes(col.children, fields, usedNames, overrides));
    return { type: 'grid', cols: cols.length, cells };
  }

  if (TABS_RULE_TYPES.has(type) || tag === 'elTabs') {
    const rawChildren = Array.isArray(node.children) ? node.children : [];
    const panes = rawChildren.filter(
      (child: any) =>
        child && typeof child === 'object' && (child.type === 'elTabPane' || child._fc_drag_tag === 'elTabPane'),
    );
    if (panes.length === 0) {
      throw new Error('标签页至少需要一个标签');
    }
    const tabs = panes.map((pane: DesignerRule, index: number) => {
      const props = (pane.props ?? {}) as Record<string, unknown>;
      return {
        label: textOf(props.label) || textOf(pane.title) || `标签${index + 1}`,
        children: normalizeRuleNodes(pane.children, fields, usedNames, overrides),
      };
    });
    return { type: 'tabs', tabs };
  }

  let forcedType: FormFieldType | undefined = ATOMIC_TAG_TYPES[tag];
  if (tag === 'timePicker' && props.isRange === true) {
    forcedType = 'timeRange';
  }
  if (forcedType) {
    const field = ruleToField(node, usedNames, overrides, forcedType);
    fields.push(field);
    return { type: 'field', name: field.name };
  }

  if (ATOMIC_RULE_TYPES.has(type)) {
    const field = ruleToField(node, usedNames, overrides);
    fields.push(field);
    return { type: 'field', name: field.name };
  }

  throw new Error(`不支持的组件类型「${type || tag || '未知'}」`);
}

function joinTextChildren(children: unknown): string {
  if (!Array.isArray(children)) {
    return '';
  }
  return children
    .filter((child): child is string | number => typeof child === 'string' || typeof child === 'number')
    .map((child) => String(child))
    .join('');
}

function hasTextChildren(node: DesignerRule): boolean {
  return joinTextChildren(node.children).trim() !== '';
}

function normalizeAlertType(value: unknown): 'success' | 'info' | 'warning' | 'error' {
  return value === 'success' || value === 'warning' || value === 'error' ? value : 'info';
}

function normalizeTagType(value: unknown): 'primary' | 'success' | 'info' | 'warning' | 'danger' {
  return value === 'success' || value === 'info' || value === 'warning' || value === 'danger' ? value : 'primary';
}

function normalizeAuxButtonStyle(value: unknown): FormButtonStyle {
  const allowed = ['default', 'primary', 'success', 'warning', 'danger', 'info'];
  return typeof value === 'string' && allowed.includes(value) ? (value as FormButtonStyle) : 'default';
}

/** 辅助按钮（elButton）：文本来自 children 或 props.label，样式来自 props.type，点击脚本来自 props.lcClickScript */
function ruleToAuxButton(rule: DesignerRule) {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  const label = joinTextChildren(rule.children).trim() || textOf(props.label) || textOf(rule.title) || '按钮';
  const buttonStyle = normalizeAuxButtonStyle(props.type ?? props.buttonStyle);
  const clickScript = typeof props.lcClickScript === 'string' ? props.lcClickScript.trim() : '';
  return clickScript ? { label, buttonStyle, events: { click: clickScript } } : { label, buttonStyle };
}

/** 辅助展示节点（分割线/提示/文字/标题/HTML/标签/图片/辅助按钮与按钮组）：不建业务列、不入记录入参 */
function normalizeAuxRuleNode(
  node: DesignerRule,
  tag: string,
  type: string,
  props: Record<string, unknown>,
): FormLayoutNode | null {
  if (type === 'fcTitle' || tag === 'fcTitle') {
    const content = textOf(props.title) || joinTextChildren(node.children).trim() || '标题';
    const rawLevel = Number(props.level ?? props.size ?? 3);
    const level = Number.isInteger(rawLevel) && rawLevel >= 2 && rawLevel <= 5 ? rawLevel : 3;
    return { type: 'title', content, level };
  }
  if (type === 'elDivider' || tag === 'elDivider') {
    return { type: 'divider', content: joinTextChildren(node.children).trim() || textOf(props.content) };
  }
  if (type === 'elAlert' || tag === 'elAlert') {
    return {
      type: 'alert',
      title: textOf(props.title) || textOf(node.title) || '提示',
      description: textOf(props.description),
      alertType: normalizeAlertType(props.type),
    };
  }
  if (type === 'html' || tag === 'html') {
    const attrs = (node.attrs ?? {}) as Record<string, unknown>;
    const inner = typeof attrs.innerHTML === 'string' ? attrs.innerHTML : '';
    const content = inner || joinTextChildren(node.children) || textOf(props.content);
    return { type: 'html', content };
  }
  if (type === 'elTag' || tag === 'elTag') {
    return {
      type: 'tag',
      content: joinTextChildren(node.children).trim() || textOf(props.content) || textOf(node.title),
      tagType: normalizeTagType(props.type),
    };
  }
  if (type === 'elImage' || tag === 'elImage') {
    const style = (node.style ?? {}) as Record<string, unknown>;
    const widthText = typeof style.width === 'string' ? style.width : '';
    const rawWidth = Number(props.width ?? widthText.replace(/px$/, ''));
    const width = Number.isFinite(rawWidth) && rawWidth >= 20 && rawWidth <= 800 ? Math.round(rawWidth) : 100;
    return {
      type: 'image',
      src: textOf(props.src),
      alt: textOf(props.alt),
      width,
    };
  }
  if (type === 'elButtonGroup' || tag === 'elButtonGroup') {
    const rawChildren = Array.isArray(node.children) ? node.children : [];
    const buttons = rawChildren
      .filter((child: any) => child && typeof child === 'object')
      .map((child: DesignerRule) => ruleToAuxButton(child));
    if (buttons.length === 0) {
      throw new Error('按钮组至少需要一个按钮');
    }
    return { type: 'auxButtonGroup', buttons };
  }
  if (type === 'elButton' || tag === 'elButton') {
    return { type: 'auxButton', ...ruleToAuxButton(node) };
  }
  if (type === 'text' || tag === 'text') {
    return { type: 'text', content: joinTextChildren(node.children) || textOf(props.content) };
  }
  return null;
}

/** 审批记录业务组件规则 → 规范化布局节点：只读不建列，标题缺省「审批记录」 */
function ruleToApprovalRecordNode(rule: DesignerRule) {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  const rawTitle = typeof props.title === 'string' ? props.title.trim() : textOf(rule.title);
  const title = rawTitle && rawTitle !== '审批记录' ? rawTitle : rawTitle || '审批记录';
  return { type: 'approvalRecord' as const, title };
}

/** 按钮业务组件规则 → 规范化按钮布局节点：必须已从按钮目录选择按钮，本地样式/位置白名单校验 */
function ruleToButtonNode(rule: DesignerRule): FormButtonLayoutNode {
  const props = (rule.props ?? {}) as Record<string, unknown>;
  const rawId = props.buttonId;
  const buttonId =
    typeof rawId === 'number'
      ? rawId
      : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
        ? Number(rawId.trim())
        : NaN;
  if (!Number.isSafeInteger(buttonId) || buttonId <= 0) {
    throw new Error('按钮组件必须从按钮目录选择按钮');
  }
  const label = typeof props.label === 'string' ? props.label.trim() : '';
  const icon = typeof props.icon === 'string' ? props.icon.trim() : '';
  const styleValues = FORM_BUTTON_STYLE_OPTIONS.map((option) => option.value);
  let buttonStyle: FormButtonStyle = 'default';
  if (props.buttonStyle !== undefined && props.buttonStyle !== null && props.buttonStyle !== '') {
    if (typeof props.buttonStyle !== 'string' || !styleValues.includes(props.buttonStyle as FormButtonStyle)) {
      throw new Error(`不支持的按钮样式「${String(props.buttonStyle)}」`);
    }
    buttonStyle = props.buttonStyle as FormButtonStyle;
  }
  const positionValues = FORM_BUTTON_POSITION_OPTIONS.map((option) => option.value);
  let position: FormButtonPosition = 'formInline';
  if (props.position !== undefined && props.position !== null && props.position !== '') {
    if (typeof props.position !== 'string' || !positionValues.includes(props.position as FormButtonPosition)) {
      throw new Error(`不支持的按钮位置「${String(props.position)}」`);
    }
    position = props.position as FormButtonPosition;
  }
  const node: FormButtonLayoutNode = { type: 'button', buttonId, label, icon, buttonStyle, position };
  const clickScript = typeof props.lcClickScript === 'string' ? props.lcClickScript.trim() : '';
  if (clickScript) {
    node.events = { click: clickScript };
  }
  return node;
}

function normalizeRuleNodes(
  children: unknown,
  fields: FormField[],
  usedNames: Set<string>,
  overrides: Record<string, FieldOverride>,
): FormLayoutNode[] {
  if (!Array.isArray(children)) {
    return [];
  }
  const nodes: FormLayoutNode[] = [];
  for (const child of children) {
    if (typeof child === 'string') {
      continue;
    }
    nodes.push(normalizeRuleNode(child, fields, usedNames, overrides));
  }
  return nodes;
}

/**
 * 设计器 JSON → 我方规范化字段元数据与布局（仅作为 schema 来源，后端还会再次校验并忽略未知属性）。
 * overrides 为已保存表单字段的演进覆盖（修改类型 / 隐藏停用），按列名匹配。
 */
export function normalizeDesignerRules(
  rules: unknown,
  overrides: Record<string, FieldOverride> = {},
): NormalizedFormSchema {
  if (!Array.isArray(rules)) {
    throw new Error('设计器数据格式错误');
  }
  const fields: FormField[] = [];
  const usedNames = new Set<string>();
  const layout = normalizeRuleNodes(rules, fields, usedNames, overrides);
  if (fields.length === 0) {
    throw new Error('请至少拖入一个字段组件');
  }
  return { fields, layout };
}

function defaultToDesignerValue(field: FormField): string | undefined {
  const value = field.defaultValue;
  if (value === null || value === undefined) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.join(',');
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  return String(value);
}

function fieldToRule(field: FormField): DesignerRule {
  const base: DesignerRule = {
    field: field.name,
    title: field.label,
    info: '',
  };
  if (field.required) {
    base.$required = true;
  }
  const value = defaultToDesignerValue(field);
  if (value !== undefined) {
    base.value = value;
  }
  const props: Record<string, unknown> = {};
  if (field.placeholder) {
    props.placeholder = field.placeholder;
  }
  switch (field.type) {
    case 'input':
      return { ...base, type: 'input', _fc_drag_tag: 'input', props };
    case 'textarea':
      return { ...base, type: 'input', _fc_drag_tag: 'textarea', props: { ...props, type: 'textarea' } };
    case 'number':
      return { ...base, type: 'inputNumber', _fc_drag_tag: 'inputNumber', props };
    case 'date':
      return {
        ...base,
        type: 'datePicker',
        _fc_drag_tag: 'datePicker',
        props: { ...props, type: 'date', valueFormat: 'YYYY-MM-DD' },
      };
    case 'datetime':
      return {
        ...base,
        type: 'datePicker',
        _fc_drag_tag: 'datePicker',
        props: { ...props, type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
      };
    case 'radio':
      return { ...base, type: 'radio', _fc_drag_tag: 'radio', props, options: field.options };
    case 'checkbox':
      return { ...base, type: 'checkbox', _fc_drag_tag: 'checkbox', props, options: field.options };
    case 'select':
      return { ...base, type: 'select', _fc_drag_tag: 'select', props, options: field.options };
    case 'multiSelect':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'select',
        props: { ...props, multiple: true },
        options: field.options,
      };
    case 'password':
      return { ...base, type: 'input', _fc_drag_tag: 'password', props: { ...props, type: 'password' } };
    case 'rate':
      return { ...base, type: 'rate', _fc_drag_tag: 'rate', props };
    case 'slider':
      return { ...base, type: 'slider', _fc_drag_tag: 'slider', props };
    case 'colorPicker':
      return { ...base, type: 'colorPicker', _fc_drag_tag: 'colorPicker', props };
    case 'time':
      return {
        ...base,
        type: 'timePicker',
        _fc_drag_tag: 'timePicker',
        props: { ...props, valueFormat: 'HH:mm:ss', format: 'HH:mm:ss' },
      };
    case 'timeRange':
      return {
        ...base,
        type: 'timePicker',
        _fc_drag_tag: 'timeRange',
        props: { ...props, isRange: true, valueFormat: 'HH:mm:ss', format: 'HH:mm:ss' },
      };
    case 'dateRange':
      return {
        ...base,
        type: 'datePicker',
        _fc_drag_tag: 'dateRange',
        props: { ...props, type: 'daterange', valueFormat: 'YYYY-MM-DD' },
      };
    case 'cascader':
      return {
        ...base,
        type: 'cascader',
        _fc_drag_tag: 'cascader',
        props: { ...props, options: field.options },
        options: field.options,
      };
    case 'upload':
      return {
        ...base,
        type: 'upload',
        _fc_drag_tag: 'upload',
        props: { ...props, action: '/api/files/upload', multiple: true },
      };
    case 'transfer':
      return {
        ...base,
        type: 'elTransfer',
        _fc_drag_tag: 'elTransfer',
        props: { ...props, data: field.options.map((option) => ({ key: option.value, label: option.label })) },
        options: field.options,
      };
    case 'tree':
      return {
        ...base,
        type: 'tree',
        _fc_drag_tag: 'tree',
        props: {
          ...props,
          nodeKey: 'value',
          showCheckbox: true,
          defaultExpandAll: true,
          data: field.options.map((option) => ({ value: option.value, label: option.label })),
        },
        options: field.options,
      };
    case 'treeSelect':
      return {
        ...base,
        type: 'elTreeSelect',
        _fc_drag_tag: 'elTreeSelect',
        props: {
          ...props,
          nodeKey: 'value',
          showCheckbox: false,
          data: field.options.map((option) => ({ value: option.value, label: option.label })),
        },
        options: field.options,
      };
    case 'richText':
      return { ...base, type: 'fcEditor', _fc_drag_tag: 'fcEditor', props };
    case 'signaturePad':
      return { ...base, type: 'signaturePad', _fc_drag_tag: 'signaturePad', props };
    case 'switch':
      return {
        ...base,
        type: 'switch',
        _fc_drag_tag: 'switch',
        props: { ...props, activeValue: true, inactiveValue: false },
      };
    case 'userSelect':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcUserSelect',
        props: { ...props, lcBizType: 'userSelect' },
      };
    case 'deptSelect':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcDeptSelect',
        props: { ...props, lcBizType: 'deptSelect' },
      };
    case 'userPicker':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcUserPicker',
        props: { ...props, lcBizType: 'userPicker', multiple: field.multiple === true },
      };
    case 'deptPicker':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcDeptPicker',
        props: { ...props, lcBizType: 'deptPicker', multiple: field.multiple === true },
      };
    case 'rolePicker':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcRolePicker',
        props: { ...props, lcBizType: 'rolePicker', multiple: true },
      };
    case 'relation':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcRelation',
        props: { ...props, lcBizType: 'relation', targetFormId: field.targetFormId ?? null },
      };
    case 'serial':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcSerial',
        props: { lcBizType: 'serial', serialPrefix: field.serialPrefix ?? '', disabled: true },
      };
    case 'hidden':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcHidden',
        props: { ...props, lcBizType: 'hidden' },
      };
    case 'subform':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcSubform',
        props: { ...props, lcBizType: 'subform', disabled: true, placeholder: '子表单（运行时以列表展示，可增删行）' },
      };
    case 'mention':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcMention',
        props: { ...props, lcBizType: 'mention', prefix: '@' },
        options: field.options,
      };
    case 'segmented':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcSegmented',
        props: { ...props, lcBizType: 'segmented' },
        options: field.options,
      };
    case 'autoId':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcId',
        props: { ...props, lcBizType: 'autoId', prefix: field.serialPrefix ?? '', disabled: true },
      };
    case 'city':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcCity',
        props: { ...props, lcBizType: 'city', disabled: true, placeholder: '省市区选择' },
      };
    case 'tdtMap':
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: 'lcTdtMap',
        props: { ...props, lcBizType: 'tdtMap', disabled: true, placeholder: '天地图选点' },
      };
    case 'dataSelect':
      return {
        ...base,
        type: 'select',
        _fc_drag_tag: 'lcDataSelect',
        props: { ...props, lcBizType: 'dataSelect', multiple: field.multiple === true },
        options: field.options,
      };
    case 'dataTable':
    case 'vxeTable': {
      const cfg = field.tableConfig ?? {
        columns: [],
        rows: [],
        fetchUrl: '',
        pageSize: 10,
        selectable: 'multi' as const,
        rowKey: 'id',
        tree: false,
      };
      const isVxe = field.type === 'vxeTable';
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: isVxe ? 'lcVxeDataTable' : 'lcDataTable',
        props: {
          ...props,
          lcBizType: field.type,
          disabled: true,
          placeholder: field.placeholder || (isVxe ? 'VXE 数据表格' : '数据表格'),
          tableColumns: JSON.stringify(cfg.columns),
          tableRows: JSON.stringify(cfg.rows),
          fetchUrl: cfg.fetchUrl,
          pageSize: cfg.pageSize,
          selectable: cfg.selectable,
          rowKey: cfg.rowKey,
          tree: cfg.tree,
        },
      };
    }
    case 'tableForm':
    case 'tableFormPro':
    case 'nestedTableForm':
    case 'nestedSubTableForm':
    case 'infiniteTableForm': {
      const rowTags: Record<string, string> = {
        tableForm: 'lcTableForm',
        tableFormPro: 'lcTableFormPro',
        nestedTableForm: 'lcNestedTableForm',
        nestedSubTableForm: 'lcNestedSubTableForm',
        infiniteTableForm: 'lcInfiniteTableForm',
      };
      const cfg = field.rowConfig ?? { minRows: 0, maxRows: null, showRowNumber: true, copyable: false };
      return {
        ...base,
        type: 'input',
        _fc_drag_tag: rowTags[field.type],
        props: {
          ...props,
          lcBizType: field.type,
          disabled: true,
          placeholder: field.placeholder || '表格表单（右侧配置列）',
          minRows: cfg.minRows,
          maxRows: cfg.maxRows ?? 0,
          showRowNumber: cfg.showRowNumber,
          copyable: cfg.copyable,
        },
      };
    }
    default:
      return { ...base, type: 'input', _fc_drag_tag: 'input', props };
  }
}

interface RuleBuildContext {
  pseudoSeq: number;
}

function nodeToRule(
  node: FormLayoutNode,
  fieldMap: Map<string, FormField>,
  context: RuleBuildContext,
): DesignerRule | null {
  switch (node.type) {
    case 'field': {
      const field = fieldMap.get(node.name);
      return field ? fieldToRule(field) : null;
    }
    case 'group':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcGroup',
        title: node.title || '分组',
        props: { header: node.title || '分组', shadow: 'never' },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'grid':
      return {
        type: 'fcRow',
        _fc_drag_tag: 'fcRow',
        props: {},
        children: node.cells.map((cell) => ({
          type: 'col',
          _fc_drag_tag: 'col',
          props: { span: Math.max(1, Math.floor(24 / node.cols)) },
          children: cell.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
        })),
      };
    case 'tabs':
      return {
        type: 'elTabs',
        _fc_drag_tag: 'elTabs',
        style: { width: '100%' },
        props: {},
        children: node.tabs.map((tab) => ({
          type: 'elTabPane',
          _fc_drag_tag: 'elTabPane',
          props: { label: tab.label },
          children: tab.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
        })),
      };
    case 'collapse':
      return {
        type: 'elCollapse',
        _fc_drag_tag: 'elCollapse',
        style: { width: '100%' },
        props: {},
        children: node.items.map((item) => ({
          type: 'elCollapseItem',
          _fc_drag_tag: 'elCollapseItem',
          props: { title: item.title },
          children: item.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
        })),
      };
    case 'table':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcTable',
        title: '表格布局',
        props: { header: '表格布局', shadow: 'never', cols: node.cols, lcLayout: 'table' },
        style: { width: '100%' },
        children: node.cells.map((cell) => nodeToRule(cell, fieldMap, context)).filter(Boolean),
      };
    case 'space':
      return {
        type: 'div',
        _fc_drag_tag: 'space',
        wrap: { show: false },
        native: true,
        style: { width: '100%', height: `${node.size}px` },
        children: [],
      };
    case 'steps':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcStepForm',
        title: '分步表单',
        props: { lcLayout: 'steps', header: '分步表单', shadow: 'never' },
        style: { width: '100%' },
        children: node.steps.map((step) => ({
          type: 'elCard',
          _fc_drag_tag: 'lcStep',
          title: step.title,
          props: { lcLayout: 'step', title: step.title, header: step.title, shadow: 'never' },
          style: { width: '100%' },
          children: step.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
        })),
      };
    case 'dialog':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcDialog',
        title: node.title || '弹窗',
        props: { lcLayout: 'dialog', title: node.title, header: `弹窗：${node.title || '弹窗'}`, shadow: 'never' },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'drawer':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcDrawer',
        title: node.title || '抽屉',
        props: { lcLayout: 'drawer', title: node.title, header: `抽屉：${node.title || '抽屉'}`, shadow: 'never' },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'flex':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcFlex',
        title: '弹性布局',
        props: {
          lcLayout: 'flex',
          header: '弹性布局',
          shadow: 'never',
          direction: node.direction,
          justify: node.justify,
          align: node.align,
          wrap: node.wrap,
          gap: node.gap,
        },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'flex2':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcFlex2',
        title: '等分弹性布局',
        props: { lcLayout: 'flex2', header: '等分弹性布局', shadow: 'never', cols: node.cols, gap: node.gap },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'cell':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcCell',
        title: '布局单元',
        props: { lcLayout: 'cell', header: '布局单元', shadow: 'never', span: node.span },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'inlineForm':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcInlineForm',
        title: '行内表单',
        props: { lcLayout: 'inlineForm', header: '行内表单', shadow: 'never', gap: node.gap },
        style: { width: '100%' },
        children: node.children.map((child) => nodeToRule(child, fieldMap, context)).filter(Boolean),
      };
    case 'text':
      return {
        type: 'div',
        _fc_drag_tag: 'text',
        title: '',
        native: true,
        style: { whiteSpace: 'pre-line', width: '100%' },
        children: [node.content],
      };
    case 'title':
      return {
        type: 'fcTitle',
        _fc_drag_tag: 'fcTitle',
        props: { title: node.content, size: node.level },
      };
    case 'divider':
      return {
        type: 'elDivider',
        _fc_drag_tag: 'elDivider',
        props: {},
        children: node.content ? [node.content] : [],
      };
    case 'alert':
      return {
        type: 'elAlert',
        _fc_drag_tag: 'elAlert',
        props: {
          title: node.title,
          description: node.description,
          type: node.alertType,
          effect: 'light',
          closable: false,
        },
        children: [],
      };
    case 'value':
      return {
        type: 'elTag',
        _fc_drag_tag: 'lcValue',
        title: '',
        native: true,
        props: { lcBizType: 'value', label: node.label, target: node.target },
        children: [node.label || '展示值'],
      };
    case 'html':
      return {
        type: 'html',
        _fc_drag_tag: 'html',
        title: '',
        native: true,
        attrs: { innerHTML: node.content },
        style: { display: 'block', width: '100%' },
        children: [node.content],
      };
    case 'tag':
      return {
        type: 'elTag',
        _fc_drag_tag: 'elTag',
        title: '',
        native: true,
        props: { type: node.tagType },
        children: [node.content],
      };
    case 'image':
      return {
        type: 'elImage',
        _fc_drag_tag: 'elImage',
        title: '',
        style: { width: `${node.width}px` },
        props: { src: node.src, alt: node.alt },
      };
    case 'auxButton':
      return {
        type: 'elButton',
        _fc_drag_tag: 'elButton',
        props: {
          type: node.buttonStyle === 'default' ? '' : node.buttonStyle,
          lcClickScript: node.events?.click ?? '',
        },
        children: [node.label],
      };
    case 'auxButtonGroup':
      return {
        type: 'elButtonGroup',
        _fc_drag_tag: 'elButtonGroup',
        props: {},
        children: node.buttons.map((button) => ({
          type: 'elButton',
          _fc_drag_tag: 'elButton',
          props: {
            type: button.buttonStyle === 'default' ? '' : button.buttonStyle,
            lcClickScript: button.events?.click ?? '',
          },
          children: [button.label],
        })),
      };
    case 'chart': {
      const label = CHART_TYPE_LABELS[node.chartType] ?? '图表';
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: CHART_NODE_TAGS[node.chartType],
        field: `lc_chart_${node.chartType}_${context.pseudoSeq}`,
        title: label,
        info: '',
        $required: false,
        props: {
          lcBizType: `${node.chartType}Chart`,
          disabled: true,
          placeholder: label,
          title: node.title,
          height: node.height,
          showLegend: node.showLegend,
          showLabel: node.showLabel,
          smooth: node.smooth,
          doughnut: node.doughnut,
          chartData: JSON.stringify(node.data),
        },
      };
    }
    case 'mermaid': {
      const label = MERMAID_DIAGRAM_LABELS[node.diagramType] ?? 'Mermaid';
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: MERMAID_COMPONENT_NAMES[node.diagramType],
        field: `lc_mermaid_${node.diagramType}_${context.pseudoSeq}`,
        title: label,
        info: '',
        $required: false,
        props: {
          lcBizType: node.diagramType,
          disabled: true,
          placeholder: label,
          title: node.title,
          content: node.content,
          mermaidConfig: JSON.stringify(node.config),
          theme: node.theme,
        },
      };
    }
    case 'approvalRecord':
      return {
        type: 'elCard',
        _fc_drag_tag: 'lcApprovalRecord',
        title: node.title || '审批记录',
        props: {
          lcBizType: 'approvalRecord',
          title: node.title || '审批记录',
          header: node.title || '审批记录',
          shadow: 'never',
        },
        style: { width: '100%' },
      };
    case 'statistic': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.statistic,
        field: `lc_statistic_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.statistic,
        info: '',
        $required: false,
        props: {
          lcBizType: 'statistic',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.statistic}（运行时渲染）`,
          title: node.title,
          value: node.value,
          precision: node.precision,
          prefix: node.prefix,
          suffix: node.suffix,
        },
      };
    }
    case 'link': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.link,
        field: `lc_link_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.link,
        info: '',
        $required: false,
        props: {
          lcBizType: 'link',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.link}（运行时渲染）`,
          content: node.content,
          href: node.href,
          linkType: node.linkType,
          underline: node.underline,
        },
      };
    }
    case 'tooltip': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.tooltip,
        field: `lc_tooltip_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.tooltip,
        info: '',
        $required: false,
        props: {
          lcBizType: 'tooltip',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.tooltip}（运行时渲染）`,
          content: node.content,
          text: node.text,
          placement: node.placement,
          effect: node.effect,
        },
      };
    }
    case 'watermark': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.watermark,
        field: `lc_watermark_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.watermark,
        info: '',
        $required: false,
        props: {
          lcBizType: 'watermark',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.watermark}（运行时渲染）`,
          content: node.content,
          fontSize: node.fontSize,
          opacity: node.opacity,
          rotate: node.rotate,
          gap: node.gap,
          height: node.height,
        },
      };
    }
    case 'avatar': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.avatar,
        field: `lc_avatar_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.avatar,
        info: '',
        $required: false,
        props: {
          lcBizType: 'avatar',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.avatar}（运行时渲染）`,
          src: node.src,
          text: node.text,
          shape: node.shape,
          size: node.size,
        },
      };
    }
    case 'descriptions': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.descriptions,
        field: `lc_descriptions_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.descriptions,
        info: '',
        $required: false,
        props: {
          lcBizType: 'descriptions',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.descriptions}（运行时渲染）`,
          title: node.title,
          columns: node.columns,
          border: node.border,
          descriptionsItems: JSON.stringify(node.items),
        },
      };
    }
    case 'paragraph': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.paragraph,
        field: `lc_paragraph_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.paragraph,
        info: '',
        $required: false,
        props: {
          lcBizType: 'paragraph',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.paragraph}（运行时渲染）`,
          content: node.content,
          align: node.align,
        },
      };
    }
    case 'markdown': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.markdown,
        field: `lc_markdown_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.markdown,
        info: '',
        $required: false,
        props: {
          lcBizType: 'markdown',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.markdown}（运行时渲染）`,
          title: node.title,
          content: node.content,
        },
      };
    }
    case 'barcode': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.barcode,
        field: `lc_barcode_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.barcode,
        info: '',
        $required: false,
        props: {
          lcBizType: 'barcode',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.barcode}（运行时渲染）`,
          content: node.content,
          format: node.format,
          width: node.width,
          height: node.height,
          showText: node.showText,
        },
      };
    }
    case 'qrcode': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.qrcode,
        field: `lc_qrcode_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.qrcode,
        info: '',
        $required: false,
        props: {
          lcBizType: 'qrcode',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.qrcode}（运行时渲染）`,
          content: node.content,
          size: node.size,
          level: node.level,
        },
      };
    }
    case 'audio': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.audio,
        field: `lc_audio_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.audio,
        info: '',
        $required: false,
        props: {
          lcBizType: 'audio',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.audio}（运行时渲染）`,
          title: node.title,
          src: node.src,
          autoplay: node.autoplay,
          loop: node.loop,
        },
      };
    }
    case 'video': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.video,
        field: `lc_video_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.video,
        info: '',
        $required: false,
        props: {
          lcBizType: 'video',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.video}（运行时渲染）`,
          title: node.title,
          src: node.src,
          poster: node.poster,
          width: node.width,
          height: node.height,
          controls: node.controls,
          autoplay: node.autoplay,
          muted: node.muted,
          loop: node.loop,
        },
      };
    }
    case 'iframe': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.iframe,
        field: `lc_iframe_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.iframe,
        info: '',
        $required: false,
        props: {
          lcBizType: 'iframe',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.iframe}（运行时渲染）`,
          title: node.title,
          src: node.src,
          height: node.height,
          allowFullscreen: node.allowFullscreen,
        },
      };
    }
    case 'dropdown': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.dropdown,
        field: `lc_dropdown_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.dropdown,
        info: '',
        $required: false,
        props: {
          lcBizType: 'dropdown',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.dropdown}（运行时渲染）`,
          label: node.label,
          trigger: node.trigger,
          buttonStyle: node.buttonStyle,
          dropdownItems: JSON.stringify(node.items),
        },
      };
    }
    case 'chineseAmount': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.chineseAmount,
        field: `lc_chinese_amount_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.chineseAmount,
        info: '',
        $required: false,
        props: {
          lcBizType: 'chineseAmount',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.chineseAmount}（运行时渲染）`,
          title: node.title,
          source: node.source,
          amount: node.amount,
        },
      };
    }
    case 'duration': {
      context.pseudoSeq += 1;
      return {
        type: 'input',
        _fc_drag_tag: DISPLAY_NODE_NAMES.duration,
        field: `lc_duration_${context.pseudoSeq}`,
        title: DISPLAY_NODE_LABELS.duration,
        info: '',
        $required: false,
        props: {
          lcBizType: 'duration',
          disabled: true,
          placeholder: `${DISPLAY_NODE_LABELS.duration}（运行时渲染）`,
          title: node.title,
          source: node.source,
          seconds: node.seconds,
        },
      };
    }
    case 'button':
      return {
        type: 'elButton',
        _fc_drag_tag: 'lcButton',
        title: node.label || '按钮',
        props: {
          lcBizType: 'button',
          buttonId: node.buttonId,
          label: node.label,
          icon: node.icon,
          buttonStyle: node.buttonStyle,
          position: node.position,
          lcClickScript: node.events?.click ?? '',
        },
      };
    default:
      return null;
  }
}

/** 已保存表单的规范化 schema → 设计器规则（用于编辑时回填设计器） */
export function buildDesignerRules(form: Pick<FormItem, 'fields' | 'layout'>): DesignerRule[] {
  const fieldMap = new Map(form.fields.map((field) => [field.name, field]));
  const context: RuleBuildContext = { pseudoSeq: 0 };
  return form.layout
    .map((node) => nodeToRule(node, fieldMap, context))
    .filter((rule): rule is DesignerRule => Boolean(rule));
}
