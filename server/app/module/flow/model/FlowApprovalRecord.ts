import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 审批动作：#13 仅 approve（同意）；reject / transfer 等由 #14/#15 扩展 */
export type FlowApprovalAction = 'approve';

/**
 * 审批历史记录（流程详情展示：节点、操作人、动作、意见、时间）。
 * 每次处理审批任务追加一条不可变记录。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'flow_approval_record' })
export class FlowApprovalRecord extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare instanceId: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeId: string;

  /** 节点名称快照 */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeName: string;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare taskId: bigint;

  /** 操作人用户 id */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare operatorId: bigint;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare action: FlowApprovalAction;

  @Attribute(DataTypes.TEXT, { allowNull: true })
  declare comment: string | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;
}
