import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 角色-按钮授权：角色可执行的按钮集合（授权点为按钮配置）；删除角色/按钮/菜单时清理对应关联。
 * - configId：按钮配置 id（新模型授权点，sys_menu_button.id）；
 * - buttonId：按钮定义 id（v1 兼容字段；新行由按钮配置的 buttonId 推导，便于兼容接口与级联清理）；
 * - v1 遗留行 configId 为空，启动迁移或读取时按旧语义兼容。
 * 本表为元数据表，启动时由 Leoric 自动建表；旧库由启动钩子幂等补齐 config_id 列。
 */
@Model({ tableName: 'sys_role_button' })
export class SysRoleButton extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare roleId: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare buttonId: bigint;

  /** 按钮配置 id（新授权点；v1 遗留行为空） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare configId: bigint | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
