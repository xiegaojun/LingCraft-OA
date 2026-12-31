import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 用户-部门关联：一个用户可归属多个部门，至多一个主部门（isPrimary）。
 * 主部门同步写入 sys_user.dept_id 以兼容既有查询；删除用户或部门时清理对应关联。
 * 本表为元数据表，启动时由 Leoric 自动建表（旧库由启动迁移从 sys_user.dept_id 补齐）。
 */
@Model({ tableName: 'sys_user_dept' })
export class SysUserDept extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare userId: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare deptId: bigint;

  /** 是否主部门：同一用户至多一行为 true */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isPrimary: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
