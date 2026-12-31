import { ApiError } from '../../../lib/api_response.ts';

/** 用户资料输入校验（用户管理与个人中心共用同一套规则） */
const NAME_MAX_LENGTH = 64;
const PHONE_MAX_LENGTH = 32;
const EMAIL_MAX_LENGTH = 128;
export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 64;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_CARD_PATTERN = /^\d{17}[\dXx]$/;
const ID_CARD_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CARD_CHECK_CODES = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];

export function parseName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入姓名');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `姓名不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

export function parsePhone(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '手机号格式不正确');
  }
  const phone = value.trim();
  if (!phone) {
    return null;
  }
  if (phone.length > PHONE_MAX_LENGTH) {
    throw new ApiError(400, `手机号不能超过 ${PHONE_MAX_LENGTH} 个字符`);
  }
  return phone;
}

/** 身份证号：选填；null/undefined/空串保存为 null；填写时校验 18 位国标格式、出生日期与校验位，x 规范化为 X */
export function parseIdCard(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '身份证号格式不正确');
  }
  const text = value.trim();
  if (!text) {
    return null;
  }
  if (!ID_CARD_PATTERN.test(text)) {
    throw new ApiError(400, '身份证号格式不正确');
  }
  const normalized = text.toUpperCase();
  const year = Number(normalized.slice(6, 10));
  const month = Number(normalized.slice(10, 12));
  const day = Number(normalized.slice(12, 14));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new ApiError(400, '身份证号格式不正确');
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new ApiError(400, '身份证号格式不正确');
  }
  let sum = 0;
  for (let index = 0; index < 17; index += 1) {
    sum += Number(normalized[index]) * ID_CARD_WEIGHTS[index];
  }
  if (ID_CARD_CHECK_CODES[sum % 11] !== normalized[17]) {
    throw new ApiError(400, '身份证号格式不正确');
  }
  return normalized;
}

export function parseEmail(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '邮箱格式不正确');
  }
  const email = value.trim();
  if (!email) {
    return null;
  }
  if (email.length > EMAIL_MAX_LENGTH) {
    throw new ApiError(400, `邮箱不能超过 ${EMAIL_MAX_LENGTH} 个字符`);
  }
  if (!EMAIL_PATTERN.test(email)) {
    throw new ApiError(400, '邮箱格式不正确');
  }
  return email;
}
