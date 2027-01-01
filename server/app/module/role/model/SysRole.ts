import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 角色（GLOSSARY: 一组菜单权限与按钮权限的集合；用户的权限是其所拥有全部角色权限的并集）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_role' })
export class SysRole extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 角色名称：必填且全局唯一 */
  @Attribute(DataTypes.STRING(64), { allowNull: false, unique: true })
  declare name: string;

  @Attribute(DataTypes.STRING(255), { allowNull: true })
  declare remark: string | null;

  /** 数据权限开关：开启后引用该角色的用户仅可见本人直接新建的业务数据（默认关闭） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare dataPermission: boolean;

  /** 软删除标记：删除角色仅软删（进入回收站），保留菜单/按钮授权以便原样恢复 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare deletedBy: bigint | null;

  @Attribute(DataTypes.DATE, { allowNull: true })
  declare deletedAt: Date | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
