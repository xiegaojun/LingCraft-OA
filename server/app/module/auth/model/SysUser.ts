import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 内置超级管理员账号（种子创建，不可删除、不可禁用） */
export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = '123456';
export const BCRYPT_ROUNDS = 10;

export type UserStatus = 'enabled' | 'disabled';

/**
 * 用户（GLOSSARY: 系统账号，归属唯一主部门，可拥有多个角色；内置账号 admin 是超级管理员）。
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

  @Attribute(DataTypes.STRING(128), { allowNull: true })
  declare email: string | null;

  /** 头像文件（sys_file.id）；为空时前端使用默认首字母头像 */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare avatarFileId: bigint | null;

  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare passwordHash: string;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare status: UserStatus;

  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isBuiltin: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}

/** 内置超管（admin）绕过权限校验，且不可删除、不可禁用 */
export function isSuperAdmin(user: Pick<SysUser, 'username' | 'isBuiltin'>): boolean {
  return user.username === DEFAULT_ADMIN_USERNAME && Boolean(user.isBuiltin);
}
