import { AccessLevel, Inject, SingletonProto } from 'egg';
import { rawQuery } from '../../../lib/raw_query.ts';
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

/**
 * 用户选择树候选项（树形结构）：部门分组节点（disabled，不可选）与用户叶子节点（isUser，可选）。
 * key 在整棵树内唯一（部门 d-<id> / 用户 u-<id>）；value 为选中的部门 id（分组节点）或用户 id（用户叶子）。
 */
export interface FormUserTreeNode {
  key: string;
  value: number;
  name: string;
  isUser: boolean;
  disabled?: boolean;
  children?: FormUserTreeNode[];
}

/** 关联表单记录候选项：目标记录 id + 推导标题 */
export interface FormRelationRecordOption {
  id: number;
  title: string;
}

/** 角色弹窗选择器候选项：角色 id + 名称 */
export interface FormRoleOption {
  id: number;
  name: string;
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
    return users.filter((user) => user.status === 'enabled').map((user) => ({ id: Number(user.id), name: user.name }));
  }

  /**
   * 用户选择树候选项：按部门树分组的启用用户（部门节点不可选，用户叶子可选）；
   * 未归属部门（或部门已不存在）的启用用户归入「未分配部门」分组。
   */
  async listUserTree(): Promise<FormUserTreeNode[]> {
    const depts = await this.deptService.getDeptTree();
    const users = (await this.SysUser.find().order('id', 'asc')).filter((user) => user.status === 'enabled');
    const usersByDept = new Map<number, Array<{ id: number; name: string }>>();
    for (const user of users) {
      if (user.deptId === null || user.deptId === undefined) {
        continue;
      }
      const deptId = Number(user.deptId);
      usersByDept.set(deptId, [...(usersByDept.get(deptId) ?? []), { id: Number(user.id), name: user.name }]);
    }
    const placed = new Set<number>();
    const toUserLeaf = (user: { id: number; name: string }): FormUserTreeNode => ({
      key: `u-${user.id}`,
      value: user.id,
      name: user.name,
      isUser: true,
    });
    const toDeptNode = (dept: DeptTreeNode): FormUserTreeNode => {
      const own = usersByDept.get(dept.id) ?? [];
      for (const user of own) {
        placed.add(user.id);
      }
      return {
        key: `d-${dept.id}`,
        value: dept.id,
        name: dept.name,
        isUser: false,
        disabled: true,
        children: [...(dept.children ?? []).map(toDeptNode), ...own.map(toUserLeaf)],
      };
    };
    const tree = depts.map(toDeptNode);
    const unplaced = users.filter((user) => !placed.has(Number(user.id)));
    if (unplaced.length > 0) {
      tree.push({
        key: 'd-unassigned',
        value: 0,
        name: '未分配部门',
        isUser: false,
        disabled: true,
        children: unplaced.map((user) => toUserLeaf({ id: Number(user.id), name: user.name })),
      });
    }
    return tree;
  }

  /** 部门树候选项（根部门数组，子部门按排序值升序） */
  async getDeptTree(): Promise<DeptTreeNode[]> {
    return this.deptService.getDeptTree();
  }

  /** 角色候选项（角色弹窗选择器使用；按 id 升序） */
  async listRoles(): Promise<FormRoleOption[]> {
    const result = await rawQuery(this.FormDef, 'SELECT id, name FROM `sys_role` ORDER BY id ASC');
    const rows = Array.isArray(result.rows) ? result.rows : [];
    return rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
  }

  /** 关联表单可选记录：目标表单未软删，按 id 倒序最多 100 条，标题按 deriveRecordTitle 推导 */
  async listRelationRecords(rawFormId: unknown): Promise<FormRelationRecordOption[]> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const result = await rawQuery(
      this.FormDef,
      `SELECT * FROM ${quoteIdentifier(meta.tableName)} WHERE is_deleted = 0 ORDER BY id DESC LIMIT ${RELATION_OPTIONS_LIMIT}`,
    );
    const rows = Array.isArray(result.rows) ? result.rows : [];
    return rows.map((row) => {
      const id = Number(row.id);
      return { id, title: deriveRecordTitle(meta.fields, row, id) };
    });
  }
}
