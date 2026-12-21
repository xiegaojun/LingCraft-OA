import { ApiError } from '../../../lib/api_response.ts';
import { CUSTOM_BUTTON_KEY_PATTERN } from '../../../lib/button_codes.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { assertSafeJsonValue } from './chart.ts';
import { assertFormulaSyntax } from './formula.ts';
import {
  CHART_RULE_TYPES,
  CHART_TYPE_RULES,
  DISPLAY_KIND_RULES,
  DISPLAY_RULE_TYPES,
  FNX_PREFIX,
  LEGACY_CHART_MARKERS,
  LEGACY_FIELD_MARKERS,
  LEGACY_TAG_COMPONENT_TYPES,
  LEGACY_TAG_FIELD_TYPES,
  MAX_PROP_VALUE_LENGTH,
  MAX_RULES,
  MAX_RULE_DEPTH,
  MAX_RULE_TITLE_LENGTH,
  MERMAID_DIAGRAM_RULES,
  MERMAID_RULE_TYPES,
  NATIVE_CONTROL_CONDITIONS,
  NATIVE_CONTROL_METHODS,
  OPTION_FIELD_RULE_TYPES,
  OPTION_FLAT_RULE_TYPES,
  RULE_IDENTIFIER_PATTERN,
  RULE_TOP_LEVEL_KEYS,
  SUBFIELD_RULE_TYPES,
  allowedRuleEventNames,
  assertFnXScript,
  assertSafePropsObject,
  checkJsonStrings,
  cloneJsonValue,
  isFieldRuleType,
  joinTextChildren,
  normalizeRuleClass,
  normalizeRuleId,
  normalizeRuleStyleObject,
  textOf,
  validateControlValue,
  wrapLegacyScriptToFnX,
} from './rule_common.ts';
import type { FormRuleBundle, FormRuleNode, FormRuleOption } from './rule_common.ts';
import { SYSTEM_COLUMNS, MYSQL_RESERVED_WORDS, IDENTIFIER_MAX_LENGTH, isFormStandardButtonAction } from './schema.ts';

export interface NormalizedRuleBundle extends FormRuleBundle {
  optionProvided: boolean;
}

export interface NormalizeRuleOptions {
  /** 子表单/表格表单列内上下文（禁止嵌套） */
  subFieldContext?: 'subform' | 'tableForm';
}

const MAX_GRID_COLS = 6;

const NATIVE_SIMPLE_TYPES = new Set([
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
]);

const CANONICAL_LAYOUT_TYPES = new Set([
  'subForm',
  'fcRow',
  'col',
  'elTabs',
  'elTabPane',
  'elCollapse',
  'elCollapseItem',
  'elCard',
  'fcTable',
  'elButton',
  'elButtonGroup',
  'elDivider',
  'elAlert',
  'elTag',
  'elImage',
  'fcTitle',
  'html',
  'div',
  'lcApprovalRecord',
  'lcButton',
  'lcValue',
  'lcStepForm',
  'lcStep',
  'lcDialog',
  'lcDrawer',
  'lcFlex',
  'lcFlex2',
  'lcCell',
  'lcInlineForm',
]);

const CANONICAL_LC_FIELD_TYPES = new Set([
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

const ALL_CANONICAL_TYPES = new Set<string>([
  ...NATIVE_SIMPLE_TYPES,
  ...CANONICAL_LC_FIELD_TYPES,
  ...CANONICAL_LAYOUT_TYPES,
  ...Object.keys(CHART_RULE_TYPES),
  ...Object.keys(MERMAID_RULE_TYPES),
  ...Object.keys(DISPLAY_RULE_TYPES),
]);

const CHILDREN_CONTAINER_TYPES = new Set([
  'fcRow',
  'col',
  'elTabs',
  'elTabPane',
  'elCollapse',
  'elCollapseItem',
  'elCard',
  'elButtonGroup',
  'lcStepForm',
  'lcStep',
  'lcDialog',
  'lcDrawer',
  'lcFlex',
  'lcFlex2',
  'lcCell',
  'lcInlineForm',
]);

interface NodeContext {
  depth: number;
  parentType: string | null;
  subFieldContext: 'subform' | 'tableForm' | null;
}

/** 规范化表单 rule 入参（兼容 `{ rule, option }` 包裹或仅 rule 数组） */
export function normalizeRuleBundle(ruleInput: unknown, topOptionInput?: unknown): NormalizedRuleBundle {
  if (!Array.isArray(ruleInput) && !isPlainObject(ruleInput)) {
    throw new ApiError(400, '表单 rule 格式不正确，应为规则数组或 { rule, option } 对象');
  }
  let rawRules: unknown;
  let wrappedOption: unknown;
  let wrappedHasOption = false;
  if (Array.isArray(ruleInput)) {
    rawRules = ruleInput;
  } else {
    const bundle = ruleInput as Record<string, unknown>;
    rawRules = bundle.rule;
    if ('option' in bundle) {
      wrappedHasOption = true;
      wrappedOption = bundle.option;
    }
    if (!Array.isArray(rawRules)) {
      throw new ApiError(400, '表单 rule 格式不正确，应为规则数组或 { rule, option } 对象');
    }
  }
  if (!Array.isArray(rawRules)) {
    throw new ApiError(400, '表单 rule 格式不正确，应为规则数组或 { rule, option } 对象');
  }
  if (rawRules.length > MAX_RULES) {
    throw new ApiError(400, `表单组件数量不能超过 ${MAX_RULES} 个`);
  }
  const rules: FormRuleNode[] = rawRules.map((raw, index) =>
    normalizeNode(raw, { depth: 0, parentType: null, subFieldContext: null }, `第 ${index + 1} 个组件`),
  );
  validateRuleReferences(rules);
  const topHasOption = topOptionInput !== undefined;
  const optionInput = topHasOption ? topOptionInput : wrappedHasOption ? wrappedOption : undefined;
  return {
    rule: rules,
    option: normalizeFormOption(optionInput),
    optionProvided: topHasOption || wrappedHasOption,
  };
}

/** 规范化表单级 option：仅允许安全 JSON 配置；表单事件仅支持 onSubmit / onReset（$FNX: 脚本） */
export function normalizeFormOption(raw: unknown): FormRuleOption {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, '表单配置（option）格式不正确，应为对象');
  }
  assertSafeJsonValue(raw, '表单配置（option）');
  checkJsonStrings(raw, '表单配置（option）', MAX_PROP_VALUE_LENGTH);
  const result: FormRuleOption = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new ApiError(400, `表单配置（option）包含不允许的属性「${key}」`);
    }
    if (/^form-?create/i.test(key) || /^formCreate/.test(key)) {
      throw new ApiError(400, `表单配置（option）不支持 formCreate 系列属性「${key}」`);
    }
    if (key === 'injectEvent' || key === 'submitFn' || key === 'beforeSubmit') {
      throw new ApiError(400, `表单配置（option）不支持属性「${key}」`);
    }
    if (/^on[A-Z]/.test(key)) {
      if (key !== 'onSubmit' && key !== 'onReset') {
        throw new ApiError(400, `不支持的表单事件「${key}」，表单事件仅支持 onSubmit / onReset`);
      }
      if (value === null || value === undefined) {
        continue;
      }
      result[key] = normalizeFnXValue(value, `表单事件「${key}」`);
      continue;
    }
    if (value !== null && typeof value === 'object' && 'toJSON' in value) {
      continue;
    }
    if (containsAnyScript(value)) {
      throw new ApiError(400, `表单配置（option）属性「${key}」不允许携带函数脚本值`);
    }
    result[key] = cloneJsonValue(value);
  }
  return result;
}

function containsAnyScript(value: unknown): boolean {
  if (typeof value === 'string') {
    const text = value.trim();
    return (
      text.startsWith('$FNX:') || text.startsWith('$FN:') || text.startsWith('$EXEC:') || text.startsWith('$GLOBAL:')
    );
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsAnyScript(item));
  }
  if (isPlainObject(value)) {
    return Object.values(value).some((item) => containsAnyScript(item));
  }
  return false;
}

function normalizeFnXValue(raw: unknown, subject: string): string | string[] {
  if (typeof raw === 'string') {
    return assertFnXScript(raw, subject);
  }
  if (Array.isArray(raw) && raw.length > 0 && raw.length <= 5) {
    return raw.map((item) => assertFnXScript(item, subject));
  }
  throw new ApiError(400, `${subject}脚本格式不正确，须为 $FNX: 函数脚本`);
}

function sanitizeProps(props: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) {
      continue;
    }
    copy[key] = value;
  }
  return copy;
}

interface RawNodeInput {
  raw: Record<string, unknown>;
  type: string;
  tag: string;
  props: Record<string, unknown>;
  children: unknown;
}

/** 识别旧 v2 规则包装（_fc_drag_tag / props.lcBizType / lcLayout / elCard 容器等）并改写为 v3 规范结构 */
function resolveLegacyNode(raw: Record<string, unknown>, props: Record<string, unknown>, tag: string): RawNodeInput {
  const rawType = typeof raw.type === 'string' ? raw.type.trim() : '';
  const marker = typeof props.lcBizType === 'string' ? props.lcBizType.trim() : '';
  const clean = sanitizeProps(props);
  delete clean.lcBizType;

  // 1. 旧日期时间/下拉多选拖拽包装
  if (tag === 'lcDateTime') {
    const nextProps = { ...clean };
    if (nextProps.type === undefined || nextProps.type === null || nextProps.type === '') {
      nextProps.type = 'datetime';
    }
    if (nextProps.format === undefined) {
      nextProps.format = 'YYYY-MM-DD HH:mm:ss';
    }
    if (nextProps.valueFormat === undefined) {
      nextProps.valueFormat = 'YYYY-MM-DD HH:mm:ss';
    }
    return {
      raw: { ...raw, props: nextProps },
      type: 'datePicker',
      tag: 'datePicker',
      props: nextProps,
      children: raw.children,
    };
  }
  if (tag === 'lcMultiSelect') {
    const nextProps = { ...clean };
    if (nextProps.multiple === undefined) {
      nextProps.multiple = true;
    }
    return {
      raw: { ...raw, props: nextProps },
      type: 'select',
      tag: 'select',
      props: nextProps,
      children: raw.children,
    };
  }

  // 2. 旧表格布局容器（lcTable / lcTable43 / elCard+lcLayout=table）→ fcTable
  if (
    tag === 'lcTable' ||
    tag === 'lcTable43' ||
    (rawType === 'elCard' && typeof clean.lcLayout === 'string' && clean.lcLayout === 'table')
  ) {
    const colsRaw = clean.cols;
    const cols =
      colsRaw === undefined || colsRaw === null || colsRaw === '' ? (tag === 'lcTable43' ? 4 : 2) : Number(colsRaw);
    if (!Number.isInteger(cols) || cols < 1 || cols > MAX_GRID_COLS) {
      throw new ApiError(400, `表格布局列数必须在 1 到 ${MAX_GRID_COLS} 之间`);
    }
    const rawChildren = Array.isArray(raw.children) ? raw.children : [];
    if (rawChildren.length === 0) {
      throw new ApiError(400, '表格布局至少需要一个组件');
    }
    const children = rawChildren.map((child, index) => {
      if (!isPlainObject(child)) {
        throw new ApiError(400, '表格布局节点格式错误');
      }
      return {
        ...child,
        slot: `${Math.floor(index / cols) + 1}:${(index % cols) + 1}`,
      };
    });
    const nextProps: Record<string, unknown> = {
      rule: { row: Math.ceil(children.length / cols), col: cols },
    };
    const nextRaw: Record<string, unknown> = {
      type: 'fcTable',
      _fc_drag_tag: 'fcTable',
      props: nextProps,
      children,
    };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: 'fcTable', tag: 'fcTable', props: nextProps, children };
  }

  // 3. 旧分组容器（lcGroup 或 elCard 来源的 group）→ subForm（子节点在 props.rule）
  if (tag === 'lcGroup') {
    const title = textOf(raw.title) || textOf(props.header) || '';
    const children = Array.isArray(raw.children) ? raw.children : [];
    const nextProps: Record<string, unknown> = { rule: children };
    const nextRaw: Record<string, unknown> = {
      type: 'subForm',
      _fc_drag_tag: 'subForm',
      title,
      props: nextProps,
    };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: 'subForm', tag: 'subForm', props: nextProps, children: undefined };
  }

  // 4. 旧布局容器（steps/dialog/drawer/flex/flex2/cell/inlineForm）
  const layoutMarker = typeof clean.lcLayout === 'string' ? clean.lcLayout : '';
  const legacyLayoutTypeMap: Record<string, string> = {
    steps: 'lcStepForm',
    step: 'lcStep',
    dialog: 'lcDialog',
    drawer: 'lcDrawer',
    flex: 'lcFlex',
    flex2: 'lcFlex2',
    cell: 'lcCell',
    inlineForm: 'lcInlineForm',
  };
  const layoutTypeFromTag: Record<string, string> = {
    lcStepForm: 'lcStepForm',
    lcStep: 'lcStep',
    lcDialog: 'lcDialog',
    lcDrawer: 'lcDrawer',
    lcFlex: 'lcFlex',
    lcFlex2: 'lcFlex2',
    lcCell: 'lcCell',
    lcInlineForm: 'lcInlineForm',
  };
  const legacyLayoutType = layoutTypeFromTag[tag] || legacyLayoutTypeMap[layoutMarker];
  if (legacyLayoutType) {
    const nextProps: Record<string, unknown> = {};
    const keepKeys: Record<string, string[]> = {
      lcStepForm: [],
      lcStep: ['title'],
      lcDialog: ['title'],
      lcDrawer: ['title'],
      lcFlex: ['direction', 'justify', 'align', 'wrap', 'gap'],
      lcFlex2: ['cols', 'gap'],
      lcCell: ['span'],
      lcInlineForm: ['gap'],
    };
    for (const key of keepKeys[legacyLayoutType] ?? []) {
      if (clean[key] !== undefined) {
        nextProps[key] = clean[key];
      }
    }
    const title =
      textOf(raw.title) || textOf(clean.title) || textOf(clean.header) || (legacyLayoutType === 'lcStep' ? '步骤' : '');
    const nextRaw: Record<string, unknown> = {
      type: legacyLayoutType,
      _fc_drag_tag: legacyLayoutType,
      props: nextProps,
      children: Array.isArray(raw.children) ? raw.children : [],
    };
    if (title) {
      nextRaw.title = title;
    }
    if (legacyLayoutType === 'lcStep' && !nextProps.title && title) {
      nextProps.title = title;
    }
    copyVisualKeys(raw, nextRaw);
    return {
      raw: nextRaw,
      type: legacyLayoutType,
      tag: legacyLayoutType,
      props: nextProps,
      children: nextRaw.children,
    };
  }

  // 5. 审批记录 / 按钮 / 展示值
  if (marker === 'approvalRecord' || tag === 'lcApprovalRecord') {
    const title = textOf(clean.title) || textOf(raw.title) || '审批记录';
    const nextProps = { title };
    const nextRaw: Record<string, unknown> = {
      type: 'lcApprovalRecord',
      _fc_drag_tag: 'lcApprovalRecord',
      props: nextProps,
    };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: 'lcApprovalRecord', tag: 'lcApprovalRecord', props: nextProps, children: undefined };
  }
  if (marker === 'button' || tag === 'lcButton') {
    const nextProps: Record<string, unknown> = {};
    for (const key of ['buttonId', 'action', 'key', 'label', 'icon', 'buttonStyle', 'position']) {
      if (clean[key] !== undefined) {
        nextProps[key] = clean[key];
      }
    }
    if (typeof nextProps.label !== 'string' || nextProps.label.trim() === '') {
      nextProps.label = textOf(raw.title) || textOf(clean.label) || '';
    }
    const nextRaw: Record<string, unknown> = {
      type: 'lcButton',
      _fc_drag_tag: 'lcButton',
      props: nextProps,
    };
    if (clean.lcClickScript !== undefined && clean.lcClickScript !== '' && clean.lcClickScript !== null) {
      if (typeof clean.lcClickScript !== 'string') {
        throw new ApiError(400, '按钮事件的脚本格式不正确');
      }
      nextRaw.on = { click: wrapLegacyScriptToFnX(clean.lcClickScript) };
    }
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: 'lcButton', tag: 'lcButton', props: nextProps, children: undefined };
  }
  if (marker === 'value' || tag === 'lcValue') {
    const nextProps = {
      label: textOf(clean.label) || textOf(raw.title) || '展示值',
      target: textOf(clean.target),
    };
    const nextRaw: Record<string, unknown> = {
      type: 'lcValue',
      _fc_drag_tag: 'lcValue',
      props: nextProps,
    };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: 'lcValue', tag: 'lcValue', props: nextProps, children: undefined };
  }

  // 6. 图表 / Mermaid / 展示组件（旧 v2 为 input 占位 + 标记）
  if (tag in CHART_RULE_TYPES || marker in LEGACY_CHART_MARKERS) {
    const canonical = tag in CHART_RULE_TYPES ? tag : CHART_TYPE_RULES[LEGACY_CHART_MARKERS[marker]];
    const nextProps: Record<string, unknown> = {};
    for (const key of ['title', 'height', 'showLegend', 'showLabel', 'smooth', 'doughnut', 'chartData', 'data']) {
      if (clean[key] !== undefined) {
        nextProps[key] = clean[key];
      }
    }
    const nextRaw: Record<string, unknown> = { type: canonical, _fc_drag_tag: canonical, props: nextProps };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: canonical, tag: canonical, props: nextProps, children: undefined };
  }
  if (tag in MERMAID_RULE_TYPES || marker in MERMAID_DIAGRAM_RULES) {
    const canonical = tag in MERMAID_RULE_TYPES ? tag : MERMAID_DIAGRAM_RULES[marker];
    const nextProps: Record<string, unknown> = {};
    for (const key of ['title', 'content', 'mermaidConfig', 'config', 'theme']) {
      if (clean[key] !== undefined) {
        nextProps[key] = clean[key];
      }
    }
    const nextRaw: Record<string, unknown> = { type: canonical, _fc_drag_tag: canonical, props: nextProps };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: canonical, tag: canonical, props: nextProps, children: undefined };
  }
  if (tag in DISPLAY_RULE_TYPES || marker in DISPLAY_KIND_RULES) {
    const canonical = tag in DISPLAY_RULE_TYPES ? tag : DISPLAY_KIND_RULES[marker];
    const nextProps = { ...clean };
    delete nextProps.disabled;
    delete nextProps.placeholder;
    delete nextProps.lcLayout;
    delete nextProps.header;
    delete nextProps.shadow;
    const nextRaw: Record<string, unknown> = { type: canonical, _fc_drag_tag: canonical, props: nextProps };
    copyVisualKeys(raw, nextRaw);
    return { raw: nextRaw, type: canonical, tag: canonical, props: nextProps, children: undefined };
  }

  // 7. 旧字段组件（input/select 占位 + _fc_drag_tag / lcBizType 标记）
  const legacyFieldType =
    LEGACY_TAG_FIELD_TYPES[tag] || LEGACY_FIELD_MARKERS[marker] || LEGACY_TAG_COMPONENT_TYPES[tag];
  if (legacyFieldType && rawType !== legacyFieldType) {
    const nextProps = { ...clean };
    delete nextProps.disabled;
    delete nextProps.lcLayout;
    delete nextProps.header;
    delete nextProps.shadow;
    if (
      legacyFieldType === 'group' ||
      legacyFieldType === 'tableForm' ||
      legacyFieldType.startsWith('lcNested') ||
      legacyFieldType === 'lcInfiniteTableForm'
    ) {
      delete nextProps.placeholder;
    }
    const nextRaw: Record<string, unknown> = {
      ...raw,
      type: legacyFieldType,
      _fc_drag_tag: legacyFieldType,
      props: nextProps,
    };
    // 旧子表单/表格表单：若携带旧 subFields 元数据则转为子规则/列（v2 规则本身通常不含子字段，会由校验给明确错误）
    if (legacyFieldType === 'group' && !Array.isArray(nextProps.rule) && Array.isArray(nextProps.subFields)) {
      nextProps.rule = (nextProps.subFields as unknown[]).map((sub) => legacySubFieldToRule(sub));
      delete nextProps.subFields;
    }
    if (legacyFieldType === 'tableForm' && !Array.isArray(nextProps.columns) && Array.isArray(nextProps.subFields)) {
      nextProps.columns = (nextProps.subFields as Array<Record<string, unknown>>).map((sub) => ({
        label: sub.label,
        required: sub.required === true,
        rule: [legacySubFieldToRule(sub)],
      }));
      delete nextProps.subFields;
    }
    // 旧版事件脚本（props.lcClickScript 极少出现在字段上）迁移
    if (typeof nextProps.lcClickScript === 'string' && nextProps.lcClickScript.trim() !== '') {
      const wrapped = wrapLegacyScriptToFnX(nextProps.lcClickScript);
      const currentOn = isPlainObject(nextRaw.on) ? { ...(nextRaw.on as Record<string, unknown>) } : {};
      if (currentOn.click === undefined) {
        currentOn.click = wrapped;
      }
      nextRaw.on = currentOn;
    }
    delete nextProps.lcClickScript;
    return {
      raw: nextRaw,
      type: legacyFieldType,
      tag: legacyFieldType,
      props: nextProps,
      children: raw.children,
    };
  }

  // 8. 旧非字段布尔/辅助组件别名
  let type = rawType;
  let nextTag = tag;
  const nextProps = { ...clean };
  delete nextProps.lcLayout;
  delete nextProps.header;
  delete nextProps.shadow;
  delete nextProps.lcClickScript;
  if (type === 'transfer') {
    type = 'elTransfer';
  } else if (type === 'treeSelect') {
    type = 'elTreeSelect';
  } else if (type === 'FcRow') {
    type = 'fcRow';
  } else if (type === 'space' || type === 'text') {
    type = 'div';
    nextTag = rawType;
    nextProps.children = undefined;
  }
  const nextRaw: Record<string, unknown> = { ...raw, type, props: nextProps };
  if (type === 'div') {
    nextRaw.native = true;
    if (!nextTag) {
      nextTag = rawType === 'text' ? 'text' : rawType === 'space' ? 'space' : '';
    }
  }
  return { raw: nextRaw, type, tag: nextTag, props: nextProps, children: raw.children };
}

function copyVisualKeys(source: Record<string, unknown>, target: Record<string, unknown>): void {
  for (const key of ['style', 'class', 'id', 'on', 'wrap']) {
    if (source[key] !== undefined) {
      target[key] = source[key];
    }
  }
}

function legacySubFieldToRule(sub: unknown): Record<string, unknown> {
  if (!isPlainObject(sub)) {
    throw new ApiError(400, '子表单子字段配置格式错误');
  }
  const type = typeof sub.type === 'string' ? sub.type : '';
  const base: Record<string, unknown> = {
    field: sub.name,
    title: sub.label,
  };
  if (sub.required === true) {
    base.$required = true;
  }
  switch (type) {
    case 'input':
      return { ...base, type: 'input', _fc_drag_tag: 'input', props: {} };
    case 'textarea':
      return { ...base, type: 'textarea', _fc_drag_tag: 'textarea', props: {} };
    case 'number':
      return { ...base, type: 'inputNumber', _fc_drag_tag: 'inputNumber', props: {} };
    case 'date':
      return {
        ...base,
        type: 'datePicker',
        _fc_drag_tag: 'datePicker',
        props: { type: 'date', valueFormat: 'YYYY-MM-DD' },
      };
    case 'datetime':
      return {
        ...base,
        type: 'datePicker',
        _fc_drag_tag: 'datePicker',
        props: { type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
      };
    case 'radio':
    case 'checkbox':
    case 'select':
      return { ...base, type, _fc_drag_tag: type, props: {}, options: sub.options ?? [] };
    case 'multiSelect':
      return { ...base, type: 'select', _fc_drag_tag: 'select', props: { multiple: true }, options: sub.options ?? [] };
    case 'switch':
      return {
        ...base,
        type: 'switch',
        _fc_drag_tag: 'switch',
        props: { activeValue: true, inactiveValue: false },
      };
    default:
      throw new ApiError(400, `不支持的子表单子字段类型「${type || '未知'}」`);
  }
}

function normalizeNode(raw: unknown, ctx: NodeContext, subject: string): FormRuleNode {
  if (ctx.depth > MAX_RULE_DEPTH) {
    throw new ApiError(400, `表单 rule 嵌套层级不能超过 ${MAX_RULE_DEPTH} 层`);
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, '设计器数据格式错误，应为组件对象');
  }
  if (raw.props !== undefined && raw.props !== null && !isPlainObject(raw.props)) {
    throw new ApiError(400, `${subject}的 props 格式不正确，应为对象`);
  }
  if (raw._fc_drag_tag !== undefined && raw._fc_drag_tag !== null && typeof raw._fc_drag_tag !== 'string') {
    throw new ApiError(400, `${subject}的拖拽标识格式不正确`);
  }
  const inputTag = typeof raw._fc_drag_tag === 'string' ? raw._fc_drag_tag.trim() : '';
  const inputProps = sanitizeProps((isPlainObject(raw.props) ? raw.props : {}) as Record<string, unknown>);
  const resolved = resolveLegacyNode(raw, inputProps, inputTag);
  let type = resolved.type;
  let tag = resolved.tag;
  let props = sanitizeProps(resolved.props);
  const rawNode = resolved.raw;

  // 旧 lcBizType 一律剔除（规范类型已由 type 表达）
  delete props.lcBizType;

  // 旧事件脚本键 lcClickScript 迁移到 on.click
  let rawOn: unknown = rawNode.on;
  if (props.lcClickScript !== undefined) {
    const legacy = props.lcClickScript;
    delete props.lcClickScript;
    if (legacy !== null && legacy !== undefined && legacy !== '') {
      if (typeof legacy !== 'string') {
        throw new ApiError(400, `${subject}的事件脚本格式不正确`);
      }
      const wrapped = wrapLegacyScriptToFnX(legacy);
      const merged = isPlainObject(rawOn) ? { ...(rawOn as Record<string, unknown>) } : {};
      if (merged.click === undefined) {
        merged.click = wrapped;
      }
      rawOn = merged;
    }
  }

  // 输入框/日期/时间等特殊产物归一：password/textarea/dateRange/timeRange/space/text
  if (type === 'input') {
    const inputType = props.type;
    if (tag === 'password' || inputType === 'password') {
      props.type = 'password';
      tag = 'password';
    } else if (tag === 'textarea' || inputType === 'textarea') {
      type = 'textarea';
      delete props.type;
      tag = 'textarea';
    } else if (inputType === undefined || inputType === null || inputType === '' || inputType === 'text') {
      delete props.type;
      tag = 'input';
    } else {
      throw new ApiError(400, `${subject}的输入框类型仅支持单行文本、多行文本或密码框，当前为「${String(inputType)}」`);
    }
  }
  if (type === 'datePicker') {
    let dateType = props.type;
    let inferredFromTag = false;
    if ((dateType === undefined || dateType === null || dateType === '') && tag === 'dateRange') {
      dateType = 'daterange';
      props.type = 'daterange';
      inferredFromTag = true;
    }
    if (dateType === undefined || dateType === null || dateType === '') {
      props.type = 'date';
      tag = 'datePicker';
      inferredFromTag = true;
    } else if (dateType === 'date') {
      tag = 'datePicker';
    } else if (dateType === 'datetime') {
      tag = 'datePicker';
    } else if (dateType === 'daterange' || dateType === 'datetimerange') {
      tag = 'dateRange';
    } else {
      throw new ApiError(
        400,
        `${subject}的日期类型仅支持「日期」「日期时间」或「日期区间」，当前为「${String(dateType)}」`,
      );
    }
    // 日期/日期区间固定值格式（与旧列 DATE/DATETIME/JSON 区间值兼容）：valueFormat 缺省必补；
    // format 仅在拖拽标识推断类型（dateRange 默认 daterange）或日期时间类型缺省时补齐，
    // 避免既有规范化 rule（date/dateRange 仅存 valueFormat）往返保存时产生字段漂移。
    const defaultFormat = props.type === 'date' || props.type === 'daterange' ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:mm:ss';
    if (props.valueFormat === undefined || props.valueFormat === null || props.valueFormat === '') {
      props.valueFormat = defaultFormat;
    }
    if (
      (props.format === undefined || props.format === null || props.format === '') &&
      (inferredFromTag || props.type === 'datetime' || props.type === 'datetimerange')
    ) {
      props.format = defaultFormat;
    }
  }
  if (type === 'timePicker') {
    if (tag === 'timeRange' && props.isRange === undefined) {
      props.isRange = true;
    }
    if (props.isRange !== undefined && typeof props.isRange !== 'boolean') {
      throw new ApiError(400, `${subject}的时间区间配置必须为布尔值`);
    }
    tag = props.isRange === true ? 'timeRange' : 'timePicker';
    if (props.format === undefined || props.format === null || props.format === '') {
      props.format = 'HH:mm:ss';
    }
    if (props.valueFormat === undefined || props.valueFormat === null || props.valueFormat === '') {
      props.valueFormat = 'HH:mm:ss';
    }
  }
  if (type === 'div') {
    if (rawNode.native !== true) {
      throw new ApiError(400, '不支持的组件类型「div」');
    }
    if (tag !== 'space' && tag !== 'text') {
      throw new ApiError(400, '不支持的布局节点类型「div」（缺少 space/text 拖拽标识）');
    }
  }
  if (type === 'select') {
    if (props.multiple !== undefined && typeof props.multiple !== 'boolean') {
      throw new ApiError(400, `${subject}的多选配置必须为布尔值`);
    }
    tag = 'select';
  }
  if (type === 'col' && ctx.parentType !== 'fcRow') {
    throw new ApiError(400, '分栏列（col）仅允许放在 fcRow 内');
  }
  if (type === 'elTabPane' && ctx.parentType !== 'elTabs') {
    throw new ApiError(400, '标签页面板（elTabPane）仅允许放在 elTabs 内');
  }
  if (type === 'elCollapseItem' && ctx.parentType !== 'elCollapse') {
    throw new ApiError(400, '折叠面板项（elCollapseItem）仅允许放在 elCollapse 内');
  }
  if (type === 'lcStep' && ctx.parentType !== 'lcStepForm') {
    throw new ApiError(400, '步骤组件（lcStep）只能放在分步表单内');
  }
  if (ctx.parentType === 'elTabs' && type !== 'elTabPane') {
    throw new ApiError(400, '标签页（elTabs）内仅支持放置标签页面板（elTabPane）');
  }
  if (ctx.parentType === 'elCollapse' && type !== 'elCollapseItem') {
    throw new ApiError(400, '折叠面板（elCollapse）内仅支持放置折叠面板项（elCollapseItem）');
  }
  if (ctx.parentType === 'fcRow' && type !== 'col') {
    throw new ApiError(400, '分栏组件（fcRow）内仅支持放置列（col）');
  }
  if (ctx.parentType === 'elButtonGroup' && type !== 'elButton') {
    throw new ApiError(400, '按钮组（elButtonGroup）内仅支持放置按钮（elButton）');
  }
  if (ctx.parentType === 'lcStepForm' && type !== 'lcStep') {
    throw new ApiError(400, '分步表单（lcStepForm）内仅支持放置步骤容器（lcStep）');
  }
  if (!ALL_CANONICAL_TYPES.has(type)) {
    throw new ApiError(400, `不支持的组件类型「${type || '未知'}」`);
  }
  if ((type === 'group' || type === 'tableForm') && ctx.subFieldContext) {
    throw new ApiError(
      400,
      `${ctx.subFieldContext === 'subform' ? '子表单' : '表格表单列'}内不可嵌套「${type === 'group' ? '子表单' : '表格表单'}」`,
    );
  }
  if (ctx.subFieldContext && !SUBFIELD_RULE_TYPES.has(type)) {
    throw new ApiError(400, `子表单/表格表单列内不支持组件类型「${type}」`);
  }

  // 顶层键白名单校验（先检查将忽略的旧私有键？此处严格拒绝未知键）
  for (const key of Object.keys(rawNode)) {
    if (!RULE_TOP_LEVEL_KEYS.has(key)) {
      throw new ApiError(400, `不支持的规则属性「${key}」`);
    }
  }

  const rule: FormRuleNode = { type };
  if (tag) {
    rule._fc_drag_tag = tag;
  }
  if (rawNode.native === true) {
    rule.native = true;
  } else if (rawNode.native !== undefined && rawNode.native !== null && typeof rawNode.native !== 'boolean') {
    throw new ApiError(400, `${subject}的 native 配置必须为布尔值`);
  }
  if (rawNode.slot !== undefined && rawNode.slot !== null) {
    if (typeof rawNode.slot !== 'string' || !rawNode.slot.trim()) {
      throw new ApiError(400, `${subject}的 slot 配置不合法`);
    }
    rule.slot = rawNode.slot.trim();
  }
  if (rawNode.wrap !== undefined && rawNode.wrap !== null) {
    if (!isPlainObject(rawNode.wrap)) {
      throw new ApiError(400, `${subject}的 wrap 配置必须为对象`);
    }
    assertSafeJsonValue(rawNode.wrap, `${subject}的 wrap 配置`);
    rule.wrap = cloneJsonValue(rawNode.wrap);
  }

  const isField = isFieldRuleType(type);
  const titleSubject = `组件「${textOf(rawNode.title) || textOf(props.placeholder) || type}」`;

  // title
  let title: string | undefined;
  if (rawNode.title !== undefined && rawNode.title !== null) {
    const rawTitle = rawNode.title;
    if (typeof rawTitle !== 'string' && !isPlainObject(rawTitle)) {
      throw new ApiError(400, `${titleSubject}的标题必须是字符串`);
    }
    title = textOf(rawTitle);
    if (title.length > MAX_RULE_TITLE_LENGTH) {
      throw new ApiError(400, `${titleSubject}的标题不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
    }
  }
  if (isField && !title) {
    const fieldName = typeof rawNode.field === 'string' ? rawNode.field.trim() : '';
    throw new ApiError(400, `字段「${fieldName || type}」缺少标题（title）`);
  }
  if (title) {
    rule.title = title;
  }
  const label = title || type;
  const fieldSubject = `字段「${label}」`;
  const componentSubject = `组件「${label}」`;

  // field
  if (isField) {
    const rawField = rawNode.field;
    if (typeof rawField !== 'string' || !rawField.trim()) {
      throw new ApiError(400, `${fieldSubject}缺少列名（field）`);
    }
    const fieldName = rawField.trim();
    if (fieldName.length > IDENTIFIER_MAX_LENGTH) {
      throw new ApiError(400, `列名「${fieldName}」不能超过 ${IDENTIFIER_MAX_LENGTH} 个字符`);
    }
    if (!RULE_IDENTIFIER_PATTERN.test(fieldName)) {
      throw new ApiError(400, `列名「${fieldName}」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线`);
    }
    if ((SYSTEM_COLUMNS as readonly string[]).includes(fieldName)) {
      throw new ApiError(400, `列名「${fieldName}」与系统列重名`);
    }
    if (MYSQL_RESERVED_WORDS.has(fieldName.toLowerCase())) {
      throw new ApiError(400, `列名「${fieldName}」为 MySQL 保留字，请更换`);
    }
    rule.field = fieldName;
  } else if (rawNode.field !== undefined) {
    // 非建列组件（展示/图表/布局/按钮）不保留伪 field（旧 v2 占位规则可能携带）
    if (typeof rawNode.field !== 'string') {
      throw new ApiError(400, `${componentSubject}的 field 必须为字符串`);
    }
  }

  // info
  if (rawNode.info !== undefined && rawNode.info !== null) {
    if (typeof rawNode.info !== 'string' || rawNode.info.length > 255) {
      throw new ApiError(400, `${componentSubject}的 info 必须为不超过 255 个字符的字符串`);
    }
    if (rawNode.info !== '') {
      rule.info = rawNode.info;
    }
  }

  // value（仅字段组件支持默认值）
  if (rawNode.value !== undefined && rawNode.value !== null) {
    if (!isField) {
      throw new ApiError(400, `${componentSubject}不支持 value 配置`);
    }
    const value = rawNode.value;
    if (typeof value === 'string' && value.length > MAX_PROP_VALUE_LENGTH) {
      throw new ApiError(400, `${fieldSubject}的默认值不能超过 ${MAX_PROP_VALUE_LENGTH} 个字符`);
    }
    try {
      assertSafeJsonValue(value, `${fieldSubject}的默认值`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ApiError(400, `${fieldSubject}的默认值不合法：${detail}`);
    }
    if (containsAnyScript(value)) {
      throw new ApiError(400, `${fieldSubject}的默认值不允许携带函数脚本`);
    }
    queryCheckJsonStrings(value, `${fieldSubject}的默认值`, MAX_PROP_VALUE_LENGTH);
    rule.value = cloneJsonValue(value);
  }

  // $required
  if (rawNode.$required !== undefined && rawNode.$required !== null) {
    if (!isField) {
      throw new ApiError(400, `${componentSubject}不支持必填配置`);
    }
    if (typeof rawNode.$required === 'boolean') {
      if (rawNode.$required) {
        rule.$required = true;
      }
    } else if (typeof rawNode.$required === 'string') {
      const text = rawNode.$required.trim();
      if (!text || text.length > 100) {
        throw new ApiError(400, `${fieldSubject}的必填提示不能超过 100 个字符`);
      }
      rule.$required = text;
    } else {
      throw new ApiError(400, `${fieldSubject}的必填配置格式不正确`);
    }
  }

  // props：先安全校验，再按组件类型校验补充配置（结构性子规则先摘出，避免误判脚本值）
  const structural: Record<string, unknown> = {};
  if (type === 'subForm' || type === 'group') {
    if (props.rule !== undefined) {
      structural.rule = props.rule;
      delete props.rule;
    }
  }
  if (type === 'tableForm' && props.columns !== undefined) {
    structural.columns = props.columns;
    delete props.columns;
  }
  const safeProps = assertSafePropsObject(props, isField ? fieldSubject : componentSubject) as Record<string, unknown>;
  props = normalizePropsByType(type, safeProps, { isField, fieldSubject, componentSubject, label });
  if (type === 'subForm' || type === 'group') {
    if (structural.rule !== undefined) {
      props.rule = structural.rule;
    }
  }
  if (type === 'tableForm') {
    if (structural.columns !== undefined) {
      props.columns = structural.columns;
    }
  }
  if (Object.keys(props).length > 0) {
    rule.props = props;
  } else if (type === 'group' || type === 'tableForm') {
    rule.props = props;
  }

  // options（根级 options / 组件 props 选项位置归一）
  applyRuleOptions(type, rawNode, rule, props, fieldSubject);

  // validate
  if (rawNode.validate !== undefined && rawNode.validate !== null) {
    if (!isField) {
      throw new ApiError(400, `${componentSubject}不支持校验规则配置`);
    }
    const validate = normalizeRuleValidate(rawNode.validate, fieldSubject);
    if (validate && validate.length > 0) {
      rule.validate = validate;
    }
  }

  // style / class / id
  if (rawNode.style !== undefined && rawNode.style !== null) {
    const style = normalizeRuleStyleObject(rawNode.style, isField ? fieldSubject : componentSubject);
    if (Object.keys(style).length > 0) {
      rule.style = style;
    }
  }
  if (rawNode.class !== undefined && rawNode.class !== null) {
    rule.class = normalizeRuleClass(rawNode.class, isField ? fieldSubject : componentSubject);
  }
  if (rawNode.id !== undefined && rawNode.id !== null) {
    rule.id = normalizeRuleId(rawNode.id, isField ? fieldSubject : componentSubject);
  }

  // attrs（仅 html 允许 innerHTML）
  if (rawNode.attrs !== undefined && rawNode.attrs !== null) {
    if (type !== 'html') {
      throw new ApiError(400, `${componentSubject}不支持 attrs 配置`);
    }
    if (!isPlainObject(rawNode.attrs)) {
      throw new ApiError(400, 'HTML 节点的 attrs 必须为对象');
    }
    const attrs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawNode.attrs)) {
      if (key !== 'innerHTML') {
        throw new ApiError(400, `HTML 节点的 attrs 不支持属性「${key}」`);
      }
      if (typeof value !== 'string') {
        throw new ApiError(400, 'HTML 节点的 attrs.innerHTML 必须为字符串');
      }
      if (value.length > 20_000) {
        throw new ApiError(400, 'HTML 内容不能超过 20000 个字符');
      }
      attrs.innerHTML = value;
    }
    rule.attrs = attrs;
  }

  // on（事件脚本）
  if (rawOn !== undefined && rawOn !== null) {
    const on = normalizeRuleOn(rawOn, type, isField ? fieldSubject : componentSubject);
    if (on) {
      rule.on = on;
    }
  }

  // control（字段联动）
  if (rawNode.control !== undefined && rawNode.control !== null) {
    if (!isField) {
      throw new ApiError(400, `${componentSubject}不支持联动配置`);
    }
    const control = normalizeRuleControl(rawNode.control, isField ? fieldSubject : componentSubject);
    if (control && control.length > 0) {
      rule.control = control;
    }
  }

  // children / props.rule / props.columns 等结构
  applyRuleStructure(type, rawNode, rule, props, ctx, isField ? fieldSubject : componentSubject);

  // 组件类型专属校验（props/结构）
  validateTypeSpecificRule(type, rule, props, isField ? fieldSubject : componentSubject, ctx, rawNode.children);

  // 子表单/表格表单：重置 props 引用（可能已补全）
  if (props && Object.keys(props).length > 0 && (type === 'group' || type === 'tableForm')) {
    rule.props = props;
  }
  return rule;
}

function queryCheckJsonStrings(value: unknown, subject: string, maxLength: number): void {
  checkJsonStrings(value, subject, maxLength);
}

function normalizePropsByType(
  type: string,
  props: Record<string, unknown>,
  info: { isField: boolean; fieldSubject: string; componentSubject: string; label: string },
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...props };
  const subject = info.isField ? info.fieldSubject : info.componentSubject;

  // placeholder
  if (out.placeholder !== undefined && out.placeholder !== null) {
    if (typeof out.placeholder !== 'string') {
      throw new ApiError(400, `${subject}的占位提示必须是字符串`);
    }
    const text = out.placeholder.trim();
    if (text.length > 255) {
      throw new ApiError(400, `${subject}的占位提示不能超过 255 个字符`);
    }
    if (text) {
      out.placeholder = text;
    } else {
      delete out.placeholder;
    }
  } else {
    delete out.placeholder;
  }

  // 业务扩展键
  if (out.lcHidden !== undefined && out.lcHidden !== null) {
    if (typeof out.lcHidden !== 'boolean') {
      throw new ApiError(400, `${subject}的 lcHidden 配置必须为布尔值`);
    }
    if (!info.isField) {
      throw new ApiError(400, `${subject}不支持 lcHidden 配置`);
    }
    if (out.lcHidden === false) {
      delete out.lcHidden;
    }
  }
  if (out.lcComputed !== undefined && out.lcComputed !== null) {
    if (!info.isField) {
      throw new ApiError(400, `${subject}不支持 lcComputed 配置`);
    }
    out.lcComputed = assertFormulaSyntax(out.lcComputed, `${subject}公式`);
  }
  if (out.lcProps !== undefined && out.lcProps !== null) {
    if (!info.isField) {
      throw new ApiError(400, `${subject}不支持 lcProps 配置`);
    }
    if (!isPlainObject(out.lcProps)) {
      throw new ApiError(400, `${subject}的自定义属性格式不正确，应为对象`);
    }
    const custom: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(out.lcProps)) {
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(key)) {
        throw new ApiError(400, `${subject}的自定义属性名「${key}」不合法`);
      }
      if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
        custom[key] = value;
      } else if (typeof value === 'string') {
        if (value.length > 500) {
          throw new ApiError(400, `${subject}的自定义属性「${key}」不能超过 500 个字符`);
        }
        custom[key] = value;
      } else {
        throw new ApiError(400, `${subject}的自定义属性「${key}」必须是字符串、数字或布尔值`);
      }
    }
    if (Object.keys(custom).length > 0) {
      out.lcProps = custom;
    } else {
      delete out.lcProps;
    }
  }
  // 旧事件 extension 不应出现在 props
  delete out.lcClickScript;

  // 与列类型冲突的原生属性限制
  if (type === 'slider' && out.range === true) {
    throw new ApiError(400, `${subject}的滑块不支持区间选择`);
  }
  if (type === 'switch') {
    if (out.activeValue !== undefined && out.activeValue !== null && out.activeValue !== true) {
      throw new ApiError(400, `${subject}的开关仅支持布尔值`);
    }
    if (out.inactiveValue !== undefined && out.inactiveValue !== null && out.inactiveValue !== false) {
      throw new ApiError(400, `${subject}的开关仅支持布尔值`);
    }
  }
  if (type === 'elTreeSelect' && out.multiple === true) {
    throw new ApiError(400, `${subject}的树选择仅支持单选`);
  }
  if (type === 'select') {
    if (out.remote === true || out.allowCreate === true || out['allow-create'] === true) {
      throw new ApiError(400, `${subject}不支持远程选项或新建选项`);
    }
  }
  if (type === 'elButton' && out.nativeType === 'submit') {
    throw new ApiError(400, `${subject}不支持 submit 类型的原生按钮`);
  }
  if (type === 'inputNumber' && out.precision !== undefined && out.precision !== null) {
    if (
      typeof out.precision !== 'number' ||
      !Number.isInteger(out.precision) ||
      out.precision < 0 ||
      out.precision > 4
    ) {
      throw new ApiError(400, `${subject}的精度（precision）仅支持 0-4 的整数（对应 DECIMAL(18,4) 列）`);
    }
  }
  if (type === 'upload' && out.action !== undefined && out.action !== null) {
    if (typeof out.action !== 'string' || !/^\/api\/files\/upload(?:[?#].*)?$/.test(out.action.trim())) {
      throw new ApiError(400, `${subject}仅支持文件域上传地址 /api/files/upload`);
    }
    out.action = out.action.trim();
  }

  // 组件配置 JSON 文本字段（旧版字符串保持；非法 JSON 在此拦截）
  if (type === 'lcDescriptions' && out.descriptionsItems !== undefined && typeof out.descriptionsItems === 'string') {
    assertJsonString(out.descriptionsItems, '描述列表的描述项');
  }
  if (type === 'lcDropdown') {
    out.dropdownItems = normalizeDropdownItemsProp(out.dropdownItems ?? out.items);
    delete out.items;
  }
  if (type === 'lcDataTable' || type === 'lcVxeDataTable') {
    // 兼容旧 v2 props 拆分写法（tableColumns/tableRows/...）保留由 derive 统一归一
    if (out.tableConfig !== undefined && out.tableConfig !== null && !isPlainObject(out.tableConfig)) {
      throw new ApiError(400, `${subject}的表格配置（tableConfig）必须为对象`);
    }
  }
  return out;
}

function assertJsonString(text: string, subject: string): void {
  try {
    JSON.parse(text);
  } catch {
    throw new ApiError(400, `${subject} JSON 格式不正确`);
  }
}

/** 下拉菜单菜单项规范化：事件仅 click 且脚本统一为 $FNX:（旧脚本自动包装） */
function normalizeDropdownItemsProp(raw: unknown): string {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') {
      throw new ApiError(400, '下拉菜单至少需要一个菜单项');
    }
    try {
      data = JSON.parse(raw) as unknown;
    } catch {
      throw new ApiError(400, '下拉菜单的菜单项 JSON 格式不正确');
    }
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new ApiError(400, '下拉菜单至少需要一个菜单项');
  }
  if (data.length > 20) {
    throw new ApiError(400, '下拉菜单最多支持 20 个菜单项');
  }
  const items = data.map((item, index) => {
    const subject = `下拉菜单第 ${index + 1} 项`;
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}格式错误`);
    }
    const label = textOf(item.label) || '菜单项';
    if (label.length > 32) {
      throw new ApiError(400, `${subject}的文字不能超过 32 个字符`);
    }
    const value = item.value === undefined || item.value === null ? '' : String(item.value).trim();
    if (value.length > 64) {
      throw new ApiError(400, `${subject}的值不能超过 64 个字符`);
    }
    if (item.disabled !== undefined && typeof item.disabled !== 'boolean') {
      throw new ApiError(400, `${subject}的禁用配置必须为布尔值`);
    }
    const result: Record<string, unknown> = { label, value, disabled: item.disabled === true };
    if (item.events !== undefined && item.events !== null) {
      if (!isPlainObject(item.events)) {
        throw new ApiError(400, `${subject}的事件格式不正确`);
      }
      const events: Record<string, string> = {};
      for (const [name, script] of Object.entries(item.events)) {
        if (name !== 'click') {
          throw new ApiError(400, `不支持的点击事件「${name}」`);
        }
        if (typeof script !== 'string') {
          throw new ApiError(400, `${subject}的事件脚本格式不正确`);
        }
        const text = script.trim();
        if (!text) {
          continue;
        }
        events.click = text.startsWith(FNX_PREFIX) ? assertFnXScript(text, subject) : wrapLegacyScriptToFnX(text);
      }
      if (Object.keys(events).length > 0) {
        result.events = events;
      }
    }
    return result;
  });
  return JSON.stringify(items);
}

function applyRuleOptions(
  type: string,
  rawNode: Record<string, unknown>,
  rule: FormRuleNode,
  props: Record<string, unknown>,
  fieldSubject: string,
): void {
  if (!OPTION_FIELD_RULE_TYPES.has(type)) {
    if (rawNode.options !== undefined && rawNode.options !== null) {
      throw new ApiError(400, `${fieldSubject}不支持 options 配置`);
    }
    return;
  }
  const subject = fieldSubject;
  if (OPTION_FLAT_RULE_TYPES.has(type)) {
    let rawOptions: unknown = rawNode.options;
    if (rawOptions === undefined || rawOptions === null) {
      rawOptions = props.options;
      delete props.options;
    }
    rule.options = normalizeFlatOptions(rawOptions, subject, false);
    return;
  }
  if (type === 'lcMention') {
    let rawOptions: unknown = rawNode.options;
    if (rawOptions === undefined || rawOptions === null) {
      rawOptions = props.options;
      delete props.options;
    }
    if (
      (Array.isArray(rawOptions) && rawOptions.length > 0) ||
      (rawOptions !== undefined && rawOptions !== null && !Array.isArray(rawOptions))
    ) {
      const options = normalizeFlatOptions(rawOptions ?? [], subject, true);
      if (options.length > 0) {
        rule.options = options;
      }
    }
    return;
  }
  if (type === 'lcSegmented' || type === 'lcDataSelect') {
    let rawOptions: unknown = rawNode.options;
    if (rawOptions === undefined || rawOptions === null) {
      rawOptions = props.options;
      delete props.options;
    }
    rule.options = normalizeFlatOptions(rawOptions, subject, false);
    return;
  }
  if (type === 'cascader') {
    let rawOptions: unknown = props.options;
    if (rawOptions === undefined || rawOptions === null) {
      rawOptions = rawNode.options;
    }
    delete props.options;
    const options = normalizeTreeOptions(rawOptions, subject, 'value', false);
    props.options = options;
    return;
  }
  if (type === 'elTransfer') {
    let rawData: unknown = props.data;
    if (rawData === undefined || rawData === null) {
      rawData = rawNode.options;
    }
    delete props.data;
    const data = normalizeTreeOptions(rawData, subject, 'key', false);
    props.data = data;
    return;
  }
  if (type === 'tree' || type === 'elTreeSelect') {
    let rawData: unknown = props.data;
    if (rawData === undefined || rawData === null) {
      rawData = rawNode.options;
    }
    delete props.data;
    const data = normalizeTreeOptions(rawData, subject, 'value', false);
    props.data = data;
    if (props.nodeKey === undefined || props.nodeKey === null || props.nodeKey === '') {
      props.nodeKey = 'value';
    } else if (props.nodeKey !== 'value') {
      throw new ApiError(400, `${subject}的树节点键仅支持 value`);
    }
    if (props.props === undefined || props.props === null) {
      props.props = { label: 'label' };
    } else if (!isPlainObject(props.props) || (props.props.label !== undefined && props.props.label !== 'label')) {
      throw new ApiError(400, `${subject}的树节点标签键仅支持 label`);
    }
  }
}

function normalizeFlatOptions(
  raw: unknown,
  subject: string,
  optional: boolean,
): Array<{ label: string; value: string }> {
  if (raw === undefined || raw === null) {
    if (optional) {
      return [];
    }
    throw new ApiError(400, `选项类字段${subject}至少需要一个选项`);
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    if (optional) {
      if (raw !== undefined && raw !== null && !Array.isArray(raw)) {
        throw new ApiError(400, `${subject}的选项格式不正确，应为数组`);
      }
      return [];
    }
    throw new ApiError(400, `选项类字段${subject}至少需要一个选项`);
  }
  if (raw.length > 100) {
    throw new ApiError(400, `${subject}的选项数量不能超过 100 个`);
  }
  const options: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}的选项格式错误`);
    }
    if (Array.isArray(item.children) && item.children.length > 0) {
      throw new ApiError(400, `${subject}的选项仅支持一级扁平结构`);
    }
    const label = typeof item.label === 'string' ? item.label.trim() : textOf(item.label);
    if (!label) {
      throw new ApiError(400, `${subject}的选项缺少显示文本`);
    }
    if (label.length > MAX_RULE_TITLE_LENGTH) {
      throw new ApiError(400, `${subject}的选项显示文本不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
    }
    let value = '';
    if (typeof item.value === 'string') {
      value = item.value.trim();
    } else if (typeof item.value === 'number' && Number.isFinite(item.value)) {
      value = String(item.value);
    }
    if (!value) {
      throw new ApiError(400, `${subject}的选项缺少值`);
    }
    if (value.length > 64) {
      throw new ApiError(400, `${subject}的选项值不能超过 64 个字符`);
    }
    if (seen.has(value)) {
      throw new ApiError(400, `${subject}的选项值「${value}」重复`);
    }
    seen.add(value);
    options.push({ label, value });
  }
  return options;
}

function normalizeTreeOptions(
  raw: unknown,
  subject: string,
  valueKey: 'value' | 'key',
  optional: boolean,
): Array<Record<string, unknown>> {
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) {
    if (optional) {
      return [];
    }
    throw new ApiError(400, `选项类字段${subject}至少需要一个选项`);
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `${subject}的选项格式不正确，应为数组`);
  }
  const seen = new Set<string>();
  let total = 0;
  const walk = (items: unknown[], depth: number): Array<Record<string, unknown>> => {
    if (depth > 5) {
      throw new ApiError(400, `${subject}的选项层级不能超过 5 层`);
    }
    const list: Array<Record<string, unknown>> = [];
    for (const item of items) {
      total += 1;
      if (total > 100) {
        throw new ApiError(400, `${subject}的选项数量不能超过 100 个`);
      }
      if (!isPlainObject(item)) {
        throw new ApiError(400, `${subject}的选项格式错误`);
      }
      const label = textOf(item.label ?? item.title ?? item.name);
      if (!label) {
        throw new ApiError(400, `${subject}的选项缺少显示文本`);
      }
      if (label.length > MAX_RULE_TITLE_LENGTH) {
        throw new ApiError(400, `${subject}的选项显示文本不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
      }
      const rawValue = item[valueKey] ?? item.value ?? item.key ?? item.id ?? undefined;
      let value = '';
      if (typeof rawValue === 'string') {
        value = rawValue.trim();
      } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
        value = String(rawValue);
      }
      if (!value) {
        throw new ApiError(400, `${subject}的选项缺少值`);
      }
      if (value.length > 64) {
        throw new ApiError(400, `${subject}的选项值不能超过 64 个字符`);
      }
      if (seen.has(value)) {
        throw new ApiError(400, `${subject}的选项值「${value}」重复`);
      }
      seen.add(value);
      const node: Record<string, unknown> = { [valueKey]: value, label };
      if (typeof item.disabled === 'boolean') {
        node.disabled = item.disabled;
      }
      if (item.children !== undefined && item.children !== null) {
        if (!Array.isArray(item.children)) {
          throw new ApiError(400, `${subject}的选项格式错误`);
        }
        if (item.children.length > 0) {
          node.children = walk(item.children, depth + 1);
        }
      }
      list.push(node);
    }
    return list;
  };
  return walk(raw, 0);
}

const VALIDATE_ALLOWED_KEYS = new Set([
  'mode',
  'adapter',
  'trigger',
  'message',
  'required',
  'type',
  'minLen',
  'maxLen',
  'len',
  'minLength',
  'maxLength',
  'min',
  'max',
  'pattern',
  'uppercase',
  'lowercase',
  'email',
  'url',
  'ip',
  'phone',
  'positive',
  'negative',
  'integer',
  'number',
  'whitespace',
]);

const VALIDATE_FUNCTION_KEYS = new Set(['validator', 'asyncValidator', 'transform', 'beforeValidate', 'error']);
const VALIDATE_TRIGGERS = new Set(['blur', 'change', 'submit']);
const VALIDATE_TYPES = new Set(['string', 'email', 'url', 'number', 'integer', 'float', 'array', 'pattern']);
const VALIDATE_MODES = new Set([
  'len',
  'maxLen',
  'minLen',
  'pattern',
  'uppercase',
  'lowercase',
  'email',
  'url',
  'ip',
  'phone',
  'min',
  'max',
  'positive',
  'negative',
  'integer',
  'number',
]);
const VALIDATE_BOOLEAN_MODES = new Set([
  'uppercase',
  'lowercase',
  'email',
  'url',
  'ip',
  'phone',
  'positive',
  'negative',
  'integer',
  'number',
]);
const VALIDATE_LENGTH_KEYS = new Set(['minLen', 'maxLen', 'len', 'minLength', 'maxLength']);

function normalizeRuleValidate(raw: unknown, subject: string): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `${subject}的校验规则格式不正确，应为数组`);
  }
  if (raw.length > 20) {
    throw new ApiError(400, `${subject}的校验规则不能超过 20 条`);
  }
  const result: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}的校验规则格式不正确`);
    }
    for (const key of Object.keys(item)) {
      if (VALIDATE_FUNCTION_KEYS.has(key)) {
        throw new ApiError(400, `${subject}的校验规则不支持函数型校验`);
      }
      if (!VALIDATE_ALLOWED_KEYS.has(key)) {
        throw new ApiError(400, `${subject}的校验规则包含不支持的配置项「${key}」`);
      }
    }
    const entry = item as Record<string, unknown>;
    let message: string | undefined;
    if (entry.message !== undefined && entry.message !== null) {
      if (typeof entry.message !== 'string') {
        throw new ApiError(400, `${subject}的校验规则提示必须是字符串`);
      }
      const text = entry.message.trim();
      if (text.length > 100) {
        throw new ApiError(400, `${subject}的校验规则提示不能超过 100 个字符`);
      }
      if (text) {
        message = text;
      }
    }
    let mode: string | undefined;
    if (entry.mode !== undefined && entry.mode !== null) {
      if (typeof entry.mode !== 'string') {
        throw new ApiError(400, `${subject}的校验规则模式必须是字符串`);
      }
      if (entry.mode === 'validator') {
        throw new ApiError(400, `${subject}的校验规则不支持函数型校验`);
      }
      if (!VALIDATE_MODES.has(entry.mode)) {
        throw new ApiError(400, `${subject}不支持的校验规则类型「${entry.mode}」`);
      }
      mode = entry.mode;
    }
    if (entry.adapter !== undefined && entry.adapter !== null && typeof entry.adapter !== 'boolean') {
      throw new ApiError(400, `${subject}的校验规则 adapter 必须为布尔值`);
    }
    const canonical: Record<string, unknown> = {};
    if (mode) {
      canonical.mode = mode;
    }
    if (entry.adapter === true || (mode && entry.adapter === undefined)) {
      canonical.adapter = true;
    } else if (entry.adapter === false) {
      canonical.adapter = false;
    }
    if (entry.trigger !== undefined && entry.trigger !== null) {
      const triggers = Array.isArray(entry.trigger) ? entry.trigger : [entry.trigger];
      if (triggers.length === 0 || triggers.length > 3) {
        throw new ApiError(400, `${subject}的校验触发时机格式不正确`);
      }
      for (const trigger of triggers) {
        if (typeof trigger !== 'string' || !VALIDATE_TRIGGERS.has(trigger)) {
          throw new ApiError(400, `${subject}的校验触发时机仅支持 blur / change / submit`);
        }
      }
      canonical.trigger = triggers.length === 1 ? triggers[0] : triggers;
    }
    if (message) {
      canonical.message = message;
    }
    if (entry.required !== undefined && entry.required !== null) {
      if (typeof entry.required !== 'boolean') {
        throw new ApiError(400, `${subject}的必填校验配置必须为布尔值`);
      }
      if (entry.required) {
        canonical.required = true;
      }
    }
    if (entry.type !== undefined && entry.type !== null) {
      if (typeof entry.type !== 'string' || !VALIDATE_TYPES.has(entry.type)) {
        throw new ApiError(400, `${subject}不支持的校验类型「${String(entry.type)}」`);
      }
      canonical.type = entry.type;
    }
    for (const key of VALIDATE_LENGTH_KEYS) {
      const value = entry[key];
      if (value === undefined || value === null) {
        continue;
      }
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535) {
        throw new ApiError(400, `${subject}的长度校验必须为 0-65535 的整数`);
      }
      canonical[key] = value;
    }
    for (const key of ['min', 'max']) {
      const value = entry[key];
      if (value === undefined || value === null) {
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ApiError(400, `${subject}的${key === 'min' ? '最小' : '最大'}值校验必须为数字`);
      }
      canonical[key] = value;
    }
    if (entry.pattern !== undefined && entry.pattern !== null) {
      if (typeof entry.pattern !== 'string' || !entry.pattern) {
        throw new ApiError(400, `${subject}的正则校验不能为空`);
      }
      if (entry.pattern.length > 500) {
        throw new ApiError(400, `${subject}的正则表达式不能超过 500 个字符`);
      }
      try {
        void new RegExp(entry.pattern);
      } catch {
        throw new ApiError(400, `${subject}的正则表达式不合法`);
      }
      canonical.pattern = entry.pattern;
    }
    for (const key of VALIDATE_BOOLEAN_MODES) {
      if (entry[key] === undefined || entry[key] === null) {
        continue;
      }
      if (typeof entry[key] !== 'boolean') {
        throw new ApiError(400, `${subject}的校验配置「${key}」必须为布尔值`);
      }
      if (entry[key] === true) {
        canonical[key] = true;
      }
    }
    if (entry.whitespace !== undefined && entry.whitespace !== null) {
      if (typeof entry.whitespace !== 'boolean') {
        throw new ApiError(400, `${subject}的空白字符校验配置必须为布尔值`);
      }
      if (entry.whitespace) {
        canonical.whitespace = true;
      }
    }
    if (mode) {
      if (VALIDATE_BOOLEAN_MODES.has(mode)) {
        canonical[mode] = true;
      } else if (mode === 'pattern') {
        if (typeof canonical.pattern !== 'string' || !canonical.pattern) {
          throw new ApiError(400, `${subject}的正则校验不能为空`);
        }
      } else if (mode === 'len') {
        if (typeof canonical.len !== 'number') {
          throw new ApiError(400, `${subject}的长度校验必须为整数`);
        }
      } else if (mode === 'minLen' || mode === 'maxLen') {
        if (typeof canonical[mode] !== 'number') {
          throw new ApiError(400, `${subject}的长度校验必须为整数`);
        }
      } else if (mode === 'min' || mode === 'max') {
        if (typeof canonical[mode] !== 'number') {
          throw new ApiError(400, `${subject}的${mode === 'min' ? '最小' : '最大'}值校验必须为数字`);
        }
      }
      if (canonical.adapter === undefined) {
        canonical.adapter = true;
      }
    }
    if (Object.keys(canonical).length > 0) {
      result.push(canonical);
    }
  }
  return result.length > 0 ? result : undefined;
}

function normalizeRuleOn(raw: unknown, type: string, subject: string): Record<string, string | string[]> | undefined {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `${subject}的事件配置格式不正确，应为对象`);
  }
  const allowed = allowedRuleEventNames(type);
  const entries = Object.entries(raw);
  if (entries.length > 0 && allowed.length === 0) {
    throw new ApiError(400, `${subject}不支持事件配置`);
  }
  if (entries.length > 10) {
    throw new ApiError(400, `${subject}的事件数量不能超过 10 个`);
  }
  const result: Record<string, string | string[]> = {};
  for (const [eventName, script] of entries) {
    if (!allowed.includes(eventName)) {
      throw new ApiError(400, `不支持的${subject}事件「${eventName}」`);
    }
    if (script === undefined || script === null) {
      continue;
    }
    const normalized = normalizeFnXValue(script, `${subject}事件「${eventName}」`);
    const values = Array.isArray(normalized) ? normalized : [normalized];
    const filtered = values.filter((item) => item !== `${FNX_PREFIX}`.trim());
    if (filtered.length === 0) {
      continue;
    }
    result[eventName] = Array.isArray(normalized) ? filtered : filtered[0];
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeRuleControl(raw: unknown, subject: string): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `${subject}的联动配置格式不正确，应为数组`);
  }
  if (raw.length > 30) {
    throw new ApiError(400, `${subject}的联动配置不能超过 30 条`);
  }
  const items: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}的联动配置格式不正确`);
    }
    for (const key of Object.keys(item)) {
      if (!['rule', 'condition', 'value', 'method', 'handle'].includes(key)) {
        throw new ApiError(400, `${subject}的联动配置不支持属性「${key}」`);
      }
    }
    const rawRules = item.rule;
    if (!Array.isArray(rawRules) || rawRules.length === 0) {
      throw new ApiError(400, `${subject}的联动目标字段不能为空`);
    }
    if (rawRules.length > 20) {
      throw new ApiError(400, `${subject}的联动目标字段不能超过 20 个`);
    }
    const targetRules: string[] = [];
    for (const target of rawRules) {
      if (typeof target !== 'string' || !target.trim() || !RULE_IDENTIFIER_PATTERN.test(target.trim())) {
        throw new ApiError(400, `${subject}的联动目标字段不合法`);
      }
      if (!targetRules.includes(target.trim())) {
        targetRules.push(target.trim());
      }
    }
    const canonical: Record<string, unknown> = { rule: targetRules };
    let condition: string | undefined;
    if (item.condition !== undefined && item.condition !== null && item.condition !== '') {
      if (
        typeof item.condition !== 'string' ||
        !(NATIVE_CONTROL_CONDITIONS as readonly string[]).includes(item.condition)
      ) {
        throw new ApiError(400, `不支持的联动条件「${String(item.condition)}」`);
      }
      condition = item.condition;
      canonical.condition = condition;
    }
    let handle: string | undefined;
    if (item.handle !== undefined && item.handle !== null && item.handle !== '') {
      handle = assertFnXScript(item.handle, `${subject}联动`);
      canonical.handle = handle;
    }
    let method: string | undefined;
    if (item.method !== undefined && item.method !== null && item.method !== '') {
      if (typeof item.method !== 'string' || !(NATIVE_CONTROL_METHODS as readonly string[]).includes(item.method)) {
        throw new ApiError(400, `不支持的联动动作「${String(item.method)}」`);
      }
      method = item.method;
      canonical.method = method;
    }
    if (item.value !== undefined) {
      validateControlValue(item.value, subject);
      canonical.value = item.value;
    }
    if (!handle) {
      const c = condition ?? '==';
      const valueless = c === 'empty' || c === 'notEmpty';
      if (!valueless && item.value === undefined) {
        throw new ApiError(400, `${subject}的联动条件缺少比较值`);
      }
    }
    items.push(canonical);
  }
  return items.length > 0 ? items : undefined;
}

function applyRuleStructure(
  type: string,
  rawNode: Record<string, unknown>,
  rule: FormRuleNode,
  props: Record<string, unknown>,
  ctx: NodeContext,
  subject: string,
): void {
  const childCtx = (parentType: string): NodeContext => ({
    depth: ctx.depth + 1,
    parentType,
    subFieldContext: ctx.subFieldContext,
  });

  const normalizeChildrenList = (rawChildren: unknown, parentType: string): FormRuleNode[] => {
    if (rawChildren === undefined || rawChildren === null) {
      return [];
    }
    if (!Array.isArray(rawChildren)) {
      throw new ApiError(400, `${subject}的子节点格式错误，应为数组`);
    }
    return rawChildren.map((child, index) =>
      normalizeNode(child, childCtx(parentType), `${subject}第 ${index + 1} 个子组件`),
    );
  };

  if (type === 'subForm') {
    let rawRuleNodes = props.rule;
    if (rawRuleNodes === undefined || rawRuleNodes === null) {
      rawRuleNodes = rawNode.children;
    }
    if (!Array.isArray(rawRuleNodes)) {
      throw new ApiError(400, '分组（subForm）的子节点必须配置在 props.rule 数组中');
    }
    const children = rawRuleNodes.map((child, index) =>
      normalizeNode(child, childCtx('subForm'), `分组第 ${index + 1} 个子组件`),
    );
    props.rule = children;
    rule.props = props;
    return;
  }
  if (type === 'group') {
    if (ctx.subFieldContext) {
      throw new ApiError(400, '子表单/表格表单列内不可嵌套子表单');
    }
    const rawRuleNodes = props.rule;
    if (!Array.isArray(rawRuleNodes) || rawRuleNodes.length === 0) {
      throw new ApiError(400, `子表单${subject.replace(/^字段/, '')}至少需要一个子字段`);
    }
    if (rawRuleNodes.length > 20) {
      throw new ApiError(400, `子表单${subject.replace(/^字段/, '')}的子字段数量不能超过 20 个`);
    }
    const children = rawRuleNodes.map((child, index) =>
      normalizeNode(
        child,
        { depth: ctx.depth + 1, parentType: 'group', subFieldContext: 'subform' },
        `子表单第 ${index + 1} 个子字段`,
      ),
    );
    props.rule = children;
    delete rawNode.children;
    rule.props = props;
    return;
  }
  if (type === 'tableForm') {
    if (ctx.subFieldContext) {
      throw new ApiError(400, '子表单/表格表单列内不可嵌套表格表单');
    }
    let rawColumns: unknown = props.columns;
    if (rawColumns === undefined || rawColumns === null) {
      rawColumns = rawNode.columns;
    }
    if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
      throw new ApiError(400, `表格表单${subject.replace(/^字段/, '')}至少需要一个子字段`);
    }
    if (rawColumns.length > 20) {
      throw new ApiError(400, `表格表单${subject.replace(/^字段/, '')}的列数量不能超过 20 个`);
    }
    const columns = rawColumns.map((column, colIndex) => {
      if (!isPlainObject(column)) {
        throw new ApiError(400, `表格表单第 ${colIndex + 1} 列配置格式错误`);
      }
      for (const key of Object.keys(column)) {
        if (!['label', 'required', 'hidden', 'align', 'style', 'rule'].includes(key)) {
          throw new ApiError(400, `表格表单列配置不支持属性「${key}」`);
        }
      }
      let colLabel: string | undefined;
      if (column.label !== undefined && column.label !== null) {
        if (typeof column.label !== 'string') {
          throw new ApiError(400, '表格表单列标题必须是字符串');
        }
        colLabel = column.label.trim();
        if (colLabel.length > MAX_RULE_TITLE_LENGTH) {
          throw new ApiError(400, `表格表单列标题不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
        }
      }
      if (column.required !== undefined && column.required !== null && typeof column.required !== 'boolean') {
        throw new ApiError(400, '表格表单列必填配置必须为布尔值');
      }
      if (column.hidden !== undefined && column.hidden !== null && typeof column.hidden !== 'boolean') {
        throw new ApiError(400, '表格表单列隐藏配置必须为布尔值');
      }
      if (
        column.align !== undefined &&
        column.align !== null &&
        !['left', 'center', 'right'].includes(String(column.align))
      ) {
        throw new ApiError(400, '表格表单列对齐方式仅支持 left / center / right');
      }
      if (column.style !== undefined && column.style !== null) {
        normalizeRuleStyleObject(column.style, '表格表单列');
      }
      const rawRules = column.rule;
      if (!Array.isArray(rawRules) || rawRules.length === 0) {
        throw new ApiError(400, `表格表单第 ${colIndex + 1} 列至少需要一个子字段`);
      }
      const rules = rawRules.map((child, index) =>
        normalizeNode(
          child,
          { depth: ctx.depth + 1, parentType: 'tableForm', subFieldContext: 'tableForm' },
          `表格表单第 ${colIndex + 1} 列第 ${index + 1} 个字段`,
        ),
      );
      const result: Record<string, unknown> = { rule: rules };
      if (colLabel) result.label = colLabel;
      if (column.required === true) result.required = true;
      if (column.hidden === true) result.hidden = true;
      if (column.align) result.align = column.align;
      if (column.style !== undefined && column.style !== null) {
        result.style = normalizeRuleStyleObject(column.style, '表格表单列');
      }
      return result;
    });
    const totalSubFields = columns.reduce((count, col) => count + (col.rule as unknown[]).length, 0);
    if (totalSubFields > 20) {
      throw new ApiError(400, `表格表单${subject.replace(/^字段/, '')}的子字段数量不能超过 20 个`);
    }
    props.columns = columns;
    rule.props = props;
    return;
  }

  if (type === 'div') {
    const tag = String(rule._fc_drag_tag ?? '');
    if (tag === 'space') {
      if (rawNode.children !== undefined && rawNode.children !== null) {
        if (!Array.isArray(rawNode.children) || rawNode.children.length > 0) {
          throw new ApiError(400, '间距组件不支持子节点');
        }
      }
      return;
    }
    if (tag === 'text') {
      let content: string;
      if (rawNode.children !== undefined && rawNode.children !== null) {
        if (!Array.isArray(rawNode.children)) {
          throw new ApiError(400, '文本组件的内容必须为字符串');
        }
        for (const child of rawNode.children) {
          if (typeof child !== 'string' && typeof child !== 'number') {
            throw new ApiError(400, '文本组件的内容必须为字符串');
          }
        }
        content = joinTextChildren(rawNode.children);
      } else if (props.content !== undefined && props.content !== null) {
        if (typeof props.content !== 'string') {
          throw new ApiError(400, '文本组件的内容必须为字符串');
        }
        content = props.content;
      } else {
        content = '';
      }
      if (content.length > 2000) {
        throw new ApiError(400, '文本内容不能超过 2000 个字符');
      }
      delete props.content;
      if (Object.keys(props).length === 0) {
        delete rule.props;
      }
      rule.children = [content];
      return;
    }
  }

  if (
    type === 'fcRow' ||
    type === 'col' ||
    type === 'elTabs' ||
    type === 'elTabPane' ||
    type === 'elCollapse' ||
    type === 'elCollapseItem' ||
    type === 'elCard' ||
    type === 'elButtonGroup' ||
    type === 'lcStepForm' ||
    type === 'lcStep' ||
    type === 'lcDialog' ||
    type === 'lcDrawer' ||
    type === 'lcFlex' ||
    type === 'lcFlex2' ||
    type === 'lcCell' ||
    type === 'lcInlineForm'
  ) {
    if (type === 'elButtonGroup') {
      const children = normalizeChildrenList(rawNode.children, 'elButtonGroup');
      if (children.length === 0) {
        throw new ApiError(400, '按钮组至少需要一个按钮');
      }
      if (children.length > 10) {
        throw new ApiError(400, '按钮组最多包含 10 个按钮');
      }
      rule.children = children;
      return;
    }
    if (type === 'fcRow') {
      const children = normalizeChildrenList(rawNode.children, 'fcRow');
      if (children.length === 0) {
        throw new ApiError(400, '分栏组件至少需要包含一列字段');
      }
      if (children.length > MAX_GRID_COLS) {
        throw new ApiError(400, `分栏最多支持 ${MAX_GRID_COLS} 列`);
      }
      rule.children = children;
      return;
    }
    if (type === 'col') {
      const children = normalizeChildrenList(rawNode.children, 'col');
      const span = props.span;
      if (span !== undefined && span !== null && span !== '') {
        if (typeof span !== 'number' || !Number.isInteger(span) || span < 1 || span > 24) {
          throw new ApiError(400, '布局单元的占比必须为 1-24 的整数');
        }
      }
      if (children.length > 0) {
        rule.children = children;
      } else if (rawNode.children !== undefined) {
        rule.children = [];
      }
      return;
    }
    if (type === 'elTabs') {
      const children = normalizeChildrenList(rawNode.children, 'elTabs');
      if (children.length === 0) {
        throw new ApiError(400, '标签页至少需要一个标签');
      }
      rule.children = children;
      return;
    }
    if (type === 'elTabPane') {
      const label = textOf(props.label) || textOf(rawNode.title);
      if (!label) {
        throw new ApiError(400, '标签页标签不能为空');
      }
      if (label.length > MAX_RULE_TITLE_LENGTH) {
        throw new ApiError(400, `标签页标签不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
      }
      props.label = label;
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'elTabPane');
      return;
    }
    if (type === 'elCollapse') {
      const children = normalizeChildrenList(rawNode.children, 'elCollapse');
      if (children.length === 0) {
        throw new ApiError(400, '折叠面板至少需要一个面板');
      }
      if (children.length > 20) {
        throw new ApiError(400, '折叠面板的面板数量不能超过 20 个');
      }
      rule.children = children;
      return;
    }
    if (type === 'elCollapseItem') {
      const title = textOf(props.title) || textOf(rawNode.title);
      if (title && title.length > MAX_RULE_TITLE_LENGTH) {
        throw new ApiError(400, `折叠面板标题不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
      }
      if (title) props.title = title;
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'elCollapseItem');
      return;
    }
    if (type === 'lcStepForm') {
      const children = normalizeChildrenList(rawNode.children, 'lcStepForm');
      if (children.length === 0) {
        throw new ApiError(400, '分步表单至少需要一个步骤');
      }
      if (children.length > 10) {
        throw new ApiError(400, '分步表单的步骤数量不能超过 10 个');
      }
      rule.children = children;
      return;
    }
    if (type === 'lcStep') {
      const title = textOf(rawNode.title) || textOf(props.title) || '步骤';
      if (title.length > MAX_RULE_TITLE_LENGTH) {
        throw new ApiError(400, `步骤标题不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
      }
      rule.title = title;
      props.title = title;
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'lcStep');
      return;
    }
    if (type === 'lcDialog' || type === 'lcDrawer') {
      const fallback = type === 'lcDialog' ? '弹窗' : '抽屉';
      const title = textOf(rawNode.title) || textOf(props.title) || fallback;
      if (title.length > MAX_RULE_TITLE_LENGTH) {
        throw new ApiError(400, `${fallback}标题不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
      }
      rule.title = title;
      delete props.title;
      if (Object.keys(props).length > 0) {
        rule.props = props;
      }
      rule.children = normalizeChildrenList(rawNode.children, type);
      return;
    }
    if (type === 'lcFlex') {
      validateFlexProps(props);
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'lcFlex');
      return;
    }
    if (type === 'lcFlex2') {
      validateFlex2Props(props);
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'lcFlex2');
      return;
    }
    if (type === 'lcCell') {
      validateCellProps(props);
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'lcCell');
      return;
    }
    if (type === 'lcInlineForm') {
      validateGapProp(props, '行内表单的间距必须为 0-64 的整数');
      rule.props = props;
      rule.children = normalizeChildrenList(rawNode.children, 'lcInlineForm');
      return;
    }
    if (type === 'elCard') {
      const title = textOf(props.header) || textOf(rawNode.title);
      if (title && title.length > MAX_RULE_TITLE_LENGTH) {
        throw new ApiError(400, `卡片标题不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
      }
      rule.children = normalizeChildrenList(rawNode.children, 'elCard');
      return;
    }
  }

  if (type === 'fcTable') {
    const ruleProp = props.rule;
    if (!isPlainObject(ruleProp)) {
      throw new ApiError(400, '表格布局缺少行列配置（props.rule 需包含 row/col）');
    }
    const row = ruleProp.row;
    const col = ruleProp.col;
    if (typeof col !== 'number' || !Number.isInteger(col) || col < 1 || col > MAX_GRID_COLS) {
      throw new ApiError(400, `表格列数必须在 1 到 ${MAX_GRID_COLS} 之间`);
    }
    if (typeof row !== 'number' || !Number.isInteger(row) || row < 1 || row > 100) {
      throw new ApiError(400, '表格行数必须为 1-100 的整数');
    }
    if (!Array.isArray(rawNode.children) || rawNode.children.length === 0) {
      throw new ApiError(400, '表格布局至少需要一个单元格');
    }
    if (rawNode.children.length > 100 || rawNode.children.length > row * col) {
      throw new ApiError(400, '表格布局的单元格数量不能超过行列上限');
    }
    const slots = new Set<string>();
    const children = rawNode.children.map((child, index) => {
      if (!isPlainObject(child)) {
        throw new ApiError(400, '表格布局节点格式错误');
      }
      const slot = typeof child.slot === 'string' ? child.slot.trim() : '';
      const matched = /^(\d+):(\d+)$/.exec(slot);
      if (!matched) {
        throw new ApiError(400, '表格布局子节点缺少合法的 slot（行:列）');
      }
      const r = Number(matched[1]);
      const c = Number(matched[2]);
      if (r < 1 || r > row || c < 1 || c > col) {
        throw new ApiError(400, `表格布局子节点 slot「${slot}」超出表格范围`);
      }
      if (slots.has(slot)) {
        throw new ApiError(400, `表格布局子节点 slot「${slot}」重复`);
      }
      slots.add(slot);
      const normalized = normalizeNode(child, childCtx('fcTable'), `表格布局第 ${index + 1} 个子组件`);
      normalized.slot = slot;
      return normalized;
    });
    props.rule = { row, col };
    rule.props = props;
    rule.children = children;
    return;
  }

  if (CHILDREN_CONTAINER_TYPES.has(type)) {
    return;
  }

  // 其余叶子/字段组件：不允许携带子节点（允许空 children 数组）
  if (rawNode.children !== undefined && rawNode.children !== null) {
    if (!Array.isArray(rawNode.children)) {
      throw new ApiError(400, `${subject}的子节点格式错误，应为数组`);
    }
    if (rawNode.children.length > 0) {
      if (
        type === 'elButton' ||
        type === 'elTag' ||
        type === 'elDivider' ||
        type === 'fcTitle' ||
        type === 'elAlert' ||
        type === 'html' ||
        type === 'elImage' ||
        type === 'elButtonGroup'
      ) {
        // 由 validateTypeSpecificRule 归一
        return;
      }
      throw new ApiError(400, `${subject}不支持子节点`);
    }
  }
}

function validateFlexProps(props: Record<string, unknown>): void {
  const directions = ['row', 'column'];
  if (props.direction !== undefined && props.direction !== null && props.direction !== '') {
    if (typeof props.direction !== 'string' || !directions.includes(props.direction)) {
      throw new ApiError(400, `不支持的弹性布局方向「${String(props.direction)}」`);
    }
  }
  const justifies = ['start', 'center', 'end', 'between', 'around', 'evenly'];
  if (props.justify !== undefined && props.justify !== null && props.justify !== '') {
    if (typeof props.justify !== 'string' || !justifies.includes(props.justify)) {
      throw new ApiError(400, `不支持的弹性水平对齐方式「${String(props.justify)}」`);
    }
  }
  const aligns = ['start', 'center', 'end', 'stretch'];
  if (props.align !== undefined && props.align !== null && props.align !== '') {
    if (typeof props.align !== 'string' || !aligns.includes(props.align)) {
      throw new ApiError(400, `不支持的弹性垂直对齐方式「${String(props.align)}」`);
    }
  }
  if (props.wrap !== undefined && props.wrap !== null && typeof props.wrap !== 'boolean') {
    throw new ApiError(400, '弹性布局的换行配置必须为布尔值');
  }
  validateGapProp(props, '弹性布局的间距必须为 0-64 的整数');
}

function validateGapProp(props: Record<string, unknown>, message: string): void {
  const gap = props.gap;
  if (gap !== undefined && gap !== null && gap !== '') {
    if (typeof gap !== 'number' || !Number.isInteger(gap) || gap < 0 || gap > 64) {
      throw new ApiError(400, message);
    }
  }
}

function validateFlex2Props(props: Record<string, unknown>): void {
  const cols = props.cols;
  if (cols !== undefined && cols !== null && cols !== '') {
    if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 1 || cols > MAX_GRID_COLS) {
      throw new ApiError(400, `等分弹性布局的列数必须为 1-${MAX_GRID_COLS} 的整数`);
    }
  }
  validateGapProp(props, '等分弹性布局的间距必须为 0-64 的整数');
}

function validateCellProps(props: Record<string, unknown>): void {
  const span = props.span;
  if (span !== undefined && span !== null && span !== '') {
    if (typeof span !== 'number' || !Number.isInteger(span) || span < 1 || span > 24) {
      throw new ApiError(400, '布局单元的占比必须为 1-24 的整数');
    }
  }
}

function validateTypeSpecificRule(
  type: string,
  rule: FormRuleNode,
  props: Record<string, unknown>,
  subject: string,
  ctx: NodeContext,
  rawChildrenInput?: unknown,
): void {
  const rawChildren = Array.isArray(rawChildrenInput) ? rawChildrenInput : [];
  // 子表单/表格表单的 field / title 等已在通用逻辑中校验；此处补充文本/开关/布局叶子归一
  if (type === 'elButton' || type === 'elButtonGroup') {
    if (type === 'elButtonGroup') {
      if (rawChildren.some((child) => child.type !== 'elButton')) {
        throw new ApiError(400, '按钮组（elButtonGroup）内仅支持放置按钮（elButton）');
      }
      return;
    }
    const ruleChildren = rawChildren;
    const label = joinTextChildren(ruleChildren).trim() || textOf(props.label) || textOf(rule.title) || '按钮';
    if (label.length > MAX_RULE_TITLE_LENGTH) {
      throw new ApiError(400, `按钮名称不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
    }
    if (ruleChildren.some((child) => typeof child !== 'string' && typeof child !== 'number' && isPlainObject(child))) {
      throw new ApiError(400, '按钮（elButton）不支持嵌套布局子组件');
    }
    if (props.type !== undefined && props.type !== null && props.type !== '') {
      if (
        typeof props.type !== 'string' ||
        !['default', 'primary', 'success', 'warning', 'danger', 'info', ''].includes(props.type)
      ) {
        throw new ApiError(400, `不支持的按钮样式「${String(props.type)}」`);
      }
    }
    delete props.label;
    if (Object.keys(props).length > 0) {
      rule.props = props;
    } else {
      delete rule.props;
    }
    rule.children = [label];
    return;
  }
  if (type === 'elTag') {
    for (const child of rawChildren) {
      if (typeof child !== 'string' && typeof child !== 'number') {
        throw new ApiError(400, '标签（elTag）的内容必须为字符串');
      }
    }
    const content = joinTextChildren(rawChildren).trim() || textOf(props.content) || textOf(rule.title);
    if (content.length > 200) {
      throw new ApiError(400, '标签内容不能超过 200 个字符');
    }
    const tagType = props.type ?? props.tagType;
    if (tagType !== undefined && tagType !== null && tagType !== '') {
      if (typeof tagType !== 'string' || !['primary', 'success', 'info', 'warning', 'danger'].includes(tagType)) {
        throw new ApiError(400, `不支持的标签类型「${String(tagType)}」`);
      }
      props.type = tagType;
    } else {
      delete props.type;
    }
    delete props.tagType;
    delete props.content;
    if (Object.keys(props).length > 0) {
      rule.props = props;
    } else {
      delete rule.props;
    }
    rule.children = [content];
    return;
  }
  if (type === 'elDivider') {
    for (const child of rawChildren) {
      if (typeof child !== 'string' && typeof child !== 'number') {
        throw new ApiError(400, '分割线（elDivider）的内容必须为字符串');
      }
    }
    const content = joinTextChildren(rawChildren) || textOf(props.content);
    if (content.length > 100) {
      throw new ApiError(400, '分割线文本不能超过 100 个字符');
    }
    delete props.content;
    if (Object.keys(props).length > 0) {
      rule.props = props;
    } else {
      delete rule.props;
    }
    rule.children = content ? [content] : [];
    return;
  }
  if (type === 'fcTitle') {
    const content = textOf(props.title) || joinTextChildren(rawChildren) || '标题';
    if (content.length > 200) {
      throw new ApiError(400, '标题内容不能超过 200 个字符');
    }
    let level = 3;
    const rawLevel = props.level ?? props.size;
    if (rawLevel !== undefined && rawLevel !== null && rawLevel !== '') {
      if (typeof rawLevel !== 'number' || !Number.isInteger(rawLevel) || rawLevel < 2 || rawLevel > 5) {
        throw new ApiError(400, '标题级别必须为 2-5 的整数');
      }
      level = rawLevel;
    }
    delete props.level;
    props.title = content;
    props.size = level;
    rule.props = props;
    delete rule.children;
    return;
  }
  if (type === 'elAlert') {
    if (rawChildren.length > 0) {
      throw new ApiError(400, '提示（elAlert）不支持子节点');
    }
    if (props.type !== undefined && props.type !== null && props.type !== '') {
      if (typeof props.type !== 'string' || !['success', 'info', 'warning', 'error'].includes(props.type)) {
        throw new ApiError(400, `不支持的提示类型「${String(props.type)}」`);
      }
    }
    rule.props = props;
    delete rule.children;
    return;
  }
  if (type === 'elImage') {
    if (rawChildren.length > 0) {
      throw new ApiError(400, '图片（elImage）不支持子节点');
    }
    const src = textOf(props.src);
    if (!src || src.length > 2000 || !/^(https?:\/\/|\/(?!\/)|data:image\/)/.test(src) || !isSafeImageSrc(src)) {
      throw new ApiError(400, '图片地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
    }
    props.src = src;
    if (props.alt !== undefined && props.alt !== null) {
      if (typeof props.alt !== 'string') {
        throw new ApiError(400, '图片说明必须是字符串');
      }
      const alt = props.alt.trim();
      if (alt.length > 100) {
        throw new ApiError(400, '图片说明不能超过 100 个字符');
      }
      if (alt) props.alt = alt;
      else delete props.alt;
    }
    if (props.width !== undefined && props.width !== null) {
      if (typeof props.width !== 'number' || !Number.isFinite(props.width) || props.width < 20 || props.width > 800) {
        throw new ApiError(400, '图片宽度必须为 20-800 的数字');
      }
      props.width = Math.round(props.width);
    }
    rule.props = props;
    return;
  }
  if (type === 'html') {
    let content = '';
    if (
      rule.attrs &&
      typeof rule.attrs === 'object' &&
      typeof (rule.attrs as Record<string, unknown>).innerHTML === 'string'
    ) {
      content = String((rule.attrs as Record<string, unknown>).innerHTML);
    } else if (rawChildrenInput !== undefined && rawChildrenInput !== null) {
      if (!Array.isArray(rawChildrenInput)) {
        throw new ApiError(400, 'HTML 节点内容必须为字符串');
      }
      for (const child of rawChildrenInput) {
        if (typeof child !== 'string' && typeof child !== 'number') {
          throw new ApiError(400, 'HTML 节点内容必须为字符串');
        }
      }
      content = joinTextChildren(rawChildrenInput);
    } else if (props.content !== undefined && props.content !== null) {
      if (typeof props.content !== 'string') {
        throw new ApiError(400, 'HTML 内容必须是字符串');
      }
      content = props.content;
    }
    if (content.length > 20_000) {
      throw new ApiError(400, 'HTML 内容不能超过 20000 个字符');
    }
    delete props.content;
    if (Object.keys(props).length > 0) {
      rule.props = props;
    } else {
      delete rule.props;
    }
    rule.attrs = { innerHTML: content };
    rule.children = [content];
    return;
  }
  if (type === 'lcValue') {
    const label = textOf(props.label) || textOf(rule.title) || '展示值';
    if (label.length > MAX_RULE_TITLE_LENGTH) {
      throw new ApiError(400, '展示值标题不能超过 64 个字符');
    }
    const target = textOf(props.target);
    if (target.length > MAX_RULE_TITLE_LENGTH) {
      throw new ApiError(400, '展示值目标字段不能超过 64 个字符');
    }
    rule.props = { label, target };
    delete rule.children;
    return;
  }
  if (type === 'lcApprovalRecord') {
    const title = textOf(props.title) || '审批记录';
    if (title.length > MAX_RULE_TITLE_LENGTH) {
      throw new ApiError(400, '审批记录标题不能超过 64 个字符');
    }
    rule.props = { title };
    delete rule.children;
    return;
  }
  if (type === 'lcButton') {
    // #62：按钮业务组件支持三种形态（互斥）：
    // ① 内联标准动作按钮（props.action = save/saveDraft/submit/reset）；
    // ② 内联自定义按钮（props.key + 必填名称，点击脚本存 rule on.click 的 $FNX: 函数）；
    // ③ 旧按钮目录引用（props.buttonId，兼容 v2；保存时由 FormService 按目录定义迁移为标准动作或内联自定义按钮）。
    const hasAction = props.action !== undefined && props.action !== null && props.action !== '';
    const hasKey = typeof props.key === 'string' && props.key.trim() !== '';
    const hasButtonId = props.buttonId !== undefined && props.buttonId !== null && props.buttonId !== '';
    const modes = [hasAction, hasKey, hasButtonId].filter(Boolean).length;
    if (modes === 0) {
      throw new ApiError(400, '按钮组件须选择标准动作、填写内联自定义按钮键，或引用已有按钮');
    }
    if (modes > 1) {
      throw new ApiError(400, '按钮组件只能选择一种配置方式（标准动作 / 内联自定义按钮 / 按钮目录引用）');
    }
    for (const key of ['label', 'icon']) {
      if (props[key] !== undefined && props[key] !== null) {
        if (typeof props[key] !== 'string') {
          throw new ApiError(400, `按钮的${key === 'label' ? '名称' : '图标'}必须是字符串`);
        }
        const text = (props[key] as string).trim();
        if (text.length > MAX_RULE_TITLE_LENGTH) {
          throw new ApiError(400, `按钮的${key === 'label' ? '名称' : '图标'}不能超过 ${MAX_RULE_TITLE_LENGTH} 个字符`);
        }
        props[key] = text;
      } else if (key === 'label') {
        props.label = '';
      }
    }
    if (props.buttonStyle !== undefined && props.buttonStyle !== null && props.buttonStyle !== '') {
      if (
        typeof props.buttonStyle !== 'string' ||
        !['default', 'primary', 'success', 'warning', 'danger', 'info'].includes(props.buttonStyle)
      ) {
        throw new ApiError(400, `不支持的按钮样式「${String(props.buttonStyle)}」`);
      }
    }
    if (props.position !== undefined && props.position !== null && props.position !== '') {
      if (typeof props.position !== 'string' || !['formInline', 'formFooter'].includes(props.position)) {
        throw new ApiError(400, `不支持的按钮位置「${String(props.position)}」`);
      }
    }
    if (hasAction) {
      if (!isFormStandardButtonAction(props.action)) {
        throw new ApiError(400, `不支持的按钮动作「${String(props.action)}」`);
      }
      delete props.key;
      delete props.buttonId;
      if (!props.label) {
        props.label = String(props.action);
      }
    } else if (hasKey) {
      const key = String(props.key).trim();
      if (!CUSTOM_BUTTON_KEY_PATTERN.test(key)) {
        throw new ApiError(
          400,
          `按钮键「${key}」格式不正确，须以字母开头，仅含字母/数字/下划线/连字符且不超过 32 个字符`,
        );
      }
      if (!props.label) {
        throw new ApiError(400, `自定义按钮「${key}」名称不能为空`);
      }
      props.key = key;
      if (props.action === null) {
        delete props.action;
      }
      delete props.buttonId;
    } else {
      const id =
        typeof props.buttonId === 'number'
          ? props.buttonId
          : typeof props.buttonId === 'string' && /^\d+$/.test(props.buttonId.trim())
            ? Number(props.buttonId.trim())
            : NaN;
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new ApiError(400, '按钮组件缺少有效的按钮 ID');
      }
      props.buttonId = id;
    }
    rule.props = props;
    delete rule.children;
    return;
  }
  if (CHART_RULE_TYPES[type]) {
    delete rule.children;
    return;
  }
  if (MERMAID_RULE_TYPES[type]) {
    delete rule.children;
    return;
  }
  if (DISPLAY_RULE_TYPES[type]) {
    delete rule.children;
    return;
  }
  if (type === 'group' || type === 'tableForm') {
    delete rule.children;
    return;
  }
  if (type === 'div') {
    return;
  }
  if (
    type === 'subForm' ||
    type === 'fcRow' ||
    type === 'col' ||
    type === 'elTabs' ||
    type === 'elTabPane' ||
    type === 'elCollapse' ||
    type === 'elCollapseItem' ||
    type === 'elCard' ||
    type === 'elButtonGroup' ||
    type === 'fcTable' ||
    type === 'lcStepForm' ||
    type === 'lcStep' ||
    type === 'lcDialog' ||
    type === 'lcDrawer' ||
    type === 'lcFlex' ||
    type === 'lcFlex2' ||
    type === 'lcCell' ||
    type === 'lcInlineForm' ||
    type === 'div'
  ) {
    return;
  }
  // 字段叶子节点（禁止 children）
  if (rawChildren.length > 0) {
    throw new ApiError(400, `${subject}不支持子节点`);
  }
  void ctx;
}

function isSafeImageSrc(src: string): boolean {
  if (/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(src)) {
    return src.length <= 2000;
  }
  return /^https?:\/\/[^\s]+$/.test(src) || /^\/(?!\/)[^\s]*$/.test(src);
}

/** 顶层 rule 引用一致性校验：至少一个字段、列名唯一（重复由 derive 也会报）、control 目标存在 */
function validateRuleReferences(rules: FormRuleNode[]): void {
  const fieldNames = new Set<string>();
  const duplicates: string[] = [];
  const collectFields = (nodes: FormRuleNode[]): void => {
    for (const node of nodes) {
      const type = String(node.type ?? '');
      if (isFieldRuleType(type)) {
        const name = String(node.field ?? '');
        if (fieldNames.has(name)) {
          duplicates.push(name);
        }
        fieldNames.add(name);
        continue;
      }
      if (type === 'subForm') {
        const children = (node.props as Record<string, unknown> | undefined)?.rule;
        if (Array.isArray(children)) {
          collectFields(children as FormRuleNode[]);
        }
      } else if (Array.isArray(node.children)) {
        const children = node.children.filter(isPlainObject) as FormRuleNode[];
        collectFields(children);
      }
    }
  };
  collectFields(rules);
  if (duplicates.length > 0) {
    throw new ApiError(400, `列名「${duplicates[0]}」重复`);
  }
  if (fieldNames.size === 0) {
    throw new ApiError(400, '请至少添加一个字段');
  }
  if (fieldNames.size > 100) {
    throw new ApiError(400, '字段数量不能超过 100 个');
  }
  const checkControls = (nodes: FormRuleNode[]): void => {
    for (const node of nodes) {
      const type = String(node.type ?? '');
      if (isFieldRuleType(type)) {
        const ownField = String(node.field ?? '');
        const label = textOf(node.title) || ownField;
        if (Array.isArray(node.control)) {
          for (const item of node.control as Array<Record<string, unknown>>) {
            const targets = Array.isArray(item.rule) ? (item.rule as string[]) : [];
            for (const target of targets) {
              if (!fieldNames.has(target)) {
                throw new ApiError(400, `字段「${label}」的联动目标字段「${target}」不存在`);
              }
              if (target === ownField) {
                throw new ApiError(400, `字段「${label}」的联动条件不能引用自身`);
              }
            }
          }
        }
        continue;
      }
      if (type === 'subForm') {
        const children = (node.props as Record<string, unknown> | undefined)?.rule;
        if (Array.isArray(children)) {
          checkControls(children as FormRuleNode[]);
        }
      } else if (Array.isArray(node.children)) {
        checkControls(node.children.filter(isPlainObject) as FormRuleNode[]);
      }
    }
  };
  checkControls(rules);
}
