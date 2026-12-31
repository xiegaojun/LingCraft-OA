import type { ButtonCategory, ButtonItem, ButtonPosition, ButtonType } from '@/types/api';

export const BUTTON_CATEGORY_OPTIONS: ReadonlyArray<{ value: ButtonCategory; label: string }> = [
  { value: 'view', label: '视图' },
  { value: 'form', label: '表单' },
  { value: 'flow', label: '流程' },
  { value: 'menu', label: '菜单' },
];

export const BUTTON_POSITION_OPTIONS: ReadonlyArray<{ value: ButtonPosition; label: string }> = [
  { value: 'toolbar', label: '顶部工具栏' },
  { value: 'row', label: '行操作' },
  { value: 'formFooter', label: '表单底部' },
  { value: 'formInline', label: '表单内联' },
  { value: 'flowAction', label: '流程动作' },
];

export const BUTTON_TYPE_OPTIONS: ReadonlyArray<{ value: ButtonType; label: string }> = [
  { value: 'standard', label: '标准' },
  { value: 'custom', label: '自定义' },
];

export function buttonCategoryLabel(value: ButtonCategory): string {
  return BUTTON_CATEGORY_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

export function buttonPositionLabel(value: ButtonPosition): string {
  return BUTTON_POSITION_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

export function buttonTypeLabel(value: ButtonType): string {
  return BUTTON_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/** 标准按钮的动作键：内置标准按钮 `action:<action>`、内置应用固定按钮 `app:<action>` 或 v1 遗留默认按钮 `menu:<menuId>:<action>`；其它返回 null（与服务端 standardButtonAction 一致） */
export function standardButtonAction(button: Pick<ButtonItem, 'type' | 'code'>): string | null {
  if (button.type !== 'standard') {
    return null;
  }
  const match = /^(?:action|app|menu:\d+):([A-Za-z0-9_-]+)$/.exec(button.code);
  return match ? match[1] : null;
}

/** 标准按钮动作键映射到权限动作键：批量删除与删除共用权限码 `menu:<menuId>:delete`（与服务端 permissionActionOf 一致） */
export function permissionActionOf(action: string): string {
  return action === 'batchDelete' ? 'delete' : action;
}

/** 标准按钮在某菜单上下文中的有效权限码 `menu:<menuId>:<动作键>`（与服务端 menuButtonCode 一致；批量删除映射为 delete；权限码拼装统一入口） */
export function menuButtonCode(menuId: number, action: string): string {
  return `menu:${menuId}:${permissionActionOf(action)}`;
}

/** 内联自定义按钮在某菜单上下文中的有效权限码 `menu:<menuId>:custom:<按钮键>`（无菜单上下文退回 custom:<按钮键>） */
export function customButtonCode(menuId: number | null, key: string): string {
  return menuId === null || menuId <= 0 ? `custom:${key}` : `menu:${menuId}:custom:${key}`;
}

/** 内联自定义按钮内部定义码（`custom:view:<viewId>:<key>` / `custom:form:<formId>:<key>`）解析，非法返回 null */
export function parseInlineCustomButtonCode(code: string | null | undefined): {
  ownerType: 'view' | 'form';
  ownerId: number;
  key: string;
} | null {
  if (typeof code !== 'string' || !/^custom:(view|form):/.test(code)) {
    return null;
  }
  const matched = /^custom:(view|form):(\d+):([A-Za-z][A-Za-z0-9_-]{0,31})$/.exec(code);
  if (!matched) {
    return null;
  }
  return {
    ownerType: matched[1] as 'view' | 'form',
    ownerId: Number(matched[2]),
    key: matched[3],
  };
}

/**
 * 按钮定义在某菜单上下文中的有效权限码（与服务端 effectiveButtonCode 一致）：
 * - 标准按钮：沿用 `menu:<menuId>:<动作键>`（批量删除映射 delete）；无菜单上下文（menuId 为 null）退回按钮定义 code；
 * - 内联自定义按钮（内部定义码 `custom:view|form:<ownerId>:<key>`）：`menu:<menuId>:custom:<按钮键>`；
 * - 旧自定义按钮：按钮定义上的 `<模块>:<动作>`（与菜单无关）。
 */
export function effectiveButtonCode(button: Pick<ButtonItem, 'type' | 'code'>, menuId: number | null): string {
  const action = standardButtonAction(button);
  if (action !== null) {
    return menuId === null ? button.code : menuButtonCode(menuId, action);
  }
  const inline = parseInlineCustomButtonCode(button.code);
  if (inline !== null) {
    return customButtonCode(menuId, inline.key);
  }
  return button.code;
}
