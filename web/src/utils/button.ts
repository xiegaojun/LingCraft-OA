import type { ButtonCategory, ButtonPosition, ButtonType } from '@/types/api';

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

/** 按钮在某菜单上下文中的有效权限码 `menu:<menuId>:<动作键>`（与服务端 menuButtonCode 一致；权限码拼装统一入口） */
export function menuButtonCode(menuId: number, action: string): string {
  return `menu:${menuId}:${action}`;
}

/** 内联自定义按钮在某菜单上下文中的有效权限码 `menu:<menuId>:custom:<按钮键>`（无菜单上下文退回 custom:<按钮键>） */
export function customButtonCode(menuId: number, key: string): string {
  return menuId > 0 ? `menu:${menuId}:custom:${key}` : `custom:${key}`;
}
