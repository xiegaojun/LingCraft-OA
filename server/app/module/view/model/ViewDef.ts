import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { ViewColumn, ViewSearchItem } from '../lib/view-schema.ts';

/**
 * 视图定义（GLOSSARY: 视图是面向列表页的查询定义：列配置、顶部搜索项与数据源）。
 * 元数据表，启动时由 Leoric 自动建表；数据源为单个表单（formId 指向 form_def.id）。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'view_def' })
export class ViewDef extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 数据源表单 id（form_def.id） */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare formId: bigint;

  /** 列配置（JSON 数组，按 order 升序） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare columns: ViewColumn[];

  /** 顶部搜索项（JSON 数组） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare searchItems: ViewSearchItem[];

  /** 分页大小（10 / 20 / 50 / 100，默认 20） */
  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare pageSize: number;

  /** 软删除标记 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
