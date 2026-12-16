import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { FormField, FormLayoutNode } from '../lib/schema.ts';

/**
 * 表单定义（GLOSSARY: 表单是一类业务数据的结构定义及其录入界面；一个表单拥有唯一一张业务数据表）。
 * 元数据表，启动时由 Leoric 自动建表；业务数据表由受控 DDL 创建、永不 DROP。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'form_def' })
export class FormDef extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 业务表物理表名（默认 lc_form_<id> 或手填；全局唯一，含已软删表单——表永不 DROP） */
  @Attribute(DataTypes.STRING(64), { allowNull: false, unique: true })
  declare tableName: string;

  /** 规范化字段元数据（JSON 数组） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare fields: FormField[];

  /** 规范化布局 schema（JSON 数组） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare layout: FormLayoutNode[];

  /** 软删除标记：删除表单仅软删元数据，不 DROP 业务表 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
