import { request } from './http';
import type { DeptItem, DeptOptions, DeptTreeNode } from '@/types/api';

export interface DeptPayload {
  name: string;
  parentId: number | null;
  sort: number;
  /** v1 兼容：单负责人 */
  leaderId?: number | null;
  /** 负责人 id 集合（可多名） */
  leaderIds?: number[];
}

/** 部门树（根部门数组，子部门按排序值升序） */
export function fetchDeptTree(): Promise<DeptTreeNode[]> {
  return request<DeptTreeNode[]>({
    url: '/depts/tree',
    method: 'GET',
  });
}

/** 组织架构候选项：用户列表（设置部门负责人时选择，无需用户管理权限） */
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

/** 删除部门（存在子部门或用户时被拒绝） */
export function deleteDept(id: number): Promise<null> {
  return request<null>({
    url: `/depts/${id}`,
    method: 'DELETE',
  });
}
