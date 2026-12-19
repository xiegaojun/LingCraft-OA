import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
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
    const depts = await this.SysDept.find().order('sort', 'asc').order('id', 'asc');
    const users = await this.SysUser.find();
    const userNames = new Map<number, string>();
    for (const user of users) {
      userNames.set(Number(user.id), user.name);
    }
    const userCounts = await this.countUsersByDept(depts.map((dept) => Number(dept.id)));
    const leadersByDept = await this.loadLeadersByDept();

    const nodeMap = new Map<number, DeptTreeNode>();
    for (const dept of depts) {
      const id = Number(dept.id);
      const leaderIds = this.resolveLeaderIds(dept, leadersByDept, userNames);
      const leaderId = leaderIds[0] ?? null;
      nodeMap.set(id, {
        id,
        name: dept.name,
        parentId: nullableId(dept.parentId),
        sort: Number(dept.sort),
        leaderId,
        leaderName: leaderId === null ? null : (userNames.get(leaderId) ?? null),
        leaderIds,
        leaderNames: leaderIds.map((leader) => userNames.get(leader)!),
        userCount: userCounts.get(id) ?? 0,
        children: [],
      });
    }

    const roots: DeptTreeNode[] = [];
    for (const dept of depts) {
      const node = nodeMap.get(Number(dept.id))!;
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
    const users = await this.SysUser.find().order('id', 'asc');
    return users.map((user) => ({
      id: Number(user.id),
      name: user.name,
      username: user.username,
      status: user.status,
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
    for (let index = 0; index < siblings.length; index += 1) {
      const sibling = siblings[index];
      const nextSort = (index + 1) * 10;
      if (Number(sibling.id) === deptId) {
        movedSort = nextSort;
        continue;
      }
      if (Number(sibling.sort) !== nextSort) {
        await this.SysDept.update({ id: sibling.id }, { sort: nextSort });
      }
    }
    await this.SysDept.update({ id: dept.id }, { parentId, sort: movedSort });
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
  }

  /** 各部门直属用户数（按用户-部门关系统计；无关系记录的用户回退旧 sys_user.dept_id） */
  private async countUsersByDept(deptIds: number[]): Promise<Map<number, number>> {
    const counts = new Map<number, number>();
    const deptSet = new Set(deptIds);
    const links = await this.SysUserDept.find();
    const linkedUsers = new Set<number>();
    for (const link of links) {
      const userId = Number(link.userId);
      const deptId = Number(link.deptId);
      linkedUsers.add(userId);
      if (deptSet.has(deptId)) {
        counts.set(deptId, (counts.get(deptId) ?? 0) + 1);
      }
    }
    const users = await this.SysUser.find();
    for (const user of users) {
      if (linkedUsers.has(Number(user.id))) {
        continue;
      }
      const legacy = nullableId(user.deptId);
      if (legacy !== null && deptSet.has(legacy)) {
        counts.set(legacy, (counts.get(legacy) ?? 0) + 1);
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
    const users = await this.SysUser.find();
    const userNames = new Map(users.map((user) => [Number(user.id), user.name]));
    const leaderIds = this.resolveLeaderIds(dept, await this.loadLeadersByDept(), userNames);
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

  /** 加载全部部门-负责人关系（deptId → 升序用户 id 列表） */
  private async loadLeadersByDept(): Promise<Map<number, number[]>> {
    const rows = await this.SysDeptLeader.find();
    const map = new Map<number, number[]>();
    for (const row of rows) {
      const deptId = Number(row.deptId);
      const list = map.get(deptId) ?? [];
      const userId = Number(row.userId);
      if (!list.includes(userId)) {
        list.push(userId);
      }
      map.set(deptId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a - b);
    }
    return map;
  }

  /** 解析部门负责人集合：优先关系表；无关系记录时回退旧 sys_dept.leader_id；过滤已不存在的用户 */
  private resolveLeaderIds(
    dept: SysDept,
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

  /** 校验负责人 id 均存在 */
  private async validateLeaderIds(leaderIds: number[]): Promise<void> {
    if (leaderIds.length === 0) {
      return;
    }
    const users = await this.SysUser.find();
    const existing = new Set(users.map((user) => Number(user.id)));
    if (leaderIds.some((id) => !existing.has(id))) {
      throw new ApiError(400, '负责人不存在');
    }
  }

  /** 整体替换部门-负责人关系（先清空旧关系再写入） */
  private async replaceDeptLeaders(deptId: number, leaderIds: number[]): Promise<void> {
    await this.SysDeptLeader.remove({ deptId }, true);
    for (const userId of leaderIds) {
      await this.SysDeptLeader.create({ deptId, userId });
    }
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
