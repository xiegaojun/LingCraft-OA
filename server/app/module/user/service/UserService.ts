import { hashSync } from 'bcryptjs';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import { BCRYPT_ROUNDS, isSuperAdmin, SysUser, type UserStatus } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { SysDeptLeader } from '../../dept/model/SysDeptLeader.ts';
import { SysRole } from '../../role/model/SysRole.ts';
import { SysUserRole } from '../../role/model/SysUserRole.ts';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  parseEmail,
  parseIdCard,
  parseName,
  parsePhone,
} from '../lib/user-input.ts';
import { SysUserDept } from '../../dept/model/SysUserDept.ts';

/** 用户列表查询：统一分页/关键字 + 可选部门过滤（主部门或任一所属部门，含兼任部门） */
export interface UserListQuery extends ListQuery {
  deptId?: number | null;
}

/** 用户（列表项）：不含密码哈希；admin 为内置超管（不可删除、不可停用）；角色多选 */
export interface UserItem {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** 身份证号（18 位国标格式，选填） */
  idCard: string | null;
  /** 是否在线：最近 15 分钟内有认证请求 */
  online: boolean;
  /** 最近一次认证请求时间（ISO 字符串）；从未认证/已登出为 null */
  lastSeenAt: string | null;
  /** 主部门 id（兼容旧字段，无主部门时为 null） */
  deptId: number | null;
  /** 主部门名称（兼容旧字段） */
  deptName: string | null;
  /** 所属部门 id 集合（主部门在前，其余按 id 升序） */
  deptIds: number[];
  /** 主部门 id（至多一个，可为 null） */
  primaryDeptId: number | null;
  /** 所属部门名称集合（与 deptIds 一一对应、顺序一致） */
  deptNames: string[];
  status: UserStatus;
  isBuiltin: boolean;
  isSuperAdmin: boolean;
  /** 角色 id 集合（按角色 id 升序） */
  roleIds: number[];
  /** 角色名称集合（与 roleIds 一一对应、顺序一致） */
  roleNames: string[];
}

const USERNAME_MAX_LENGTH = 64;
const USER_STATUSES: UserStatus[] = ['enabled', 'disabled'];
/** 在线判定阈值：最近 15 分钟内有认证请求 */
const ONLINE_WINDOW_MS = 15 * 60 * 1000;

function toIsoString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isOnline(lastSeenAt: Date | string | null | undefined, now: number = Date.now()): boolean {
  if (lastSeenAt === null || lastSeenAt === undefined) {
    return false;
  }
  const time = lastSeenAt instanceof Date ? lastSeenAt.getTime() : new Date(lastSeenAt).getTime();
  return Number.isFinite(time) && now - time <= ONLINE_WINDOW_MS;
}

function parseUsername(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入账号');
  }
  const username = value.trim();
  if (username.length > USERNAME_MAX_LENGTH) {
    throw new ApiError(400, `账号不能超过 ${USERNAME_MAX_LENGTH} 个字符`);
  }
  if (/\s/.test(username)) {
    throw new ApiError(400, '账号不能包含空白字符');
  }
  return username;
}

function parsePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiError(400, '请输入密码');
  }
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw new ApiError(400, `密码长度需为 ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 个字符`);
  }
  return value;
}

function parseStatus(value: unknown): UserStatus {
  if (typeof value !== 'string' || !USER_STATUSES.includes(value as UserStatus)) {
    throw new ApiError(400, '用户状态不合法');
  }
  return value as UserStatus;
}

/** 部门 id：null/undefined 表示不分配部门；其余必须是正整数 id（存在性由调用方校验） */
function parseDeptId(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, '部门不存在');
  }
  return value;
}

/** 所属部门 id 集合：必须为数组，元素为正整数；去重并升序（存在性由调用方校验） */
function parseDeptIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, '部门格式不正确');
  }
  const ids = new Set<number>();
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      throw new ApiError(400, '部门不存在');
    }
    ids.add(item);
  }
  return [...ids].sort((a, b) => a - b);
}

/** 角色 id 集合：必须为数组，元素为正整数；去重并升序（存在性由调用方校验） */
function parseRoleIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, '角色格式不正确');
  }
  const ids = new Set<number>();
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      throw new ApiError(400, '角色格式不正确');
    }
    ids.add(item);
  }
  return [...ids].sort((a, b) => a - b);
}

function nullableId(value: bigint | number | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class UserService {
  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly SysRole: typeof SysRole;

  @Inject()
  private readonly SysUserRole: typeof SysUserRole;

  @Inject()
  private readonly SysUserDept: typeof SysUserDept;

  @Inject()
  private readonly SysDeptLeader: typeof SysDeptLeader;

  /**
   * 用户管理列表（统一分页形状，按 id 升序）：`keyword` 按账号/姓名/手机/邮箱/部门名称模糊搜索
   * （忽略大小写与首尾空白）；`deptId` 按部门过滤（主部门或任一所属部门为该部门的用户，含兼任部门）；
   * 未传分页参数按默认分页返回。
   */
  async listUsers(query: UserListQuery): Promise<ListPage<UserItem>> {
    const users = await this.SysUser.find().order('id', 'asc');
    const items = await this.toUserItems(users);
    const deptId = query.deptId ?? null;
    const scoped = deptId === null ? items : items.filter((item) => item.deptIds.includes(deptId));
    const keyword = query.keyword.toLowerCase();
    const filtered = keyword
      ? scoped.filter((item) =>
          [item.username, item.name, item.phone ?? '', item.email ?? '', ...item.deptNames].some((field) =>
            field.toLowerCase().includes(keyword),
          ),
        )
      : scoped;
    return paginate(filtered, query);
  }

  /** 新增用户：账号唯一、必填校验、密码 bcryptjs 哈希存储；默认启用；可同时分配多个角色 */
  async createUser(input: unknown): Promise<UserItem> {
    const payload = requireObject(input);
    const username = parseUsername(payload.username);
    const name = parseName(payload.name);
    const password = parsePassword(payload.password);
    const phone = parsePhone(payload.phone);
    const email = parseEmail(payload.email);
    const idCard = parseIdCard(payload.idCard);
    const { deptIds, primaryDeptId } = await this.resolveCreateDeptAssignment(payload);
    const status = payload.status === undefined ? 'enabled' : parseStatus(payload.status);
    const roleIds = 'roleIds' in payload ? parseRoleIds(payload.roleIds) : [];
    await this.validateRoleIds(roleIds);
    await this.ensureUsernameAvailable(username);

    try {
      const user = await this.SysUser.create({
        username,
        name,
        phone,
        email,
        idCard,
        deptId: primaryDeptId,
        status,
        passwordHash: hashSync(password, BCRYPT_ROUNDS),
        isBuiltin: false,
      });
      await this.replaceUserDepts(Number(user.id), deptIds, primaryDeptId);
      await this.replaceUserRoles(Number(user.id), roleIds);
      return this.getUserItemOrThrow(Number(user.id));
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `账号「${username}」已存在`);
      }
      throw error;
    }
  }

  /**
   * 编辑用户：可修改账号、姓名、手机、邮箱、部门与状态（启用/停用），并可整体替换所分配的多个角色。
   * 内置超管 admin 不可停用、不可修改账号；账号全局唯一（排除自身）。
   */
  async updateUser(rawId: unknown, input: unknown): Promise<UserItem> {
    const user = await this.findUserOrThrow(rawId);
    const userId = Number(user.id);
    const superAdmin = isSuperAdmin(user);
    const payload = requireObject(input);
    const changes: {
      username?: string;
      name?: string;
      phone?: string | null;
      email?: string | null;
      idCard?: string | null;
      deptId?: number | null;
      status?: UserStatus;
    } = {};
    const deptAssignment = await this.resolveUpdateDeptAssignment(payload, userId);
    const hasRoleIds = 'roleIds' in payload;
    let roleIds: number[] = [];
    if (hasRoleIds) {
      roleIds = parseRoleIds(payload.roleIds);
      await this.validateRoleIds(roleIds);
    }

    if ('username' in payload) {
      const username = parseUsername(payload.username);
      if (superAdmin && username !== user.username) {
        throw new ApiError(400, '内置超管 admin 不可修改账号');
      }
      if (username !== user.username) {
        await this.ensureUsernameAvailable(username, userId);
      }
      changes.username = username;
    }
    if ('name' in payload) {
      changes.name = parseName(payload.name);
    }
    if ('phone' in payload) {
      changes.phone = parsePhone(payload.phone);
    }
    if ('email' in payload) {
      changes.email = parseEmail(payload.email);
    }
    if ('idCard' in payload) {
      changes.idCard = parseIdCard(payload.idCard);
    }
    if ('status' in payload) {
      const status = parseStatus(payload.status);
      if (superAdmin && status !== 'enabled') {
        throw new ApiError(400, '内置超管 admin 不可停用');
      }
      changes.status = status;
    }

    if (Object.keys(changes).length > 0) {
      try {
        await this.SysUser.update({ id: user.id }, changes);
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new ApiError(400, `账号「${String(changes.username ?? '')}」已存在`);
        }
        throw error;
      }
    }
    if (deptAssignment) {
      await this.replaceUserDepts(userId, deptAssignment.deptIds, deptAssignment.primaryDeptId);
    }
    if (hasRoleIds) {
      await this.replaceUserRoles(userId, roleIds);
    }
    return this.getUserItemOrThrow(userId);
  }

  /** 删除用户：内置超管 admin 不可删除；同时清理其担任的部门负责人引用与角色关联 */
  async deleteUser(rawId: unknown): Promise<void> {
    const user = await this.findUserOrThrow(rawId);
    if (isSuperAdmin(user)) {
      throw new ApiError(400, '内置超管 admin 不可删除');
    }
    await this.removeUserCascade(user);
  }

  /**
   * 批量删除用户（整批原子）：先校验全部 id 存在且均非内置超管 admin，
   * 任一不可删则整批失败并返回具体原因（不存在的 id → 404「用户不存在（ID：x）」；
   * 含 admin → 400「内置超管 admin 不可删除」），校验通过后再逐个删除并清理角色关联与部门负责人引用。
   */
  async batchDeleteUsers(input: unknown): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const users: SysUser[] = [];
    for (const id of ids) {
      const user = await this.SysUser.findOne({ id });
      if (!user) {
        throw new ApiError(404, `用户不存在（ID：${id}）`);
      }
      users.push(user);
    }
    if (users.some((user) => isSuperAdmin(user))) {
      throw new ApiError(400, '内置超管 admin 不可删除');
    }
    for (const user of users) {
      await this.removeUserCascade(user);
    }
  }

  /** 删除用户并清理其角色关联与部门负责人引用（调用方须先完成全部业务校验） */
  private async removeUserCascade(user: SysUser): Promise<void> {
    const userId = Number(user.id);
    await this.SysUserRole.remove({ userId }, true);
    await this.SysUserDept.remove({ userId }, true);
    const ledDepts = await this.SysDept.find({ leaderId: userId });
    await this.SysDeptLeader.remove({ userId }, true);
    for (const dept of ledDepts) {
      const remaining = await this.SysDeptLeader.find({ deptId: Number(dept.id) });
      const nextLeaderId = remaining.length > 0 ? Math.min(...remaining.map((row) => Number(row.userId))) : null;
      await this.SysDept.update({ id: dept.id }, { leaderId: nextLeaderId });
    }
    await user.remove(true);
  }

  /** 重置密码：新密码 bcryptjs 哈希存储（admin 亦可重置） */
  async resetPassword(rawId: unknown, input: unknown): Promise<void> {
    const user = await this.findUserOrThrow(rawId);
    const payload = requireObject(input);
    const password = parsePassword(payload.password);
    await this.SysUser.update({ id: user.id }, { passwordHash: hashSync(password, BCRYPT_ROUNDS) });
  }

  private async findUserOrThrow(rawId: unknown): Promise<SysUser> {
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '用户不存在');
    }
    const user = await this.SysUser.findOne({ id });
    if (!user) {
      throw new ApiError(404, '用户不存在');
    }
    return user;
  }

  private async getUserItemOrThrow(id: number): Promise<UserItem> {
    const user = await this.SysUser.findOne({ id });
    if (!user) {
      throw new ApiError(404, '用户不存在');
    }
    const [item] = await this.toUserItems([user]);
    return item;
  }

  private async ensureUsernameAvailable(username: string, excludeId?: number): Promise<void> {
    const existing = await this.SysUser.findOne({ username });
    if (existing && Number(existing.id) !== excludeId) {
      throw new ApiError(400, `账号「${username}」已存在`);
    }
  }

  private async validateDeptIds(deptIds: number[]): Promise<void> {
    if (deptIds.length === 0) {
      return;
    }
    const existing = new Set((await this.SysDept.find()).map((dept) => Number(dept.id)));
    if (deptIds.some((id) => !existing.has(id))) {
      throw new ApiError(400, '部门不存在');
    }
  }

  /** 解析新增用户的部门分配：兼容旧 deptId；deptIds + primaryDeptId；主部门必须在所属部门中 */
  private async resolveCreateDeptAssignment(
    payload: Record<string, unknown>,
  ): Promise<{ deptIds: number[]; primaryDeptId: number | null }> {
    const hasDeptIds = 'deptIds' in payload;
    const hasPrimary = 'primaryDeptId' in payload;
    const hasLegacy = 'deptId' in payload;
    let deptIds: number[];
    let primaryDeptId: number | null;
    if (hasDeptIds) {
      deptIds = parseDeptIds(payload.deptIds);
      if (hasPrimary) {
        primaryDeptId = parseDeptId(payload.primaryDeptId);
        if (primaryDeptId !== null && !deptIds.includes(primaryDeptId)) {
          throw new ApiError(400, '主部门必须是所属部门之一');
        }
      } else if (hasLegacy) {
        const legacy = parseDeptId(payload.deptId);
        primaryDeptId = legacy !== null && deptIds.includes(legacy) ? legacy : (deptIds[0] ?? null);
      } else {
        primaryDeptId = deptIds[0] ?? null;
      }
    } else if (hasPrimary) {
      primaryDeptId = parseDeptId(payload.primaryDeptId);
      deptIds = primaryDeptId === null ? [] : [primaryDeptId];
    } else {
      primaryDeptId = parseDeptId(hasLegacy ? payload.deptId : null);
      deptIds = primaryDeptId === null ? [] : [primaryDeptId];
    }
    await this.validateDeptIds(deptIds);
    return { deptIds, primaryDeptId };
  }

  /** 解析更新用户的部门分配：未传部门相关字段返回 null（保持不变）；规则同新增 */
  private async resolveUpdateDeptAssignment(
    payload: Record<string, unknown>,
    userId: number,
  ): Promise<{ deptIds: number[]; primaryDeptId: number | null } | null> {
    const hasDeptIds = 'deptIds' in payload;
    const hasPrimary = 'primaryDeptId' in payload;
    const hasLegacy = 'deptId' in payload;
    if (!hasDeptIds && !hasPrimary && !hasLegacy) {
      return null;
    }
    const existingRows = await this.SysUserDept.find({ userId });
    const currentDeptIds = existingRows.map((row) => Number(row.deptId)).sort((a, b) => a - b);
    const currentPrimaryRow = existingRows.find((row) => Boolean(row.isPrimary));
    const currentPrimary = currentPrimaryRow ? Number(currentPrimaryRow.deptId) : null;
    let deptIds: number[];
    let primaryDeptId: number | null;
    if (hasDeptIds) {
      deptIds = parseDeptIds(payload.deptIds);
      if (hasPrimary) {
        primaryDeptId = parseDeptId(payload.primaryDeptId);
        if (primaryDeptId !== null && !deptIds.includes(primaryDeptId)) {
          throw new ApiError(400, '主部门必须是所属部门之一');
        }
      } else if (hasLegacy) {
        const legacy = parseDeptId(payload.deptId);
        primaryDeptId =
          legacy !== null && deptIds.includes(legacy)
            ? legacy
            : currentPrimary !== null && deptIds.includes(currentPrimary)
              ? currentPrimary
              : (deptIds[0] ?? null);
      } else {
        primaryDeptId =
          currentPrimary !== null && deptIds.includes(currentPrimary) ? currentPrimary : (deptIds[0] ?? null);
      }
    } else if (hasPrimary && !hasLegacy) {
      primaryDeptId = parseDeptId(payload.primaryDeptId);
      if (primaryDeptId !== null && !currentDeptIds.includes(primaryDeptId)) {
        throw new ApiError(400, '主部门必须是所属部门之一');
      }
      deptIds = currentDeptIds;
    } else {
      primaryDeptId = parseDeptId(hasLegacy ? payload.deptId : null);
      deptIds = primaryDeptId === null ? [] : [primaryDeptId];
    }
    await this.validateDeptIds(deptIds);
    return { deptIds, primaryDeptId };
  }

  /** 整体替换用户的部门关系（主部门标记 isPrimary），并同步 sys_user.dept_id = 主部门 */
  private async replaceUserDepts(userId: number, deptIds: number[], primaryDeptId: number | null): Promise<void> {
    await this.SysUserDept.remove({ userId }, true);
    for (const deptId of deptIds) {
      await this.SysUserDept.create({ userId, deptId, isPrimary: deptId === primaryDeptId });
    }
    await this.SysUser.update({ id: userId }, { deptId: primaryDeptId });
  }

  /** 校验角色 id 均存在 */
  private async validateRoleIds(roleIds: number[]): Promise<void> {
    if (roleIds.length === 0) {
      return;
    }
    const roles = await this.SysRole.find();
    const existing = new Set(roles.map((role) => Number(role.id)));
    if (roleIds.some((id) => !existing.has(id))) {
      throw new ApiError(400, '角色不存在');
    }
  }

  /** 整体替换用户的角色集合（先清空旧关联再写入） */
  private async replaceUserRoles(userId: number, roleIds: number[]): Promise<void> {
    await this.SysUserRole.remove({ userId }, true);
    for (const roleId of roleIds) {
      await this.SysUserRole.create({ userId, roleId });
    }
  }

  private async toUserItems(users: SysUser[]): Promise<UserItem[]> {
    const depts = await this.SysDept.find();
    const deptNames = new Map(depts.map((dept) => [Number(dept.id), dept.name]));
    const roles = await this.SysRole.find();
    const roleNameById = new Map(roles.map((role) => [Number(role.id), role.name]));
    const links = await this.SysUserRole.find();
    const roleIdsByUser = new Map<number, number[]>();
    for (const link of links) {
      const userId = Number(link.userId);
      const list = roleIdsByUser.get(userId) ?? [];
      list.push(Number(link.roleId));
      roleIdsByUser.set(userId, list);
    }
    const deptLinks = await this.SysUserDept.find();
    const deptLinksByUser = new Map<number, Array<{ deptId: number; isPrimary: boolean }>>();
    for (const link of deptLinks) {
      const userId = Number(link.userId);
      const list = deptLinksByUser.get(userId) ?? [];
      list.push({ deptId: Number(link.deptId), isPrimary: Boolean(link.isPrimary) });
      deptLinksByUser.set(userId, list);
    }
    return users.map((user) => {
      const { deptIds, primaryDeptId } = this.resolveUserDepts(user, deptLinksByUser, deptNames);
      const roleIds = (roleIdsByUser.get(Number(user.id)) ?? [])
        .filter((roleId) => roleNameById.has(roleId))
        .sort((a, b) => a - b);
      return {
        id: Number(user.id),
        username: user.username,
        name: user.name,
        phone: user.phone ?? null,
        email: user.email ?? null,
        idCard: user.idCard ?? null,
        online: isOnline(user.lastSeenAt),
        lastSeenAt: toIsoString(user.lastSeenAt),
        deptId: primaryDeptId,
        deptName: primaryDeptId === null ? null : (deptNames.get(primaryDeptId) ?? null),
        deptIds,
        primaryDeptId,
        deptNames: deptIds.map((deptId) => deptNames.get(deptId)!),
        status: user.status,
        isBuiltin: Boolean(user.isBuiltin),
        isSuperAdmin: isSuperAdmin(user),
        roleIds,
        roleNames: roleIds.map((roleId) => roleNameById.get(roleId)!),
      };
    });
  }

  /**
   * 用户所属部门（主部门在前，其余按 id 升序）；关系表缺失时回退旧 sys_user.dept_id 视为唯一主部门。
   */
  private resolveUserDepts(
    user: SysUser,
    deptLinksByUser: Map<number, Array<{ deptId: number; isPrimary: boolean }>>,
    deptNames: Map<number, string>,
  ): { deptIds: number[]; primaryDeptId: number | null } {
    const links = (deptLinksByUser.get(Number(user.id)) ?? []).filter((link) => deptNames.has(link.deptId));
    if (links.length === 0) {
      const legacy = nullableId(user.deptId);
      if (legacy !== null && deptNames.has(legacy)) {
        return { deptIds: [legacy], primaryDeptId: legacy };
      }
      return { deptIds: [], primaryDeptId: null };
    }
    const primary = links.find((link) => link.isPrimary)?.deptId ?? null;
    const others = [...new Set(links.map((link) => link.deptId))]
      .filter((deptId) => deptId !== primary)
      .sort((a, b) => a - b);
    return { deptIds: primary === null ? others : [primary, ...others], primaryDeptId: primary };
  }
}
