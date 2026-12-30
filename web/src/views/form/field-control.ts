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

/** 联动禁用：disable 满足时禁用/否则启用；enable 满足时启用/否则禁用（未配置视为不禁用） */
export function isFieldDisabledByControl(field: FormField, values: Record<string, unknown>): boolean {
  const control = field.control;
  if (!control) return false;
  if (control.disable) return evaluateConditionGroup(control.disable, values);
  if (control.enable) return !evaluateConditionGroup(control.enable, values);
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
