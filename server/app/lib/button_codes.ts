/**
 * 内联自定义按钮的内部按钮定义码：`custom:view:<viewId>:<key>`。
 * v3 视图内联自定义按钮随视图保存，不进入旧按钮目录；为复用既有角色授权与有效权限码管线，
 * 视图保存时在旧按钮定义表写入一条内部定义行（code 使用本前缀，旧按钮目录查询会过滤掉），
 * 其菜单上下文有效权限码仍为 `menu:<menuId>:custom:<key>`（见 button_grants 的 customButtonCode）。
 */
export const INLINE_CUSTOM_BUTTON_CODE_PREFIX = 'custom:view:';

/** 生成内联自定义按钮内部定义码 */
export function inlineCustomButtonCode(viewId: number, key: string): string {
  return `${INLINE_CUSTOM_BUTTON_CODE_PREFIX}${viewId}:${key}`;
}

/** 是否内联自定义按钮内部定义码 */
export function isInlineCustomButtonCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && code.startsWith(INLINE_CUSTOM_BUTTON_CODE_PREFIX);
}

/** 解析内联自定义按钮内部定义码，非法返回 null */
export function parseInlineCustomButtonCode(
  code: string | null | undefined,
): { viewId: number; key: string } | null {
  if (!isInlineCustomButtonCode(code)) {
    return null;
  }
  const matched = /^custom:view:(\d+):([A-Za-z][A-Za-z0-9_-]{0,31})$/.exec(code as string);
  if (!matched) {
    return null;
  }
  return { viewId: Number(matched[1]), key: matched[2] };
}
