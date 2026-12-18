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
