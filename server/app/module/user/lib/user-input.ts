import { ApiError } from '../../../lib/api_response.ts';

/** 用户资料输入校验（用户管理与个人中心共用同一套规则） */
const NAME_MAX_LENGTH = 64;
const PHONE_MAX_LENGTH = 32;
const EMAIL_MAX_LENGTH = 128;
export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 64;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
}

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
