import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { StoredFlowDefinition } from '../lib/flow-schema.ts';

/** 流程实例状态：running（审批中）/ approved（已通过）/ rejected（已驳回）/ withdrawn（已撤回） */
export type FlowInstanceStatus = 'running' | 'approved' | 'rejected' | 'withdrawn';

/**
 * 流程实例（GLOSSARY: 某条业务记录发起审批后的一次流程运行；同一记录同时最多有一个审批中的实例）。
 * 发起时快照流程定义（definition）与流程/表单/记录标题，运行期间只读快照，不受流程定义后续修改影响。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'flow_instance' })
export class FlowInstance extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 发起时绑定的流程定义 id（仅追溯用；运行以 definition 快照为准） */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare flowId: bigint;

  /** 发起时的流程名称快照 */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare flowName: string;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare formId: bigint;

  /** 发起时的表单名称快照 */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare formName: string;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare recordId: bigint;

  /** 发起时的记录标题快照（按表单标题推导规则生成） */
  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare recordTitle: string;

  /** 流程定义快照（JSON DSL） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare definition: StoredFlowDefinition;

  /** 实例状态：running（审批中）/ approved（已通过）/ rejected（已驳回）/ withdrawn（已撤回） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare status: FlowInstanceStatus;

  /** 当前审批节点 id（running 时为当前待审批节点；approved / rejected / withdrawn 后为 null） */
  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare currentNodeId: string | null;

  /** 发起人（提交审批的用户） */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare initiatorId: bigint;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare startedAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: true })
  declare finishedAt: Date | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
