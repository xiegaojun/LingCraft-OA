import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { ButtonPosition } from './SysButton.ts';

/** 按钮配置归属对象类型：菜单 / 表单 / 视图 / 流程（ADR-0009） */
export type ButtonOwnerType = 'menu' | 'form' | 'view' | 'flow';

/**
 * 按钮配置（GLOSSARY: 菜单、表单、视图或流程对全局按钮目录中按钮的引用，
 * 可在本地覆盖显示名称、图标、位置、显隐与排序）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_menu_button' })
export class SysMenuButton extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 归属对象类型（menu / form / view / flow） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare ownerType: ButtonOwnerType;

  /** 归属对象 id（菜单/表单/视图/流程定义 id） */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare ownerId: bigint;

  /** 引用的按钮定义 id（sys_button.id） */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare buttonId: bigint;

  /** 本地名称覆盖（null 时使用按钮定义名称） */
  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare label: string | null;

  /** 本地图标覆盖（Element 图标名，null 时使用按钮定义图标） */
  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare icon: string | null;

  /** 本地位置覆盖（null 时使用按钮定义位置） */
  @Attribute(DataTypes.STRING(16), { allowNull: true })
  declare position: ButtonPosition | null;

  /** 是否显示（本地覆盖） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare visible: boolean;

  /** 排序值（升序） */
  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare sort: number;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
