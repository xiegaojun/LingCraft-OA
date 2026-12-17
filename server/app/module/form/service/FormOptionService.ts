import { AccessLevel, Inject, SingletonProto } from 'egg';
import { SysUser } from '../../auth/model/SysUser.ts';
import { DeptService, type DeptTreeNode } from '../../dept/service/DeptService.ts';
import { deriveRecordTitle } from '../lib/record-title.ts';
import { quoteIdentifier } from '../lib/schema.ts';
import { FormDef } from '../model/FormDef.ts';
import { FormService } from './FormService.ts';

/** 用户选择候选项：仅启用用户（id + 姓名） */
export interface FormUserOption {
  id: number;
  name: string;
}

/** 关联表单记录候选项：目标记录 id + 推导标题 */
export interface FormRelationRecordOption {
  id: number;
  title: string;
}

const RELATION_OPTIONS_LIMIT = 100;

/**
 * 表单运行时选项服务（业务组件下拉数据源）：
 * 用户选择 → 启用用户、部门选择 → 部门树、关联表单 → 目标表单的记录（id + 标题）。
 * 这些接口仅需登录（不要求用户管理/组织架构/表单设计菜单权限），供表单运行时使用。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FormOptionService {
  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly deptService: DeptService;

  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly FormDef: typeof FormDef;

  /** 启用用户候选项（按 id 升序） */
  async listEnabledUsers(): Promise<FormUserOption[]> {
    const users = await this.SysUser.find().order('id', 'asc');
    return users
      .filter((user) => user.status === 'enabled')
      .map((user) => ({ id: Number(user.id), name: user.name }));
  }

  /** 部门树候选项（根部门数组，子部门按排序值升序） */
  async getDeptTree(): Promise<DeptTreeNode[]> {
    return this.deptService.getDeptTree();
  }

  /** 关联表单可选记录：目标表单未软删，按 id 倒序最多 100 条，标题按 deriveRecordTitle 推导 */
  async listRelationRecords(rawFormId: unknown): Promise<FormRelationRecordOption[]> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const rawQuery = this.FormDef.query.bind(this.FormDef) as (
      query: string,
      values?: unknown[],
      options?: { model?: unknown },
    ) => Promise<unknown>;
    const result = (await rawQuery(
      `SELECT * FROM ${quoteIdentifier(meta.tableName)} WHERE is_deleted = 0 ORDER BY id DESC LIMIT ${RELATION_OPTIONS_LIMIT}`,
      [],
      { model: null },
    )) as { rows?: Record<string, unknown>[] } | null;
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    return rows.map((row) => {
      const id = Number(row.id);
      return { id, title: deriveRecordTitle(meta.fields, row, id) };
    });
  }
}
