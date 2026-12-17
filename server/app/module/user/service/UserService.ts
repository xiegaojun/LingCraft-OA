import { hashSync } from 'bcryptjs';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { BCRYPT_ROUNDS, isSuperAdmin, SysUser, type UserStatus } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { SysRole } from '../../role/model/SysRole.ts';
import { SysUserRole } from '../../role/model/SysUserRole.ts';

/** 用户（列表项）：不含密码哈希；admin 为内置超管（不可删除、不可停用）；角色多选 */
export interface UserItem {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  status: UserStatus;
  isBuiltin: boolean;
  isSuperAdmin: boolean;
  /** 角色 id 集合（按角色 id 升序） */
  roleIds: number[];
  /** 角色名称集合（与 roleIds 一一对应、顺序一致） */
  roleNames: string[];
}

const USERNAME_MAX_LENGTH = 64;
const NAME_MAX_LENGTH = 64;
const PHONE_MAX_LENGTH = 32;
const EMAIL_MAX_LENGTH = 128;
const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_MAX_LENGTH = 64;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USER_STATUSES: UserStatus[] = ['enabled', 'disabled'];

function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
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

function parseName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入姓名');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `姓名不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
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

function parsePhone(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '手机号格式不正确');
  }
  const phone = value.trim();
  if (!phone) {
    return null;
  }
  if (phone.length > PHONE_MAX_LENGTH) {
    throw new ApiError(400, `手机号不能超过 ${PHONE_MAX_LENGTH} 个字符`);
  }
  return phone;
}

function parseEmail(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '邮箱格式不正确');
  }
  const email = value.trim();
  if (!email) {
    return null;
  }
  if (email.length > EMAIL_MAX_LENGTH) {
    throw new ApiError(400, `邮箱不能超过 ${EMAIL_MAX_LENGTH} 个字符`);
  }
  if (!EMAIL_PATTERN.test(email)) {
    throw new ApiError(400, '邮箱格式不正确');
  }
  return email;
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

function isDuplicateKeyError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number } | null;
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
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

  /** 用户列表（按 id 升序）；`keyword` 按账号/姓名/手机/邮箱模糊搜索（忽略大小写与首尾空白） */
  async listUsers(keywordRaw?: unknown): Promise<UserItem[]> {
    const users = await this.SysUser.find().order('id', 'asc');
    const items = await this.toUserItems(users);
    const keyword = typeof keywordRaw === 'string' ? keywordRaw.trim().toLowerCase() : '';
    if (!keyword) {
      return items;
    }
    return items.filter((item) =>
      [item.username, item.name, item.phone ?? '', item.email ?? ''].some((field) =>
        field.toLowerCase().includes(keyword),
      ),
    );
  }

  /** 新增用户：账号唯一、必填校验、密码 bcryptjs 哈希存储；默认启用；可同时分配多个角色 */
  async createUser(input: unknown): Promise<UserItem> {
    const payload = requireObject(input);
    const username = parseUsername(payload.username);
    const name = parseName(payload.name);
    const password = parsePassword(payload.password);
    const phone = parsePhone(payload.phone);
    const email = parseEmail(payload.email);
    const deptId = parseDeptId(payload.deptId);
    const status = payload.status === undefined ? 'enabled' : parseStatus(payload.status);
    const roleIds = 'roleIds' in payload ? parseRoleIds(payload.roleIds) : [];
    if (deptId !== null) {
      await this.requireDeptExists(deptId);
    }
    await this.validateRoleIds(roleIds);
    await this.ensureUsernameAvailable(username);

    try {
      const user = await this.SysUser.create({
        username,
        name,
        phone,
        email,
        deptId,
        status,
        passwordHash: hashSync(password, BCRYPT_ROUNDS),
        isBuiltin: false,
      });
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
      deptId?: number | null;
      status?: UserStatus;
    } = {};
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
    if ('deptId' in payload) {
      const deptId = parseDeptId(payload.deptId);
      if (deptId !== null) {
        await this.requireDeptExists(deptId);
      }
      changes.deptId = deptId;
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
    const userId = Number(user.id);
    await this.SysUserRole.remove({ userId }, true);
    await this.SysDept.update({ leaderId: userId }, { leaderId: null });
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

  private async requireDeptExists(deptId: number): Promise<void> {
    const dept = await this.SysDept.findOne({ id: deptId });
    if (!dept) {
      throw new ApiError(400, '部门不存在');
    }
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
    return users.map((user) => {
      const deptId = nullableId(user.deptId);
      const roleIds = (roleIdsByUser.get(Number(user.id)) ?? [])
        .filter((roleId) => roleNameById.has(roleId))
        .sort((a, b) => a - b);
      return {
        id: Number(user.id),
        username: user.username,
        name: user.name,
        phone: user.phone ?? null,
        email: user.email ?? null,
        deptId,
        deptName: deptId === null ? null : (deptNames.get(deptId) ?? null),
        status: user.status,
        isBuiltin: Boolean(user.isBuiltin),
        isSuperAdmin: isSuperAdmin(user),
        roleIds,
        roleNames: roleIds.map((roleId) => roleNameById.get(roleId)!),
      };
    });
  }
}
