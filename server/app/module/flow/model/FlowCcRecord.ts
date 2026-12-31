import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 抄送记录（GLOSSARY: 抄送我的 = 流程中抄送给当前用户、供其查看的记录）。
 * 流程实例流转到抄送节点时为每位解析后的抄送人创建一条记录（角色按启用用户解析）；
 * 抄送不阻塞流程流转，无需处理；仅收件人本人可在「抄送我的」中查看并只读打开流程详情。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'flow_cc_record' })
export class FlowCcRecord extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare instanceId: bigint;

  /** 抄送节点 id */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeId: string;

  /** 抄送节点名称快照 */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare nodeName: string;

  /** 抄送收件人用户 id */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare recipientId: bigint;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;
}
