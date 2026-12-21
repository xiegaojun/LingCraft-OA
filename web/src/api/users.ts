import { request } from './http';
import type { ListPage, ListQuery, UserItem, UserOptions, UserStatus } from '@/types/api';

export interface UserQuery extends ListQuery {
  /** 按部门过滤：主部门或任一所属部门为该部门的用户（含兼任部门） */
  deptId?: number;
}

export interface CreateUserPayload {
  username: string;
  name: string;
  password: string;
  phone?: string | null;
  email?: string | null;
  idCard?: string | null;
  /** v1 兼容：单部门（等同 deptIds=[deptId]、primaryDeptId=deptId） */
  deptId?: number | null;
  /** 所属部门 id 集合（可多选） */
  deptIds?: number[];
  /** 主部门 id（须在 deptIds 中，可为 null） */
  primaryDeptId?: number | null;
  roleIds?: number[];
}

export interface UpdateUserPayload {
  username?: string;
  name?: string;
  phone?: string | null;
  email?: string | null;
  idCard?: string | null;
  deptId?: number | null;
  deptIds?: number[];
  primaryDeptId?: number | null;
  status?: UserStatus;
  roleIds?: number[];
}

/** 用户管理列表（统一分页形状）；keyword 按账号/姓名/手机/邮箱/部门名称搜索；deptId 按部门过滤 */
export function fetchUsers(query: UserQuery = {}): Promise<ListPage<UserItem>> {
  return request<ListPage<UserItem>>({
    url: '/users',
    method: 'GET',
    params: query,
  });
}

/** 批量删除用户（整批原子：任一不可删则整批失败并返回具体原因） */
export function batchDeleteUsers(ids: number[]): Promise<null> {
  return request<null>({
    url: '/users/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 用户管理候选项：部门树（分配部门）与角色列表（分配角色） */
export function fetchUserOptions(): Promise<UserOptions> {
  return request<UserOptions>({
    url: '/users/options',
    method: 'GET',
  });
}

/** 新增用户（账号唯一；默认启用） */
export function createUser(payload: CreateUserPayload): Promise<UserItem> {
  return request<UserItem>({
    url: '/users',
    method: 'POST',
    data: payload,
  });
}

/** 编辑用户（含启用/停用、分配部门） */
export function updateUser(id: number, payload: UpdateUserPayload): Promise<UserItem> {
  return request<UserItem>({
    url: `/users/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 重置密码 */
export function resetUserPassword(id: number, password: string): Promise<null> {
  return request<null>({
    url: `/users/${id}/reset-password`,
    method: 'POST',
    data: { password },
  });
}

/** 删除用户（内置超管 admin 不可删除） */
export function deleteUser(id: number): Promise<null> {
  return request<null>({
    url: `/users/${id}`,
    method: 'DELETE',
  });
}
