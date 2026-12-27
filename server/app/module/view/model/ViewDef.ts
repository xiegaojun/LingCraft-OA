import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type {
  ViewApiConfig,
  ViewButtonConfig,
  ViewColumn,
  ViewJoin,
  ViewSearchItem,
  ViewSelectionMode,
  ViewSourceType,
} from '../lib/view-schema.ts';

/**
 * 视图定义（GLOSSARY: 视图是面向列表页的查询定义：列配置、顶部搜索项与数据源）。
 * 元数据表，启动时由 Leoric 自动建表；数据源类型 sourceType：
 * - single / join：formId 指向主表单 form_def.id（join 额外组合主表单关联表单字段）；
 * - api：formId 为 null，外部接口配置存于 apiConfig。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'view_def' })
export class ViewDef extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 数据源类型：single（单个表单）/ join（组合多个表单）/ api（自定义 API），旧数据缺省视为 single */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare sourceType: ViewSourceType;

  /** 数据源表单 id（single / join 为主表单；api 为 null） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare formId: bigint | null;

  /** 自定义 API 数据源配置（仅 sourceType = api） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare apiConfig: ViewApiConfig | null;

  /** 列配置（JSON 数组，按 order 升序） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare columns: ViewColumn[];

  /** 显式关联关系（仅 sourceType = join；null/空数组表示沿用旧的经关联表单字段自动 JOIN） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare joins: ViewJoin[] | null;

  /** 表格选择模式：none / single / multi（缺省 multi） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare selectionMode: ViewSelectionMode;

  /** 顶部搜索项（JSON 数组） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare searchItems: ViewSearchItem[];

  /** 视图按钮配置（JSON 数组；null 表示使用默认按钮：新增/编辑/删除/查看） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare buttons: ViewButtonConfig[] | null;

  /** 分页大小（10 / 20 / 50 / 100，默认 10） */
  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare pageSize: number;

  /** 软删除标记 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare deletedBy: bigint | null;

  @Attribute(DataTypes.DATE, { allowNull: true })
  declare deletedAt: Date | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
