import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 文件夹种类：system / business 为系统归档目录（只读），user 为用户自建文件夹 */
export type FolderKind = 'system' | 'business' | 'user';

/** 固定归档根文件夹名称（系统/业务上传按日期自动归档到其下 YYYY/MM/DD） */
export const SYSTEM_ROOT_FOLDER = '系统文件';
export const BUSINESS_ROOT_FOLDER = '业务文件';

/**
 * 文件夹（GLOSSARY: 文件管理中的树形分类节点；系统与业务上传按日期自动归入归档文件夹，
 * 用户可在文件管理中以 kind=user 自建文件夹）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_file_folder' })
export class SysFileFolder extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(128), { allowNull: false })
  declare name: string;

  /** 上级文件夹；null 表示根级 */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare parentId: bigint | null;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare kind: FolderKind;

  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare sort: number;

  /** 软删除标记：删除用户文件夹仅软删（进入回收站），其中文件各自软删进文件页签 */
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
