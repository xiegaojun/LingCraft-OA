import type { FormField, FormRuleNode } from '@/types/api';

/** 统一 15 种条件运算符（与视图筛选/流程条件/服务端 condition_value 一致） */
export const FIELD_OPERATOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'eq', label: '等于' },
  { value: 'ne', label: '不等于' },
  { value: 'contains', label: '包含' },
  { value: 'notContains', label: '不包含' },
  { value: 'startsWith', label: '开头是' },
  { value: 'endsWith', label: '结尾是' },
  { value: 'gt', label: '大于' },
  { value: 'gte', label: '大于等于' },
  { value: 'lt', label: '小于' },
  { value: 'lte', label: '小于等于' },
  { value: 'between', label: '介于' },
  { value: 'isNull', label: '为空' },
  { value: 'notNull', label: '不为空' },
  { value: 'in', label: '属于' },
  { value: 'notIn', label: '不属于' },
];

export interface RuntimeCondition {
  field: string;
  operator: string;
  value?: unknown;
}

export interface RuntimeConditionGroup {
  logic: 'and' | 'or';
  conditions: RuntimeCondition[];
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function scalarEquals(left: unknown, right: unknown): boolean {
  const leftNum = numeric(left);
  const rightNum = numeric(right);
  if (leftNum !== null && rightNum !== null) return leftNum === rightNum;
  if (typeof left === 'boolean' || typeof right === 'boolean') return Boolean(left) === Boolean(right);
  if (Array.isArray(left) || Array.isArray(right)) {
    return JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
  }
  return String(left ?? '') === String(right ?? '');
}

function compareOrder(left: unknown, right: unknown): number | null {
  const leftNum = numeric(left);
  const rightNum = numeric(right);
  if (leftNum !== null && rightNum !== null) return leftNum - rightNum;
  if (isEmpty(left) || isEmpty(right)) return null;
  return String(left).localeCompare(String(right));
}

/** 按统一运算符语义判断单个条件是否成立（运行时表单值） */
export function evaluateCondition(condition: RuntimeCondition, values: Record<string, unknown>): boolean {
  const actual = values[condition.field];
  const expected = condition.value;
  switch (condition.operator) {
    case 'eq':
      return !isEmpty(actual) && scalarEquals(actual, expected);
    case 'ne':
      return isEmpty(actual) ? !isEmpty(expected) : !scalarEquals(actual, expected);
    case 'contains':
      if (Array.isArray(actual)) return actual.some((item) => scalarEquals(item, expected));
      if (Array.isArray(expected)) return expected.some((item) => scalarEquals(actual, item));
      return String(actual ?? '').includes(String(expected ?? ''));
    case 'notContains':
      if (Array.isArray(actual)) return !actual.some((item) => scalarEquals(item, expected));
      if (Array.isArray(expected)) return !expected.some((item) => scalarEquals(actual, item));
      return !String(actual ?? '').includes(String(expected ?? ''));
    case 'startsWith':
      return !isEmpty(actual) && String(actual).startsWith(String(expected ?? ''));
    case 'endsWith':
      return !isEmpty(actual) && String(actual).endsWith(String(expected ?? ''));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const diff = compareOrder(actual, expected);
      if (diff === null) return false;
      if (condition.operator === 'gt') return diff > 0;
      if (condition.operator === 'gte') return diff >= 0;
      if (condition.operator === 'lt') return diff < 0;
      return diff <= 0;
    }
    case 'between': {
      if (!Array.isArray(expected) || expected.length !== 2) return false;
      const low = compareOrder(actual, expected[0]);
      const high = compareOrder(actual, expected[1]);
      return low !== null && high !== null && low >= 0 && high <= 0;
    }
    case 'isNull':
      return isEmpty(actual);
    case 'notNull':
      return !isEmpty(actual);
    case 'in':
      return Array.isArray(expected) ? expected.some((item) => scalarEquals(actual, item)) : false;
    case 'notIn':
      return Array.isArray(expected) ? !expected.some((item) => scalarEquals(actual, item)) : true;
    default:
      return false;
  }
}

export function evaluateConditionGroup(group: RuntimeConditionGroup, values: Record<string, unknown>): boolean {
  if (!group.conditions || group.conditions.length === 0) return true;
  if (group.logic === 'or') {
    return group.conditions.some((condition) => evaluateCondition(condition, values));
  }
  return group.conditions.every((condition) => evaluateCondition(condition, values));
}

/** 联动显隐：hide 满足时隐藏/否则显示；show 满足时显示/否则隐藏（未配置视为显示） */
export function isFieldHiddenByControl(field: FormField, values: Record<string, unknown>): boolean {
  const control = field.control;
  if (!control) return false;
  if (control.hide) return evaluateConditionGroup(control.hide, values);
  if (control.show) return !evaluateConditionGroup(control.show, values);
  return false;
}

/* ------------------------- 组件联动统一执行器（ADR-0023） ------------------------- */

/** 规范联动动作（条件成立时执行该动作）：visible 显示 / hide 隐藏 / disable 禁用 / enable 启用 */
export const CONTROL_ACTIONS = ['visible', 'hide', 'disable', 'enable'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

/** 历史动作值按原生内核实际行为归一；无法识别按旧默认（visible）处理 */
const LEGACY_CONTROL_ACTIONS: Record<string, ControlAction> = {
  if: 'visible',
  display: 'visible',
  show: 'visible',
  hidden: 'visible',
  disabled: 'enable',
  enabled: 'enable',
};

export function normalizeControlAction(method: unknown): ControlAction {
  if (typeof method !== 'string' || method === '') return 'visible';
  if ((CONTROL_ACTIONS as readonly string[]).includes(method)) return method as ControlAction;
  return LEGACY_CONTROL_ACTIONS[method] ?? 'visible';
}

export interface LinkageRule {
  /** 触发组件字段（条件值 / handle 首参来源） */
  source: string;
  targets: string[];
  action: ControlAction;
  condition?: string;
  value?: unknown;
  handle?: string;
}

/* ------------------------- 联动配置编辑器（可视化 + JSON）契约 ------------------------- */

/** 原生 control 支持的 14 种归一条件及中文标签（与服务端 NATIVE_CONTROL_CONDITIONS 一致） */
export const CONTROL_CONDITION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '==', label: '等于' },
  { value: '!=', label: '不等于' },
  { value: 'on', label: '包含' },
  { value: 'notOn', label: '不包含' },
  { value: '>', label: '大于' },
  { value: '>=', label: '大于等于' },
  { value: '<', label: '小于' },
  { value: '<=', label: '小于等于' },
  { value: 'between', label: '介于' },
  { value: 'empty', label: '为空' },
  { value: 'notEmpty', label: '不为空' },
  { value: 'in', label: '属于' },
  { value: 'notIn', label: '不属于' },
  { value: 'pattern', label: '正则匹配' },
];

/** 规范联动动作及中文标签（语义均为「条件成立时执行该动作」） */
export const CONTROL_ACTION_OPTIONS: Array<{ value: ControlAction; label: string }> = [
  { value: 'visible', label: '显示' },
  { value: 'hide', label: '隐藏' },
  { value: 'disable', label: '禁用' },
  { value: 'enable', label: '启用' },
];

export const MAX_CONTROL_RULES = 30;
export const MAX_CONTROL_TARGETS = 20;

/** 比较值输入按触发组件类型适配：文本 / 数值 / 布尔 / 选项 / 日期 / 日期时间 / 时间 */
export type LinkageValueKind = 'text' | 'number' | 'boolean' | 'option' | 'date' | 'datetime' | 'time';

export interface ControlEntry {
  rule: string[];
  condition?: string;
  value?: unknown;
  method?: string;
  handle?: string;
}

const CONTROL_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const CONTROL_HANDLE_MAX_LENGTH = 20_000;
const CONTROL_ENTRY_KEYS = ['rule', 'condition', 'value', 'method', 'handle'];

export function isValuelessControlCondition(condition: string | undefined): boolean {
  const normalized = condition === undefined || condition === '' ? '==' : condition;
  return normalized === 'empty' || normalized === 'notEmpty';
}

/** 非判空条件须有实际比较值（0 / false 有效；空串、空数组、null 视为缺失） */
export function hasControlComparisonValue(condition: string | undefined, value: unknown): boolean {
  if (isValuelessControlCondition(condition)) return true;
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every((part) => hasControlComparisonValue(condition, part));
  }
  return false;
}

function isKnownControlAction(method: unknown): boolean {
  if (method === undefined || method === null || method === '') return true;
  if (typeof method !== 'string') return false;
  return (
    (CONTROL_ACTIONS as readonly string[]).includes(method) ||
    Object.prototype.hasOwnProperty.call(LEGACY_CONTROL_ACTIONS, method)
  );
}

function isControlScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** 校验 $FNX: 联动脚本（与服务端 assertFnXScript 同口径：仅编译不执行） */
function validateControlHandle(handle: string, prefix: string): string | null {
  const text = handle.trim();
  if (!text.startsWith('$FNX:')) return `${prefix}联动脚本须为 $FNX: 函数脚本`;
  const body = text.slice('$FNX:'.length);
  if (body.trim() === '') return `${prefix}联动脚本不能为空`;
  if (body.length > CONTROL_HANDLE_MAX_LENGTH) return `${prefix}联动脚本不能超过 ${CONTROL_HANDLE_MAX_LENGTH} 个字符`;
  try {
    void new Function(`return function($inject){\n${body}\n}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `${prefix}联动脚本语法错误：${detail}`;
  }
  return null;
}

export interface ControlValidationOptions {
  /** 当前触发组件字段（目标字段不能包含自身） */
  sourceField?: string;
  /** 当前表单可用字段列名（提供时校验目标字段存在性） */
  fieldNames?: Iterable<string>;
}

export type ControlValidationResult = { ok: true; entries: ControlEntry[] } | { ok: false; error: string };

/** 联动编辑器写回状态（设计器保存前拦截与定位接缝） */
export interface LinkageGuardState {
  jsonDirty: boolean;
  jsonField: string;
  issues: Array<{ index: number; message: string }>;
  /** 滚动并高亮指定联动条件卡片（index 省略时聚焦 JSON 输入框） */
  focus: ((index?: number) => void) | null;
}

/**
 * 校验并归一联动配置（与服务端 normalizeRuleControl / validateRuleReferences 同口径）：
 * 数组、上限 30 条 / 20 个目标字段、属性白名单、目标字段格式/存在/非自身、14 种条件、动作白名单（旧值归一）、
 * 比较值必填与类型、handle（$FNX: 脚本）语法；合法时返回规范动作与去重后的目标字段。
 */
export function validateControlEntries(raw: unknown, options: ControlValidationOptions = {}): ControlValidationResult {
  if (!Array.isArray(raw)) {
    return { ok: false, error: '联动配置格式不正确，应为数组' };
  }
  if (raw.length > MAX_CONTROL_RULES) {
    return { ok: false, error: `联动配置不能超过 ${MAX_CONTROL_RULES} 条` };
  }
  const fieldNames = options.fieldNames ? new Set(options.fieldNames) : null;
  const conditionSet = new Set(CONTROL_CONDITION_OPTIONS.map((option) => option.value));
  const entries: ControlEntry[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const prefix = `第 ${index + 1} 条：`;
    if (!isRecord(item)) {
      return { ok: false, error: `${prefix}联动配置格式不正确` };
    }
    for (const key of Object.keys(item)) {
      if (!CONTROL_ENTRY_KEYS.includes(key)) {
        return { ok: false, error: `${prefix}联动配置不支持属性「${key}」` };
      }
    }
    const rawTargets = item.rule;
    if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
      return { ok: false, error: `${prefix}联动目标字段不能为空` };
    }
    if (rawTargets.length > MAX_CONTROL_TARGETS) {
      return { ok: false, error: `${prefix}联动目标字段不能超过 ${MAX_CONTROL_TARGETS} 个` };
    }
    const targets: string[] = [];
    for (const target of rawTargets) {
      if (typeof target !== 'string' || !target.trim() || !CONTROL_IDENTIFIER_PATTERN.test(target.trim())) {
        return { ok: false, error: `${prefix}联动目标字段不合法` };
      }
      const name = target.trim();
      if (name === options.sourceField) {
        return { ok: false, error: `${prefix}联动条件不能引用自身` };
      }
      if (fieldNames && !fieldNames.has(name)) {
        return { ok: false, error: `${prefix}联动目标字段「${name}」不存在` };
      }
      if (!targets.includes(name)) {
        targets.push(name);
      }
    }
    const entry: ControlEntry = { rule: targets };
    if (item.condition !== undefined && item.condition !== null && item.condition !== '') {
      if (typeof item.condition !== 'string' || !conditionSet.has(item.condition)) {
        return { ok: false, error: `${prefix}不支持的联动条件「${String(item.condition)}」` };
      }
      entry.condition = item.condition;
    }
    if (item.handle !== undefined && item.handle !== null && item.handle !== '') {
      if (typeof item.handle !== 'string') {
        return { ok: false, error: `${prefix}联动脚本格式不正确` };
      }
      const handleError = validateControlHandle(item.handle, prefix);
      if (handleError) {
        return { ok: false, error: handleError };
      }
      entry.handle = item.handle.trim();
    }
    if (!isKnownControlAction(item.method)) {
      return { ok: false, error: `${prefix}不支持的联动动作「${String(item.method)}」` };
    }
    entry.method = normalizeControlAction(item.method);
    if (item.value !== undefined) {
      if (item.value !== null) {
        if (Array.isArray(item.value)) {
          if (item.value.length > 50) {
            return { ok: false, error: `${prefix}联动条件值数组不能超过 50 项` };
          }
          for (const part of item.value) {
            if (!isControlScalar(part)) {
              return { ok: false, error: `${prefix}联动条件值格式不正确` };
            }
            if (typeof part === 'string' && part.length > 500) {
              return { ok: false, error: `${prefix}联动条件值不能超过 500 个字符` };
            }
          }
        } else {
          if (!isControlScalar(item.value)) {
            return { ok: false, error: `${prefix}联动条件值格式不正确` };
          }
          if (typeof item.value === 'string' && item.value.length > 500) {
            return { ok: false, error: `${prefix}联动条件值不能超过 500 个字符` };
          }
        }
      }
      entry.value = item.value;
    }
    if (!entry.handle && !hasControlComparisonValue(entry.condition, item.value)) {
      return { ok: false, error: `${prefix}联动条件缺少比较值` };
    }
    entries.push(entry);
  }
  return { ok: true, entries };
}

export interface FieldLinkageState {
  visible: boolean;
  disabled: boolean;
  /** 是否存在显隐类规则（visible/hide） */
  visibilityManaged: boolean;
  /** 是否存在禁用类规则（disable/enable） */
  disableManaged: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function withRuntimeValue(operator: string, value: unknown): { operator: string; value?: unknown } {
  return value === undefined ? { operator } : { operator, value };
}

function unescapePattern(value: string): string {
  return value.replace(/\\([.*+?^${}()|[\]\\])/g, '$1');
}

/** 原生 control condition/value → 统一运算符条件（与 server rule_common.nativeConditionToOld 一致） */
function nativeConditionToRuntime(condition: unknown, value: unknown): { operator: string; value?: unknown } | null {
  const cond = typeof condition === 'string' && condition ? condition : '==';
  switch (cond) {
    case '==':
      return withRuntimeValue('eq', value);
    case '!=':
      return withRuntimeValue('ne', value);
    case '>':
      return withRuntimeValue('gt', value);
    case '>=':
      return withRuntimeValue('gte', value);
    case '<':
      return withRuntimeValue('lt', value);
    case '<=':
      return withRuntimeValue('lte', value);
    case 'between':
      return withRuntimeValue('between', value);
    case 'empty':
      return { operator: 'isNull' };
    case 'notEmpty':
      return { operator: 'notNull' };
    case 'in':
      return withRuntimeValue('in', value);
    case 'notIn':
      return withRuntimeValue('notIn', value);
    case 'on':
      return withRuntimeValue('contains', value);
    case 'notOn':
      return withRuntimeValue('notContains', value);
    case 'pattern': {
      const pattern = typeof value === 'string' ? value : String(value ?? '');
      if (pattern.startsWith('^') && pattern.endsWith('$') && pattern.length >= 2) {
        return withRuntimeValue('eq', unescapePattern(pattern.slice(1, -1)));
      }
      if (pattern.startsWith('^')) {
        return withRuntimeValue('startsWith', unescapePattern(pattern.slice(1)));
      }
      if (pattern.endsWith('$')) {
        return withRuntimeValue('endsWith', unescapePattern(pattern.slice(0, -1)));
      }
      return withRuntimeValue('contains', pattern);
    }
    default:
      return null;
  }
}

const CONTROL_HANDLE_LEGACY_PATTERN =
  /^\/\*lc-control:(show|disable):(and|or)\*\/const \$c=JSON\.parse\(atob\("([A-Za-z0-9+/=]+)"\)\);([\s\S]*)$/;
const CONTROL_HANDLE_CANONICAL_PATTERN =
  /^\/\*lc-control:action:(visible|hide|disable|enable):(and|or)\*\/const \$c=JSON\.parse\(atob\("([A-Za-z0-9+/=]+)"\)\);([\s\S]*)$/;

/** 解析本模块生成的联动 handle（条件 JSON 以 base64 嵌入）：返回条件组与极性；非本模块生成返回 null */
function parseModuleControlHandle(
  handle: string,
): { polarity: 'positive' | 'negative'; logic: 'and' | 'or'; conditions: RuntimeCondition[] } | null {
  const text = handle.trim().startsWith('$FNX:') ? handle.trim().slice('$FNX:'.length) : handle.trim();
  const canonical = CONTROL_HANDLE_CANONICAL_PATTERN.exec(text);
  const matched = canonical ?? CONTROL_HANDLE_LEGACY_PATTERN.exec(text);
  if (!matched) return null;
  try {
    const binary = atob(matched[3]);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!Array.isArray(parsed)) return null;
    const conditions = parsed.filter(isRecord).map((item) => ({
      field: typeof item.field === 'string' ? item.field : '',
      operator: typeof item.operator === 'string' ? item.operator : '',
      value: item.value,
    }));
    const polarity: 'positive' | 'negative' = canonical
      ? 'positive'
      : matched[1] === 'disable'
        ? 'negative'
        : 'positive';
    return { polarity, logic: matched[2] as 'and' | 'or', conditions };
  } catch {
    return null;
  }
}

const handleFnCache = new Map<string, ((...args: unknown[]) => unknown) | null>();

/** 执行用户自定义 $FNX handle（语义与原生 form-create 一致：($inject=字段值, { form: 表单值 }) → 真假） */
function runControlHandle(handle: string, sourceValue: unknown, values: Record<string, unknown>): boolean {
  let fn = handleFnCache.get(handle);
  if (fn === undefined) {
    const text = handle.trim();
    const body = text.startsWith('$FNX:') ? text.slice('$FNX:'.length) : text;
    try {
      fn = new Function('$inject', body) as (...args: unknown[]) => unknown;
    } catch {
      fn = null;
    }
    handleFnCache.set(handle, fn);
  }
  if (!fn) return false;
  try {
    return Boolean(fn(sourceValue, { form: values }));
  } catch {
    return false;
  }
}

/** 按文档顺序收集规则树中的联动规则（含子容器 / 子表单 / 表格表单列） */
export function collectLinkageRules(rule: FormRuleNode[]): LinkageRule[] {
  const out: LinkageRule[] = [];
  const walk = (nodes: unknown[]): void => {
    for (const raw of nodes) {
      if (!isRecord(raw)) continue;
      const props = isRecord(raw.props) ? raw.props : {};
      if (Array.isArray(raw.children)) walk(raw.children);
      if (Array.isArray(props.rule)) walk(props.rule);
      if (Array.isArray(props.columns)) {
        for (const column of props.columns) {
          if (!isRecord(column)) continue;
          walk(Array.isArray(column.rule) ? column.rule : isRecord(column.rule) ? [column.rule] : []);
        }
      }
      const source = typeof raw.field === 'string' ? raw.field : '';
      if (!source || !Array.isArray(raw.control)) continue;
      for (const entry of raw.control) {
        if (!isRecord(entry)) continue;
        const targets = Array.isArray(entry.rule)
          ? entry.rule.filter((target): target is string => typeof target === 'string')
          : [];
        if (targets.length === 0) continue;
        const rule: LinkageRule = {
          source,
          targets,
          action: normalizeControlAction(entry.method),
        };
        if (typeof entry.handle === 'string' && entry.handle.trim() !== '') {
          rule.handle = entry.handle;
        } else {
          if (typeof entry.condition === 'string') rule.condition = entry.condition;
          rule.value = entry.value;
        }
        out.push(rule);
      }
    }
  };
  walk(rule);
  return out;
}

/**
 * 统一执行联动：按规则顺序求值（后条覆盖前条），返回各目标字段最终显隐 / 禁用状态。
 * 动作语义均为「条件成立时执行」：visible 不满足即隐藏；hide 成立即隐藏；disable 成立即禁用；
 * enable 不满足即禁用（旧 disabled/enabled 按原生行为归一为 enable）。
 */
export function evaluateLinkageRules(
  rules: LinkageRule[],
  values: Record<string, unknown>,
): Record<string, FieldLinkageState> {
  const result: Record<string, FieldLinkageState> = {};
  for (const rule of rules) {
    let matched: boolean;
    if (rule.handle) {
      const parsed = parseModuleControlHandle(rule.handle);
      if (parsed) {
        matched = evaluateConditionGroup({ logic: parsed.logic, conditions: parsed.conditions }, values);
        if (parsed.polarity === 'negative') matched = !matched;
      } else {
        matched = runControlHandle(rule.handle, values[rule.source], values);
      }
    } else {
      const mapped = nativeConditionToRuntime(rule.condition, rule.value);
      if (!mapped) continue;
      matched = evaluateCondition({ field: rule.source, ...mapped }, values);
    }
    for (const target of rule.targets) {
      let state = result[target];
      if (!state) {
        state = { visible: true, disabled: false, visibilityManaged: false, disableManaged: false };
        result[target] = state;
      }
      switch (rule.action) {
        case 'visible':
          state.visible = matched;
          state.visibilityManaged = true;
          break;
        case 'hide':
          state.visible = !matched;
          state.visibilityManaged = true;
          break;
        case 'disable':
          state.disabled = matched;
          state.disableManaged = true;
          break;
        case 'enable':
          state.disabled = !matched;
          state.disableManaged = true;
          break;
      }
    }
  }
  return result;
}

/** 规则树中原本即禁用的字段（props.disabled=true，如计算字段 / 流水号 / 自动编号 / 只读配置） */
export function collectBaseDisabledFields(rule: FormRuleNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (nodes: unknown[]): void => {
    for (const raw of nodes) {
      if (!isRecord(raw)) continue;
      const props = isRecord(raw.props) ? raw.props : {};
      if (Array.isArray(raw.children)) walk(raw.children);
      if (Array.isArray(props.rule)) walk(props.rule);
      if (Array.isArray(props.columns)) {
        for (const column of props.columns) {
          if (!isRecord(column)) continue;
          walk(Array.isArray(column.rule) ? column.rule : isRecord(column.rule) ? [column.rule] : []);
        }
      }
      const field = typeof raw.field === 'string' ? raw.field : '';
      if (field && props.disabled === true) out.add(field);
    }
  };
  walk(rule);
  return out;
}
