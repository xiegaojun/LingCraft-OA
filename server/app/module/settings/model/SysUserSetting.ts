import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 用户偏好设置（GLOSSARY: 设置是内建的系统菜单，提供用户个人偏好：主题、桌面偏好、待办浮窗开关等）。
 * 每个用户最多一行（user_id 唯一）；未设置过的用户各字段按默认值处理（见 SettingsService）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_user_setting' })
export class SysUserSetting extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 所属用户（sys_user.id，唯一） */
  @Attribute(DataTypes.BIGINT, { allowNull: false, unique: true })
  declare userId: bigint;

  /** 主题：dark（深色「玄岩」，默认）/ light（浅色） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare theme: string;

  /** 桌面图标排序方式：default / name / type */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare desktopSortBy: string;

  /** 桌面图标显示方式：large / small（旧值 list 读取时回退 large） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare desktopViewMode: string;

  /** 桌面个人分组（DesktopGroup[] JSON；旧行/缺失为 NULL，读取回退空数组） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare desktopGroups: unknown;

  /** 桌面手动排序 key 列表（string[] JSON：menu:<id> / group:<id>；旧行/缺失为 NULL，读取回退空数组） */
  @Attribute(DataTypes.JSON, { allowNull: true })
  declare desktopCustomOrder: unknown;

  /** 待办浮窗显示开关（默认开启） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare todoWidgetEnabled: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
