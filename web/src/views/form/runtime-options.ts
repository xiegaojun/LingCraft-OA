import type { DeptTreeNode, FormRelationRecordOption, FormUserOption } from '@/types/api';

/** 表单运行时业务组件候选项（按需加载，仅登录即可访问 /api/form-options/*） */
export interface RuntimeFieldOptions {
  /** 用户选择候选项：启用用户 */
  users: FormUserOption[];
  /** 部门选择候选项：部门树 */
  depts: DeptTreeNode[];
  /** 关联表单候选项：按字段列名索引的目标表单记录（id + 标题） */
  relations: Record<string, FormRelationRecordOption[]>;
}

export function createEmptyRuntimeOptions(): RuntimeFieldOptions {
  return { users: [], depts: [], relations: {} };
}
