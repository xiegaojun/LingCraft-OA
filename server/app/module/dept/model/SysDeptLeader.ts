import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 部门-负责人关联：一个部门可设置多名负责人（按用户 id 升序展示）。
 * 首名负责人同步写入 sys_dept.leader_id 以兼容既有查询；删除用户或部门时清理对应关联。
 * 本表为元数据表，启动时由 Leoric 自动建表（旧库由启动迁移从 sys_dept.leader_id 补齐）。
 */
@Model({ tableName: 'sys_dept_leader' })
export class SysDeptLeader extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare deptId: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare userId: bigint;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
