import { AccessLevel, Inject, SingletonProto } from 'egg';
import { inPlaceholders, rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { getUserOptionsVersion } from '../../../lib/user_options_version.ts';
import { SysUser } from '../../auth/model/SysUser.ts';
import { DeptService, type BasicDeptTreeNode, type DeptTreeNode } from '../../dept/service/DeptService.ts';
import { DataPermissionService, type DataPermissionSubject } from '../../perm/service/DataPermissionService.ts';
import { deriveRecordTitle } from '../lib/record-title.ts';
import { quoteIdentifier } from '../lib/schema.ts';
import { FormDef } from '../model/FormDef.ts';
import { FormService } from './FormService.ts';

/** 用户选择候选项：仅启用用户（id + 姓名 + 带出字段可用信息：账号/手机/邮箱/所属部门/角色/状态；不含密码） */
export interface FormUserOption {
  id: number;
  name: string;
  username: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  roleIds: number[];
  roleNames: string[];
  status: string;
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

/** 角色弹窗选择器候选项：角色 id + 名称 + 备注（带出字段可用；不含密码类信息） */
export interface FormRoleOption {
  id: number;
  name: string;
  remark: string | null;
}

const RELATION_OPTIONS_LIMIT = 100;
/** 用户候选项进程内缓存 TTL（毫秒）；写操作同时递增版本号立即失效 */
const USER_OPTIONS_CACHE_TTL_MS = 15_000;

/** 表单用户候选项一次加载结果（扁平 users + 部门分组树 userTree） */
export interface FormUserOptionsBundle {
  users: FormUserOption[];
  userTree: FormUserTreeNode[];
}

/** 单条 IN 查询的最大 ID 数（避免超大占位符列表拖慢解析与计划优化） */
const USER_ID_CHUNK_SIZE = 500;

/** 将 ID 列表按固定批大小切块（空列表返回空数组） */
function chunkUserIds(ids: number[]): number[][] {
  const chunks: number[][] = [];
  for (let index = 0; index < ids.length; index += USER_ID_CHUNK_SIZE) {
    chunks.push(ids.slice(index, index + USER_ID_CHUNK_SIZE));
  }
  return chunks;
}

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

  @Inject()
  private readonly dataPermissionService: DataPermissionService;

  private userOptionsCache: {
    version: number;
    expiresAt: number;
    promise: Promise<FormUserOptionsBundle>;
  } | null = null;

  /**
   * 表单用户候选项一次组装（扁平 users + 部门分组 userTree 共享同一次启用用户查询与轻量部门树）：
   * 全部走 `model: null` 原始 SQL 只读必要列（不查 password_hash、不实例化 Bone），
   * 缓存 TTL 15s 且校验全局版本号；用户/部门写操作 bump 版本后立即重算。
   */
  async listUserOptionsBundle(): Promise<FormUserOptionsBundle> {
    const version = getUserOptionsVersion();
    const now = Date.now();
    const cached = this.userOptionsCache;
    if (cached && cached.version === version && cached.expiresAt > now) {
      return cached.promise;
    }
    const promise = this.buildUserOptionsBundle();
    this.userOptionsCache = { version, expiresAt: now + USER_OPTIONS_CACHE_TTL_MS, promise };
    promise.catch(() => {
      if (this.userOptionsCache?.promise === promise) {
        this.userOptionsCache = null;
      }
    });
    return promise;
  }

  /** 启用用户候选项（按 id 升序；含带出字段所需的账号/手机/邮箱/所属部门/角色/状态，不含密码） */
  async listEnabledUsers(): Promise<FormUserOption[]> {
    return (await this.listUserOptionsBundle()).users;
  }

  /** 用户选择树候选项（部门分组 + 启用用户叶子，与扁平列表共享一次计算） */
  async listUserTree(): Promise<FormUserTreeNode[]> {
    return (await this.listUserOptionsBundle()).userTree;
  }

  private async buildUserOptionsBundle(): Promise<FormUserOptionsBundle> {
    const userRows = rawQueryRows(
      await rawQuery(
        this.SysUser,
        'SELECT id, name, username, phone, email, dept_id, status FROM `sys_user` WHERE status = ? AND is_deleted = 0 ORDER BY id ASC',
        ['enabled'],
      ),
    );
    const enabledIds = new Set(userRows.map((row) => Number(row.id)));
    const deptRows = rawQueryRows(
      await rawQuery(this.FormDef, 'SELECT id, name FROM `sys_dept` WHERE is_deleted = 0 ORDER BY id ASC'),
    );
    const deptNames = new Map(deptRows.map((row) => [Number(row.id), String(row.name)]));
    const roleRows = rawQueryRows(
      await rawQuery(this.FormDef, 'SELECT id, name FROM `sys_role` WHERE is_deleted = 0 ORDER BY id ASC'),
    );
    const roleNames = new Map(roleRows.map((row) => [Number(row.id), String(row.name)]));

    // 仅拉取启用用户涉及的角色绑定与主部门关系（按 ≤500 ID 分块查询合并，避免超大 IN）
    const idChunks = chunkUserIds([...enabledIds]);
    const bindingRows: Array<Record<string, unknown>> = [];
    const primaryDeptRows: Array<Record<string, unknown>> = [];
    for (const chunk of idChunks) {
      const placeholders = inPlaceholders(chunk);
      bindingRows.push(
        ...rawQueryRows(
          await rawQuery(
            this.SysUser,
            `SELECT user_id, role_id FROM \`sys_user_role\` WHERE user_id IN (${placeholders})`,
            chunk,
          ),
        ),
      );
      primaryDeptRows.push(
        ...rawQueryRows(
          await rawQuery(
            this.SysUser,
            `SELECT user_id, dept_id FROM \`sys_user_dept\` WHERE is_primary = 1 AND user_id IN (${placeholders})`,
            chunk,
          ),
        ),
      );
    }
    const rolesByUser = new Map<number, number[]>();
    for (const row of bindingRows) {
      const userId = Number(row.user_id);
      const roleId = Number(row.role_id);
      if (!Number.isInteger(userId) || !Number.isInteger(roleId)) {
        continue;
      }
      rolesByUser.set(userId, [...(rolesByUser.get(userId) ?? []), roleId]);
    }
    const primaryLinkDeptByUser = new Map<number, number>();
    for (const row of primaryDeptRows) {
      const userId = Number(row.user_id);
      const deptId = Number(row.dept_id);
      if (Number.isInteger(userId) && Number.isInteger(deptId) && !primaryLinkDeptByUser.has(userId)) {
        primaryLinkDeptByUser.set(userId, deptId);
      }
    }

    const users: FormUserOption[] = userRows.map((row) => {
      const id = Number(row.id);
      const legacyDeptId = row.dept_id === null || row.dept_id === undefined ? null : Number(row.dept_id);
      const linkedPrimaryDeptId = primaryLinkDeptByUser.get(id);
      // 主部门优先取关系表 is_primary=1（与 resolveUserDepts 一致），无有效关系主部门再回退 sys_user.dept_id
      const deptId =
        linkedPrimaryDeptId !== undefined && deptNames.has(linkedPrimaryDeptId) ? linkedPrimaryDeptId : legacyDeptId;
      const roleIds = [...new Set(rolesByUser.get(id) ?? [])]
        .filter((roleId) => roleNames.has(roleId))
        .sort((a, b) => a - b);
      return {
        id,
        name: String(row.name),
        username: String(row.username),
        phone: row.phone === null || row.phone === undefined ? null : String(row.phone),
        email: row.email === null || row.email === undefined ? null : String(row.email),
        deptId,
        deptName: deptId === null ? null : (deptNames.get(deptId) ?? null),
        roleIds,
        roleNames: roleIds
          .map((roleId) => roleNames.get(roleId))
          .filter((name): name is string => typeof name === 'string'),
        status: String(row.status),
      };
    });

    // 轻量部门树（不再调带负责人/用户计数与全量用户的 getDeptTree，也不重复查用户）
    const depts = await this.deptService.getBasicDeptTree();
    const usersByDept = new Map<number, Array<{ id: number; name: string }>>();
    for (const user of users) {
      if (user.deptId === null) {
        continue;
      }
      usersByDept.set(user.deptId, [...(usersByDept.get(user.deptId) ?? []), { id: user.id, name: user.name }]);
    }
    const placed = new Set<number>();
    const toUserLeaf = (user: { id: number; name: string }): FormUserTreeNode => ({
      key: `u-${user.id}`,
      value: user.id,
      name: user.name,
      isUser: true,
    });
    const toDeptNode = (dept: BasicDeptTreeNode): FormUserTreeNode => {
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
        children: [...dept.children.map(toDeptNode), ...own.map(toUserLeaf)],
      };
    };
    const userTree = depts.map(toDeptNode);
    const unplaced = users.filter((user) => !placed.has(user.id));
    if (unplaced.length > 0) {
      userTree.push({
        key: 'd-unassigned',
        value: 0,
        name: '未分配部门',
        isUser: false,
        disabled: true,
        children: unplaced.map((user) => toUserLeaf({ id: user.id, name: user.name })),
      });
    }
    return { users, userTree };
  }

  /** 部门树候选项（根部门数组，子部门按排序值升序） */
  async getDeptTree(): Promise<DeptTreeNode[]> {
    return this.deptService.getDeptTree();
  }

  /** 角色候选项（角色弹窗选择器使用；含备注供带出字段；按 id 升序） */
  async listRoles(): Promise<FormRoleOption[]> {
    const result = await rawQuery(
      this.FormDef,
      'SELECT id, name, remark FROM `sys_role` WHERE is_deleted = 0 ORDER BY id ASC',
    );
    return rawQueryRows(result).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      remark: row.remark === null || row.remark === undefined ? null : String(row.remark),
    }));
  }

  /**
   * 关联表单可选记录：目标表单未软删，按 id 倒序最多 100 条，标题按 deriveRecordTitle 推导。
   * 查看者（数据权限）：受限用户仅返回本人创建（created_by = 本人）的候选记录；未传查看者表示系统内部调用，不做限制。
   */
  async listRelationRecords(
    rawFormId: unknown,
    viewer?: DataPermissionSubject | null,
  ): Promise<FormRelationRecordOption[]> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const restricted = viewer ? await this.dataPermissionService.isRestricted(viewer) : false;
    const sql =
      `SELECT * FROM ${quoteIdentifier(meta.tableName)} WHERE is_deleted = 0` +
      (restricted ? ' AND created_by = ?' : '') +
      ` ORDER BY id DESC LIMIT ${RELATION_OPTIONS_LIMIT}`;
    const result = await rawQuery(this.FormDef, sql, restricted ? [Number(viewer!.id)] : []);
    const rows = rawQueryRows(result);
    return rows.map((row) => {
      const id = Number(row.id);
      return { id, title: deriveRecordTitle(meta.fields, row, id) };
    });
  }
}
