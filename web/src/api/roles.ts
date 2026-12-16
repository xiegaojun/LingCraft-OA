import { request } from './http';
import type { RoleGrantOptions, RoleItem } from '@/types/api';

export interface RolePayload {
  name: string;
  remark?: string | null;
  menuIds?: number[];
  buttonIds?: number[];
}

/** 角色列表（含菜单/按钮权限集合与被引用用户数） */
export function fetchRoles(): Promise<RoleItem[]> {
  return request<RoleItem[]>({
    url: '/roles',
    method: 'GET',
  });
}

/** 角色详情 */
export function fetchRole(id: number): Promise<RoleItem> {
  return request<RoleItem>({
    url: `/roles/${id}`,
    method: 'GET',
  });
}

/** 角色授权候选项：全部菜单与全部按钮（无需应用管理/按钮管理权限） */
export function fetchRoleGrantOptions(): Promise<RoleGrantOptions> {
  return request<RoleGrantOptions>({
    url: '/roles/grant-options',
    method: 'GET',
  });
}

/** 新增角色（可同时保存菜单权限与按钮权限） */
export function createRole(payload: RolePayload): Promise<RoleItem> {
  return request<RoleItem>({
    url: '/roles',
    method: 'POST',
    data: payload,
  });
}

/** 编辑角色（名称/备注，可整体替换菜单权限与按钮权限集合） */
export function updateRole(id: number, payload: Partial<RolePayload>): Promise<RoleItem> {
  return request<RoleItem>({
    url: `/roles/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除角色（被用户引用时被拒绝并提示） */
export function deleteRole(id: number): Promise<null> {
  return request<null>({
    url: `/roles/${id}`,
    method: 'DELETE',
  });
}
