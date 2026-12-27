import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { DashboardChart } from '../lib/dashboard-schema.ts';

/**
 * 看板定义（GLOSSARY: 看板是由图表组件组成的只读统计展示，由独立的看板设计模块维护）。
 * 元数据表，启动时由 Leoric 自动建表；图表配置（类型/布局/数据源/维度/指标/筛选）以 JSON 数组存于 charts。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'dashboard_def' })
export class DashboardDef extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 图表组件配置（JSON 数组，含网格布局 layout 与数据源配置） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare charts: DashboardChart[];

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
