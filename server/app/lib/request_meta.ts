/** 请求头解析辅助（控制器共用） */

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
