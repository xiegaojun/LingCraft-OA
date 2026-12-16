import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 按钮（GLOSSARY: 挂在某个菜单下的操作权限点，拥有名称与全系统唯一的权限码）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_button' })
export class SysButton extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 所属菜单 id（sys_menu.id）；删除菜单时其按钮一并清理 */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare menuId: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 权限码：全系统唯一，自定义按钮按 `<模块>:<动作>` 形式 */
  @Attribute(DataTypes.STRING(128), { allowNull: false, unique: true })
  declare code: string;

  /** 是否默认按钮（表单/视图类菜单创建时按规则自动生成，见后续票；外链/看板类无默认按钮） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDefault: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
