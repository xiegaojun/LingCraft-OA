import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { FormRuleBundle } from '../lib/rule.ts';
import type { FormButtonConfig, FormField, FormLayoutNode, FormSettings } from '../lib/schema.ts';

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

  /** 规范化布局 schema（JSON 数组）：由 rule 派生并保留的兼容读模型 */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare layout: FormLayoutNode[];

  /**
   * form-create rule JSON 契约（存储 { rule, option }；null 表示历史旧表单，读取时由 fields/layout 自动转换）
   */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare rule: FormRuleBundle | null;

  /** 启用草稿：绑定流程的表单新建时先保存草稿，草稿详情可保存并提交审批（无流程表单不受该开关影响） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare draftEnabled: boolean;

  /** 表单按钮配置（JSON 数组，null 表示使用默认配置：提交/保存/保存草稿） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare buttons: FormButtonConfig[] | null;

  /** 表单级配置（标签位置/宽度、尺寸、必填星号、提交/重置按钮、表单事件；null 表示默认配置） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare settings: FormSettings | null;

  /** 软删除标记：删除表单仅软删元数据，不 DROP 业务表 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  /** 删除人（sys_user.id；回收站展示，历史数据为 null） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare deletedBy: bigint | null;

  /** 删除时间（未删除时为 null） */
  @Attribute(DataTypes.DATE, { allowNull: true })
  declare deletedAt: Date | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
