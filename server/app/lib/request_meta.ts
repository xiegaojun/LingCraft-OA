/** 请求头解析辅助（控制器共用） */
import { ApiError } from './api_response.ts';

/**
 * 解析请求头 X-Menu-Id：数组取首项并去除首尾空白；缺失或空串返回 null。
 * 用于按钮级权限校验（menu:<menuId>:<action>）的入口菜单标识。
 */
export function readMenuIdHeader(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === null) {
    return null;
  }
  const text = String(value).trim();
  return text === '' ? null : text;
}

/**
 * X-Menu-Id 入口菜单请求头解析（业务写记录 / 提交审批的按钮权限校验前置）：
 * - 有值：返回去除首尾空白后的菜单 id 字符串；
 * - 缺失：内置超管返回 null（绕过按钮权限校验），普通用户抛出 403
 *   「无权限{actionLabel}（缺少 X-Menu-Id 请求头，无法校验{buttonLabel}按钮权限）」。
 */
export function requireEntryMenuIdHeader(
  raw: string | string[] | undefined,
  isAdmin: boolean,
  actionLabel: string,
  buttonLabel: string,
): string | null {
  const header = readMenuIdHeader(raw);
  if (header !== null) {
    return header;
  }
  if (isAdmin) {
    return null;
  }
  throw new ApiError(403, `无权限${actionLabel}（缺少 X-Menu-Id 请求头，无法校验${buttonLabel}按钮权限）`);
}
