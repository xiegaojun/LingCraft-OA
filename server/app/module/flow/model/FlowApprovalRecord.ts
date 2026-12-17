import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 审批动作：approve 同意 / reject 驳回 / transfer 转交 / withdraw 撤回（发起人） */
export type FlowApprovalAction = 'approve' | 'reject' | 'transfer' | 'withdraw';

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

  /** 关联任务 id（撤回由发起人发起，不对应任务时为 null） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare taskId: bigint | null;

  /** 操作人用户 id */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare operatorId: bigint;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare action: FlowApprovalAction;

  @Attribute(DataTypes.TEXT, { allowNull: true })
  declare comment: string | null;

  /** 驳回目标节点（action = reject 时记录退回节点 id 与名称快照） */
  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare targetNodeId: string | null;

  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare targetNodeName: string | null;

  /** 转交目标用户（action = transfer 时记录接收人） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare targetUserId: bigint | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;
}
