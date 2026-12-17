import type { MenuContentType, MenuItem } from '@/types/api';

export const MENU_CONTENT_TYPE_LABELS: Record<MenuContentType, string> = {
  builtin: '内置',
  external: '外链',
  form: '表单',
  view: '视图',
  dashboard: '看板',
};

export function menuContentTypeLabel(type: MenuContentType): string {
  return MENU_CONTENT_TYPE_LABELS[type];
}

/** 菜单搜索匹配：按名称或内置 code 包含关键字（空关键字匹配全部） */
export function matchesMenuKeyword(menu: MenuItem, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) {
    return true;
  }
  return menu.name.toLowerCase().includes(kw) || (menu.code ?? '').toLowerCase().includes(kw);
}
