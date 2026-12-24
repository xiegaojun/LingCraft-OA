import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 菜单内容类型：
 * - builtin：系统内置模块（内置菜单，窗口由前端内置模块渲染）
 * - external / form / view / dashboard：管理员创建的业务菜单（外链 / 表单 / 视图 / 看板）
 */
export type MenuContentType = 'builtin' | 'external' | 'form' | 'view' | 'dashboard';

/**
 * 菜单图标来源类型：
 * - text：文字/emoji（缺省，兼容旧数据）
 * - element：Element Plus 图标名（见 server/app/lib/element-icons.ts 白名单）
 * - image：文件域图片直链（/files/<uuid>）
 */
export type MenuIconType = 'text' | 'element' | 'image';

export interface BuiltinMenuSeed {
  code: string;
  name: string;
  icon: string;
  sort: number;
  /** 图标来源类型，缺省 text */
  iconType?: MenuIconType;
}

/**
 * 14 个内置菜单（GLOSSARY: 菜单是桌面上的一个应用图标；内置菜单不可删除）。
 * sort 按 10 递增，方便后续在任意两个内置菜单之间插入自定义菜单。
 * v3 起移除「按钮管理」（button-manage）内置应用，新增「回收站」（recycle-bin，票 #55）；
 * v4 新增「发布管理」（release-manage，票 #71，sort=50）。
 */
export const BUILTIN_MENUS: readonly BuiltinMenuSeed[] = [
  { code: 'app-manage', name: '应用管理', icon: '🧩', sort: 10 },
  { code: 'user-manage', name: '用户管理', icon: '👤', sort: 20 },
  { code: 'org-manage', name: '组织架构', icon: '🏢', sort: 30 },
  { code: 'role-manage', name: '角色管理', icon: '🛡️', sort: 40 },
  { code: 'release-manage', name: '发布管理', icon: 'Promotion', sort: 50, iconType: 'element' },
  { code: 'profile', name: '个人中心', icon: '😊', sort: 60 },
  { code: 'form-design', name: '表单设计', icon: '📝', sort: 70 },
  { code: 'view-design', name: '视图设计', icon: '📋', sort: 80 },
  { code: 'flow-design', name: '流程设计', icon: '🔀', sort: 90 },
  { code: 'dashboard-design', name: '看板设计', icon: '📊', sort: 100 },
  { code: 'flow-center', name: '工作台', icon: '📥', sort: 110 },
  { code: 'file-manage', name: '文件管理', icon: '📁', sort: 120 },
  { code: 'settings', name: '设置', icon: '⚙️', sort: 130 },
  { code: 'recycle-bin', name: '回收站', icon: '🗑️', sort: 140 },
];

/**
 * 内置菜单旧默认名称（启动迁移用）：仅当库中名称仍等于旧默认名时更新为新默认名，
 * 管理员自定义过的名称保持不变（不覆盖用户改名）。
 */
export const LEGACY_BUILTIN_MENU_NAMES: Readonly<Record<string, string>> = {
  'flow-center': '流程中心',
};

/** v3 起移除的内置菜单 code（启动清理旧库残留的菜单及其按钮配置/按钮/角色授权数据） */
export const REMOVED_BUILTIN_MENU_CODES: readonly string[] = ['button-manage'];

/**
 * 菜单（GLOSSARY: 桌面上的一个应用图标，是用户打开功能的入口）。
 * 本表为元数据表，启动时由 Leoric 自动建表。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_menu' })
export class SysMenu extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare icon: string;

  /** 图标来源类型（text/element/image；旧库经启动迁移补列，默认 text） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare iconType: MenuIconType;

  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare sort: number;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare contentType: MenuContentType;

  /** 目标：外链 URL（form/view/dashboard 的目标字段随对应票接入） */
  @Attribute(DataTypes.STRING(512), { allowNull: true })
  declare target: string | null;

  /** 内置模块标识（内置菜单非空且唯一，自定义菜单为 null） */
  @Attribute(DataTypes.STRING(64), { allowNull: true, unique: true })
  declare code: string | null;

  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isBuiltin: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
