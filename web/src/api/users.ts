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
  /** 数据权限自身开关（默认 false） */
  dataPermission?: boolean;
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
  /** 数据权限自身开关（内置超管 admin 服务端强制保持 false） */
  dataPermission?: boolean;
}

/** 用户管理列表（统一分页形状）；keyword 按账号/姓名/手机/邮箱/部门名称搜索；deptId 按部门过滤 */
export function fetchUsers(query: UserQuery = {}, signal?: AbortSignal): Promise<ListPage<UserItem>> {
  return request<ListPage<UserItem>>({
    url: '/users',
    method: 'GET',
    params: query,
    signal,
  });
}

/** 远程用户选择器精简候选（不含敏感字段） */
export interface UserSearchItem {
  id: number;
  name: string;
  username: string;
  deptName: string | null;
  primaryDeptId: number | null;
  /** 角色名称集合（表格化选择弹窗「角色」列） */
  roleNames: string[];
  status: UserStatus;
}

/** 用户按 ID 回显简要信息（含停用用户） */
export interface UserBriefItem {
  id: number;
  name: string;
  username: string;
  deptName: string | null;
  status: UserStatus;
}

export interface UserSearchQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  /** 候选中排除的用户 id（服务端 NOT IN） */
  excludeIds?: number[];
  /** 候选中排除已属于该部门的用户 id（服务端 NOT EXISTS） */
  excludeDeptId?: number;
  status?: UserStatus | 'all';
  /** 列排序（ADR-0026）：默认 createdAt 倒序，白名单字段见服务端 */
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
}

/** 全局远程用户搜索（仅需登录；默认启用用户、默认 20 条/页）；excludeIds 按逗号拼接避免 axios 数组括号参数名 */
export function searchUsers(query: UserSearchQuery = {}, signal?: AbortSignal): Promise<ListPage<UserSearchItem>> {
  const params: Record<string, unknown> = {
    page: query.page,
    pageSize: query.pageSize,
    keyword: query.keyword,
    excludeDeptId: query.excludeDeptId,
    status: query.status,
    sortField: query.sortField,
    sortOrder: query.sortOrder,
  };
  if (query.excludeIds && query.excludeIds.length > 0) {
    params.excludeIds = [...new Set(query.excludeIds)].join(',');
  }
  return request<ListPage<UserSearchItem>>({
    url: '/users/search',
    method: 'GET',
    params,
    signal,
  });
}

/** 用户简要回显 + userPicker 带出字段（phone/email/deptId/roleNames；绝不含密码哈希） */
export interface UserBriefDetail extends UserBriefItem {
  phone: string | null;
  email: string | null;
  deptId: number | null;
  roleNames: string[];
}

/** 按 ID 批量获取用户简要回显（含停用用户与带出字段；自动按 200 个一批分片并发） */
export async function fetchUserBriefs(ids: number[], signal?: AbortSignal): Promise<UserBriefDetail[]> {
  const uniqueIds = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (uniqueIds.length === 0) {
    return [];
  }
  const chunks: number[][] = [];
  for (let index = 0; index < uniqueIds.length; index += 200) {
    chunks.push(uniqueIds.slice(index, index + 200));
  }
  const pages = await Promise.all(
    chunks.map((chunk) =>
      request<UserBriefDetail[]>({
        url: '/users/brief',
        method: 'GET',
        params: { ids: chunk.join(',') },
        signal,
      }),
    ),
  );
  return pages.flat();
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
