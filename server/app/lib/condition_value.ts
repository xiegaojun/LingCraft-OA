import { ApiError } from './api_response.ts';
import type { FilterOperator } from '../module/form/lib/record-query.ts';
import { normalizeFieldValue, type FormField } from '../module/form/lib/schema.ts';

/**
 * 筛选/条件值规范化（视图/看板筛选与流程条件共用同一套规则）：
 * 按字段类型与运算符校验并规范化比较值（between 为 [start, end]；checkbox/multiSelect 的 contains 须为可选项值）。
 * noun 仅用于报错文案（视图/看板筛选「筛选值」，流程条件「条件值」），保持既有接口错误提示不变。
 */

function normalizeScalar(field: FormField, raw: unknown, noun: string): unknown {
  if (raw === undefined || raw === null || raw === '') {
    throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
  }
  if (field.type === 'serial') {
    if (typeof raw !== 'string') {
      throw new ApiError(400, `字段「${field.label}」必须是字符串`);
    }
    return raw;
  }
  const value = normalizeFieldValue(field, raw);
  if (value === null) {
    throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
  }
  return value;
}

export function normalizeValueByOperator(
  field: FormField,
  operator: FilterOperator,
  raw: unknown,
  noun: '条件值' | '筛选值',
): unknown {
  if (operator === 'between') {
    if (!Array.isArray(raw) || raw.length !== 2) {
      throw new ApiError(400, `字段「${field.label}」的${noun}必须是包含两个值的数组`);
    }
    return [normalizeScalar(field, raw[0], noun), normalizeScalar(field, raw[1], noun)];
  }
  if (operator === 'contains' && (field.type === 'checkbox' || field.type === 'multiSelect')) {
    if (typeof raw !== 'string' || raw === '') {
      throw new ApiError(400, `字段「${field.label}」的${noun}不能为空`);
    }
    if (!field.options.some((option) => option.value === raw)) {
      throw new ApiError(400, `字段「${field.label}」的值不在可选项中`);
    }
    return raw;
  }
  return normalizeScalar(field, raw, noun);
}
