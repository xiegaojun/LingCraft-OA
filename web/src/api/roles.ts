import { request } from './http';
import type { ListPage, ListQuery, RoleGrantOptions, RoleItem } from '@/types/api';

export interface RolePayload {
  name: string;
  remark?: string | null;
  menuIds?: number[];
  /** 按钮权限：按钮配置 id 集合（两层按钮模型授权点） */
  buttonConfigIds?: number[];
  /** v1 兼容字段：按钮定义 id 集合（仅旧客户端使用） */
  buttonIds?: number[];
  /** 数据权限开关（新增默认关闭；更新未传时保持原值） */
  dataPermission?: boolean;
}

/** 角色管理列表（统一分页形状，含菜单/按钮权限集合与被引用用户数）；keyword 按角色名称/备注搜索 */
export function fetchRoles(query: ListQuery = {}): Promise<ListPage<RoleItem>> {
  return request<ListPage<RoleItem>>({
    url: '/roles',
    method: 'GET',
    params: query,
  });
}

/** 批量删除角色（整批原子：任一不可删则整批失败并返回具体原因；被用户引用的角色不可删除） */
export function batchDeleteRoles(ids: number[]): Promise<null> {
  return request<null>({
    url: '/roles/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 角色详情 */
export function fetchRole(id: number): Promise<RoleItem> {
  return request<RoleItem>({
    url: `/roles/${id}`,
    method: 'GET',
  });
}

/** 角色授权候选项：权限树（菜单 → 按钮配置）与 v1 兼容的全量菜单（无需应用管理/按钮管理权限） */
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
