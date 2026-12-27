import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';
import type { StoredFlowDefinition } from '../lib/flow-schema.ts';

/**
 * 流程定义（GLOSSARY: 流程是绑定到表单的审批流程定义；一个表单可以有多个流程）。
 * 元数据表，启动时由 Leoric 自动建表；definition 为自有 JSON DSL（见 lib/flow-schema.ts）。
 * 流程实例发起时快照该定义（flow_instance.definition），后续修改/删除流程定义不影响运行中的实例。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'flow_def' })
export class FlowDef extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 绑定的表单 form_def.id（保存时必须存在且未软删）；null 表示已从表单解绑（未归属任何表单） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare formId: bigint | null;

  /** 流程定义 JSON DSL（节点 + 连线，规范化后的白名单字段） */
  @Attribute(DataTypes.JSON, { allowNull: false })
  declare definition: StoredFlowDefinition;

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
