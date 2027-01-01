import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 空库启动时种子创建的默认根部门名称（种子仅在 sys_dept 为空时执行） */
export const DEFAULT_DEPT_NAME = '总部';

/**
 * 部门（GLOSSARY: 组织架构树中的一个节点；组织架构是单公司的多级部门树）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_dept' })
export class SysDept extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 上级部门 id（sys_dept.id）；null 表示根部门（如「总部」） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare parentId: bigint | null;

  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare sort: number;

  /** 负责人（sys_user.id）；可为空 */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare leaderId: bigint | null;

  /** 数据权限开关：开启后本部门直属成员（含兼任成员）仅可见本人直接新建的业务数据（默认关闭，不含下级子部门） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare dataPermission: boolean;

  /** 软删除标记：删除部门仅软删（进入回收站） */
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
