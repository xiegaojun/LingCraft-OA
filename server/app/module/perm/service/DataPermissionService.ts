import { AccessLevel, SingletonProto } from 'egg';
import { inPlaceholders, rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { isSuperAdmin, SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { SysUserDept } from '../../dept/model/SysUserDept.ts';
import { SysUserRole } from '../../role/model/SysUserRole.ts';

/** 数据权限来源类型：用户自身开关 / 所属角色 / 所属部门 */
export type DataPermissionSourceType = 'self' | 'role' | 'dept';

/** 单个来源：类型 + 关联实体 id（self 为 null）+ 名称 + 该来源自身开关状态 */
export interface DataPermissionSource {
  type: DataPermissionSourceType;
  id: number | null;
  name: string;
  enabled: boolean;
}

/** 用户的生效判定结果：实际是否受限（已含 admin 豁免与各来源并集）与全部来源明细 */
export interface DataPermissionState {
  restricted: boolean;
  sources: DataPermissionSource[];
}

/** 判定所需的用户最小信息（SysUser 模型实例或等价投影均可） */
export interface DataPermissionSubject {
  id: number | bigint;
  username: string;
  isBuiltin: boolean;
  dataPermission: boolean;
  deptId?: number | bigint | null;
}

/** self 来源的固定展示名称（供用户卡片 chips 与列表来源小字使用） */
export const DATA_PERMISSION_SELF_SOURCE_NAME = '自身开关';

function nullableId(value: number | bigint | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * 数据权限生效判定（独立叶子模块，仅静态访问元数据模型，避免模块间循环依赖）：
 * - 受限 = 用户自身 dataPermission 开启，或任一未软删关联角色开启，或任一未软删直属部门（含兼任）开启；
 * - 部门归属以 sys_user_dept 关系为准，无任何有效关系行时沿用 sys_user.dept_id 回退口径；
 * - 仅直属成员：不递归子部门、不因部门负责人关系自动纳入；
 * - 内置超管 admin 始终不受限；每次调用实时查库，不缓存（调整即时生效）。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class DataPermissionService {
  /** 判定用户当前是否受限（实时查库） */
  async isRestricted(user: DataPermissionSubject): Promise<boolean> {
    return (await this.resolveForUser(user)).restricted;
  }

  /** 按用户 id 判定当前是否受限（实时查库；用户不存在或已软删返回 false） */
  async isRestrictedById(userId: number): Promise<boolean> {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return false;
    }
    const rows = rawQueryRows(
      await rawQuery(
        SysUser,
        `SELECT id, username, is_builtin, data_permission, dept_id
         FROM \`sys_user\` WHERE id = ? AND is_deleted = 0`,
        [userId],
      ),
    );
    if (rows.length === 0) {
      return false;
    }
    return this.isRestricted({
      id: userId,
      username: String(rows[0].username ?? ''),
      isBuiltin: Boolean(rows[0].is_builtin),
      dataPermission: Boolean(rows[0].data_permission),
      deptId: rows[0].dept_id === null || rows[0].dept_id === undefined ? null : Number(rows[0].dept_id),
    });
  }

  /** 单用户生效判定与全部来源明细（self 在前、角色按 id 升序、部门主部门在前其余按 id 升序） */
  async resolveForUser(user: DataPermissionSubject): Promise<DataPermissionState> {
    const states = await this.resolveForUsers([user]);
    return states.get(Number(user.id)) ?? { restricted: false, sources: [] };
  }

  /** 批量生效判定与来源明细（按用户 id 精确查询关联关系，绝不全库扫描） */
  async resolveForUsers(users: DataPermissionSubject[]): Promise<Map<number, DataPermissionState>> {
    const result = new Map<number, DataPermissionState>();
    const subjectById = new Map<number, DataPermissionSubject>();
    for (const user of users) {
      subjectById.set(Number(user.id), user);
    }
    const userIds = [...subjectById.keys()];
    if (userIds.length === 0) {
      return result;
    }
    const userPlaceholders = inPlaceholders(userIds);

    // 关联角色（仅未软删）：角色按 id 升序
    const roleRows = rawQueryRows(
      await rawQuery(
        SysUserRole,
        `SELECT ur.user_id AS user_id, r.id AS id, r.name AS name, r.data_permission AS data_permission
         FROM \`sys_user_role\` ur
         JOIN \`sys_role\` r ON r.id = ur.role_id AND r.is_deleted = 0
         WHERE ur.user_id IN (${userPlaceholders})
         ORDER BY r.id ASC`,
        userIds,
      ),
    );
    const roleSourcesByUser = new Map<number, DataPermissionSource[]>();
    for (const row of roleRows) {
      const userId = Number(row.user_id);
      const roleId = Number(row.id);
      const list = roleSourcesByUser.get(userId) ?? [];
      if (list.some((source) => source.id === roleId)) {
        continue;
      }
      list.push({ type: 'role', id: roleId, name: String(row.name), enabled: Boolean(row.data_permission) });
      roleSourcesByUser.set(userId, list);
    }

    // 直属部门（仅未软删，含兼任；不递归子部门、不按负责人关系纳入）
    const deptLinkRows = rawQueryRows(
      await rawQuery(
        SysUserDept,
        `SELECT ud.user_id AS user_id, ud.dept_id AS dept_id, ud.is_primary AS is_primary,
                d.name AS name, d.data_permission AS data_permission
         FROM \`sys_user_dept\` ud
         JOIN \`sys_dept\` d ON d.id = ud.dept_id AND d.is_deleted = 0
         WHERE ud.user_id IN (${userPlaceholders})
         ORDER BY d.id ASC`,
        userIds,
      ),
    );
    const deptLinksByUser = new Map<
      number,
      Array<{ deptId: number; isPrimary: boolean; name: string; enabled: boolean }>
    >();
    for (const row of deptLinkRows) {
      const userId = Number(row.user_id);
      const deptId = Number(row.dept_id);
      const list = deptLinksByUser.get(userId) ?? [];
      if (list.some((link) => link.deptId === deptId)) {
        continue;
      }
      list.push({
        deptId,
        isPrimary: Boolean(row.is_primary),
        name: String(row.name),
        enabled: Boolean(row.data_permission),
      });
      deptLinksByUser.set(userId, list);
    }

    // 关系行缺失时回退旧 sys_user.dept_id（与现有成员解析口径一致，部门必须未软删）
    const fallbackDeptIdByUser = new Map<number, number>();
    const fallbackDeptIds = new Set<number>();
    for (const [userId, user] of subjectById) {
      if ((deptLinksByUser.get(userId)?.length ?? 0) > 0) {
        continue;
      }
      const legacyDeptId = nullableId(user.deptId);
      if (legacyDeptId !== null) {
        fallbackDeptIdByUser.set(userId, legacyDeptId);
        fallbackDeptIds.add(legacyDeptId);
      }
    }
    const fallbackDeptInfo = new Map<number, { name: string; enabled: boolean }>();
    if (fallbackDeptIds.size > 0) {
      const fallbackIdList = [...fallbackDeptIds];
      const deptRows = rawQueryRows(
        await rawQuery(
          SysDept,
          `SELECT id, name, data_permission FROM \`sys_dept\`
           WHERE id IN (${inPlaceholders(fallbackIdList)}) AND is_deleted = 0`,
          fallbackIdList,
        ),
      );
      for (const row of deptRows) {
        fallbackDeptInfo.set(Number(row.id), {
          name: String(row.name),
          enabled: Boolean(row.data_permission),
        });
      }
    }

    for (const [userId, user] of subjectById) {
      const sources: DataPermissionSource[] = [
        {
          type: 'self',
          id: null,
          name: DATA_PERMISSION_SELF_SOURCE_NAME,
          enabled: Boolean(user.dataPermission),
        },
        ...(roleSourcesByUser.get(userId) ?? []),
      ];
      const deptLinks = deptLinksByUser.get(userId) ?? [];
      if (deptLinks.length > 0) {
        const orderedDepts = [...deptLinks].sort(
          (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.deptId - b.deptId,
        );
        for (const link of orderedDepts) {
          sources.push({ type: 'dept', id: link.deptId, name: link.name, enabled: link.enabled });
        }
      } else {
        const legacyDeptId = fallbackDeptIdByUser.get(userId);
        const info = legacyDeptId === undefined ? undefined : fallbackDeptInfo.get(legacyDeptId);
        if (legacyDeptId !== undefined && info) {
          sources.push({ type: 'dept', id: legacyDeptId, name: info.name, enabled: info.enabled });
        }
      }
      const exempt = isSuperAdmin({ username: user.username, isBuiltin: Boolean(user.isBuiltin) });
      const restricted = exempt ? false : sources.some((source) => source.enabled);
      result.set(userId, { restricted, sources });
    }
    return result;
  }
}
