import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 用户-角色关联：一个用户可拥有多个角色；删除用户或角色时清理对应关联。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 */
@Model({ tableName: 'sys_user_role' })
export class SysUserRole extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare userId: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare roleId: bigint;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
