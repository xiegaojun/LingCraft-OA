import { request, TOKEN_STORAGE_KEY } from './http';
import type { BasicDeptTreeNode, DeptItem, DeptOptions, DeptTreeNode } from '@/types/api';

export interface DeptPayload {
  name: string;
  parentId: number | null;
  sort: number;
  /** v1 兼容：单负责人 */
  leaderId?: number | null;
  /** 负责人 id 集合（可多名） */
  leaderIds?: number[];
  /** 数据权限开关：开启后本部门直属成员（含兼任成员）仅可见本人直接新建的业务数据（不含下级子部门） */
  dataPermission?: boolean;
}

/** 部门成员批量写操作返回结构 */
export interface DeptMembersMutationResult {
  deptId: number;
  userCount: number;
  addedCount?: number;
  removedCount?: number;
}

/** 部门树（根部门数组，子部门按排序值升序） */
export function fetchDeptTree(): Promise<DeptTreeNode[]> {
  return request<DeptTreeNode[]>({
    url: '/depts/tree',
    method: 'GET',
  });
}

/** 轻量部门树（仅 id/name/parentId/sort/dataPermission/children；org-manage 或 user-manage 菜单权限可读） */
export function fetchBasicDeptTree(): Promise<BasicDeptTreeNode[]> {
  return request<BasicDeptTreeNode[]>({
    url: '/depts/tree',
    method: 'GET',
    params: { basic: 1 },
  });
}

const BASIC_DEPT_TREE_CACHE_TTL_MS = 30_000;

let basicDeptTreeCache: {
  promise: Promise<BasicDeptTreeNode[]>;
  tokenKey: string;
  expiresAt: number;
} | null = null;

/** 按当前登录 token 隔离的短 TTL 轻量部门树缓存 + 并发请求去重（失败自动清缓存以便重试；部门写操作后立即失效） */
export function fetchCachedBasicDeptTree(): Promise<BasicDeptTreeNode[]> {
  const tokenKey = localStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  if (basicDeptTreeCache && basicDeptTreeCache.tokenKey === tokenKey && Date.now() < basicDeptTreeCache.expiresAt) {
    return basicDeptTreeCache.promise;
  }
  const promise = fetchBasicDeptTree().catch((error: unknown) => {
    if (basicDeptTreeCache?.promise === promise) {
      basicDeptTreeCache = null;
    }
    throw error;
  });
  basicDeptTreeCache = { promise, tokenKey, expiresAt: Date.now() + BASIC_DEPT_TREE_CACHE_TTL_MS };
  return promise;
}

/** 使轻量部门树会话缓存失效（新增/编辑/删除/移动部门后调用） */
export function invalidateDeptTreeCache(): void {
  basicDeptTreeCache = null;
}

/** 组织架构候选项：用户列表（旧接口兼容保留；新负责人选择请用远程 UserPickerDialog） */
export function fetchDeptOptions(): Promise<DeptOptions> {
  return request<DeptOptions>({
    url: '/depts/options',
    method: 'GET',
  });
}

/** 新增部门 */
export function createDept(payload: Partial<DeptPayload> & { name: string }): Promise<DeptItem> {
  return request<DeptItem>({
    url: '/depts',
    method: 'POST',
    data: payload,
  });
}

/** 编辑部门（含调整上级、排序、设置负责人） */
export function updateDept(id: number, payload: Partial<DeptPayload>): Promise<DeptItem> {
  return request<DeptItem>({
    url: `/depts/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 拖拽移动部门：parentId 为目标上级（null 为顶级），position 为同级位置（0 起，缺省排末尾） */
export function moveDept(
  id: number,
  payload: { parentId: number | null; position?: number | null },
): Promise<DeptItem> {
  return request<DeptItem>({
    url: `/depts/${id}/move`,
    method: 'POST',
    data: payload,
  });
}

/** 批量添加部门成员（只加关系不改已有主部门；需组织架构 org:user 固定按钮权限） */
export function addDeptMembers(deptId: number, userIds: number[]): Promise<DeptMembersMutationResult> {
  return request<DeptMembersMutationResult>({
    url: `/depts/${deptId}/members`,
    method: 'POST',
    data: { userIds },
  });
}

/** 批量移除部门成员（只解除部门成员关系，绝不删除用户账号；需组织架构 org:user 固定按钮权限） */
export function removeDeptMembers(deptId: number, userIds: number[]): Promise<DeptMembersMutationResult> {
  return request<DeptMembersMutationResult>({
    url: `/depts/${deptId}/members/remove`,
    method: 'POST',
    data: { userIds },
  });
}

/** 删除部门（存在子部门或用户时被拒绝） */
export function deleteDept(id: number): Promise<null> {
  return request<null>({
    url: `/depts/${id}`,
    method: 'DELETE',
  });
}
