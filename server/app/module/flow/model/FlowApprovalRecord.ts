import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 审批动作：approve 同意 / reject 驳回 / transfer 转交 / withdraw 撤回（发起人）/ withdraw_approve 撤回审批（审批人）
 * / transfer_revoke 撤回转交（转交人收回未处理的转交任务）/ transfer_return 退回转交人（被转交人退回未处理的转交任务）
 */
export type FlowApprovalAction =
  'approve' | 'reject' | 'transfer' | 'withdraw' | 'withdraw_approve' | 'transfer_revoke' | 'transfer_return';

/**
 * 审批历史记录（流程详情展示：节点、操作人、动作、审批备注、时间）。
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

  /** 轮次：所属审批节点的到达轮次（旧数据可为空，读侧按路由与任务顺序推导） */
  @Attribute(DataTypes.INTEGER, { allowNull: true })
  declare round: number | null;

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

  /** 所点审批/退回按钮：按钮目录 id（默认标准按钮且无目录记录时为 null） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare buttonId: bigint | null;

  /** 所点按钮的权限码/标识快照（如 action:approve / flow:archive） */
  @Attribute(DataTypes.STRING(128), { allowNull: true })
  declare buttonCode: string | null;

  /** 所点按钮的名称快照（改名后的展示名称） */
  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare buttonLabel: string | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;
}
