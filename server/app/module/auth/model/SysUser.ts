import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 内置超级管理员账号（种子创建，不可删除、不可禁用） */
export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = '123456';
export const BCRYPT_ROUNDS = 10;

export type UserStatus = 'enabled' | 'disabled';

/**
 * 用户（GLOSSARY: 系统账号，归属一个或多个部门、至多一个主部门，可拥有多个角色；内置账号 admin 是超级管理员）。
 * 主部门同时保存在 dept_id（兼容旧查询），部门关系明细见 sys_user_dept。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_user' })
export class SysUser extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false, unique: true })
  declare username: string;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 主部门（sys_dept.id）；可为空（尚未分配部门） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare deptId: bigint | null;

  @Attribute(DataTypes.STRING(32), { allowNull: true })
  declare phone: string | null;

  /** 身份证号（18 位国标格式，选填；含校验位校验） */
  @Attribute(DataTypes.STRING(18), { allowNull: true })
  declare idCard: string | null;

  /** 最近一次认证请求时间（登录与受保护请求刷新；退出登录置空；15 分钟内视为在线） */
  @Attribute(DataTypes.DATE, { allowNull: true })
  declare lastSeenAt: Date | null;

  @Attribute(DataTypes.STRING(128), { allowNull: true })
  declare email: string | null;

  /** 头像文件（sys_file.id）；为空时前端使用默认首字母头像 */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare avatarFileId: bigint | null;

  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare passwordHash: string;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare status: UserStatus;

  /** 数据权限开关：开启后仅可见本人直接新建的业务数据（默认关闭；内置超管 admin 始终豁免且服务端强制保持关闭） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare dataPermission: boolean;

  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isBuiltin: boolean;

  /** 软删除标记：删除用户仅软删（进入回收站），保留角色/部门/负责人关联以便原样恢复 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  /** 删除人（sys_user.id；回收站展示，未删除时为 null） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare deletedBy: bigint | null;

  /** 删除时间（未删除时为 null） */
  @Attribute(DataTypes.DATE, { allowNull: true })
  declare deletedAt: Date | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}

/** 内置超管（admin）绕过权限校验，且不可删除、不可禁用 */
export function isSuperAdmin(user: Pick<SysUser, 'username' | 'isBuiltin'>): boolean {
  return user.username === DEFAULT_ADMIN_USERNAME && Boolean(user.isBuiltin);
}
