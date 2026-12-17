import { request } from './http';
import type { ButtonItem, MenuItem } from '@/types/api';

export interface ButtonQuery {
  menuId?: number;
}

export interface ButtonPayload {
  menuId: number;
  name: string;
  code: string;
}

/** 按钮列表（按所属菜单筛选可选） */
export function fetchButtons(query: ButtonQuery = {}): Promise<ButtonItem[]> {
  return request<ButtonItem[]>({
    url: '/buttons',
    method: 'GET',
    params: query.menuId === undefined ? undefined : { menuId: query.menuId },
  });
}

/** 按钮管理候选项：全部菜单（无需应用管理权限） */
export function fetchButtonOptions(): Promise<{ menus: MenuItem[] }> {
  return request<{ menus: MenuItem[] }>({
    url: '/buttons/options',
    method: 'GET',
  });
}

/** 新增按钮：名称 + 全系统唯一权限码 */
export function createButton(payload: ButtonPayload): Promise<ButtonItem> {
  return request<ButtonItem>({
    url: '/buttons',
    method: 'POST',
    data: payload,
  });
}

/** 编辑按钮 */
export function updateButton(id: number, payload: Partial<ButtonPayload>): Promise<ButtonItem> {
  return request<ButtonItem>({
    url: `/buttons/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除按钮 */
export function deleteButton(id: number): Promise<null> {
  return request<null>({
    url: `/buttons/${id}`,
    method: 'DELETE',
  });
}
