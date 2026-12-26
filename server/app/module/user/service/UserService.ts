import { hash } from 'bcryptjs';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { escapeLikeLiteral, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { inPlaceholders, rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { bumpUserOptionsVersion } from '../../../lib/user_options_version.ts';
import { parsePositiveIdListParam, requireObject } from '../../../lib/validation.ts';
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

/** 全局用户选择器搜索条件（仅需登录；默认只查启用用户） */
export interface UserSearchQuery extends ListQuery {
  excludeIds?: number[];
  excludeDeptId?: number | null;
  status?: UserStatus | 'all';
}

/** 用户选择器精简项（绝不包含密码、身份证、手机、邮箱） */
export interface UserSearchItem {
  id: number;
  name: string;
  username: string;
  deptName: string | null;
  primaryDeptId: number | null;
  /** 角色名称集合（按 role_id 升序，供表格化选择弹窗「角色」列展示） */
  roleNames: string[];
  status: UserStatus;
}

/** 用户按 ID 简要回显项（含停用用户与弹窗选择器带出字段；绝不含密码哈希/身份证） */
export interface UserBriefItem {
  id: number;
  name: string;
  username: string;
  phone: string | null;
  email: string | null;
  /** 主部门 id（与 FormUserOption.deptId 口径一致） */
  deptId: number | null;
  deptName: string | null;
  roleNames: string[];
  status: UserStatus;
}

/** SQL 原始用户行映射后的内部形状（列裁剪，不含 password_hash） */
interface UserRowData {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  idCard: string | null;
  lastSeenAt: Date | string | null;
  deptId: number | null;
  status: UserStatus;
  isBuiltin: boolean;
}

function toUserRowData(row: Record<string, unknown>): UserRowData {
  return {
    id: Number(row.id),
    username: String(row.username ?? ''),
    name: String(row.name ?? ''),
    phone: row.phone === null || row.phone === undefined ? null : String(row.phone),
    email: row.email === null || row.email === undefined ? null : String(row.email),
    idCard: row.id_card === null || row.id_card === undefined ? null : String(row.id_card),
    lastSeenAt: (row.last_seen_at as Date | string | null | undefined) ?? null,
    deptId: row.dept_id === null || row.dept_id === undefined ? null : Number(row.dept_id),
    status: row.status as UserStatus,
    isBuiltin: Boolean(row.is_builtin),
  };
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

/**
 * 构造 listUsers 的 WHERE 子句与参数：
 * - deptId 与 resolveUserDepts 的 deptIds 语义严格一致（关系行优先，仅当无任何有效部门关系行时回退 u.dept_id，且部门必须存在）；
 * - keyword 按账号/姓名/手机/邮箱/有效部门名做字面包含匹配（LIKE 通配符按 ESCAPE '!' 转义，忽略大小写）。
 */
/** 部门候选用户 ID 集合（关系行 + 无任何关系行的旧 dept_id 回退，两分支互斥） */
const DEPT_CANDIDATE_UNION_SQL = `(
  SELECT ud.user_id AS user_id FROM \`sys_user_dept\` ud WHERE ud.dept_id = ?
  UNION
  SELECT u2.id AS user_id FROM \`sys_user\` u2
  WHERE u2.dept_id = ? AND NOT EXISTS (SELECT 1 FROM \`sys_user_dept\` x WHERE x.user_id = u2.id)
)`;

function buildKeywordWhere(keyword: string, matchedDeptIds: number[]): { clause: string; params: unknown[] } {
  const like = `%${escapeLikeLiteral(keyword.toLowerCase())}%`;
  const clauses = [
    "LOWER(u.username) LIKE ? ESCAPE '!'",
    "LOWER(u.name) LIKE ? ESCAPE '!'",
    "LOWER(u.phone) LIKE ? ESCAPE '!'",
    "LOWER(u.email) LIKE ? ESCAPE '!'",
  ];
  const params: unknown[] = [like, like, like, like];
  if (matchedDeptIds.length > 0) {
    const inList = inPlaceholders(matchedDeptIds);
    clauses.push(`u.id IN (SELECT ud.user_id FROM \`sys_user_dept\` ud WHERE ud.dept_id IN (${inList}))`);
    clauses.push(
      `(u.dept_id IN (${inList}) AND NOT EXISTS (SELECT 1 FROM \`sys_user_dept\` x WHERE x.user_id = u.id))`,
    );
    params.push(...matchedDeptIds, ...matchedDeptIds);
  }
  return { clause: `(${clauses.join(' OR ')})`, params };
}

function buildUserListWhere(query: UserListQuery, matchedDeptIds: number[]): { whereSql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const deptId = query.deptId ?? null;
  if (deptId !== null) {
    clauses.push(`u.id IN ${DEPT_CANDIDATE_UNION_SQL}`);
    params.push(deptId, deptId);
  }

  if (query.keyword.trim()) {
    const keywordWhere = buildKeywordWhere(query.keyword.trim(), matchedDeptIds);
    clauses.push(keywordWhere.clause);
    params.push(...keywordWhere.params);
  }
  return { whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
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
    const deptId = query.deptId ?? null;
    const keyword = query.keyword.trim();
    const matchedDeptIds =
      keyword.length > 0
        ? rawQueryRows(
            await rawQuery(this.SysDept, "SELECT id FROM `sys_dept` WHERE LOWER(name) LIKE ? ESCAPE '!'", [
              `%${escapeLikeLiteral(keyword.toLowerCase())}%`,
            ]),
          ).map((row) => Number(row.id))
        : [];
    const offset = (query.page - 1) * query.pageSize;

    // 纯部门过滤走候选 ID 派生表（两个互斥分支均走索引，避免外层 sys_user 全表 OR 扫描）
    if (deptId !== null && keyword.length === 0) {
      const fromSql = `FROM ${DEPT_CANDIDATE_UNION_SQL} t`;
      const countRows = rawQueryRows(
        await rawQuery(this.SysUser, `SELECT COUNT(*) AS total ${fromSql}`, [deptId, deptId]),
      );
      const total = Number(countRows[0]?.total ?? 0);
      if (total === 0) {
        return { list: [], total: 0, page: query.page, pageSize: query.pageSize };
      }
      const idRows = rawQueryRows(
        await rawQuery(this.SysUser, `SELECT t.user_id AS id ${fromSql} ORDER BY t.user_id ASC LIMIT ? OFFSET ?`, [
          deptId,
          deptId,
          query.pageSize,
          offset,
        ]),
      );
      const userIds = idRows.map((row) => Number(row.id));
      const list = await this.toUserItemsByIds(userIds);
      return { list, total, page: query.page, pageSize: query.pageSize };
    }

    const { whereSql, params } = buildUserListWhere({ ...query, deptId }, matchedDeptIds);
    const countRows = rawQueryRows(
      await rawQuery(this.SysUser, `SELECT COUNT(*) AS total FROM \`sys_user\` u ${whereSql}`, params),
    );
    const total = Number(countRows[0]?.total ?? 0);
    if (total === 0) {
      return { list: [], total: 0, page: query.page, pageSize: query.pageSize };
    }

    const idRows = rawQueryRows(
      await rawQuery(this.SysUser, `SELECT u.id FROM \`sys_user\` u ${whereSql} ORDER BY u.id ASC LIMIT ? OFFSET ?`, [
        ...params,
        query.pageSize,
        offset,
      ]),
    );
    const userIds = idRows.map((row) => Number(row.id));
    const list = await this.toUserItemsByIds(userIds);
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  /** 全局用户选择器远程搜索（仅需登录）：分页精简字段，默认仅启用用户 */
  async searchUsers(query: UserSearchQuery): Promise<ListPage<UserSearchItem>> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const status = query.status ?? 'enabled';
    if (status !== 'all') {
      clauses.push('u.status = ?');
      params.push(status);
    }
    const keyword = query.keyword.trim().toLowerCase();
    if (keyword) {
      const like = `%${escapeLikeLiteral(keyword)}%`;
      clauses.push(`(
        LOWER(u.username) LIKE ? ESCAPE '!'
        OR LOWER(u.name) LIKE ? ESCAPE '!'
        OR LOWER(u.phone) LIKE ? ESCAPE '!'
        OR LOWER(u.email) LIKE ? ESCAPE '!'
      )`);
      params.push(like, like, like, like);
    }
    const excludeIds = [...new Set(query.excludeIds ?? [])];
    if (excludeIds.length > 0) {
      clauses.push(`u.id NOT IN (${inPlaceholders(excludeIds)})`);
      params.push(...excludeIds);
    }
    if (query.excludeDeptId !== undefined && query.excludeDeptId !== null) {
      // 与 listUsers 的 deptId 正向匹配严格互补（关系行优先，无关系行时回退 u.dept_id）
      clauses.push(`u.id NOT IN ${DEPT_CANDIDATE_UNION_SQL}`);
      params.push(query.excludeDeptId, query.excludeDeptId);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRows = rawQueryRows(
      await rawQuery(this.SysUser, `SELECT COUNT(*) AS total FROM \`sys_user\` u ${whereSql}`, params),
    );
    const total = Number(countRows[0]?.total ?? 0);
    const offset = (query.page - 1) * query.pageSize;
    if (total === 0) {
      return { list: [], total: 0, page: query.page, pageSize: query.pageSize };
    }

    const idRows = rawQueryRows(
      await rawQuery(this.SysUser, `SELECT u.id FROM \`sys_user\` u ${whereSql} ORDER BY u.id ASC LIMIT ? OFFSET ?`, [
        ...params,
        query.pageSize,
        offset,
      ]),
    );
    const userIds = idRows.map((row) => Number(row.id));
    if (userIds.length === 0) {
      return { list: [], total, page: query.page, pageSize: query.pageSize };
    }
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUser,
        `SELECT id, name, username, dept_id, status FROM \`sys_user\` WHERE id IN (${inPlaceholders(userIds)})`,
        userIds,
      ),
    ).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      username: String(row.username),
      deptId: row.dept_id === null || row.dept_id === undefined ? null : Number(row.dept_id),
      status: row.status as UserStatus,
    }));
    const rowById = new Map(rows.map((row) => [row.id, row]));
    const ordered = userIds.map((id) => rowById.get(id)!).filter(Boolean);
    const deptContext = await this.loadDeptContextForUsers(ordered);
    const roleNamesByUserId = await this.loadRoleNamesByUserIds(userIds);
    return {
      list: ordered.map((row) => {
        const { primaryDeptId } = this.resolveUserDepts(row, deptContext.deptLinksByUser, deptContext.deptNames);
        return {
          id: row.id,
          name: row.name,
          username: row.username,
          deptName: primaryDeptId === null ? null : (deptContext.deptNames.get(primaryDeptId) ?? null),
          primaryDeptId,
          roleNames: roleNamesByUserId.get(row.id) ?? [],
          status: row.status,
        };
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** 按 ID 批量回显用户简要信息（仅需登录；含停用用户，按输入 IDs 首次出现顺序返回，上限 200） */
  async listUsersBrief(rawIds: unknown): Promise<UserBriefItem[]> {
    const ids = parsePositiveIdListParam(rawIds, { max: 200, errorMessage: 'ids 必须是最多 200 个正整数' });
    if (ids.length === 0) {
      return [];
    }
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUser,
        `SELECT id, name, username, dept_id, phone, email, status FROM \`sys_user\` WHERE id IN (${inPlaceholders(ids)})`,
        ids,
      ),
    ).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      username: String(row.username),
      phone: row.phone === null || row.phone === undefined ? null : String(row.phone),
      email: row.email === null || row.email === undefined ? null : String(row.email),
      deptId: row.dept_id === null || row.dept_id === undefined ? null : Number(row.dept_id),
      status: row.status as UserStatus,
    }));
    const rowById = new Map(rows.map((row) => [row.id, row]));
    const ordered = ids.map((id) => rowById.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row));
    if (ordered.length === 0) {
      return [];
    }
    const deptContext = await this.loadDeptContextForUsers(ordered);
    const roleNamesByUserId = await this.loadRoleNamesByUserIds(ids);
    return ordered.map((row) => {
      const { primaryDeptId } = this.resolveUserDepts(row, deptContext.deptLinksByUser, deptContext.deptNames);
      return {
        id: row.id,
        name: row.name,
        username: row.username,
        phone: row.phone,
        email: row.email,
        deptId: primaryDeptId,
        deptName: primaryDeptId === null ? null : (deptContext.deptNames.get(primaryDeptId) ?? null),
        roleNames: roleNamesByUserId.get(row.id) ?? [],
        status: row.status,
      };
    });
  }

  /** 单用户详情（权限与列表一致，由控制器校验）：复用精确关联组装，不存在 404 */
  async getUserDetail(rawId: unknown): Promise<UserItem> {
    const user = await this.findUserOrThrow(rawId);
    const items = await this.toUserItemsByIds([Number(user.id)]);
    return items[0];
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

    // bcrypt 哈希在开启事务前计算，避免占用事务连接做 CPU 运算
    const passwordHash = await hash(password, BCRYPT_ROUNDS);
    let userId = 0;
    try {
      await this.SysUser.transaction(async ({ connection }) => {
        const inserted = await rawQuery(
          this.SysUser,
          `INSERT INTO \`sys_user\`
            (username, name, phone, email, id_card, dept_id, status, password_hash, is_builtin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
          [username, name, phone, email, idCard, primaryDeptId, status, passwordHash, 0],
          connection,
        );
        userId = Number(inserted.insertId);
        await this.replaceUserDepts(userId, deptIds, primaryDeptId, connection);
        await this.replaceUserRoles(userId, roleIds, connection);
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `账号「${username}」已存在`);
      }
      throw error;
    }
    bumpUserOptionsVersion();
    return this.getUserItemOrThrow(userId);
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

    const userColumnByKey: Record<string, string> = {
      username: 'username',
      name: 'name',
      phone: 'phone',
      email: 'email',
      idCard: 'id_card',
      status: 'status',
    };
    try {
      await this.SysUser.transaction(async ({ connection }) => {
        const changeKeys = Object.keys(changes).filter((key) => userColumnByKey[key]);
        if (changeKeys.length > 0) {
          const setSql = changeKeys.map((key) => `\`${userColumnByKey[key]}\` = ?`).join(', ');
          const values = changeKeys.map((key) => (changes as Record<string, unknown>)[key] ?? null);
          await rawQuery(
            this.SysUser,
            `UPDATE \`sys_user\` SET ${setSql}, \`updated_at\` = NOW() WHERE \`id\` = ?`,
            [...values, userId],
            connection,
          );
        }
        if (deptAssignment) {
          await this.replaceUserDepts(userId, deptAssignment.deptIds, deptAssignment.primaryDeptId, connection);
        }
        if (hasRoleIds) {
          await this.replaceUserRoles(userId, roleIds, connection);
        }
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `账号「${String(changes.username ?? '')}」已存在`);
      }
      throw error;
    }
    bumpUserOptionsVersion();
    return this.getUserItemOrThrow(userId);
  }

  /** 删除用户：内置超管 admin 不可删除；同时清理其担任的部门负责人引用与角色关联 */
  async deleteUser(rawId: unknown): Promise<void> {
    const user = await this.findUserOrThrow(rawId);
    if (isSuperAdmin(user)) {
      throw new ApiError(400, '内置超管 admin 不可删除');
    }
    await this.removeUserCascade(user);
    bumpUserOptionsVersion();
  }

  /**
   * 批量删除用户（整批原子）：先校验全部 id 存在且均非内置超管 admin，
   * 任一不可删则整批失败并返回具体原因（不存在的 id → 404「用户不存在（ID：x）」；
   * 含 admin → 400「内置超管 admin 不可删除」），校验通过后再逐个删除并清理角色关联与部门负责人引用。
   */
  async batchDeleteUsers(input: unknown): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const inList = inPlaceholders(ids);
    await this.SysUser.transaction(async ({ connection }) => {
      const foundRows = rawQueryRows(
        await rawQuery(
          this.SysUser,
          `SELECT id, username, is_builtin FROM \`sys_user\` WHERE id IN (${inList}) FOR UPDATE`,
          ids,
          connection,
        ),
      );
      const foundIds = new Set(foundRows.map((row) => Number(row.id)));
      for (const id of ids) {
        if (!foundIds.has(id)) {
          throw new ApiError(404, `用户不存在（ID：${id}）`);
        }
      }
      if (foundRows.some((row) => String(row.username) === 'admin' && Boolean(row.is_builtin))) {
        throw new ApiError(400, '内置超管 admin 不可删除');
      }

      // 保持原物理删除与负责人回退语义，所有关联清理、leader_id 回退与用户删除在同一事务连接执行
      const ledDeptRows = rawQueryRows(
        await rawQuery(
          this.SysDept,
          `SELECT DISTINCT id FROM \`sys_dept\` WHERE leader_id IN (${inList})`,
          ids,
          connection,
        ),
      );
      const ledDeptIds = ledDeptRows.map((row) => Number(row.id));
      await rawQuery(this.SysUserRole, `DELETE FROM \`sys_user_role\` WHERE user_id IN (${inList})`, ids, connection);
      await rawQuery(this.SysUserDept, `DELETE FROM \`sys_user_dept\` WHERE user_id IN (${inList})`, ids, connection);
      await rawQuery(
        this.SysDeptLeader,
        `DELETE FROM \`sys_dept_leader\` WHERE user_id IN (${inList})`,
        ids,
        connection,
      );

      if (ledDeptIds.length > 0) {
        const remaining = rawQueryRows(
          await rawQuery(
            this.SysDeptLeader,
            `SELECT dept_id, MIN(user_id) AS min_user_id FROM \`sys_dept_leader\`
             WHERE dept_id IN (${inPlaceholders(ledDeptIds)}) GROUP BY dept_id`,
            ledDeptIds,
            connection,
          ),
        );
        const nextByDept = new Map(remaining.map((row) => [Number(row.dept_id), Number(row.min_user_id)]));
        const caseWhen = ledDeptIds.map(() => 'WHEN ? THEN ?').join(' ');
        const caseParams: unknown[] = [];
        for (const deptId of ledDeptIds) {
          caseParams.push(deptId, nextByDept.get(deptId) ?? null);
        }
        await rawQuery(
          this.SysDept,
          `UPDATE \`sys_dept\` SET \`leader_id\` = CASE \`id\` ${caseWhen} END, \`updated_at\` = NOW() WHERE \`id\` IN (${inPlaceholders(ledDeptIds)})`,
          [...caseParams, ...ledDeptIds],
          connection,
        );
      }
      await rawQuery(this.SysUser, `DELETE FROM \`sys_user\` WHERE id IN (${inList})`, ids, connection);
    });
    bumpUserOptionsVersion();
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
    const passwordHash = await hash(password, BCRYPT_ROUNDS);
    await this.SysUser.update({ id: user.id }, { passwordHash });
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
    const items = await this.toUserItemsByIds([id]);
    if (items.length === 0) {
      throw new ApiError(404, '用户不存在');
    }
    return items[0];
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
    const rows = rawQueryRows(
      await rawQuery(this.SysDept, `SELECT id FROM \`sys_dept\` WHERE id IN (${inPlaceholders(deptIds)})`, deptIds),
    );
    const existing = new Set(rows.map((row) => Number(row.id)));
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

  /** 整体替换用户的部门关系（先删旧关系，再一次批量参数化 INSERT），并同步 sys_user.dept_id = 主部门；传入 connection 时在同一事务连接执行 */
  private async replaceUserDepts(
    userId: number,
    deptIds: number[],
    primaryDeptId: number | null,
    connection?: unknown,
  ): Promise<void> {
    await rawQuery(this.SysUserDept, 'DELETE FROM `sys_user_dept` WHERE user_id = ?', [userId], connection);
    if (deptIds.length > 0) {
      const valuesSql = deptIds.map(() => '(?, ?, ?, NOW(), NOW())').join(', ');
      const params: unknown[] = [];
      for (const deptId of deptIds) {
        params.push(userId, deptId, deptId === primaryDeptId ? 1 : 0);
      }
      await rawQuery(
        this.SysUserDept,
        `INSERT INTO \`sys_user_dept\` (user_id, dept_id, is_primary, created_at, updated_at) VALUES ${valuesSql}`,
        params,
        connection,
      );
    }
    await rawQuery(
      this.SysUser,
      'UPDATE `sys_user` SET `dept_id` = ?, `updated_at` = NOW() WHERE `id` = ?',
      [primaryDeptId, userId],
      connection,
    );
  }

  /** 校验角色 id 均存在（IN 精确查） */
  private async validateRoleIds(roleIds: number[]): Promise<void> {
    if (roleIds.length === 0) {
      return;
    }
    const rows = rawQueryRows(
      await rawQuery(this.SysRole, `SELECT id FROM \`sys_role\` WHERE id IN (${inPlaceholders(roleIds)})`, roleIds),
    );
    const existing = new Set(rows.map((row) => Number(row.id)));
    if (roleIds.some((id) => !existing.has(id))) {
      throw new ApiError(400, '角色不存在');
    }
  }

  /** 整体替换用户的角色集合（先清空旧关联再单条多行批量参数化 INSERT）；传入 connection 时在同一事务连接执行 */
  private async replaceUserRoles(userId: number, roleIds: number[], connection?: unknown): Promise<void> {
    await rawQuery(this.SysUserRole, 'DELETE FROM `sys_user_role` WHERE user_id = ?', [userId], connection);
    if (roleIds.length === 0) {
      return;
    }
    const valuesSql = roleIds.map(() => '(?, ?, NOW(), NOW())').join(', ');
    const params: unknown[] = [];
    for (const roleId of roleIds) {
      params.push(userId, roleId);
    }
    await rawQuery(
      this.SysUserRole,
      `INSERT INTO \`sys_user_role\` (user_id, role_id, created_at, updated_at) VALUES ${valuesSql}`,
      params,
      connection,
    );
  }

  /** 精确查询指定用户集合的角色名称（按 role_id 升序，供 brief 带出字段使用） */
  private async loadRoleNamesByUserIds(userIds: number[]): Promise<Map<number, string[]>> {
    const result = new Map<number, string[]>();
    if (userIds.length === 0) return result;
    const roleLinks = rawQueryRows(
      await rawQuery(
        this.SysUserRole,
        `SELECT user_id, role_id FROM \`sys_user_role\` WHERE user_id IN (${inPlaceholders(userIds)})`,
        userIds,
      ),
    );
    const roleIdsByUser = new Map<number, number[]>();
    const candidateRoleIds = new Set<number>();
    for (const link of roleLinks) {
      const userId = Number(link.user_id);
      const roleId = Number(link.role_id);
      const list = roleIdsByUser.get(userId) ?? [];
      list.push(roleId);
      roleIdsByUser.set(userId, list);
      candidateRoleIds.add(roleId);
    }
    const roleIdList = [...candidateRoleIds];
    if (roleIdList.length === 0) return result;
    const roleRows = rawQueryRows(
      await rawQuery(
        this.SysRole,
        `SELECT id, name FROM \`sys_role\` WHERE id IN (${inPlaceholders(roleIdList)})`,
        roleIdList,
      ),
    );
    const roleNameById = new Map<number, string>(roleRows.map((row) => [Number(row.id), String(row.name)]));
    for (const [userId, roleIds] of roleIdsByUser) {
      const names = roleIds
        .filter((roleId) => roleNameById.has(roleId))
        .sort((a, b) => a - b)
        .map((roleId) => roleNameById.get(roleId)!);
      result.set(userId, names);
    }
    return result;
  }

  /** 仅加载指定用户集合相关的部门关系与涉及部门名称（绝不全量扫部门关系或用户） */
  private async loadDeptContextForUsers(users: Array<{ id: number; deptId: number | null }>): Promise<{
    deptLinksByUser: Map<number, Array<{ deptId: number; isPrimary: boolean }>>;
    deptNames: Map<number, string>;
  }> {
    const userIds = [...new Set(users.map((user) => Number(user.id)))];
    const deptLinksByUser = new Map<number, Array<{ deptId: number; isPrimary: boolean }>>();
    const candidateDeptIds = new Set<number>();
    if (userIds.length > 0) {
      const links = rawQueryRows(
        await rawQuery(
          this.SysUserDept,
          `SELECT user_id, dept_id, is_primary FROM \`sys_user_dept\` WHERE user_id IN (${inPlaceholders(userIds)})`,
          userIds,
        ),
      );
      for (const link of links) {
        const userId = Number(link.user_id);
        const deptId = Number(link.dept_id);
        const list = deptLinksByUser.get(userId) ?? [];
        list.push({ deptId, isPrimary: Boolean(link.is_primary) });
        deptLinksByUser.set(userId, list);
        candidateDeptIds.add(deptId);
      }
    }
    for (const user of users) {
      if (user.deptId !== null) {
        candidateDeptIds.add(user.deptId);
      }
    }
    const deptIdList = [...candidateDeptIds];
    const deptNames = new Map<number, string>();
    if (deptIdList.length > 0) {
      const deptRows = rawQueryRows(
        await rawQuery(
          this.SysDept,
          `SELECT id, name FROM \`sys_dept\` WHERE id IN (${inPlaceholders(deptIdList)})`,
          deptIdList,
        ),
      );
      for (const dept of deptRows) {
        deptNames.set(Number(dept.id), String(dept.name));
      }
    }
    return { deptLinksByUser, deptNames };
  }

  /** 按给定用户 ID 集合精确查询部门/角色关系组装 DTO（列裁剪不含 password_hash；输出顺序与 userIds 一致） */
  private async toUserItemsByIds(userIds: number[]): Promise<UserItem[]> {
    if (userIds.length === 0) {
      return [];
    }
    const userRows = rawQueryRows(
      await rawQuery(
        this.SysUser,
        `SELECT id, username, name, phone, email, id_card, last_seen_at, dept_id, status, is_builtin
         FROM \`sys_user\` WHERE id IN (${inPlaceholders(userIds)})`,
        userIds,
      ),
    ).map(toUserRowData);
    const userById = new Map(userRows.map((row) => [row.id, row]));
    const users = userIds.map((id) => userById.get(id)).filter((user): user is UserRowData => Boolean(user));
    if (users.length === 0) {
      return [];
    }

    const deptContext = await this.loadDeptContextForUsers(users);
    const roleLinks = rawQueryRows(
      await rawQuery(
        this.SysUserRole,
        `SELECT user_id, role_id FROM \`sys_user_role\` WHERE user_id IN (${inPlaceholders(userIds)})`,
        userIds,
      ),
    );
    const roleIdsByUser = new Map<number, number[]>();
    const candidateRoleIds = new Set<number>();
    for (const link of roleLinks) {
      const userId = Number(link.user_id);
      const roleId = Number(link.role_id);
      const list = roleIdsByUser.get(userId) ?? [];
      list.push(roleId);
      roleIdsByUser.set(userId, list);
      candidateRoleIds.add(roleId);
    }
    const roleIdList = [...candidateRoleIds];
    const roleNameById = new Map<number, string>();
    if (roleIdList.length > 0) {
      const roleRows = rawQueryRows(
        await rawQuery(
          this.SysRole,
          `SELECT id, name FROM \`sys_role\` WHERE id IN (${inPlaceholders(roleIdList)})`,
          roleIdList,
        ),
      );
      for (const role of roleRows) {
        roleNameById.set(Number(role.id), String(role.name));
      }
    }

    const { deptLinksByUser, deptNames } = deptContext;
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
        isSuperAdmin: isSuperAdmin({ username: user.username, isBuiltin: Boolean(user.isBuiltin) }),
        roleIds,
        roleNames: roleIds.map((roleId) => roleNameById.get(roleId)!),
      };
    });
  }

  /**
   * 用户所属部门（主部门在前，其余按 id 升序）；关系表缺失时回退旧 sys_user.dept_id 视为唯一主部门。
   */
  private resolveUserDepts(
    user: { id: number | bigint; deptId: number | bigint | null },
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
