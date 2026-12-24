import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 条件分支出线路由记录：流程实例经过条件分支节点时，记录求值后选中的出线（edgeId）与目标节点，
 * 供流程详情计算实际走过的路径（进度只展示实际路径）。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'flow_route' })
export class FlowRoute extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare instanceId: bigint;

  /** 条件分支节点 id */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeId: string;

  /** 命中的出线 id */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare edgeId: string;

  /** 出线目标节点 id */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare targetNodeId: string;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;
}
