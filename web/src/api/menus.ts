import { request } from './http';
import type { FormOption, MenuContentType, MenuItem, ViewOption } from '@/types/api';

/** 当前用户可见的菜单（桌面图标数据源），默认按菜单排序值升序 */
export function fetchMyMenus(): Promise<MenuItem[]> {
  return request<MenuItem[]>({
    url: '/menus/mine',
    method: 'GET',
  });
}

/** 全部菜单（菜单管理列表），按菜单排序值升序 */
export function fetchMenus(): Promise<MenuItem[]> {
  return request<MenuItem[]>({
    url: '/menus',
    method: 'GET',
  });
}

/** 应用管理候选项：未删除的表单与视图列表（新建表单/视图类菜单选择目标，无需表单设计/视图设计权限） */
export function fetchMenuOptions(): Promise<{ forms: FormOption[]; views: ViewOption[] }> {
  return request<{ forms: FormOption[]; views: ViewOption[] }>({
    url: '/menus/options',
    method: 'GET',
  });
}

export interface MenuPayload {
  name: string;
  icon: string;
  sort: number;
  contentType: MenuContentType;
  /** 外链为 http(s) URL；表单为目标表单 id 的字符串；视图为目标视图 id 的字符串 */
  target: string | null;
}

/** 新建菜单（支持外链、表单与视图内容类型） */
export function createMenu(payload: MenuPayload): Promise<MenuItem> {
  return request<MenuItem>({
    url: '/menus',
    method: 'POST',
    data: payload,
  });
}

/** 编辑菜单（内置菜单仅可修改名称/图标/排序） */
export function updateMenu(id: number, payload: Partial<MenuPayload>): Promise<MenuItem> {
  return request<MenuItem>({
    url: `/menus/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除菜单（内置菜单不可删除；同时清理其按钮） */
export function deleteMenu(id: number): Promise<null> {
  return request<null>({
    url: `/menus/${id}`,
    method: 'DELETE',
  });
}
