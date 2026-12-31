/**
 * 内联自定义按钮的内部按钮定义码：`custom:view:<viewId>:<key>` / `custom:form:<formId>:<key>`。
 * v3 视图/表单内联自定义按钮随宿主保存，不进入旧按钮目录；为复用既有角色授权与有效权限码管线，
 * 宿主保存时在旧按钮定义表写入一条内部定义行（code 使用本前缀，旧按钮目录查询会过滤掉），
 * 其菜单上下文有效权限码仍为 `menu:<menuId>:custom:<key>`（见 button_grants 的 customButtonCode）。
 */
export const INLINE_CUSTOM_BUTTON_CODE_PREFIX = 'custom:view:';
export const INLINE_FORM_CUSTOM_BUTTON_CODE_PREFIX = 'custom:form:';

export type InlineCustomButtonOwnerType = 'view' | 'form';

const INLINE_PREFIXES: Readonly<Record<InlineCustomButtonOwnerType, string>> = {
  view: INLINE_CUSTOM_BUTTON_CODE_PREFIX,
  form: INLINE_FORM_CUSTOM_BUTTON_CODE_PREFIX,
};

/** 生成视图内联自定义按钮内部定义码 */
export function inlineCustomButtonCode(viewId: number, key: string): string {
  return `${INLINE_PREFIXES.view}${viewId}:${key}`;
}

/** 生成表单内联自定义按钮内部定义码 */
export function inlineFormCustomButtonCode(formId: number, key: string): string {
  return `${INLINE_PREFIXES.form}${formId}:${key}`;
}

/** 是否内联自定义按钮内部定义码（视图或表单） */
export function isInlineCustomButtonCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && (code.startsWith(INLINE_PREFIXES.view) || code.startsWith(INLINE_PREFIXES.form));
}

/** 解析内联自定义按钮内部定义码，非法返回 null */
export function parseInlineCustomButtonCode(
  code: string | null | undefined,
): { ownerType: InlineCustomButtonOwnerType; ownerId: number; key: string } | null {
  if (!isInlineCustomButtonCode(code)) {
    return null;
  }
  const matched = /^custom:(view|form):(\d+):([A-Za-z][A-Za-z0-9_-]{0,31})$/.exec(code as string);
  if (!matched) {
    return null;
  }
  return {
    ownerType: matched[1] as InlineCustomButtonOwnerType,
    ownerId: Number(matched[2]),
    key: matched[3],
  };
}

/** 内联自定义按钮键：字母开头，可含字母/数字/下划线/连字符，最长 32 */
export const CUSTOM_BUTTON_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

/** 旧按钮目录自定义按钮 code → 按钮键（非标识符字符替换为下划线，保证字母开头且 ≤32） */
export function sanitizeCustomButtonKey(source: string): string {
  let key = source.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+/, '');
  if (!key) {
    key = 'button';
  }
  if (!/^[A-Za-z]/.test(key)) {
    key = `btn_${key}`;
  }
  return key.slice(0, 32);
}

/** 在已用按钮键集合中生成唯一按钮键（冲突时追加 _2、_3…，仍满足 ≤32 与格式约束） */
export function uniqueCustomButtonKey(source: string, used: ReadonlySet<string>): string {
  const base = sanitizeCustomButtonKey(source);
  if (!used.has(base)) {
    return base;
  }
  for (let suffix = 2; ; suffix += 1) {
    const tail = `_${suffix}`;
    const candidate = `${base.slice(0, 32 - tail.length)}${tail}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
}
