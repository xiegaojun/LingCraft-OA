import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 审批任务状态：pending（待办）/ approved（已同意）/ rejected（已驳回）/ transferred（已转交）/ cancelled（已取消，如或签其余待办） */
export type FlowTaskStatus = 'pending' | 'approved' | 'rejected' | 'transferred' | 'cancelled';

/**
 * 审批任务（GLOSSARY: 待办是等待当前用户处理的审批任务；已办是当前用户已经处理过的审批任务）。
 * 流程实例进入审批节点时为该节点的每位审批人创建一条 pending 任务；
 * 仅任务处理人可处理，处理完成后不可重复处理。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'flow_task' })
export class FlowTask extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare instanceId: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeId: string;

  /** 节点名称快照 */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeName: string;

  /** 任务处理人（审批人）用户 id */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare assigneeId: bigint;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare status: FlowTaskStatus;

  /** 轮次：同一审批节点在实例内每次被到达即为一轮；同轮内转交/自动取消留同轮（旧数据可为空，读侧推导） */
  @Attribute(DataTypes.INTEGER, { allowNull: true })
  declare round: number | null;

  /** 审批备注（同意 / 退回 / 转交处理任务时随动作落库；节点未启用审批备注时为 null） */
  @Attribute(DataTypes.TEXT, { allowNull: true })
  declare comment: string | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: true })
  declare completedAt: Date | null;
}
