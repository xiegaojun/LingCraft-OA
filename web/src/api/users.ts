import { request } from './http';
import type { UserItem, UserStatus } from '@/types/api';

export interface UserQuery {
  keyword?: string;
}

export interface CreateUserPayload {
  username: string;
  name: string;
  password: string;
  phone?: string | null;
  email?: string | null;
  deptId?: number | null;
}

export interface UpdateUserPayload {
  username?: string;
  name?: string;
  phone?: string | null;
  email?: string | null;
  deptId?: number | null;
  status?: UserStatus;
}

/** 用户列表；keyword 按账号/姓名/手机/邮箱搜索 */
export function fetchUsers(query: UserQuery = {}): Promise<UserItem[]> {
  const keyword = query.keyword?.trim();
  return request<UserItem[]>({
    url: '/users',
    method: 'GET',
    params: keyword ? { keyword } : undefined,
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
