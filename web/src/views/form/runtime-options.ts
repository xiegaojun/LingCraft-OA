import type { DeptTreeNode, FormRelationRecordOption, FormUserOption, FormUserTreeNode, RoleOption } from '@/types/api';

/** 表单运行时业务组件候选项（按需加载，仅登录即可访问 /api/form-options/*） */
export interface RuntimeFieldOptions {
  /** 用户选择候选项：启用用户（扁平，供流程发起人自选与用户弹窗选择器使用） */
  users: FormUserOption[];
  /** 用户选择候选项：按部门分组的树形结构（用户选择组件使用；部门节点不可选） */
  userTree: FormUserTreeNode[];
  /** 部门选择候选项：部门树 */
  depts: DeptTreeNode[];
  /** 角色弹窗选择器候选项：角色列表 */
  roles: RoleOption[];
  /** 关联表单候选项：按字段列名索引的目标表单记录（id + 标题） */
  relations: Record<string, FormRelationRecordOption[]>;
}

export function createEmptyRuntimeOptions(): RuntimeFieldOptions {
  return { users: [], userTree: [], depts: [], roles: [], relations: {} };
}
