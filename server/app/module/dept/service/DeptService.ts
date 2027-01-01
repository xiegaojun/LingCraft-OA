import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { inPlaceholders, rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { bumpUserOptionsVersion } from '../../../lib/user_options_version.ts';
import { parseBooleanFlag, requireObject } from '../../../lib/validation.ts';
import { SysUser } from '../../auth/model/SysUser.ts';
import { SysUserDept } from '../model/SysUserDept.ts';
import { SysDeptLeader } from '../model/SysDeptLeader.ts';
import { SysDept } from '../model/SysDept.ts';

/** 部门（扁平项）：组织架构树中的一个节点 */
export interface DeptItem {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  /** 首位负责人 id（兼容旧字段）；无负责人时为 null */
  leaderId: number | null;
  /** 首位负责人姓名（兼容旧字段） */
  leaderName: string | null;
  /** 负责人 id 集合（升序，可多名） */
  leaderIds: number[];
  /** 负责人姓名集合（与 leaderIds 一一对应、顺序一致） */
  leaderNames: string[];
  /** 直属该部门的用户数（不含子部门；按用户-部门关系统计） */
  userCount: number;
  /** 数据权限开关：开启后本部门直属成员（含兼任成员）仅可见本人直接新建的业务数据（不含下级子部门） */
  dataPermission: boolean;
}

/** 部门树节点：children 为下级部门（按排序值升序，同值按 id 升序） */
export interface DeptTreeNode extends DeptItem {
  children: DeptTreeNode[];
}

/** 轻量部门树节点：供用户表单/下拉树使用，不查负责人姓名与用户数 */
export interface BasicDeptTreeNode {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  /** 数据权限开关（供前端部门来源 chips 展示开关状态） */
  dataPermission: boolean;
  children: BasicDeptTreeNode[];
}

/** 组织架构候选项：用户列表（设置部门负责人时选择） */
export interface DeptUserOption {
  id: number;
  name: string;
  username: string;
  status: string;
}

/** 批量添加部门成员结果：addedCount 为新增关系数（含历史 dept_id 关系补行），userCount 为部门最新成员数 */
export interface AddDeptMembersResult {
  deptId: number;
  userCount: number;
  addedCount: number;
}

/** 批量移除部门成员结果：removedCount 为实际解除关系的用户数，userCount 为部门最新成员数 */
export interface RemoveDeptMembersResult {
  deptId: number;
  userCount: number;
  removedCount: number;
}

const MEMBER_IDS_MAX = 500;

/** 部门成员批量操作 userIds：非空数组、安全正整数、单次不超过 500 个，去重后返回 */
function parseMemberUserIds(input: unknown): number[] {
  const payload = requireObject(input);
  if (!Array.isArray(payload.userIds) || payload.userIds.length === 0) {
    throw new ApiError(400, 'userIds 不能为空');
  }
  if (payload.userIds.length > MEMBER_IDS_MAX) {
    throw new ApiError(400, `userIds 一次最多 ${MEMBER_IDS_MAX} 个`);
  }
  const ids = new Set<number>();
  for (const item of payload.userIds) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) {
      throw new ApiError(400, 'userIds 必须全部为正整数');
    }
    ids.add(item);
  }
  return [...ids];
}

const NAME_MAX_LENGTH = 64;
const SORT_MIN = -2147483648;
const SORT_MAX = 2147483647;
const DATA_PERMISSION_TYPE_ERROR = '数据权限开关必须为布尔值';

function parseDeptName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入部门名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `部门名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

function parseSort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < SORT_MIN || value > SORT_MAX) {
    throw new ApiError(400, '排序必须是整数');
  }
  return value;
}

/** 上级部门：null 表示根部门；其余必须是正整数 id */
function parseParentId(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, '非法的上级部门');
  }
  return value;
}

/** 负责人：null 表示未设置；其余必须是正整数用户 id */
function parseLeaderId(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, '负责人不存在');
  }
  return value;
}

/** 负责人集合：必须为数组，元素为正整数；去重并升序（存在性由调用方校验） */
function parseLeaderIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, '负责人不存在');
  }
  const ids = new Set<number>();
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      throw new ApiError(400, '负责人不存在');
    }
    ids.add(item);
  }
  return [...ids].sort((a, b) => a - b);
}

function nullableId(value: bigint | number | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class DeptService {
  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly SysUserDept: typeof SysUserDept;

  @Inject()
  private readonly SysDeptLeader: typeof SysDeptLeader;

  /**
   * 部门树：根部门数组，子部门按排序值升序（同值按 id 升序）。
   * 每个节点附带负责人姓名与直属用户数（按用户-部门关系统计，多部门用户计入其全部所属部门）。
   */
  async getDeptTree(): Promise<DeptTreeNode[]> {
    const depts = rawQueryRows(
      await rawQuery(
        this.SysDept,
        'SELECT id, name, parent_id, sort, leader_id, data_permission FROM `sys_dept` WHERE is_deleted = 0 ORDER BY sort ASC, id ASC',
      ),
    ).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      parentId: row.parent_id === null || row.parent_id === undefined ? null : Number(row.parent_id),
      sort: Number(row.sort),
      leaderId: row.leader_id === null || row.leader_id === undefined ? null : Number(row.leader_id),
      dataPermission: Boolean(row.data_permission),
    }));
    const leadersByDept = await this.loadLeadersByDept();
    const candidateLeaderIds = new Set<number>();
    for (const ids of leadersByDept.values()) {
      for (const id of ids) candidateLeaderIds.add(id);
    }
    for (const dept of depts) {
      if (dept.leaderId !== null) candidateLeaderIds.add(dept.leaderId);
    }
    const userNames = await this.loadUserNamesByIds([...candidateLeaderIds]);
    const userCounts = await this.countUsersByDept(depts.map((dept) => dept.id));

    const nodeMap = new Map<number, DeptTreeNode>();
    for (const dept of depts) {
      const leaderIds = this.resolveLeaderIds(dept, leadersByDept, userNames);
      const leaderId = leaderIds[0] ?? null;
      nodeMap.set(dept.id, {
        id: dept.id,
        name: dept.name,
        parentId: dept.parentId,
        sort: dept.sort,
        leaderId,
        leaderName: leaderId === null ? null : (userNames.get(leaderId) ?? null),
        leaderIds,
        leaderNames: leaderIds.map((leader) => userNames.get(leader)!),
        userCount: userCounts.get(dept.id) ?? 0,
        dataPermission: dept.dataPermission,
        children: [],
      });
    }

    const roots: DeptTreeNode[] = [];
    for (const dept of depts) {
      const node = nodeMap.get(dept.id)!;
      const parent = node.parentId === null ? undefined : nodeMap.get(node.parentId);
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return roots;
  }

  /** 轻量部门树（id/name/parentId/sort/dataPermission/children，单条 SQL 查部门表，不查用户） */
  async getBasicDeptTree(): Promise<BasicDeptTreeNode[]> {
    const depts = rawQueryRows(
      await rawQuery(
        this.SysDept,
        'SELECT id, name, parent_id, sort, data_permission FROM `sys_dept` WHERE is_deleted = 0 ORDER BY sort ASC, id ASC',
      ),
    );
    const nodeMap = new Map<number, BasicDeptTreeNode>();
    for (const dept of depts) {
      nodeMap.set(Number(dept.id), {
        id: Number(dept.id),
        name: String(dept.name),
        parentId: nullableId(dept.parent_id as bigint | null),
        sort: Number(dept.sort),
        dataPermission: Boolean(dept.data_permission),
        children: [],
      });
    }
    const roots: BasicDeptTreeNode[] = [];
    for (const node of nodeMap.values()) {
      const parent = node.parentId === null ? undefined : nodeMap.get(node.parentId);
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return roots;
  }

  /** 组织架构候选项：全部用户（按 id 升序；供设置部门负责人选择，无需用户管理权限） */
  async listUserOptions(): Promise<DeptUserOption[]> {
    const users = rawQueryRows(
      await rawQuery(
        this.SysUser,
        'SELECT id, name, username, status FROM `sys_user` WHERE is_deleted = 0 ORDER BY id ASC',
      ),
    );
    return users.map((user) => ({
      id: Number(user.id),
      name: String(user.name),
      username: String(user.username),
      status: String(user.status),
    }));
  }

  /** 新增部门：名称必填；上级部门与负责人（可多名，若指定）必须存在；排序默认 0 */
  async createDept(input: unknown): Promise<DeptItem> {
    const payload = requireObject(input);
    const name = parseDeptName(payload.name);
    const parentId = parseParentId(payload.parentId);
    if (parentId !== null) {
      const parent = await this.SysDept.findOne({ id: parentId });
      if (!parent || parent.isDeleted) {
        throw new ApiError(400, '上级部门不存在');
      }
    }
    const sort = payload.sort === undefined ? 0 : parseSort(payload.sort);
    const dataPermission =
      'dataPermission' in payload ? parseBooleanFlag(payload.dataPermission, DATA_PERMISSION_TYPE_ERROR) : false;
    const leaderIds = 'leaderIds' in payload ? parseLeaderIds(payload.leaderIds) : parseLegacyLeaderIds(payload);
    await this.validateLeaderIds(leaderIds);

    const dept = await this.SysDept.create({
      name,
      parentId,
      sort,
      leaderId: leaderIds[0] ?? null,
      dataPermission,
      isDeleted: false,
    });
    if (leaderIds.length > 0) {
      await this.replaceDeptLeaders(Number(dept.id), leaderIds);
    }
    bumpUserOptionsVersion();
    return this.getDeptItemOrThrow(Number(dept.id));
  }

  /**
   * 编辑部门：可修改名称、排序、负责人与上级部门。
   * 调整上级时拒绝自身与自身的下级部门（防止成环）；未传的字段保持不变。
   */
  async updateDept(rawId: unknown, input: unknown): Promise<DeptItem> {
    const dept = await this.findDeptOrThrow(rawId);
    const deptId = Number(dept.id);
    const payload = requireObject(input);
    const changes: {
      name?: string;
      parentId?: number | null;
      sort?: number;
      leaderId?: number | null;
      dataPermission?: boolean;
    } = {};

    if ('name' in payload) {
      changes.name = parseDeptName(payload.name);
    }
    if ('dataPermission' in payload) {
      changes.dataPermission = parseBooleanFlag(payload.dataPermission, DATA_PERMISSION_TYPE_ERROR);
    }
    if ('parentId' in payload) {
      const parentId = parseParentId(payload.parentId);
      if (parentId !== null) {
        if (parentId === deptId) {
          throw new ApiError(400, '非法的上级部门：不能将部门设置为自己的上级');
        }
        const parent = await this.SysDept.findOne({ id: parentId });
        if (!parent || parent.isDeleted) {
          throw new ApiError(400, '上级部门不存在');
        }
        await this.ensureNoCycle(deptId, parentId);
      }
      changes.parentId = parentId;
    }
    if ('sort' in payload) {
      changes.sort = parseSort(payload.sort);
    }
    let nextLeaderIds: number[] | null = null;
    if ('leaderIds' in payload) {
      nextLeaderIds = parseLeaderIds(payload.leaderIds);
    } else if ('leaderId' in payload) {
      nextLeaderIds = parseLegacyLeaderIds(payload);
    }
    if (nextLeaderIds !== null) {
      await this.validateLeaderIds(nextLeaderIds);
      changes.leaderId = nextLeaderIds[0] ?? null;
    }

    if (Object.keys(changes).length > 0) {
      await this.SysDept.update({ id: dept.id }, changes);
    }
    if (nextLeaderIds !== null) {
      await this.replaceDeptLeaders(deptId, nextLeaderIds);
    }
    bumpUserOptionsVersion();
    return this.getDeptItemOrThrow(deptId);
  }

  /**
   * 拖拽移动部门：parentId 为目标上级（null 表示顶级）；position 为目标同级位置（0 起，缺省排末尾）。
   * 调整上级时拒绝自身与自身的下级部门（防止成环）；同级按 10 递增重排 sort。
   */
  async moveDept(rawId: unknown, input: unknown): Promise<DeptItem> {
    const dept = await this.findDeptOrThrow(rawId);
    const deptId = Number(dept.id);
    const payload = requireObject(input);
    if (!('parentId' in payload)) {
      throw new ApiError(400, '非法的上级部门');
    }
    const parentId = parseParentId(payload.parentId);
    if (parentId !== null) {
      if (parentId === deptId) {
        throw new ApiError(400, '非法的上级部门：不能将部门设置为自己的上级');
      }
      const parent = await this.SysDept.findOne({ id: parentId });
      if (!parent || parent.isDeleted) {
        throw new ApiError(400, '上级部门不存在');
      }
      await this.ensureNoCycle(deptId, parentId);
    }
    let position: number | null = null;
    if (payload.position !== undefined && payload.position !== null) {
      if (typeof payload.position !== 'number' || !Number.isInteger(payload.position) || payload.position < 0) {
        throw new ApiError(400, '排序位置不合法');
      }
      position = payload.position;
    }
    const all = (await this.SysDept.find()).filter((item) => !item.isDeleted);
    const siblings = all
      .filter((item) => Number(item.id) !== deptId && nullableId(item.parentId) === parentId)
      .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id));
    const insertIndex = position === null ? siblings.length : Math.min(position, siblings.length);
    siblings.splice(insertIndex, 0, dept);
    let movedSort = Number(dept.sort);
    const sortChanges: Array<{ id: number; sort: number }> = [];
    for (let index = 0; index < siblings.length; index += 1) {
      const sibling = siblings[index];
      const nextSort = (index + 1) * 10;
      if (Number(sibling.id) === deptId) {
        movedSort = nextSort;
        continue;
      }
      if (Number(sibling.sort) !== nextSort) {
        sortChanges.push({ id: Number(sibling.id), sort: nextSort });
      }
    }
    await this.SysDept.transaction(async ({ connection }) => {
      if (sortChanges.length > 0) {
        const caseWhen = sortChanges.map(() => 'WHEN ? THEN ?').join(' ');
        const caseParams: unknown[] = [];
        for (const change of sortChanges) caseParams.push(change.id, change.sort);
        const ids = sortChanges.map((change) => change.id);
        await rawQuery(
          this.SysDept,
          `UPDATE \`sys_dept\` SET \`sort\` = CASE \`id\` ${caseWhen} END, \`updated_at\` = NOW() WHERE \`id\` IN (${inPlaceholders(ids)})`,
          [...caseParams, ...ids],
          connection,
        );
      }
      await rawQuery(
        this.SysDept,
        'UPDATE `sys_dept` SET `parent_id` = ?, `sort` = ?, `updated_at` = NOW() WHERE `id` = ?',
        [parentId, movedSort, deptId],
        connection,
      );
    });
    bumpUserOptionsVersion();
    return this.getDeptItemOrThrow(deptId);
  }

  /**
   * 批量添加部门成员（事务原子）：只新增尚未存在的关系，绝不改变用户已有主部门；
   * 原本无任何部门（关系与 sys_user.dept_id 均为空）的用户把本部门设为主部门并同步 dept_id。
   */
  async addDeptMembers(rawId: unknown, input: unknown): Promise<AddDeptMembersResult> {
    const dept = await this.findDeptOrThrow(rawId);
    const deptId = Number(dept.id);
    const userIds = parseMemberUserIds(input);
    const placeholders = inPlaceholders(userIds);

    const addedCount = await this.SysUserDept.transaction(async ({ connection }) => {
      const userRows = rawQueryRows(
        await rawQuery(
          this.SysUser,
          `SELECT id, dept_id FROM \`sys_user\` WHERE id IN (${placeholders}) AND is_deleted = 0 FOR UPDATE`,
          userIds,
          connection,
        ),
      );
      if (userRows.length !== userIds.length) {
        const existingIds = new Set(userRows.map((row) => Number(row.id)));
        const missingIds = userIds.filter((id) => !existingIds.has(id));
        throw new ApiError(400, `部分用户不存在（ID：${missingIds.join(', ')}）`);
      }

      const rawLinkRows = rawQueryRows(
        await rawQuery(
          this.SysUserDept,
          `SELECT user_id, dept_id, is_primary FROM \`sys_user_dept\` WHERE user_id IN (${placeholders})`,
          userIds,
          connection,
        ),
      );
      // 软删部门视同不存在：仅保留未删除部门的成员关系参与主部门计算
      const linkedDeptIds = [...new Set(rawLinkRows.map((row) => Number(row.dept_id)))];
      const activeLinkedDeptIds = new Set<number>();
      if (linkedDeptIds.length > 0) {
        const activeRows = rawQueryRows(
          await rawQuery(
            this.SysDept,
            `SELECT id FROM \`sys_dept\` WHERE id IN (${inPlaceholders(linkedDeptIds)}) AND is_deleted = 0`,
            linkedDeptIds,
            connection,
          ),
        );
        for (const row of activeRows) activeLinkedDeptIds.add(Number(row.id));
      }
      const linkRows = rawLinkRows.filter((row) => activeLinkedDeptIds.has(Number(row.dept_id)));
      const linkDeptIdsByUser = new Map<number, Set<number>>();
      const primaryLinkByUser = new Map<number, number>();
      for (const row of linkRows) {
        const userId = Number(row.user_id);
        const linkedDeptId = Number(row.dept_id);
        const set = linkDeptIdsByUser.get(userId) ?? new Set<number>();
        set.add(linkedDeptId);
        linkDeptIdsByUser.set(userId, set);
        if (Number(row.is_primary) === 1) {
          primaryLinkByUser.set(userId, linkedDeptId);
        }
      }

      const legacyIds = userRows
        .map((row) => nullableId(row.dept_id as bigint | null))
        .filter((id): id is number => id !== null && id !== deptId);
      const validLegacyDeptIds = new Set<number>();
      if (legacyIds.length > 0) {
        const uniqueLegacyIds = [...new Set(legacyIds)];
        const legacyDeptRows = rawQueryRows(
          await rawQuery(
            this.SysDept,
            `SELECT id FROM \`sys_dept\` WHERE id IN (${inPlaceholders(uniqueLegacyIds)}) AND is_deleted = 0`,
            uniqueLegacyIds,
            connection,
          ),
        );
        for (const row of legacyDeptRows) validLegacyDeptIds.add(Number(row.id));
      }

      const toInsert: Array<{ userId: number; deptId: number; isPrimary: boolean }> = [];
      const promoteUserIds: number[] = [];
      let targetAddedCount = 0;
      for (const row of userRows) {
        const userId = Number(row.id);
        const rawLegacyDeptId = nullableId(row.dept_id as bigint | null);
        const legacyDeptId =
          rawLegacyDeptId === null || (rawLegacyDeptId !== deptId && !validLegacyDeptIds.has(rawLegacyDeptId))
            ? null
            : rawLegacyDeptId;
        const linked = linkDeptIdsByUser.get(userId) ?? new Set<number>();
        // 历史 sys_user.dept_id 有值但缺关系行时补齐关系，保证 is_primary 与 sys_user.dept_id 一致
        if (legacyDeptId !== null && legacyDeptId !== deptId && !linked.has(legacyDeptId)) {
          toInsert.push({ userId, deptId: legacyDeptId, isPrimary: !primaryLinkByUser.has(userId) });
        }
        if (linked.has(deptId)) {
          continue;
        }
        if (legacyDeptId === deptId) {
          toInsert.push({ userId, deptId, isPrimary: !primaryLinkByUser.has(userId) });
          targetAddedCount += 1;
        } else {
          const makePrimary = linked.size === 0 && legacyDeptId === null;
          toInsert.push({ userId, deptId, isPrimary: makePrimary });
          targetAddedCount += 1;
          if (makePrimary) promoteUserIds.push(userId);
        }
      }

      if (toInsert.length > 0) {
        const valuesSql = toInsert.map(() => '(?, ?, ?, NOW(), NOW())').join(', ');
        const params: unknown[] = [];
        for (const item of toInsert) params.push(item.userId, item.deptId, item.isPrimary ? 1 : 0);
        await rawQuery(
          this.SysUserDept,
          `INSERT INTO \`sys_user_dept\` (user_id, dept_id, is_primary, created_at, updated_at) VALUES ${valuesSql}`,
          params,
          connection,
        );
      }
      if (promoteUserIds.length > 0) {
        await rawQuery(
          this.SysUser,
          `UPDATE \`sys_user\` SET \`dept_id\` = ?, \`updated_at\` = NOW() WHERE \`id\` IN (${inPlaceholders(promoteUserIds)})`,
          [deptId, ...promoteUserIds],
          connection,
        );
      }
      return targetAddedCount;
    });

    bumpUserOptionsVersion();
    const counts = await this.countUsersByDept([deptId]);
    return { deptId, userCount: counts.get(deptId) ?? 0, addedCount };
  }

  /**
   * 批量移除部门成员（事务原子，绝不删除 sys_user 或角色关系）：只删本部门关系并清理指向本部门的遗留 dept_id；
   * 主部门失效时按剩余部门 sort ASC, id ASC 递补并同步 is_primary 与 sys_user.dept_id，无剩余部门则置 null。
   */
  async removeDeptMembers(rawId: unknown, input: unknown): Promise<RemoveDeptMembersResult> {
    const dept = await this.findDeptOrThrow(rawId);
    const deptId = Number(dept.id);
    const userIds = parseMemberUserIds(input);
    const placeholders = inPlaceholders(userIds);

    const removedCount = await this.SysUserDept.transaction(async ({ connection }) => {
      const userRows = rawQueryRows(
        await rawQuery(
          this.SysUser,
          `SELECT id, dept_id FROM \`sys_user\` WHERE id IN (${placeholders}) AND is_deleted = 0 FOR UPDATE`,
          userIds,
          connection,
        ),
      );
      if (userRows.length !== userIds.length) {
        const existingIds = new Set(userRows.map((row) => Number(row.id)));
        const missingIds = userIds.filter((id) => !existingIds.has(id));
        throw new ApiError(400, `部分用户不存在（ID：${missingIds.join(', ')}）`);
      }

      const beforeLinks = rawQueryRows(
        await rawQuery(
          this.SysUserDept,
          `SELECT user_id, dept_id FROM \`sys_user_dept\` WHERE user_id IN (${placeholders})`,
          userIds,
          connection,
        ),
      );
      const beforeDeptSetByUser = new Map<number, Set<number>>();
      for (const row of beforeLinks) {
        const userId = Number(row.user_id);
        const set = beforeDeptSetByUser.get(userId) ?? new Set<number>();
        set.add(Number(row.dept_id));
        beforeDeptSetByUser.set(userId, set);
      }
      let removedUsers = 0;
      for (const row of userRows) {
        const userId = Number(row.id);
        const legacyDeptId = nullableId(row.dept_id as bigint | null);
        if (beforeDeptSetByUser.get(userId)?.has(deptId) || legacyDeptId === deptId) {
          removedUsers += 1;
        }
      }

      await rawQuery(
        this.SysUserDept,
        `DELETE FROM \`sys_user_dept\` WHERE \`dept_id\` = ? AND \`user_id\` IN (${placeholders})`,
        [deptId, ...userIds],
        connection,
      );

      const remainLinks = rawQueryRows(
        await rawQuery(
          this.SysUserDept,
          `SELECT user_id, dept_id, is_primary FROM \`sys_user_dept\` WHERE user_id IN (${placeholders})`,
          userIds,
          connection,
        ),
      );
      const remainByUser = new Map<number, Array<{ deptId: number; isPrimary: boolean }>>();
      const candidateDeptIds = new Set<number>();
      for (const row of remainLinks) {
        const userId = Number(row.user_id);
        const linkedDeptId = Number(row.dept_id);
        const list = remainByUser.get(userId) ?? [];
        list.push({ deptId: linkedDeptId, isPrimary: Number(row.is_primary) === 1 });
        remainByUser.set(userId, list);
        candidateDeptIds.add(linkedDeptId);
      }

      const legacyDeptIdByUser = new Map<number, number | null>();
      for (const row of userRows) {
        const userId = Number(row.id);
        const legacyDeptId = nullableId(row.dept_id as bigint | null);
        legacyDeptIdByUser.set(userId, legacyDeptId);
        if (legacyDeptId !== null && legacyDeptId !== deptId) candidateDeptIds.add(legacyDeptId);
      }

      const orderedDeptIds: number[] = [];
      const validDeptIds = new Set<number>();
      if (candidateDeptIds.size > 0) {
        const allCandidateIds = [...candidateDeptIds];
        const deptRows = rawQueryRows(
          await rawQuery(
            this.SysDept,
            `SELECT id FROM \`sys_dept\` WHERE id IN (${inPlaceholders(allCandidateIds)}) AND is_deleted = 0 ORDER BY \`sort\` ASC, \`id\` ASC`,
            allCandidateIds,
            connection,
          ),
        );
        for (const row of deptRows) {
          const id = Number(row.id);
          orderedDeptIds.push(id);
          validDeptIds.add(id);
        }
      }

      const recomputeUserIds: number[] = [];
      const chosenPrimaryByUser = new Map<number, number>();
      for (const row of userRows) {
        const userId = Number(row.id);
        const legacyDeptId = legacyDeptIdByUser.get(userId) ?? null;
        const remaining = (remainByUser.get(userId) ?? []).map((item) => item.deptId);
        const remainingSet = new Set(remaining);
        if (legacyDeptId !== null && legacyDeptId !== deptId && validDeptIds.has(legacyDeptId)) {
          remainingSet.add(legacyDeptId);
        }
        const currentPrimaryLink = (remainByUser.get(userId) ?? []).find((item) => item.isPrimary)?.deptId;
        if (
          currentPrimaryLink !== undefined &&
          remainingSet.has(currentPrimaryLink) &&
          legacyDeptId === currentPrimaryLink
        ) {
          continue;
        }
        recomputeUserIds.push(userId);
        const nextPrimary = orderedDeptIds.find((id) => remainingSet.has(id));
        if (nextPrimary !== undefined) chosenPrimaryByUser.set(userId, nextPrimary);
      }

      if (recomputeUserIds.length > 0) {
        await rawQuery(
          this.SysUserDept,
          `UPDATE \`sys_user_dept\` SET \`is_primary\` = 0, \`updated_at\` = NOW() WHERE \`user_id\` IN (${inPlaceholders(recomputeUserIds)})`,
          recomputeUserIds,
          connection,
        );
        if (chosenPrimaryByUser.size > 0) {
          const orSql: string[] = [];
          const pairParams: unknown[] = [];
          for (const [userId, primaryDeptId] of chosenPrimaryByUser) {
            orSql.push('(`user_id` = ? AND `dept_id` = ?)');
            pairParams.push(userId, primaryDeptId);
          }
          await rawQuery(
            this.SysUserDept,
            `UPDATE \`sys_user_dept\` SET \`is_primary\` = 1, \`updated_at\` = NOW() WHERE ${orSql.join(' OR ')}`,
            pairParams,
            connection,
          );
        }
        const nonNullUserIds: number[] = [];
        const caseSql: string[] = [];
        const caseParams: unknown[] = [];
        const nullUserIds: number[] = [];
        for (const userId of recomputeUserIds) {
          const primaryDeptId = chosenPrimaryByUser.get(userId);
          if (primaryDeptId !== undefined) {
            nonNullUserIds.push(userId);
            caseSql.push('WHEN ? THEN ?');
            caseParams.push(userId, primaryDeptId);
          } else {
            nullUserIds.push(userId);
          }
        }
        if (nonNullUserIds.length > 0) {
          await rawQuery(
            this.SysUser,
            `UPDATE \`sys_user\` SET \`dept_id\` = CASE \`id\` ${caseSql.join(' ')} END, \`updated_at\` = NOW() WHERE \`id\` IN (${inPlaceholders(nonNullUserIds)})`,
            [...caseParams, ...nonNullUserIds],
            connection,
          );
        }
        if (nullUserIds.length > 0) {
          await rawQuery(
            this.SysUser,
            `UPDATE \`sys_user\` SET \`dept_id\` = NULL, \`updated_at\` = NOW() WHERE \`id\` IN (${inPlaceholders(nullUserIds)})`,
            nullUserIds,
            connection,
          );
        }
      }

      return removedUsers;
    });

    bumpUserOptionsVersion();
    const counts = await this.countUsersByDept([deptId]);
    return { deptId, userCount: counts.get(deptId) ?? 0, removedCount };
  }

  /** 删除部门（软删进入回收站）：存在未删除的子部门或用户时拒绝；保留关联关系，恢复时可原样还原 */
  async deleteDept(rawId: unknown, deletedBy: number): Promise<void> {
    const dept = await this.findDeptOrThrow(rawId);
    const deptId = Number(dept.id);
    const childRows = rawQueryRows(
      await rawQuery(this.SysDept, 'SELECT id FROM `sys_dept` WHERE parent_id = ? AND is_deleted = 0 LIMIT 1', [
        deptId,
      ]),
    );
    if (childRows.length > 0) {
      throw new ApiError(400, '该部门下存在子部门，无法删除');
    }
    const userRows = rawQueryRows(
      await rawQuery(this.SysUser, 'SELECT id FROM `sys_user` WHERE dept_id = ? AND is_deleted = 0 LIMIT 1', [deptId]),
    );
    const relationRows = rawQueryRows(
      await rawQuery(
        this.SysUserDept,
        `SELECT ud.user_id FROM \`sys_user_dept\` ud
         JOIN \`sys_user\` u ON u.id = ud.user_id AND u.is_deleted = 0
         WHERE ud.dept_id = ? LIMIT 1`,
        [deptId],
      ),
    );
    if (userRows.length > 0 || relationRows.length > 0) {
      throw new ApiError(400, '该部门下存在用户，无法删除');
    }
    await rawQuery(
      this.SysDept,
      'UPDATE `sys_dept` SET `is_deleted` = 1, `deleted_by` = ?, `deleted_at` = NOW(), `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 0',
      [deletedBy, deptId],
    );
    bumpUserOptionsVersion();
  }

  /** 各部门直属用户数（按用户-部门关系统计，排除已软删用户；无任何关系记录的用户回退旧 sys_user.dept_id），SQL 聚合 */
  private async countUsersByDept(deptIds: number[]): Promise<Map<number, number>> {
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUserDept,
        `SELECT t.dept_id AS dept_id, COUNT(*) AS n FROM (
           SELECT ud.dept_id AS dept_id, ud.user_id AS user_id FROM \`sys_user_dept\` ud
           JOIN \`sys_user\` u ON u.id = ud.user_id AND u.is_deleted = 0
           UNION ALL
           SELECT u.dept_id AS dept_id, u.id AS user_id FROM \`sys_user\` u
           WHERE u.dept_id IS NOT NULL AND u.is_deleted = 0
             AND NOT EXISTS (SELECT 1 FROM \`sys_user_dept\` ud_any WHERE ud_any.user_id = u.id)
         ) t GROUP BY t.dept_id`,
      ),
    );
    const deptSet = new Set(deptIds);
    const counts = new Map<number, number>();
    for (const row of rows) {
      const deptId = Number(row.dept_id);
      if (deptSet.has(deptId)) {
        counts.set(deptId, Number(row.n));
      }
    }
    return counts;
  }

  private async findDeptOrThrow(rawId: unknown): Promise<SysDept> {
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '部门不存在');
    }
    const dept = await this.SysDept.findOne({ id });
    if (!dept || dept.isDeleted) {
      throw new ApiError(404, '部门不存在');
    }
    return dept;
  }

  private async getDeptItemOrThrow(id: number): Promise<DeptItem> {
    const dept = await this.findDeptOrThrow(id);
    const leadersByDept = await this.loadLeadersByDept(id);
    const candidateLeaderIds = new Set<number>(leadersByDept.get(id) ?? []);
    const legacyLeaderId = nullableId(dept.leaderId);
    if (legacyLeaderId !== null) candidateLeaderIds.add(legacyLeaderId);
    const userNames = await this.loadUserNamesByIds([...candidateLeaderIds]);
    const leaderIds = this.resolveLeaderIds(dept, leadersByDept, userNames);
    const leaderId = leaderIds[0] ?? null;
    const userCounts = await this.countUsersByDept([id]);
    return {
      id: Number(dept.id),
      name: dept.name,
      parentId: nullableId(dept.parentId),
      sort: Number(dept.sort),
      leaderId,
      leaderName: leaderId === null ? null : (userNames.get(leaderId) ?? null),
      leaderIds,
      leaderNames: leaderIds.map((leader) => userNames.get(leader)!),
      userCount: userCounts.get(id) ?? 0,
      dataPermission: Boolean(dept.dataPermission),
    };
  }

  /** 加载部门-负责人关系（可按单部门精确过滤；deptId → 升序用户 id 列表） */
  private async loadLeadersByDept(deptId?: number): Promise<Map<number, number[]>> {
    const rows = rawQueryRows(
      deptId === undefined
        ? await rawQuery(this.SysDeptLeader, 'SELECT dept_id, user_id FROM `sys_dept_leader`')
        : await rawQuery(this.SysDeptLeader, 'SELECT dept_id, user_id FROM `sys_dept_leader` WHERE dept_id = ?', [
            deptId,
          ]),
    );
    const map = new Map<number, number[]>();
    for (const row of rows) {
      const rowDeptId = Number(row.dept_id);
      const list = map.get(rowDeptId) ?? [];
      const userId = Number(row.user_id);
      if (!list.includes(userId)) {
        list.push(userId);
      }
      map.set(rowDeptId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a - b);
    }
    return map;
  }

  /** 按候选负责人 ID 集合精确查询姓名（IN 参数化，空集合不查库） */
  private async loadUserNamesByIds(userIds: number[]): Promise<Map<number, string>> {
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) {
      return new Map();
    }
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUser,
        `SELECT id, name FROM \`sys_user\` WHERE id IN (${inPlaceholders(uniqueIds)}) AND is_deleted = 0`,
        uniqueIds,
      ),
    );
    return new Map(rows.map((row) => [Number(row.id), String(row.name)]));
  }

  /** 解析部门负责人集合：优先关系表；无关系记录时回退旧 sys_dept.leader_id；过滤已不存在的用户 */
  private resolveLeaderIds(
    dept: { id: number | bigint; leaderId: number | bigint | null },
    leadersByDept: Map<number, number[]>,
    userNames: Map<number, string>,
  ): number[] {
    const linked = (leadersByDept.get(Number(dept.id)) ?? []).filter((userId) => userNames.has(userId));
    if (linked.length > 0 || leadersByDept.has(Number(dept.id))) {
      return linked;
    }
    const legacy = nullableId(dept.leaderId);
    return legacy !== null && userNames.has(legacy) ? [legacy] : [];
  }

  /** 校验负责人 id 均存在（IN 精确查） */
  private async validateLeaderIds(leaderIds: number[]): Promise<void> {
    if (leaderIds.length === 0) {
      return;
    }
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUser,
        `SELECT id FROM \`sys_user\` WHERE id IN (${inPlaceholders(leaderIds)}) AND is_deleted = 0`,
        leaderIds,
      ),
    );
    const existing = new Set(rows.map((row) => Number(row.id)));
    if (leaderIds.some((id) => !existing.has(id))) {
      throw new ApiError(400, '负责人不存在');
    }
  }

  /** 整体替换部门-负责人关系（先清空旧关系再单条多行批量参数化 INSERT） */
  private async replaceDeptLeaders(deptId: number, leaderIds: number[]): Promise<void> {
    await this.SysDeptLeader.remove({ deptId }, true);
    if (leaderIds.length === 0) {
      return;
    }
    const valuesSql = leaderIds.map(() => '(?, ?, NOW(), NOW())').join(', ');
    const params: unknown[] = [];
    for (const userId of leaderIds) {
      params.push(deptId, userId);
    }
    await rawQuery(
      this.SysDeptLeader,
      `INSERT INTO \`sys_dept_leader\` (dept_id, user_id, created_at, updated_at) VALUES ${valuesSql}`,
      params,
    );
  }

  /** 沿新上级的祖先链上溯：若遇到当前部门，说明新上级是其下级（会成环） */
  private async ensureNoCycle(deptId: number, newParentId: number): Promise<void> {
    const depts = (await this.SysDept.find()).filter((dept) => !dept.isDeleted);
    const parentOf = new Map<number, number | null>();
    for (const dept of depts) {
      parentOf.set(Number(dept.id), nullableId(dept.parentId));
    }
    const visited = new Set<number>();
    let cursor: number | null = newParentId;
    while (cursor !== null && !visited.has(cursor)) {
      if (cursor === deptId) {
        throw new ApiError(400, '非法的上级部门：不能将部门移动到其下级部门');
      }
      visited.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
  }
}

/** 旧版单个 leaderId 入参 → 负责人集合（null/未传为空数组） */
function parseLegacyLeaderIds(payload: Record<string, unknown>): number[] {
  const leaderId = parseLeaderId(payload.leaderId);
  return leaderId === null ? [] : [leaderId];
}
