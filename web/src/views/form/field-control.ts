import type { FormField } from '@/types/api';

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

/** 联动显隐：control.show 满足时显示，否则隐藏（未配置视为显示） */
export function isFieldHiddenByControl(field: FormField, values: Record<string, unknown>): boolean {
  const show = field.control?.show;
  if (!show) return false;
  return !evaluateConditionGroup(show, values);
}

/** 联动禁用：control.disable 满足时禁用（未配置视为不禁用） */
export function isFieldDisabledByControl(field: FormField, values: Record<string, unknown>): boolean {
  const disable = field.control?.disable;
  if (!disable) return false;
  return evaluateConditionGroup(disable, values);
}
