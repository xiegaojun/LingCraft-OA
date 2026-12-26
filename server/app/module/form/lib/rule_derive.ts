import { ApiError } from '../../../lib/api_response.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { FILTER_OPERATORS, isFilterOperator, type FilterOperator } from '../../../lib/condition_value.ts';
import {
  normalizeFields,
  normalizeLayout,
  type FieldCondition,
  type FieldControl,
  type FieldRule,
  type FormField,
  type FormLayoutNode,
} from './schema.ts';
import {
  CHART_RULE_TYPES,
  DISPLAY_RULE_TYPES,
  MERMAID_RULE_TYPES,
  fnxToLegacyScript,
  isFieldRuleType,
  joinTextChildren,
  nativeConditionToOld,
  negateOperator,
  parseControlHandle,
  serializeRuleStyle,
  textOf,
} from './rule_common.ts';
import type { FormRuleNode } from './rule_common.ts';

const CHART_CHILD_KEYS = ['title', 'height', 'showLegend', 'showLabel', 'smooth', 'doughnut'];
const MERMAID_KEYS = ['title', 'content', 'theme'];
const LEGACY_FIELD_EVENT_NAMES = ['change', 'click'] as const;

export interface DerivedRuleSchema {
  fields: FormField[];
  layout: FormLayoutNode[];
}

/** 以规范 rule 为准派生既有 FormField/FormLayoutNode 读模型（复用既有字段/布局校验与受控 DDL 口径） */
export function deriveSchemaFromRule(rule: FormRuleNode[], buttonIds: ReadonlySet<number>): DerivedRuleSchema {
  const builder = new SchemaBuilder();
  const rawLayout = rule.map((node) => builder.layoutNode(node));
  const rawFieldMap = new Map<string, Record<string, unknown>>();
  for (const rawField of builder.rawFields) {
    rawFieldMap.set(String(rawField.name), rawField);
  }
  const controls = collectLegacyControls(rule, new Set(rawFieldMap.keys()));
  for (const [target, control] of controls.entries()) {
    const rawField = rawFieldMap.get(target);
    if (rawField) {
      rawField.control = control;
    }
  }
  const fields = normalizeFields(builder.rawFields);
  const layout = normalizeLayout(rawLayout, fields, buttonIds);
  return { fields, layout };
}

class SchemaBuilder {
  rawFields: Record<string, unknown>[] = [];

  layoutNode(rule: FormRuleNode): Record<string, unknown> {
    const type = String(rule.type ?? '');
    if (isFieldRuleType(type)) {
      const rawField = ruleToLegacyField(rule);
      this.rawFields.push(rawField);
      return { type: 'field', name: rawField.name };
    }
    return ruleToLegacyLayoutNode(rule, (nodes) => this.layoutChildren(nodes));
  }

  layoutChildren(nodes: unknown): Record<string, unknown>[] {
    if (!Array.isArray(nodes)) {
      return [];
    }
    return nodes.filter(isPlainObject).map((node) => this.layoutNode(node as FormRuleNode));
  }
}

function propsOf(rule: FormRuleNode): Record<string, unknown> {
  return isPlainObject(rule.props) ? (rule.props as Record<string, unknown>) : {};
}

function childRulesOf(rule: FormRuleNode): FormRuleNode[] {
  return Array.isArray(rule.children) ? (rule.children.filter(isPlainObject) as FormRuleNode[]) : [];
}

function isRuleRequired(rule: FormRuleNode): boolean {
  const required = rule.$required;
  if (required === true) {
    return true;
  }
  if (typeof required === 'string' && required.trim() !== '') {
    return true;
  }
  if (Array.isArray(rule.validate)) {
    return rule.validate.some((item) => isPlainObject(item) && item.required === true);
  }
  return false;
}

function ruleValidateToFieldRules(raw: unknown, label: string): FieldRule[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const rules: FieldRule[] = [];
  const pushRule = (type: FieldRule['type'], value: FieldRule['value'], message?: string): void => {
    rules.push(message ? { type, value, message } : { type, value });
  };
  for (const item of raw) {
    if (!isPlainObject(item)) {
      continue;
    }
    const message = typeof item.message === 'string' && item.message.trim() ? item.message.trim() : undefined;
    let mode = typeof item.mode === 'string' ? item.mode : '';
    if (!mode) {
      const candidates = [
        'minLen',
        'maxLen',
        'len',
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
      ];
      mode = candidates.find((key) => item[key] !== undefined && item[key] !== null) ?? '';
    }
    if (mode) {
      switch (mode) {
        case 'minLen': {
          const value = numberValue(item.minLen ?? item.minLength);
          if (value !== null && value >= 1) {
            pushRule('minLength', value, message);
          }
          break;
        }
        case 'maxLen': {
          const value = numberValue(item.maxLen ?? item.maxLength);
          if (value !== null && value >= 1) {
            pushRule('maxLength', value, message);
          }
          break;
        }
        case 'len': {
          const value = numberValue(item.len);
          if (value !== null) {
            pushRule('len', value, message);
          }
          break;
        }
        case 'pattern': {
          if (typeof item.pattern === 'string' && item.pattern) {
            pushRule('pattern', item.pattern, message);
          }
          break;
        }
        case 'uppercase':
        case 'lowercase':
        case 'email':
        case 'url':
        case 'ip':
        case 'phone':
        case 'positive':
        case 'negative':
        case 'integer':
        case 'number':
          if (item[mode] !== false) {
            pushRule(mode, true, message);
          }
          break;
        case 'min':
        case 'max': {
          const value = numberValue(item[mode]);
          if (value !== null) {
            pushRule(mode, value, message);
          }
          break;
        }
        default:
          break;
      }
      continue;
    }
    // 兼容 async-validator 风格（无 mode/adapter）：type / min / max / len / pattern / 布尔标记
    if (typeof item.type === 'string') {
      switch (item.type) {
        case 'email':
          pushRule('email', true, message);
          break;
        case 'url':
          pushRule('url', true, message);
          break;
        case 'number':
          pushRule('number', true, message);
          break;
        case 'integer':
          pushRule('integer', true, message);
          break;
        case 'float':
          pushRule('float', true, message);
          break;
        case 'array':
          pushRule('array', true, message);
          break;
        case 'string':
          pushRule('string', true, message);
          break;
        default:
          break;
      }
    }
    const minLength = numberValue(item.minLength ?? item.minLen);
    if (minLength !== null && minLength >= 1) {
      pushRule('minLength', minLength, message);
    }
    const maxLength = numberValue(item.maxLength ?? item.maxLen);
    if (maxLength !== null && maxLength >= 1) {
      pushRule('maxLength', maxLength, message);
    }
    const len = numberValue(item.len);
    if (len !== null) {
      pushRule('len', len, message);
    }
    const min = numberValue(item.min);
    if (min !== null) {
      pushRule('min', min, message);
    }
    const max = numberValue(item.max);
    if (max !== null) {
      pushRule('max', max, message);
    }
    if (typeof item.pattern === 'string' && item.pattern) {
      pushRule('pattern', item.pattern, message);
    }
    for (const flag of [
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
    ] as const) {
      if (item[flag] === true) {
        pushRule(flag, true, message);
      }
    }
    if (item.whitespace === true) {
      pushRule('whitespace', true, message);
    }
  }
  void label;
  return rules;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function convertRuleDefaultValue(raw: unknown, type: string): unknown {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (type === 'switch') {
    if (typeof raw === 'boolean') {
      return raw;
    }
    if (typeof raw === 'string') {
      const text = raw.trim().toLowerCase();
      if (text === '') return undefined;
      if (text === 'true' || text === '1') return true;
      if (text === 'false' || text === '0') return false;
    }
    return raw;
  }
  if (type === 'number') {
    if (typeof raw === 'number') {
      return raw;
    }
    if (typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim())) {
      return Number(raw.trim());
    }
    return raw;
  }
  if (type === 'checkbox' || type === 'multiSelect') {
    if (Array.isArray(raw)) {
      return raw.map((item) => String(item).trim()).filter((item) => item !== '');
    }
    if (typeof raw === 'string') {
      return raw
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter((item) => item !== '');
    }
    return raw;
  }
  return raw;
}

function flattenTreeOptions(raw: unknown, valueKey: 'value' | 'key'): Array<{ label: string; value: string }> {
  const options: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>();
  const walk = (items: unknown, depth: number): void => {
    if (!Array.isArray(items) || depth > 6) {
      return;
    }
    for (const item of items) {
      if (!isPlainObject(item)) {
        continue;
      }
      const label = textOf(item.label ?? item.title ?? item.name);
      const rawValue = item[valueKey] ?? item.value ?? item.key ?? item.id ?? label;
      const value = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
      if (value && !seen.has(value)) {
        seen.add(value);
        options.push({ label: label || value, value });
      }
      if (Array.isArray(item.children)) {
        walk(item.children, depth + 1);
      }
    }
  };
  walk(raw, 0);
  return options;
}

function ruleToSubFieldRaw(
  rule: FormRuleNode,
  options?: { columnRequired?: boolean; columnLabel?: string },
): Record<string, unknown> {
  const type = String(rule.type ?? '');
  const props = propsOf(rule);
  let legacyType: string;
  let needOptions = false;
  switch (type) {
    case 'input':
      if (props.type === 'password') {
        throw new ApiError(400, '子表单/表格表单列内不支持密码框');
      }
      legacyType = 'input';
      break;
    case 'textarea':
      legacyType = 'textarea';
      break;
    case 'inputNumber':
      legacyType = 'number';
      break;
    case 'datePicker': {
      const dateType = typeof props.type === 'string' ? props.type : 'date';
      if (dateType === 'datetime') {
        legacyType = 'datetime';
      } else if (dateType === 'date') {
        legacyType = 'date';
      } else {
        throw new ApiError(400, '子表单/表格表单列内日期字段仅支持日期或日期时间');
      }
      break;
    }
    case 'radio':
      legacyType = 'radio';
      needOptions = true;
      break;
    case 'checkbox':
      legacyType = 'checkbox';
      needOptions = true;
      break;
    case 'select':
      legacyType = props.multiple === true ? 'multiSelect' : 'select';
      needOptions = true;
      break;
    case 'switch':
      legacyType = 'switch';
      break;
    default:
      throw new ApiError(400, `子表单/表格表单列内不支持组件类型「${type}」`);
  }
  const field = String(rule.field ?? '');
  const label = textOf(rule.title) || options?.columnLabel || field;
  const result: Record<string, unknown> = {
    name: field,
    label,
    type: legacyType,
    required: isRuleRequired(rule) || options?.columnRequired === true,
    options: [],
  };
  if (needOptions && Array.isArray(rule.options)) {
    result.options = (rule.options as Array<Record<string, unknown>>).map((option) => ({
      label: String(option.label ?? ''),
      value: String(option.value ?? ''),
    }));
  }
  return result;
}

function ruleToLegacyField(rule: FormRuleNode): Record<string, unknown> {
  const type = String(rule.type ?? '');
  const props = propsOf(rule);
  const label = textOf(rule.title);
  const name = String(rule.field ?? '');
  let legacyType: string;
  let options: Array<{ label: string; value: string }> = [];
  let extra: Record<string, unknown> = {};

  switch (type) {
    case 'input':
      legacyType = props.type === 'password' ? 'password' : 'input';
      break;
    case 'textarea':
      legacyType = 'textarea';
      break;
    case 'inputNumber':
      legacyType = 'number';
      break;
    case 'rate':
      legacyType = 'rate';
      break;
    case 'slider':
      legacyType = 'slider';
      break;
    case 'colorPicker':
      legacyType = 'colorPicker';
      break;
    case 'datePicker': {
      const dateType = props.type;
      if (dateType === 'datetime') {
        legacyType = 'datetime';
      } else if (dateType === 'daterange' || dateType === 'datetimerange') {
        legacyType = 'dateRange';
      } else {
        legacyType = 'date';
      }
      break;
    }
    case 'timePicker':
      legacyType = props.isRange === true ? 'timeRange' : 'time';
      break;
    case 'radio':
    case 'checkbox':
      legacyType = type;
      options = flatOptionsOf(rule);
      break;
    case 'select':
      legacyType = props.multiple === true ? 'multiSelect' : 'select';
      options = flatOptionsOf(rule);
      break;
    case 'cascader':
      legacyType = 'cascader';
      options = flattenTreeOptions(props.options, 'value');
      break;
    case 'upload':
      legacyType = 'upload';
      break;
    case 'elTransfer':
      legacyType = 'transfer';
      options = flattenTreeOptions(props.data, 'key');
      break;
    case 'tree':
      legacyType = 'tree';
      options = flattenTreeOptions(props.data, 'value');
      break;
    case 'elTreeSelect':
      legacyType = 'treeSelect';
      options = flattenTreeOptions(props.data, 'value');
      break;
    case 'fcEditor':
      legacyType = 'richText';
      break;
    case 'signaturePad':
      legacyType = 'signaturePad';
      break;
    case 'switch':
      legacyType = 'switch';
      break;
    case 'group': {
      legacyType = 'subform';
      const subRules = Array.isArray(props.rule) ? (props.rule.filter(isPlainObject) as FormRuleNode[]) : [];
      extra = { subFields: subRules.map((child) => ruleToSubFieldRaw(child)) };
      break;
    }
    case 'tableForm': {
      legacyType = 'tableForm';
      const columns = Array.isArray(props.columns)
        ? (props.columns.filter(isPlainObject) as Array<Record<string, unknown>>)
        : [];
      const subFields: Record<string, unknown>[] = [];
      for (const column of columns) {
        const colRules = Array.isArray(column.rule) ? (column.rule.filter(isPlainObject) as FormRuleNode[]) : [];
        for (const child of colRules) {
          subFields.push(
            ruleToSubFieldRaw(child, {
              columnRequired: column.required === true,
              columnLabel: textOf(column.label),
            }),
          );
        }
      }
      extra = { subFields, rowConfig: rowConfigFromProps(props) };
      break;
    }
    case 'lcUserSelect':
      legacyType = 'userSelect';
      break;
    case 'lcDeptSelect':
      legacyType = 'deptSelect';
      break;
    case 'lcUserPicker':
    case 'lcDeptPicker': {
      legacyType = type === 'lcUserPicker' ? 'userPicker' : 'deptPicker';
      extra = { multiple: props.multiple === true };
      if (Array.isArray(props.carryOver)) {
        extra.carryOver = props.carryOver;
      }
      break;
    }
    case 'lcRolePicker':
      legacyType = 'rolePicker';
      // 角色默认多选，可显式配置为单选
      extra = { multiple: props.multiple !== false };
      if (Array.isArray(props.carryOver)) {
        extra.carryOver = props.carryOver;
      }
      break;
    case 'lcRelation':
      legacyType = 'relation';
      extra = { targetFormId: props.targetFormId };
      break;
    case 'lcSerial':
      legacyType = 'serial';
      extra = { serialPrefix: props.serialPrefix ?? '' };
      break;
    case 'lcHidden':
      legacyType = 'hidden';
      break;
    case 'lcMention':
      legacyType = 'mention';
      options = flatOptionsOf(rule);
      break;
    case 'lcSegmented':
      legacyType = 'segmented';
      options = flatOptionsOf(rule);
      break;
    case 'lcId':
      legacyType = 'autoId';
      extra = { serialPrefix: props.serialPrefix ?? props.prefix ?? '' };
      break;
    case 'lcCity':
      legacyType = 'city';
      break;
    case 'lcTdtMap':
      legacyType = 'tdtMap';
      break;
    case 'lcDataSelect':
      legacyType = 'dataSelect';
      options = flatOptionsOf(rule);
      extra = { multiple: props.multiple === true };
      break;
    case 'lcDataTable':
      legacyType = 'dataTable';
      extra = { tableConfig: tableConfigFromProps(props) };
      break;
    case 'lcVxeDataTable':
      legacyType = 'vxeTable';
      extra = { tableConfig: tableConfigFromProps(props) };
      break;
    case 'lcNestedTableForm':
    case 'lcNestedSubTableForm':
    case 'lcInfiniteTableForm': {
      legacyType =
        type === 'lcNestedTableForm'
          ? 'nestedTableForm'
          : type === 'lcNestedSubTableForm'
            ? 'nestedSubTableForm'
            : 'infiniteTableForm';
      extra = {
        subFields: props.subFields,
        rowConfig: props.rowConfig ?? rowConfigFromProps(props),
      };
      if (legacyType !== 'infiniteTableForm') {
        extra.nestedSubFields = props.nestedSubFields;
      }
      break;
    }
    default:
      throw new ApiError(400, `不支持的字段组件类型「${type}」`);
  }

  const field: Record<string, unknown> = {
    name,
    label,
    type: legacyType,
    required: isRuleRequired(rule),
    placeholder: typeof props.placeholder === 'string' ? props.placeholder : '',
    options,
    hidden: props.lcHidden === true,
    ...extra,
  };

  if (Object.prototype.hasOwnProperty.call(rule, 'value') && rule.value !== null && rule.value !== undefined) {
    const converted = convertRuleDefaultValue(rule.value, legacyType);
    if (converted !== undefined) {
      field.defaultValue = converted;
    }
  }
  if (typeof props.lcComputed === 'string' && props.lcComputed) {
    field.computed = props.lcComputed;
  }
  if (isPlainObject(props.lcProps)) {
    field.props = props.lcProps;
  }
  const rules = ruleValidateToFieldRules(rule.validate, label);
  if (rules.length > 0) {
    field.rules = rules;
  }
  const style = legacyStyleOf(rule);
  if (style) {
    field.style = style;
  }
  const events = legacyFieldEventsOf(rule);
  if (events) {
    field.events = events;
  }
  return field;
}

function flatOptionsOf(rule: FormRuleNode): Array<{ label: string; value: string }> {
  if (!Array.isArray(rule.options)) {
    return [];
  }
  return (rule.options as Array<Record<string, unknown>>).map((option) => ({
    label: String(option.label ?? ''),
    value: String(option.value ?? ''),
  }));
}

function legacyStyleOf(rule: FormRuleNode): Record<string, string> | undefined {
  const style: Record<string, string> = {};
  if (isPlainObject(rule.style) && Object.keys(rule.style).length > 0) {
    style.style = serializeRuleStyle(rule.style as Record<string, string | number>);
  }
  if (typeof rule.class === 'string' && rule.class) {
    style.className = rule.class;
  }
  if (typeof rule.id === 'string' && rule.id) {
    style.id = rule.id;
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

function legacyFieldEventsOf(rule: FormRuleNode): Record<string, string> | undefined {
  const on = rule.on;
  if (!isPlainObject(on)) {
    return undefined;
  }
  const events: Record<string, string> = {};
  for (const name of LEGACY_FIELD_EVENT_NAMES) {
    const value = on[name];
    if (typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'))) {
      const script = fnxToLegacyScript(value as string | string[]);
      if (script.trim() !== '') {
        events[name] = script;
      }
    }
  }
  return Object.keys(events).length > 0 ? events : undefined;
}

function rowConfigFromProps(props: Record<string, unknown>): Record<string, unknown> {
  if (isPlainObject(props.rowConfig)) {
    return props.rowConfig as Record<string, unknown>;
  }
  const rawMin = props.min ?? props.minRows ?? 0;
  const rawMax = props.max ?? props.maxRows;
  return {
    minRows: rawMin,
    maxRows: rawMax === 0 || rawMax === '' || rawMax === undefined ? null : rawMax,
    showRowNumber: props.showIndex ?? props.showRowNumber ?? true,
    copyable: props.copyable === true,
  };
}

function parseJsonPropValue(raw: unknown, subject: string, fallback: unknown): unknown {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return fallback;
  }
  if (typeof raw !== 'string') {
    return raw;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError(400, `${subject} JSON 格式不正确`);
  }
}

function tableConfigFromProps(props: Record<string, unknown>): unknown {
  if (isPlainObject(props.tableConfig)) {
    return props.tableConfig;
  }
  const columns = parseJsonPropValue(props.tableColumns, '数据表格的列配置', []);
  const rows = parseJsonPropValue(props.tableRows, '数据表格的静态数据', []);
  return {
    columns,
    rows,
    fetchUrl: props.fetchUrl ?? '',
    pageSize: props.pageSize ?? 10,
    selectable: props.selectable ?? 'multi',
    rowKey: props.rowKey ?? '',
    tree: props.tree === true,
  };
}

/* ------------------------------- 旧联动派生 ------------------------------- */

interface DirectControlEntry {
  kind: 'show' | 'disable';
  field: string;
  operator: FilterOperator;
  value?: unknown;
}

interface HandleControlGroup {
  kind: 'show' | 'disable';
  logic: 'and' | 'or';
  conditions: Record<string, unknown>[];
}

function collectLegacyControls(rules: FormRuleNode[], fieldNames: Set<string>): Map<string, FieldControl> {
  const direct = new Map<string, DirectControlEntry[]>();
  const handles = new Map<string, HandleControlGroup[]>();

  const pushMap = <T>(map: Map<string, T[]>, key: string, value: T): void => {
    const list = map.get(key);
    if (list) {
      list.push(value);
    } else {
      map.set(key, [value]);
    }
  };

  const walk = (nodes: FormRuleNode[]): void => {
    for (const node of nodes) {
      const type = String(node.type ?? '');
      if (type === 'subForm') {
        const children = propsOf(node).rule;
        if (Array.isArray(children)) {
          walk(children.filter(isPlainObject) as FormRuleNode[]);
        }
        continue;
      }
      if (Array.isArray(node.children)) {
        walk(node.children.filter(isPlainObject) as FormRuleNode[]);
      }
      if (!isFieldRuleType(type) || !Array.isArray(node.control)) {
        continue;
      }
      const controllingField = String(node.field ?? '');
      for (const rawItem of node.control) {
        if (!isPlainObject(rawItem)) {
          continue;
        }
        const item = rawItem as Record<string, unknown>;
        const targets = Array.isArray(item.rule)
          ? (item.rule as unknown[]).filter((target): target is string => typeof target === 'string')
          : [];
        if (targets.length === 0) {
          continue;
        }
        if (typeof item.handle === 'string') {
          const parsed = parseControlHandle(item.handle);
          if (!parsed) {
            // 非本模块生成的原生 $FNX handle 无法还原为 v2 条件组：保留在 rule 中，由 v3 运行时执行
            continue;
          }
          const conditions = parsed.conditions.filter(isPlainObject);
          for (const target of targets) {
            pushMap(handles, target, { kind: parsed.kind, logic: parsed.logic, conditions });
          }
          continue;
        }
        const method = typeof item.method === 'string' ? item.method : '';
        const kind: 'show' | 'disable' = method === 'disabled' || method === 'enabled' ? 'disable' : 'show';
        let mapped = nativeConditionToOld(item.condition, item.value);
        if (!mapped) {
          continue;
        }
        if (kind === 'disable') {
          const negated = negateOperator(mapped.operator);
          if (!negated) {
            continue;
          }
          mapped = { operator: negated, value: mapped.value };
        }
        if (!fieldNames.has(controllingField)) {
          continue;
        }
        const entry: DirectControlEntry = {
          kind,
          field: controllingField,
          operator: mapped.operator,
        };
        if (mapped.operator !== 'isNull' && mapped.operator !== 'notNull' && mapped.value !== undefined) {
          entry.value = mapped.value;
        }
        for (const target of targets) {
          pushMap(direct, target, entry);
        }
      }
    }
  };
  walk(rules);

  const result = new Map<string, FieldControl>();
  for (const target of fieldNames) {
    const control: FieldControl = {};
    for (const kind of ['show', 'disable'] as const) {
      const handleGroups = (handles.get(target) ?? []).filter((group) => group.kind === kind);
      const directEntries = (direct.get(target) ?? []).filter((entry) => entry.kind === kind);
      if (handleGroups.length > 0) {
        const group = handleGroups[0];
        const conditions = sanitizeControlConditions(group.conditions, group.logic);
        if (conditions.length > 0) {
          control[kind] = { logic: group.logic, conditions };
        }
        continue;
      }
      if (directEntries.length === 1) {
        const entry = directEntries[0];
        const condition: FieldCondition = { field: entry.field, operator: entry.operator };
        if (entry.value !== undefined) {
          condition.value = entry.value;
        }
        control[kind] = { logic: 'and', conditions: [condition] };
      } else if (directEntries.length > 1) {
        const conditions: FieldCondition[] = directEntries.map((entry) => {
          const condition: FieldCondition = { field: entry.field, operator: entry.operator };
          if (entry.value !== undefined) {
            condition.value = entry.value;
          }
          return condition;
        });
        control[kind] = { logic: 'or', conditions };
      }
    }
    if (Object.keys(control).length > 0) {
      result.set(target, control);
    }
  }
  return result;
}

function sanitizeControlConditions(rawConditions: Record<string, unknown>[], logic: 'and' | 'or'): FieldCondition[] {
  const conditions: FieldCondition[] = [];
  for (const item of rawConditions) {
    const field = typeof item.field === 'string' ? item.field.trim() : '';
    const operator = item.operator;
    if (!field || typeof operator !== 'string' || !isFilterOperator(operator)) {
      continue;
    }
    if (!(FILTER_OPERATORS as readonly string[]).includes(operator)) {
      continue;
    }
    const condition: FieldCondition = { field, operator };
    if (item.value !== undefined) {
      condition.value = item.value;
    }
    conditions.push(condition);
  }
  void logic;
  return conditions;
}

/* ------------------------------- 布局节点派生 ------------------------------- */

function ruleToLegacyLayoutNode(
  rule: FormRuleNode,
  childrenOf: (nodes: unknown) => Record<string, unknown>[],
): Record<string, unknown> {
  const type = String(rule.type ?? '');
  const props = propsOf(rule);
  const title = textOf(rule.title);
  const children = childRulesOf(rule);

  switch (type) {
    case 'subForm':
      return {
        type: 'group',
        title: textOf(props.title) || title || '',
        children: childrenOf(props.rule),
      };
    case 'elCard':
      return {
        type: 'group',
        title: textOf(props.header) || title || '',
        children: childrenOf(rule.children),
      };
    case 'fcRow': {
      const cols = children.filter((child) => String(child.type) === 'col');
      return {
        type: 'grid',
        cols: cols.length,
        cells: cols.map((col) => childrenOf(col.children)),
      };
    }
    case 'elTabs':
      return {
        type: 'tabs',
        tabs: children.map((pane, index) => ({
          label: textOf(propsOf(pane).label) || textOf(pane.title) || `标签${index + 1}`,
          children: childrenOf(pane.children),
        })),
      };
    case 'elCollapse':
      return {
        type: 'collapse',
        items: children.map((item, index) => ({
          title: textOf(propsOf(item).title) || textOf(item.title) || `面板${index + 1}`,
          children: childrenOf(item.children),
        })),
      };
    case 'fcTable': {
      const tableRule = isPlainObject(props.rule) ? (props.rule as Record<string, unknown>) : {};
      const cols = typeof tableRule.col === 'number' ? tableRule.col : 1;
      const rows = typeof tableRule.row === 'number' ? tableRule.row : 1;
      const bySlot = new Map<string, FormRuleNode>();
      for (const child of children) {
        const slot = typeof child.slot === 'string' ? child.slot.trim() : '';
        if (slot) {
          bySlot.set(slot, child);
        }
      }
      const cells: Record<string, unknown>[] = [];
      for (let r = 1; r <= rows; r += 1) {
        for (let c = 1; c <= cols; c += 1) {
          const child = bySlot.get(`${r}:${c}`);
          if (child) {
            cells.push(...childrenOf([child]));
          }
        }
      }
      return { type: 'table', cols, cells };
    }
    case 'lcFlex':
      return {
        type: 'flex',
        direction: props.direction ?? 'row',
        justify: props.justify ?? 'start',
        align: props.align ?? 'stretch',
        wrap: props.wrap ?? true,
        gap: props.gap ?? 12,
        children: childrenOf(rule.children),
      };
    case 'lcFlex2':
      return {
        type: 'flex2',
        cols: props.cols ?? 2,
        gap: props.gap ?? 12,
        children: childrenOf(rule.children),
      };
    case 'lcCell':
      return {
        type: 'cell',
        span: props.span ?? 12,
        children: childrenOf(rule.children),
      };
    case 'lcInlineForm':
      return {
        type: 'inlineForm',
        gap: props.gap ?? 12,
        children: childrenOf(rule.children),
      };
    case 'lcStepForm':
      return {
        type: 'steps',
        steps: children.map((step, index) => ({
          title: textOf(propsOf(step).title) || textOf(step.title) || `步骤${index + 1}`,
          children: childrenOf(step.children),
        })),
      };
    case 'lcDialog':
      return {
        type: 'dialog',
        title: title || textOf(props.title) || '弹窗',
        children: childrenOf(rule.children),
      };
    case 'lcDrawer':
      return {
        type: 'drawer',
        title: title || textOf(props.title) || '抽屉',
        children: childrenOf(rule.children),
      };
    case 'lcValue':
      return {
        type: 'value',
        label: textOf(props.label) || title || '展示值',
        target: textOf(props.target),
      };
    case 'div': {
      const tag = String(rule._fc_drag_tag ?? '');
      if (tag === 'space') {
        return { type: 'space', size: spaceSizeFromStyle(rule.style) };
      }
      return {
        type: 'text',
        content: joinTextChildren(rule.children) || textOf(props.content),
      };
    }
    case 'fcTitle':
      return {
        type: 'title',
        content: textOf(props.title) || joinTextChildren(rule.children) || '标题',
        level: props.level ?? props.size ?? 3,
      };
    case 'elDivider':
      return {
        type: 'divider',
        content: joinTextChildren(rule.children) || textOf(props.content),
      };
    case 'elAlert':
      return {
        type: 'alert',
        title: textOf(props.title) || title || '提示',
        description: textOf(props.description),
        alertType: props.type ?? 'info',
      };
    case 'html': {
      const attrs = isPlainObject(rule.attrs) ? (rule.attrs as Record<string, unknown>) : {};
      const content =
        typeof attrs.innerHTML === 'string'
          ? attrs.innerHTML
          : joinTextChildren(rule.children) || textOf(props.content);
      return { type: 'html', content };
    }
    case 'elTag':
      return {
        type: 'tag',
        content: joinTextChildren(rule.children).trim() || textOf(props.content) || title,
        tagType: props.type ?? 'primary',
      };
    case 'elImage':
      return {
        type: 'image',
        src: textOf(props.src),
        alt: textOf(props.alt),
        width: imageWidthOf(props, rule.style),
      };
    case 'elButton':
      return { type: 'auxButton', ...auxButtonFromRule(rule) };
    case 'elButtonGroup':
      return {
        type: 'auxButtonGroup',
        buttons: children.map((child) => auxButtonFromRule(child)),
      };
    case 'lcApprovalRecord':
      return {
        type: 'approvalRecord',
        title: textOf(props.title) || title || '审批记录',
      };
    case 'lcButton': {
      const events = clickEventsOf(rule);
      const node: Record<string, unknown> = {
        type: 'button',
        buttonId: typeof props.buttonId === 'number' ? props.buttonId : 0,
        label: textOf(props.label) || title,
        icon: textOf(props.icon),
        buttonStyle: props.buttonStyle ?? 'default',
        position: props.position ?? 'formInline',
      };
      if (typeof props.action === 'string' && props.action !== '') {
        node.action = props.action;
      } else if (typeof props.key === 'string' && props.key !== '') {
        node.key = props.key;
      }
      if (events) {
        node.events = events;
      }
      return node;
    }
    default:
      if (CHART_RULE_TYPES[type]) {
        return chartNodeFromRule(type, rule);
      }
      if (MERMAID_RULE_TYPES[type]) {
        return mermaidNodeFromRule(type, rule);
      }
      if (DISPLAY_RULE_TYPES[type]) {
        return displayNodeFromRule(type, rule);
      }
      throw new ApiError(400, `不支持的组件类型「${type || '未知'}」`);
  }
}

function spaceSizeFromStyle(rawStyle: unknown): number {
  if (!isPlainObject(rawStyle)) {
    return 20;
  }
  const height = rawStyle.height;
  if (typeof height === 'number' && Number.isInteger(height)) {
    return height;
  }
  if (typeof height === 'string') {
    const matched = /^(\d+)(px)?$/.exec(height.trim());
    if (matched) {
      return Number(matched[1]);
    }
  }
  return 20;
}

function imageWidthOf(props: Record<string, unknown>, rawStyle: unknown): number {
  if (typeof props.width === 'number' && Number.isFinite(props.width)) {
    return Math.round(props.width);
  }
  if (isPlainObject(rawStyle) && rawStyle.width !== undefined) {
    const width = rawStyle.width;
    if (typeof width === 'number' && Number.isFinite(width)) {
      return Math.round(width);
    }
    if (typeof width === 'string') {
      const matched = /^(\d+)(px)?$/.exec(width.trim());
      if (matched) {
        return Number(matched[1]);
      }
    }
  }
  return 100;
}

function clickEventsOf(rule: FormRuleNode): Record<string, string> | undefined {
  const on = rule.on;
  if (!isPlainObject(on)) {
    return undefined;
  }
  const click = on.click;
  if (typeof click === 'string' || (Array.isArray(click) && click.every((item) => typeof item === 'string'))) {
    const script = fnxToLegacyScript(click as string | string[]);
    if (script.trim() !== '') {
      return { click: script };
    }
  }
  return undefined;
}

function auxButtonFromRule(rule: FormRuleNode): Record<string, unknown> {
  const props = propsOf(rule);
  const rawStyle = props.type ?? props.buttonStyle;
  const buttonStyle =
    typeof rawStyle === 'string' && rawStyle !== '' ? rawStyle : typeof rawStyle === 'string' ? 'default' : 'default';
  const label = joinTextChildren(rule.children).trim() || textOf(props.label) || textOf(rule.title) || '按钮';
  const result: Record<string, unknown> = { label, buttonStyle: buttonStyle || 'default' };
  const events = clickEventsOf(rule);
  if (events) {
    result.events = events;
  }
  return result;
}

function chartNodeFromRule(type: string, rule: FormRuleNode): Record<string, unknown> {
  const props = propsOf(rule);
  const chartType = CHART_RULE_TYPES[type];
  const rawData = parseJsonPropValue(props.chartData ?? props.data, '图表数据', undefined);
  if (rawData === undefined) {
    throw new ApiError(400, '图表缺少数据配置（chartData 需为 JSON 对象）');
  }
  const node: Record<string, unknown> = { type: 'chart', chartType, data: rawData };
  for (const key of CHART_CHILD_KEYS) {
    if (props[key] !== undefined && props[key] !== null) {
      node[key] = props[key];
    }
  }
  return node;
}

function mermaidNodeFromRule(type: string, rule: FormRuleNode): Record<string, unknown> {
  const props = propsOf(rule);
  const diagramType = MERMAID_RULE_TYPES[type];
  const config = parseJsonPropValue(props.mermaidConfig ?? props.config, 'Mermaid 图表配置', {});
  const node: Record<string, unknown> = { type: 'mermaid', diagramType, config };
  for (const key of MERMAID_KEYS) {
    if (props[key] !== undefined && props[key] !== null) {
      node[key] = props[key];
    }
  }
  return node;
}

function displayNodeFromRule(type: string, rule: FormRuleNode): Record<string, unknown> {
  const props = propsOf(rule);
  const kind = DISPLAY_RULE_TYPES[type];
  const node: Record<string, unknown> = { type: kind };
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (kind === 'descriptions') {
      if (key === 'descriptionsItems') {
        node.items = parseJsonPropValue(value, '描述列表的描述项', []);
        continue;
      }
      if (key === 'items') {
        continue;
      }
    }
    if (kind === 'dropdown') {
      if (key === 'dropdownItems') {
        node.items = parseDropdownItemsForLegacy(value);
        continue;
      }
      if (key === 'items') {
        continue;
      }
    }
    if (kind === 'mermaidConfig' || key === 'lcBizType') {
      continue;
    }
    node[key] = value;
  }
  return node;
}

function parseDropdownItemsForLegacy(raw: unknown): Record<string, unknown>[] {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw) as unknown;
    } catch {
      throw new ApiError(400, '下拉菜单的菜单项 JSON 格式不正确');
    }
  }
  if (!Array.isArray(data)) {
    throw new ApiError(400, '下拉菜单至少需要一个菜单项');
  }
  return data.map((item) => {
    if (!isPlainObject(item)) {
      throw new ApiError(400, '下拉菜单菜单项格式错误');
    }
    const result: Record<string, unknown> = {
      label: textOf(item.label) || '菜单项',
      value: textOf(item.value),
      disabled: item.disabled === true,
    };
    if (isPlainObject(item.events) && typeof item.events.click === 'string' && item.events.click.trim() !== '') {
      result.events = { click: fnxToLegacyScript(item.events.click) };
    }
    return result;
  });
}
