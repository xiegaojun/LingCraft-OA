import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 文件来源：system（头像/菜单图标等系统上传）/ business（业务表单上传）/ file（文件管理内上传） */
export type FileSource = 'system' | 'business' | 'file';

/**
 * 文件（GLOSSARY: 系统中上传的一个文件对象，记录原名、存储标识、大小、类型、所属文件夹、来源与上传人）。
 * 文件内容存于服务端本地磁盘（以随机 UUID storageKey 命名），本表只存元数据；删除为软删（isDeleted）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_file' })
export class SysFile extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 原始文件名 */
  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare name: string;

  /** 存储 key（随机 UUID，同时作为免登录直链 /files/<key> 的不可枚举标识） */
  @Attribute(DataTypes.STRING(64), { allowNull: false, unique: true })
  declare storageKey: string;

  /** 文件字节数 */
  @Attribute(DataTypes.BIGINT, { allowNull: false })
  declare size: bigint;

  /** MIME 类型 */
  @Attribute(DataTypes.STRING(128), { allowNull: false })
  declare mime: string;

  /** 所属文件夹（sys_file_folder.id）；null 表示根目录（原文件夹已删除时恢复的文件） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare folderId: bigint | null;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare source: FileSource;

  /** 上传人（sys_user.id） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare uploaderId: bigint | null;

  /** 软删标记：软删后直链与列表均不可访问，物理文件在彻底删除时清理 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDeleted: boolean;

  /** 删除人（sys_user.id；回收站按删除人隔离，未删除时为 null） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare deletedBy: bigint | null;

  /** 删除时间（未删除时为 null） */
  @Attribute(DataTypes.DATE, { allowNull: true })
  declare deletedAt: Date | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
