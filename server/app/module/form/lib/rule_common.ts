import { ApiError } from '../../../lib/api_response.ts';
import { USER_SCRIPT_MAX_LENGTH } from '../../../lib/script.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { assertSafeJsonValue } from './chart.ts';
import type { FilterOperator } from '../../../lib/condition_value.ts';

/** 表单 UI schema 的 form-create rule JS 对象（规范化后的白名单结构，禁止函数值） */
export type FormRuleNode = Record<string, unknown>;
export type FormRuleOption = Record<string, unknown>;

export interface FormRuleBundle {
  rule: FormRuleNode[];
  option: FormRuleOption;
}

/** 合法的列名规则（与 schema.ts IDENTIFIER_PATTERN 保持一致） */
export const RULE_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;

export const FNX_PREFIX = '$FNX:';
const LEGACY_WRAP_PREFIX = `${FNX_PREFIX}return (async () => {\nconst api = $inject.api;\nconst ctx = $inject.ctx;\n`;
const LEGACY_WRAP_SUFFIX = '\n})();';

/** 校验 $FNX: 脚本（与 @form-create/core 的 parseFn 包装方式一致：函数体 + $inject），仅编译不执行 */
export function assertFnXScript(value: unknown, subject: string): string {
  if (typeof value !== 'string') {
    throw new ApiError(400, `${subject}脚本格式不正确`);
  }
  const text = value.trim();
  if (!text.startsWith(FNX_PREFIX)) {
    throw new ApiError(400, `${subject}脚本须为 $FNX: 函数脚本`);
  }
  const body = text.slice(FNX_PREFIX.length);
  if (body.trim() === '') {
    throw new ApiError(400, `${subject}脚本不能为空`);
  }
  if (body.length > USER_SCRIPT_MAX_LENGTH) {
    throw new ApiError(400, `${subject}脚本不能超过 ${USER_SCRIPT_MAX_LENGTH} 个字符`);
  }
  try {
    // 与 form-create parseFn('$FNX:...') 完全一致：包装为 function($inject){ body } 仅做语法编译
    void new Function(`return function($inject){\n${body}\n}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, `${subject}脚本语法错误：${detail}`);
  }
  return text;
}

/** v2 旧事件脚本体（AsyncFunction('api','ctx',code)）→ $FNX 包装（兼容旧脚本变量 api/ctx 与顶层 await） */
export function wrapLegacyScriptToFnX(script: string): string {
  return `${LEGACY_WRAP_PREFIX}${script}${LEGACY_WRAP_SUFFIX}`;
}

/** 识别本模块生成的旧脚本包装并还原旧脚本体；非本模块包装返回 null */
export function unwrapLegacyScriptFromFnX(value: string): string | null {
  if (!value.startsWith(LEGACY_WRAP_PREFIX) || !value.endsWith(LEGACY_WRAP_SUFFIX)) {
    return null;
  }
  const start = LEGACY_WRAP_PREFIX.length;
  const end = value.length - LEGACY_WRAP_SUFFIX.length;
  return end >= start ? value.slice(start, end) : null;
}

/** $FNX 脚本（或脚本数组）→ v2 派生读模型使用的旧脚本体（以 api/ctx 变量形式可执行） */
export function fnxToLegacyScript(value: string | string[]): string {
  const list = Array.isArray(value) ? value : [value];
  const parts = list.map((item) => {
    const unwrapped = unwrapLegacyScriptFromFnX(item);
    if (unwrapped !== null) {
      return unwrapped;
    }
    const body = item.startsWith(FNX_PREFIX) ? item.slice(FNX_PREFIX.length) : item;
    // 旧运行时以 AsyncFunction('api', 'ctx', code) 执行：通过内层 async 函数提供 $inject，
    // 同时词法访问外层 api/ctx（旧脚本变量）且允许 $inject.api / $inject.ctx 写法与顶层 await。
    return `(async function($inject){\n${body}\n}).call(this, { api, ctx });`;
  });
  return parts.length === 1 ? parts[0] : parts.map((part) => `{\n${part}\n}`).join('\n');
}

/** 字符串是否像函数脚本（props/value 等非事件键禁止携带） */
export function containsScriptPrefix(value: unknown): boolean {
  if (typeof value === 'string') {
    const text = value.trim();
    return (
      text.startsWith('$FNX:') || text.startsWith('$FN:') || text.startsWith('$EXEC:') || text.startsWith('$GLOBAL:')
    );
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsScriptPrefix(item));
  }
  if (isPlainObject(value)) {
    return Object.values(value).some((item) => containsScriptPrefix(item));
  }
  return false;
}

/** 文本提取：字符串去空白、数字转字符串、语言对象取 zh-cn 或首个非空字符串；其余返回空串 */
export function textOf(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (isPlainObject(value)) {
    const zh = value['zh-cn'];
    if (typeof zh === 'string' && zh.trim()) {
      return zh.trim();
    }
    for (const entry of Object.values(value)) {
      if (typeof entry === 'string' && entry.trim()) {
        return entry.trim();
      }
    }
  }
  return '';
}

/** 拼接 children 中的文本节点（规则子内容只允许字符串/数字） */
export function joinTextChildren(children: unknown): string {
  if (!Array.isArray(children)) {
    return '';
  }
  return children
    .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item))
    .join('');
}

export const MAX_RULES = 400;
export const MAX_RULE_DEPTH = 20;
export const MAX_RULE_TITLE_LENGTH = 64;
export const MAX_PROP_VALUE_LENGTH = 50_000;
export const MAX_RULE_OPTION_JSON_DEPTH = 8;

/** 事件名白名单（按组件类型；字段事件沿用 v2 的 change/click 或官方组件原生事件） */
const FIELD_COMMON_EVENTS = ['change', 'click', 'input', 'blur', 'focus', 'clear'] as const;

const RULE_EVENT_NAMES: Record<string, readonly string[]> = {
  input: FIELD_COMMON_EVENTS,
  textarea: FIELD_COMMON_EVENTS,
  inputNumber: ['change', 'blur', 'focus', 'input', 'click'],
  rate: ['change', 'click'],
  slider: ['change', 'input', 'click'],
  colorPicker: ['change', 'activeChange', 'focus', 'blur', 'click'],
  datePicker: ['change', 'blur', 'focus', 'calendarChange', 'panelChange', 'visibleChange', 'click'],
  timePicker: ['change', 'blur', 'focus', 'visibleChange', 'click'],
  radio: ['change', 'click'],
  checkbox: ['change', 'click'],
  select: ['change', 'visibleChange', 'removeTag', 'clear', 'blur', 'focus', 'click'],
  cascader: ['change', 'expandChange', 'blur', 'focus', 'visibleChange', 'removeTag', 'click'],
  upload: ['change', 'remove', 'preview', 'error', 'progress', 'exceed', 'click'],
  elTransfer: ['change', 'leftCheckChange', 'rightCheckChange'],
  tree: [
    'click',
    'nodeClick',
    'nodeContextmenu',
    'checkChange',
    'check',
    'currentChange',
    'nodeExpand',
    'nodeCollapse',
    'nodeDragStart',
    'nodeDragEnter',
    'nodeDragLeave',
    'nodeDragOver',
    'nodeDragEnd',
    'nodeDrop',
  ],
  elTreeSelect: ['change', 'visibleChange', 'removeTag', 'clear', 'blur', 'focus', 'click'],
  fcEditor: ['change', 'click'],
  signaturePad: ['change', 'remove', 'click'],
  switch: ['change', 'click'],
  group: ['change'],
  tableForm: ['change', 'add', 'delete'],
  subForm: ['change', 'click'],
  elTabs: ['tabClick', 'tabChange', 'tabRemove', 'tabAdd', 'edit'],
  elCollapse: ['change'],
  elAlert: ['close'],
  elTag: ['click', 'close'],
  elButton: ['click'],
  elButtonGroup: ['click'],
  lcButton: ['click'],
  lcDropdown: ['click'],
  lcStatistic: ['click'],
  lcLink: ['click'],
  lcTooltip: ['click'],
  lcWatermark: ['click'],
  lcAvatar: ['click'],
  lcDescriptions: ['click'],
  lcParagraph: ['click'],
  lcMarkdown: ['click'],
  lcBarcode: ['click'],
  lcQrcode: ['click'],
  lcAudio: ['click'],
  lcVideo: ['click'],
  lcIframe: ['click'],
  lcChineseAmount: ['click'],
  lcDuration: ['click'],
  lcApprovalRecord: ['click'],
  lcValue: ['click'],
  elDivider: ['click'],
  elCard: ['click'],
  elTabPane: ['click'],
  elCollapseItem: ['click'],
  fcRow: ['click'],
  col: ['click'],
  fcTable: ['click'],
  fcTitle: ['click'],
  html: ['click'],
  lcStepForm: ['click'],
  lcStep: ['click'],
  lcDialog: ['click'],
  lcDrawer: ['click'],
  lcFlex: ['click'],
  lcFlex2: ['click'],
  lcCell: ['click'],
  lcInlineForm: ['click'],
};

export function allowedRuleEventNames(type: string): readonly string[] {
  if (RULE_EVENT_NAMES[type]) {
    return RULE_EVENT_NAMES[type];
  }
  if (type.startsWith('lc')) {
    return FIELD_COMMON_EVENTS;
  }
  return [];
}

const USER_VAR_FIELD_TYPES = new Set([
  'input',
  'textarea',
  'inputNumber',
  'rate',
  'slider',
  'colorPicker',
  'datePicker',
  'timePicker',
  'radio',
  'checkbox',
  'select',
  'cascader',
  'upload',
  'elTransfer',
  'tree',
  'elTreeSelect',
  'fcEditor',
  'signaturePad',
  'switch',
  'group',
  'tableForm',
  'lcUserSelect',
  'lcDeptSelect',
  'lcUserPicker',
  'lcDeptPicker',
  'lcRolePicker',
  'lcRelation',
  'lcSerial',
  'lcHidden',
  'lcMention',
  'lcSegmented',
  'lcId',
  'lcCity',
  'lcTdtMap',
  'lcDataSelect',
  'lcDataTable',
  'lcVxeDataTable',
  'lcNestedTableForm',
  'lcNestedSubTableForm',
  'lcInfiniteTableForm',
]);

/** rule.type 是否为建列字段组件（group=子表单、tableForm=表格表单、lc* 业务/Pro 字段等） */
export function isFieldRuleType(type: string): boolean {
  return USER_VAR_FIELD_TYPES.has(type);
}

export const CHART_RULE_TYPES: Record<string, string> = {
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

export const CHART_TYPE_RULES: Record<string, string> = Object.fromEntries(
  Object.entries(CHART_RULE_TYPES).map(([ruleType, chartType]) => [chartType, ruleType]),
);

/** 旧 v2 图表标记（props.lcBizType）：`<chartType>Chart`（如 lineChart）→ 图表类型 */
export const LEGACY_CHART_MARKERS: Record<string, string> = {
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

export const MERMAID_RULE_TYPES: Record<string, string> = {
  lcFlowDiagram: 'flowDiagram',
  lcSequenceDiagram: 'sequenceDiagram',
  lcClassDiagram: 'classDiagram',
  lcStateDiagram: 'stateDiagram',
  lcQuadrantDiagram: 'quadrantDiagram',
  lcMindmapDiagram: 'mindmapDiagram',
  lcTimelineDiagram: 'timelineDiagram',
  lcPacketDiagram: 'packetDiagram',
  lcKanbanDiagram: 'kanbanDiagram',
};

export const MERMAID_DIAGRAM_RULES: Record<string, string> = Object.fromEntries(
  Object.entries(MERMAID_RULE_TYPES).map(([ruleType, diagramType]) => [diagramType, ruleType]),
);

export const DISPLAY_RULE_TYPES: Record<string, string> = {
  lcStatistic: 'statistic',
  lcLink: 'link',
  lcTooltip: 'tooltip',
  lcWatermark: 'watermark',
  lcAvatar: 'avatar',
  lcDescriptions: 'descriptions',
  lcParagraph: 'paragraph',
  lcMarkdown: 'markdown',
  lcBarcode: 'barcode',
  lcQrcode: 'qrcode',
  lcAudio: 'audio',
  lcVideo: 'video',
  lcIframe: 'iframe',
  lcDropdown: 'dropdown',
  lcChineseAmount: 'chineseAmount',
  lcDuration: 'duration',
};

export const DISPLAY_KIND_RULES: Record<string, string> = Object.fromEntries(
  Object.entries(DISPLAY_RULE_TYPES).map(([ruleType, kind]) => [kind, ruleType]),
);

/** 旧 v2 自定义字段标记（props.lcBizType / _fc_drag_tag）→ v3 规范 rule.type */
export const LEGACY_FIELD_MARKERS: Record<string, string> = {
  userSelect: 'lcUserSelect',
  deptSelect: 'lcDeptSelect',
  userPicker: 'lcUserPicker',
  deptPicker: 'lcDeptPicker',
  rolePicker: 'lcRolePicker',
  relation: 'lcRelation',
  serial: 'lcSerial',
  hidden: 'lcHidden',
  subform: 'group',
  mention: 'lcMention',
  segmented: 'lcSegmented',
  autoId: 'lcId',
  city: 'lcCity',
  tdtMap: 'lcTdtMap',
  dataTable: 'lcDataTable',
  vxeTable: 'lcVxeDataTable',
  dataSelect: 'lcDataSelect',
  tableForm: 'tableForm',
  tableFormPro: 'tableForm',
  nestedTableForm: 'lcNestedTableForm',
  nestedSubTableForm: 'lcNestedSubTableForm',
  infiniteTableForm: 'lcInfiniteTableForm',
};

/** 旧 v2 拖拽规则名（_fc_drag_tag）→ v3 规范 rule.type */
export const LEGACY_TAG_FIELD_TYPES: Record<string, string> = {
  lcUserSelect: 'lcUserSelect',
  lcDeptSelect: 'lcDeptSelect',
  lcUserPicker: 'lcUserPicker',
  lcDeptPicker: 'lcDeptPicker',
  lcRolePicker: 'lcRolePicker',
  lcRelation: 'lcRelation',
  lcSerial: 'lcSerial',
  lcHidden: 'lcHidden',
  lcSubform: 'group',
  lcMention: 'lcMention',
  lcSegmented: 'lcSegmented',
  lcId: 'lcId',
  lcCity: 'lcCity',
  lcTdtMap: 'lcTdtMap',
  lcDataTable: 'lcDataTable',
  lcVxeDataTable: 'lcVxeDataTable',
  lcDataSelect: 'lcDataSelect',
  lcTableForm: 'tableForm',
  lcTableFormPro: 'tableForm',
  lcNestedTableForm: 'lcNestedTableForm',
  lcNestedSubTableForm: 'lcNestedSubTableForm',
  lcInfiniteTableForm: 'lcInfiniteTableForm',
};

/** 非字段的旧 v2 自定义组件拖拽标记 → 规范类型 */
export const LEGACY_TAG_COMPONENT_TYPES: Record<string, string> = {
  lcApprovalRecord: 'lcApprovalRecord',
  lcButton: 'lcButton',
  lcValue: 'lcValue',
  lcStepForm: 'lcStepForm',
  lcStep: 'lcStep',
  lcDialog: 'lcDialog',
  lcDrawer: 'lcDrawer',
  lcFlex: 'lcFlex',
  lcFlex2: 'lcFlex2',
  lcCell: 'lcCell',
  lcInlineForm: 'lcInlineForm',
  ...CHART_RULE_TYPES,
  ...MERMAID_RULE_TYPES,
  ...DISPLAY_RULE_TYPES,
};

/** 子表单/表格表单列内允许的规范 rule.type（ADR-0008 子字段白名单） */
export const SUBFIELD_RULE_TYPES = new Set([
  'input',
  'textarea',
  'inputNumber',
  'datePicker',
  'radio',
  'checkbox',
  'select',
  'switch',
]);

export const OPTION_FLAT_RULE_TYPES = new Set(['radio', 'checkbox', 'select']);
export const OPTION_FIELD_RULE_TYPES = new Set([
  'radio',
  'checkbox',
  'select',
  'cascader',
  'elTransfer',
  'tree',
  'elTreeSelect',
  'lcMention',
  'lcSegmented',
  'lcDataSelect',
]);

/** 规范化 rule 允许的顶层键白名单 */
export const RULE_TOP_LEVEL_KEYS = new Set([
  'type',
  'field',
  'title',
  'info',
  'props',
  'options',
  'columns',
  'validate',
  '$required',
  'value',
  'style',
  'class',
  'id',
  'on',
  'control',
  'children',
  '_fc_drag_tag',
  'native',
  'wrap',
  'attrs',
  'slot',
]);

const DANGEROUS_STYLE_RE = /url\s*\(|expression\s*\(|javascript:|<|>|\{|\}|@import|behavior\s*[:-]|-moz-binding/i;
const CSS_PROPERTY_PATTERN = /^(--[A-Za-z0-9-]+|[A-Za-z][A-Za-z0-9-]*)$/;
const SAFE_TOKEN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SAFE_CLASS_PATTERN = /^[A-Za-z0-9_ -]+$/;

export function kebabCase(prop: string): string {
  return prop.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function validateStyleEntry(key: string, rawValue: unknown, subject: string): string | number {
  const trimmedKey = key.trim();
  if (!trimmedKey || trimmedKey.length > 64 || !CSS_PROPERTY_PATTERN.test(trimmedKey)) {
    throw new ApiError(400, `${subject}的样式属性名「${key}」不合法`);
  }
  if (/^(__proto__|constructor|prototype)$/i.test(trimmedKey)) {
    throw new ApiError(400, `${subject}的样式属性名「${key}」不合法`);
  }
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new ApiError(400, `${subject}的样式值不合法`);
    }
    return rawValue;
  }
  if (typeof rawValue !== 'string') {
    throw new ApiError(400, `${subject}的样式值必须是字符串或数字`);
  }
  const value = rawValue.trim();
  if (!value || value.length > 200 || DANGEROUS_STYLE_RE.test(value)) {
    throw new ApiError(400, `${subject}的行内样式不合法`);
  }
  return value;
}

/** 解析旧 v2 样式字符串（`width: 240px; color: red`）为 rule style 对象 */
export function parseLegacyStyleString(raw: unknown, subject: string): Record<string, string | number> {
  if (typeof raw !== 'string') {
    throw new ApiError(400, `${subject}的样式配置格式不正确`);
  }
  const text = raw.trim();
  if (!text) {
    return {};
  }
  if (text.length > 2000) {
    throw new ApiError(400, `${subject}的行内样式不能超过 2000 个字符`);
  }
  if (DANGEROUS_STYLE_RE.test(text)) {
    throw new ApiError(400, `${subject}的行内样式不合法`);
  }
  const style: Record<string, string | number> = {};
  for (const part of text.split(';')) {
    const declaration = part.trim();
    if (!declaration) {
      continue;
    }
    const sep = declaration.indexOf(':');
    if (sep <= 0) {
      throw new ApiError(400, `${subject}的行内样式不合法`);
    }
    const key = declaration.slice(0, sep).trim();
    const value = declaration.slice(sep + 1).trim();
    style[kebabCase(key)] = validateStyleEntry(key, value, subject);
  }
  return style;
}

/** rule.style 规范化：接受对象（推荐）或旧样式字符串，返回安全样式对象（数值保留） */
export function normalizeRuleStyleObject(raw: unknown, subject: string): Record<string, string | number> {
  if (typeof raw === 'string') {
    return parseLegacyStyleString(raw, subject);
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `${subject}的样式配置格式不正确，应为对象`);
  }
  const entries = Object.entries(raw);
  if (entries.length > 60) {
    throw new ApiError(400, `${subject}的样式属性不能超过 60 个`);
  }
  const style: Record<string, string | number> = {};
  for (const [key, value] of entries) {
    const normalizedKey = kebabCase(key.trim());
    style[normalizedKey] = validateStyleEntry(normalizedKey, value, subject);
  }
  return style;
}

function styleValueToCss(key: string, value: string | number): string {
  if (typeof value === 'string') {
    return value;
  }
  const pxProperties = new Set([
    'width',
    'height',
    'min-width',
    'max-width',
    'min-height',
    'max-height',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'gap',
    'row-gap',
    'column-gap',
    'font-size',
    'letter-spacing',
    'border-radius',
    'top',
    'right',
    'bottom',
    'left',
  ]);
  return pxProperties.has(key) ? `${value}px` : String(value);
}

/** rule style 对象 → v2 派生读模型的行内样式字符串 */
export function serializeRuleStyle(style: Record<string, string | number>): string {
  return Object.entries(style)
    .map(([key, value]) => `${kebabCase(key)}: ${styleValueToCss(kebabCase(key), value)}`)
    .join('; ');
}

/** rule.class / rule.id 规范化（安全字符与长度） */
export function normalizeRuleClass(raw: unknown, subject: string): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, `${subject}的样式 class 不合法`);
  }
  const value = raw.trim();
  if (!value || !SAFE_CLASS_PATTERN.test(value) || value.length > 128) {
    throw new ApiError(400, `${subject}的样式 class 不合法`);
  }
  return value;
}

export function normalizeRuleId(raw: unknown, subject: string): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, `${subject}的样式 id 不合法`);
  }
  const value = raw.trim();
  if (!value || !SAFE_TOKEN.test(value) || value.length > 64) {
    throw new ApiError(400, `${subject}的样式 id 不合法`);
  }
  return value;
}

/** rule.props 安全校验：禁止原型污染键、事件属性、formCreate 系列、HTML 注入与函数脚本值 */
export function assertSafePropsObject(raw: unknown, subject: string): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `${subject}的 props 格式不正确，应为对象`);
  }
  const entries = Object.entries(raw);
  if (entries.length > 120) {
    throw new ApiError(400, `${subject}的 props 属性不能超过 120 个`);
  }
  for (const [key, value] of entries) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new ApiError(400, `${subject}的 props 包含不允许的属性「${key}」`);
    }
    if (/^form-?create/i.test(key) || /^formCreate/.test(key)) {
      throw new ApiError(400, `${subject}的 props 不支持 formCreate 系列属性「${key}」`);
    }
    if (/^on/i.test(key)) {
      throw new ApiError(400, `${subject}的 props 不支持事件属性「${key}」，请使用 on 配置事件脚本`);
    }
    if (key === 'dangerouslyUseHTMLString') {
      if (value === true) {
        throw new ApiError(400, `${subject}不支持 dangerouslyUseHTMLString（HTML 内容须经安全渲染）`);
      }
      continue;
    }
    if (key === 'innerHTML' || key === 'outerHTML' || key === 'domProps' || /^v-/.test(key)) {
      throw new ApiError(400, `${subject}的 props 不支持危险属性「${key}」`);
    }
  }
  try {
    assertSafeJsonValue(raw, subject);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, `${subject}的 props 不合法：${detail}`);
  }
  checkJsonStrings(raw, subject, MAX_PROP_VALUE_LENGTH);
  if (containsScriptPrefix(raw)) {
    throw new ApiError(400, `${subject}的 props 不允许携带函数脚本值（$FNX: 仅允许在 on 等事件键中使用）`);
  }
  return raw;
}

/** 递归检查 JSON 内字符串长度上限 */
export function checkJsonStrings(value: unknown, subject: string, maxLength: number, depth = 0): void {
  if (depth > MAX_RULE_DEPTH + 4) {
    throw new ApiError(400, `${subject}的配置嵌套层级过深`);
  }
  if (typeof value === 'string') {
    if (value.length > maxLength) {
      throw new ApiError(400, `${subject}的配置文本不能超过 ${maxLength} 个字符`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      checkJsonStrings(item, subject, maxLength, depth + 1);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const item of Object.values(value)) {
      checkJsonStrings(item, subject, maxLength, depth + 1);
    }
  }
}

/** 嵌套对象/数组克隆为纯 JSON（用于规范化 props/option 输出，剔除 undefined） */
export function cloneJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/* ------------------------------- 控件联动（control） ------------------------------- */

/** 原生 form-create control 支持的条件白名单（映射自统一 15 种运算符，可直接派生回 FormField.control） */
export const NATIVE_CONTROL_CONDITIONS = [
  '==',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'between',
  'empty',
  'notEmpty',
  'on',
  'notOn',
  'in',
  'notIn',
  'pattern',
] as const;
export type NativeControlCondition = (typeof NATIVE_CONTROL_CONDITIONS)[number];

/** 规范联动动作（「条件成立时执行该动作」）：visible 显示 / hide 隐藏 / disable 禁用 / enable 启用 */
export const CONTROL_ACTIONS = ['visible', 'hide', 'disable', 'enable'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

/** 历史动作值 → 规范动作（按原生内核实际行为归一） */
const LEGACY_CONTROL_ACTIONS: Record<string, ControlAction> = {
  if: 'visible',
  display: 'visible',
  show: 'visible',
  hidden: 'visible',
  disabled: 'enable',
  enabled: 'enable',
};

/** 动作归一：缺省/空串按旧默认（visible）；无法识别返回 null */
export function normalizeControlAction(method: unknown): ControlAction | null {
  if (method === undefined || method === null || method === '') {
    return 'visible';
  }
  if (typeof method !== 'string') {
    return null;
  }
  if ((CONTROL_ACTIONS as readonly string[]).includes(method)) {
    return method as ControlAction;
  }
  return LEGACY_CONTROL_ACTIONS[method] ?? null;
}

/** 动作取反（visible↔hide，disable↔enable） */
export function flipControlAction(action: ControlAction): ControlAction {
  switch (action) {
    case 'visible':
      return 'hide';
    case 'hide':
      return 'visible';
    case 'disable':
      return 'enable';
    case 'enable':
      return 'disable';
  }
}

const OPERATOR_TO_NATIVE: Record<
  FilterOperator,
  { condition: NativeControlCondition; transform?: 'prefix' | 'suffix' }
> = {
  eq: { condition: '==' },
  ne: { condition: '!=' },
  gt: { condition: '>' },
  gte: { condition: '>=' },
  lt: { condition: '<' },
  lte: { condition: '<=' },
  between: { condition: 'between' },
  isNull: { condition: 'empty' },
  notNull: { condition: 'notEmpty' },
  in: { condition: 'in' },
  notIn: { condition: 'notIn' },
  contains: { condition: 'on' },
  notContains: { condition: 'notOn' },
  startsWith: { condition: 'pattern', transform: 'prefix' },
  endsWith: { condition: 'pattern', transform: 'suffix' },
};

/** 可通过对条件取反完成 disable 语义转换的运算符（between/startsWith/endsWith 改走 handle） */
const INVERTIBLE_OPERATORS = new Set<FilterOperator>([
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'isNull',
  'notNull',
  'in',
  'notIn',
  'contains',
  'notContains',
]);

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** v2 联动条件 → 原生 control 的 condition/value（不含 method/handle） */
export function oldConditionToNative(
  condition: { operator: FilterOperator; value?: unknown },
  negate = false,
): { condition?: NativeControlCondition; value?: unknown } {
  const operator = condition.operator;
  if (negate) {
    const inverted = negateOperator(operator);
    if (!inverted) {
      throw new Error('unsupported negation');
    }
    return oldConditionToNative({ operator: inverted, value: condition.value }, false);
  }
  const mapped = OPERATOR_TO_NATIVE[operator];
  if (!mapped) {
    throw new ApiError(400, `不支持的联动条件运算符「${String(operator)}」`);
  }
  const result: { condition: NativeControlCondition; value?: unknown } = { condition: mapped.condition };
  if (condition.value !== undefined) {
    if (mapped.transform === 'prefix') {
      result.value = `^${escapeRegExp(String(condition.value))}`;
    } else if (mapped.transform === 'suffix') {
      result.value = `${escapeRegExp(String(condition.value))}$`;
    } else if (mapped.condition !== 'empty' && mapped.condition !== 'notEmpty') {
      result.value = condition.value;
    }
  }
  if (mapped.condition === 'empty' || mapped.condition === 'notEmpty') {
    delete result.value;
  }
  return result;
}

export function negateOperator(operator: FilterOperator): FilterOperator | null {
  switch (operator) {
    case 'eq':
      return 'ne';
    case 'ne':
      return 'eq';
    case 'gt':
      return 'lte';
    case 'gte':
      return 'lt';
    case 'lt':
      return 'gte';
    case 'lte':
      return 'gt';
    case 'isNull':
      return 'notNull';
    case 'notNull':
      return 'isNull';
    case 'in':
      return 'notIn';
    case 'notIn':
      return 'in';
    case 'contains':
      return 'notContains';
    case 'notContains':
      return 'contains';
    default:
      return null;
  }
}

export function isInvertibleOperator(operator: FilterOperator): boolean {
  return INVERTIBLE_OPERATORS.has(operator);
}

/** 原生 control 的 condition/value → v2 联动条件（disable 语义需调用方再按 method 取反） */
export function nativeConditionToOld(
  condition: unknown,
  value: unknown,
): { operator: FilterOperator; value?: unknown } | null {
  const cond = typeof condition === 'string' && condition ? condition : '==';
  switch (cond) {
    case '==':
      return withOldValue('eq', value);
    case '!=':
      return withOldValue('ne', value);
    case '>':
      return withOldValue('gt', value);
    case '>=':
      return withOldValue('gte', value);
    case '<':
      return withOldValue('lt', value);
    case '<=':
      return withOldValue('lte', value);
    case 'between':
      return withOldValue('between', value);
    case 'empty':
      return { operator: 'isNull' };
    case 'notEmpty':
      return { operator: 'notNull' };
    case 'in':
      return withOldValue('in', value);
    case 'notIn':
      return withOldValue('notIn', value);
    case 'on':
      return withOldValue('contains', value);
    case 'notOn':
      return withOldValue('notContains', value);
    case 'pattern': {
      const pattern = typeof value === 'string' ? value : String(value ?? '');
      if (pattern.startsWith('^') && pattern.endsWith('$') && pattern.length >= 2) {
        return withOldValue('eq', unescapeRegExp(pattern.slice(1, -1)));
      }
      if (pattern.startsWith('^')) {
        return withOldValue('startsWith', unescapeRegExp(pattern.slice(1)));
      }
      if (pattern.endsWith('$')) {
        return withOldValue('endsWith', unescapeRegExp(pattern.slice(0, -1)));
      }
      return withOldValue('contains', pattern);
    }
    default:
      return null;
  }
}

function withOldValue(operator: FilterOperator, value: unknown): { operator: FilterOperator; value?: unknown } {
  return value === undefined ? { operator } : { operator, value };
}

function unescapeRegExp(value: string): string {
  return value.replace(/\\([.*+?^${}()|[\]\\])/g, '$1');
}

const CONTROL_HANDLE_PREFIX = '/*lc-control:';
const CONTROL_HANDLE_CANONICAL_PREFIX = `${CONTROL_HANDLE_PREFIX}action:`;
const CONTROL_HANDLE_LEGACY_PATTERN =
  /^\/\*lc-control:(show|disable):(and|or)\*\/const \$c=JSON\.parse\(atob\("([A-Za-z0-9+/=]+)"\)\);([\s\S]*)$/;
const CONTROL_HANDLE_CANONICAL_PATTERN =
  /^\/\*lc-control:action:(visible|hide|disable|enable):(and|or)\*\/const \$c=JSON\.parse\(atob\("([A-Za-z0-9+/=]+)"\)\);([\s\S]*)$/;

/**
 * 生成联动条件组的 $FNX handle：条件 JSON 以 base64 嵌入函数体（可确定还原，便于往返）；
 * handle 返回值即「条件成立」真假（旧格式 disable handle 返回取反结果，由 parseControlHandle 标记 polarity）。
 */
export function buildControlHandle(action: ControlAction, logic: 'and' | 'or', conditions: unknown[]): string {
  const encoded = Buffer.from(JSON.stringify(conditions), 'utf8').toString('base64');
  const groupMatcher = logic === 'and' ? '$c.every($m)' : '$c.some($m)';
  const body = [
    `${CONTROL_HANDLE_CANONICAL_PREFIX}${action}:${logic}*/const $c=JSON.parse(atob("${encoded}"));`,
    'const $form=(arguments[1]&&arguments[1].form)||{};',
    'const $eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)||String(a)===String(b);',
    'const $m=(x)=>{const v=$form[x.field],y=x.value;',
    'switch(x.operator){',
    "case 'eq':return $eq(v,y);case 'ne':return !$eq(v,y);",
    "case 'contains':return Array.isArray(v)?v.some((i)=>$eq(i,y)):String(v??'').includes(String(y??''));",
    "case 'notContains':return !(Array.isArray(v)?v.some((i)=>$eq(i,y)):String(v??'').includes(String(y??'')));",
    "case 'startsWith':return String(v??'').startsWith(String(y??''));",
    "case 'endsWith':return String(v??'').endsWith(String(y??''));",
    "case 'gt':return v>y;case 'gte':return v>=y;case 'lt':return v<y;case 'lte':return v<=y;",
    "case 'between':return Array.isArray(y)&&v>=y[0]&&v<=y[1];",
    "case 'isNull':return v===null||v===undefined||v===''||(Array.isArray(v)&&v.length===0);",
    "case 'notNull':return !(v===null||v===undefined||v===''||(Array.isArray(v)&&v.length===0));",
    "case 'in':return Array.isArray(y)&&y.some((i)=>$eq(i,v));",
    "case 'notIn':return !(Array.isArray(y)&&y.some((i)=>$eq(i,v)));",
    'default:return false;}};',
    `return ${groupMatcher};`,
  ].join('');
  return assertFnXScript(`${FNX_PREFIX}${body}`, '联动');
}

export interface ParsedControlHandle {
  /** positive：handle 返回值 = 条件成立；negative：handle 返回值 = 条件取反（旧 disable handle） */
  polarity: 'positive' | 'negative';
  logic: 'and' | 'or';
  conditions: Array<Record<string, unknown>>;
}

/** 解析本模块生成的 control handle，返回条件组与极性；非本模块生成或无法解析返回 null */
export function parseControlHandle(handle: unknown): ParsedControlHandle | null {
  if (typeof handle !== 'string') {
    return null;
  }
  const text = handle.startsWith(FNX_PREFIX) ? handle.slice(FNX_PREFIX.length) : handle;
  const canonical = CONTROL_HANDLE_CANONICAL_PATTERN.exec(text);
  const matched = canonical ?? CONTROL_HANDLE_LEGACY_PATTERN.exec(text);
  if (!matched) {
    return null;
  }
  try {
    const decoded = Buffer.from(matched[3], 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as unknown;
    if (!Array.isArray(parsed)) {
      return null;
    }
    const polarity: ParsedControlHandle['polarity'] = canonical
      ? 'positive'
      : matched[1] === 'disable'
        ? 'negative'
        : 'positive';
    return {
      polarity,
      logic: matched[2] as 'and' | 'or',
      conditions: parsed as Array<Record<string, unknown>>,
    };
  } catch {
    return null;
  }
}

/** 校验原生 control 的 value：标量或标量数组（沿用联动条件值口径） */
export function validateControlValue(value: unknown, subject: string): void {
  if (value === undefined || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 50) {
      throw new ApiError(400, `${subject}的联动条件值数组不能超过 50 项`);
    }
    for (const item of value) {
      const scalar = typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean';
      if (!scalar) {
        throw new ApiError(400, `${subject}的联动条件值格式不正确`);
      }
      if (typeof item === 'string' && item.length > 500) {
        throw new ApiError(400, `${subject}的联动条件值不能超过 500 个字符`);
      }
    }
    return;
  }
  const scalar = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
  if (!scalar) {
    throw new ApiError(400, `${subject}的联动条件值格式不正确`);
  }
  if (typeof value === 'string' && value.length > 500) {
    throw new ApiError(400, `${subject}的联动条件值不能超过 500 个字符`);
  }
}
