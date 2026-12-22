import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { bumpUserOptionsVersion } from '../../../lib/user_options_version.ts';
import { requireObject } from '../../../lib/validation.ts';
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
  children: BasicDeptTreeNode[];
}

function inPlaceholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}

/** 组织架构候选项：用户列表（设置部门负责人时选择） */
export interface DeptUserOption {
  id: number;
  name: string;
  username: string;
  status: string;
}

const NAME_MAX_LENGTH = 64;
const SORT_MIN = -2147483648;
const SORT_MAX = 2147483647;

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
        'SELECT id, name, parent_id, sort, leader_id FROM `sys_dept` ORDER BY sort ASC, id ASC',
      ),
    ).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      parentId: row.parent_id === null || row.parent_id === undefined ? null : Number(row.parent_id),
      sort: Number(row.sort),
      leaderId: row.leader_id === null || row.leader_id === undefined ? null : Number(row.leader_id),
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

  /** 轻量部门树（仅 id/name/parentId/sort/children，单条 SQL 查部门表，不查用户） */
  async getBasicDeptTree(): Promise<BasicDeptTreeNode[]> {
    const depts = rawQueryRows(
      await rawQuery(this.SysDept, 'SELECT id, name, parent_id, sort FROM `sys_dept` ORDER BY sort ASC, id ASC'),
    );
    const nodeMap = new Map<number, BasicDeptTreeNode>();
    for (const dept of depts) {
      nodeMap.set(Number(dept.id), {
        id: Number(dept.id),
        name: String(dept.name),
        parentId: nullableId(dept.parent_id as bigint | null),
        sort: Number(dept.sort),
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
      await rawQuery(this.SysUser, 'SELECT id, name, username, status FROM `sys_user` ORDER BY id ASC'),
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
      if (!parent) {
        throw new ApiError(400, '上级部门不存在');
      }
    }
    const sort = payload.sort === undefined ? 0 : parseSort(payload.sort);
    const leaderIds = 'leaderIds' in payload ? parseLeaderIds(payload.leaderIds) : parseLegacyLeaderIds(payload);
    await this.validateLeaderIds(leaderIds);

    const dept = await this.SysDept.create({ name, parentId, sort, leaderId: leaderIds[0] ?? null });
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
    const changes: { name?: string; parentId?: number | null; sort?: number; leaderId?: number | null } = {};

    if ('name' in payload) {
      changes.name = parseDeptName(payload.name);
    }
    if ('parentId' in payload) {
      const parentId = parseParentId(payload.parentId);
      if (parentId !== null) {
        if (parentId === deptId) {
          throw new ApiError(400, '非法的上级部门：不能将部门设置为自己的上级');
        }
        const parent = await this.SysDept.findOne({ id: parentId });
        if (!parent) {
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
      if (!parent) {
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
    const all = await this.SysDept.find();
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
    if (sortChanges.length > 0) {
      const caseWhen = sortChanges.map(() => 'WHEN ? THEN ?').join(' ');
      const caseParams: unknown[] = [];
      for (const change of sortChanges) caseParams.push(change.id, change.sort);
      const ids = sortChanges.map((change) => change.id);
      await rawQuery(
        this.SysDept,
        `UPDATE \`sys_dept\` SET \`sort\` = CASE \`id\` ${caseWhen} END WHERE \`id\` IN (${inPlaceholders(ids)})`,
        [...caseParams, ...ids],
      );
    }
    await this.SysDept.update({ id: dept.id }, { parentId, sort: movedSort });
    bumpUserOptionsVersion();
    return this.getDeptItemOrThrow(deptId);
  }

  /** 删除部门：存在子部门或用户（按用户-部门关系表或旧 dept_id）时拒绝删除；成功时清理关系记录 */
  async deleteDept(rawId: unknown): Promise<void> {
    const dept = await this.findDeptOrThrow(rawId);
    const deptId = Number(dept.id);
    const child = await this.SysDept.findOne({ parentId: deptId });
    if (child) {
      throw new ApiError(400, '该部门下存在子部门，无法删除');
    }
    const user = await this.SysUser.findOne({ deptId });
    const relation = await this.SysUserDept.findOne({ deptId });
    if (user || relation) {
      throw new ApiError(400, '该部门下存在用户，无法删除');
    }
    await this.SysUserDept.remove({ deptId }, true);
    await this.SysDeptLeader.remove({ deptId }, true);
    await dept.remove(true);
    bumpUserOptionsVersion();
  }

  /** 各部门直属用户数（按用户-部门关系统计；无任何关系记录的用户回退旧 sys_user.dept_id），SQL 聚合 */
  private async countUsersByDept(deptIds: number[]): Promise<Map<number, number>> {
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUserDept,
        `SELECT t.dept_id AS dept_id, COUNT(*) AS n FROM (
           SELECT ud.dept_id AS dept_id, ud.user_id AS user_id FROM \`sys_user_dept\` ud
           UNION ALL
           SELECT u.dept_id AS dept_id, u.id AS user_id FROM \`sys_user\` u
           WHERE u.dept_id IS NOT NULL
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
    if (!dept) {
      throw new ApiError(404, '部门不存在');
    }
    return dept;
  }

  private async getDeptItemOrThrow(id: number): Promise<DeptItem> {
    const dept = await this.SysDept.findOne({ id });
    if (!dept) {
      throw new ApiError(404, '部门不存在');
    }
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
        `SELECT id, name FROM \`sys_user\` WHERE id IN (${inPlaceholders(uniqueIds)})`,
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
      await rawQuery(this.SysUser, `SELECT id FROM \`sys_user\` WHERE id IN (${inPlaceholders(leaderIds)})`, leaderIds),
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
    const depts = await this.SysDept.find();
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
