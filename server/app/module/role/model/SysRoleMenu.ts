import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 角色-菜单授权：角色可访问的菜单集合；删除角色或菜单时清理对应关联。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 */
@Model({ tableName: 'sys_role_menu' })
export class SysRoleMenu extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare roleId: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare menuId: bigint;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
