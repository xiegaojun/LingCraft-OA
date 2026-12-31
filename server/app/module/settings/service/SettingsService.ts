import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isElementIconName } from '../../../lib/element-icons.ts';
import { isSvgIconName } from '../../../lib/svg-icons.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { isPlainObject, requireObject } from '../../../lib/validation.ts';
import type { SysUser } from '../../auth/model/SysUser.ts';
import { SysUserSetting } from '../model/SysUserSetting.ts';

/** 界面主题：dark = 深色「玄岩」（默认）/ light = 浅色 */
export type ThemeMode = 'dark' | 'light';
/** 桌面图标排序方式：default（菜单排序值）/ custom（手动拖拽）/ name（名称）/ type（内容类型） */
export type DesktopSortBy = 'default' | 'custom' | 'name' | 'type';
/** 桌面图标显示方式：large（大图标）/ small（小图标）；旧偏好 list 读取时回退大图标 */
export type DesktopViewMode = 'large' | 'small';
/** 图标来源类型：text=文字/emoji；element=Element Plus 图标名；svg=扁平彩色应用图标键；image=文件域图片直链 */
export type DesktopIconType = 'text' | 'element' | 'svg' | 'image';

/**
 * 桌面分组（GLOSSARY: 桌面分组）：用户个人的桌面收纳分组，只影响本人桌面，不改变菜单与权限。
 * 字段：标识（id）、名称、图标类型、图标、排序、所属应用（菜单 id 列表，按组内顺序；一个应用只属于一个分组）。
 */
export interface DesktopGroup {
  id: string;
  name: string;
  icon: string;
  iconType: DesktopIconType;
  sort: number;
  menuIds: number[];
}

/** 桌面偏好（桌面图标排序与显示方式、个人分组、手动排序顺序） */
export interface DesktopPrefs {
  sortBy: DesktopSortBy;
  viewMode: DesktopViewMode;
  groups: DesktopGroup[];
  customOrder: string[];
}

/** 用户偏好设置（未设置过的字段返回默认值） */
export interface UserSettings {
  theme: ThemeMode;
  desktopPrefs: DesktopPrefs;
  todoWidgetEnabled: boolean;
}

export const DEFAULT_THEME: ThemeMode = 'dark';
export const DEFAULT_DESKTOP_PREFS: Readonly<DesktopPrefs> = {
  sortBy: 'default',
  viewMode: 'large',
  groups: [],
  customOrder: [],
};
export const DEFAULT_TODO_WIDGET_ENABLED = true;

const THEME_MODES: readonly ThemeMode[] = ['dark', 'light'];
const DESKTOP_SORT_MODES: readonly DesktopSortBy[] = ['default', 'custom', 'name', 'type'];
const DESKTOP_VIEW_MODES: readonly DesktopViewMode[] = ['large', 'small'];
const DESKTOP_ICON_TYPES: readonly DesktopIconType[] = ['text', 'element', 'svg', 'image'];
const GROUP_ID_MAX_LENGTH = 64;
const GROUP_NAME_MAX_LENGTH = 64;
const GROUP_ICON_MAX_LENGTH = 64;
const GROUP_SORT_MIN = -2147483648;
const GROUP_SORT_MAX = 2147483647;
const GROUP_IMAGE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 桌面手动排序 key：menu:<正整数（≤15 位）> 或 group:<1-64 位字母数字/下划线/连字符> */
const CUSTOM_ORDER_ITEM_PATTERN = /^(?:menu:[1-9][0-9]{0,14}|group:[A-Za-z0-9_-]{1,64})$/;
const CUSTOM_ORDER_MAX_LENGTH = 500;

function defaultSettings(): UserSettings {
  return {
    theme: DEFAULT_THEME,
    desktopPrefs: { ...DEFAULT_DESKTOP_PREFS, groups: [], customOrder: [] },
    todoWidgetEnabled: DEFAULT_TODO_WIDGET_ENABLED,
  };
}

function parseTheme(value: unknown): ThemeMode {
  if (typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value)) {
    return value as ThemeMode;
  }
  throw new ApiError(400, '主题只能是 dark 或 light');
}

function parseSortBy(value: unknown): DesktopSortBy {
  if (typeof value === 'string' && (DESKTOP_SORT_MODES as readonly string[]).includes(value)) {
    return value as DesktopSortBy;
  }
  throw new ApiError(400, '图标排序只能是 default、custom、name 或 type');
}

/** 校验手动排序 key 数组：字符串数组、长度 ≤500、格式合法且不重复（允许暂不可见/已删除菜单的旧 key） */
function parseCustomOrder(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, '桌面排序参数不正确：customOrder 必须是字符串数组');
  }
  if (value.length > CUSTOM_ORDER_MAX_LENGTH) {
    throw new ApiError(400, `桌面排序参数不正确：customOrder 不能超过 ${CUSTOM_ORDER_MAX_LENGTH} 项`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !CUSTOM_ORDER_ITEM_PATTERN.test(item)) {
      throw new ApiError(400, '桌面排序参数不正确：customOrder 仅支持 menu:<正整数> 或 group:<合法标识>');
    }
    if (seen.has(item)) {
      throw new ApiError(400, '桌面排序参数不正确：customOrder 不能包含重复项');
    }
    seen.add(item);
    result.push(item);
  }
  return result;
}

function parseViewMode(value: unknown): DesktopViewMode {
  if (typeof value === 'string' && (DESKTOP_VIEW_MODES as readonly string[]).includes(value)) {
    return value as DesktopViewMode;
  }
  throw new ApiError(400, '图标显示方式只能是 large 或 small');
}

function parseTodoWidgetEnabled(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  throw new ApiError(400, '待办浮窗开关必须是布尔值');
}

function parseGroupId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '分组标识不能为空');
  }
  const id = value.trim();
  if (id.length > GROUP_ID_MAX_LENGTH) {
    throw new ApiError(400, `分组标识不能超过 ${GROUP_ID_MAX_LENGTH} 个字符`);
  }
  return id;
}

function parseGroupName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入分组名称');
  }
  const name = value.trim();
  if (name.length > GROUP_NAME_MAX_LENGTH) {
    throw new ApiError(400, `分组名称不能超过 ${GROUP_NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

function parseGroupIconType(value: unknown): DesktopIconType {
  if (typeof value === 'string' && (DESKTOP_ICON_TYPES as readonly string[]).includes(value)) {
    return value as DesktopIconType;
  }
  throw new ApiError(400, '不支持的图标类型');
}

/** 按图标类型校验分组图标：text=文字/emoji；element=Element Plus 图标名；svg=扁平彩色应用图标键；image=文件域图片直链 /files/<uuid> */
function parseGroupIcon(iconType: DesktopIconType, value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入分组图标');
  }
  const icon = value.trim();
  if (iconType === 'element') {
    if (!isElementIconName(icon)) {
      throw new ApiError(400, `不存在的 Element 图标：${icon}`);
    }
    return icon;
  }
  if (iconType === 'svg') {
    if (!isSvgIconName(icon)) {
      throw new ApiError(400, `不存在的扁平彩色图标：${icon}`);
    }
    return icon;
  }
  if (iconType === 'image') {
    const key = icon.startsWith('/files/') ? icon.slice('/files/'.length) : '';
    if (!key || !GROUP_IMAGE_UUID_PATTERN.test(key)) {
      throw new ApiError(400, '分组图片图标须为文件域图片地址');
    }
    return `/files/${key}`;
  }
  if (icon.length > GROUP_ICON_MAX_LENGTH) {
    throw new ApiError(400, `分组图标不能超过 ${GROUP_ICON_MAX_LENGTH} 个字符`);
  }
  return icon;
}

function parseGroupSort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < GROUP_SORT_MIN || value > GROUP_SORT_MAX) {
    throw new ApiError(400, '分组排序必须是整数');
  }
  return value;
}

function parseGroupMenuIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, '分组应用列表格式错误');
  }
  const menuIds: number[] = [];
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      throw new ApiError(400, '分组应用列表格式错误');
    }
    if (menuIds.includes(item)) {
      throw new ApiError(400, '分组内的应用不能重复');
    }
    menuIds.push(item);
  }
  return menuIds;
}

/** 解析单个分组结构（不做跨组校验） */
function parseGroup(value: unknown): DesktopGroup {
  if (!isPlainObject(value)) {
    throw new ApiError(400, '桌面分组格式错误');
  }
  const id = parseGroupId(value.id);
  const name = parseGroupName(value.name);
  const iconType = parseGroupIconType(value.iconType);
  const icon = parseGroupIcon(iconType, value.icon);
  const sort = parseGroupSort(value.sort);
  const menuIds = parseGroupMenuIds(value.menuIds);
  return { id, name, icon, iconType, sort, menuIds };
}

/**
 * 解析并校验桌面分组列表：
 * - 必须为数组；每项需含 id/name/iconType/icon/sort/menuIds；
 * - 分组标识在用户设置内唯一；同一应用（菜单 id）只能属于一个分组（组内不重复、跨组不重复）；
 * - 分组只收纳菜单 id，不接受嵌套分组（多余字段忽略）。
 */
function parseGroups(value: unknown): DesktopGroup[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, '桌面分组必须是数组');
  }
  const groups: DesktopGroup[] = [];
  const groupIds = new Set<string>();
  const claimedMenuIds = new Set<number>();
  for (const item of value) {
    const group = parseGroup(item);
    if (groupIds.has(group.id)) {
      throw new ApiError(400, '分组标识不能重复');
    }
    for (const menuId of group.menuIds) {
      if (claimedMenuIds.has(menuId)) {
        throw new ApiError(400, '同一应用只能属于一个分组');
      }
    }
    groupIds.add(group.id);
    for (const menuId of group.menuIds) claimedMenuIds.add(menuId);
    groups.push(group);
  }
  return groups;
}

/**
 * 用户偏好设置（GLOSSARY: 设置）：只读写当前登录用户本人的偏好。
 * - GET：未设置过的用户返回默认值（深色主题、默认排序/大图标、待办浮窗开启）；
 * - PUT：支持部分更新（仅提交 theme / desktopPrefs / todoWidgetEnabled 中的部分字段，未提交字段保持不变），
 *   请求体中的 userId/id 等他人标识与未知字段一律忽略，仅作用于当前令牌用户本人。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class SettingsService {
  @Inject()
  private readonly SysUserSetting: typeof SysUserSetting;

  /** 当前登录用户的偏好设置（未设置过的用户返回默认值） */
  async getSettings(user: SysUser): Promise<UserSettings> {
    const row = await this.SysUserSetting.findOne({ userId: Number(user.id) });
    return row ? this.toUserSettings(row) : defaultSettings();
  }

  /**
   * 更新当前登录用户的偏好设置（部分更新）：theme / desktopPrefs（sortBy、viewMode、groups 可只传其一）/
   * todoWidgetEnabled 均做合法值校验，非法值返回 400 且不修改已保存偏好。请求体中的他人标识字段忽略。
   */
  async updateSettings(user: SysUser, input: unknown): Promise<UserSettings> {
    const payload = requireObject(input);
    const current = await this.getSettings(user);
    const next: UserSettings = {
      theme: current.theme,
      desktopPrefs: {
        sortBy: current.desktopPrefs.sortBy,
        viewMode: current.desktopPrefs.viewMode,
        groups: current.desktopPrefs.groups.map((group) => ({ ...group, menuIds: [...group.menuIds] })),
        customOrder: [...current.desktopPrefs.customOrder],
      },
      todoWidgetEnabled: current.todoWidgetEnabled,
    };
    if ('theme' in payload) {
      next.theme = parseTheme(payload.theme);
    }
    if ('desktopPrefs' in payload) {
      const prefs = requireObject(payload.desktopPrefs) as Record<string, unknown>;
      if ('sortBy' in prefs) {
        next.desktopPrefs.sortBy = parseSortBy(prefs.sortBy);
      }
      if ('viewMode' in prefs) {
        next.desktopPrefs.viewMode = parseViewMode(prefs.viewMode);
      }
      if ('groups' in prefs) {
        next.desktopPrefs.groups = parseGroups(prefs.groups);
      }
      if ('customOrder' in prefs) {
        next.desktopPrefs.customOrder = parseCustomOrder(prefs.customOrder);
      }
    }
    if ('todoWidgetEnabled' in payload) {
      next.todoWidgetEnabled = parseTodoWidgetEnabled(payload.todoWidgetEnabled);
    }
    await this.persist(Number(user.id), next);
    return next;
  }

  private async persist(userId: number, settings: UserSettings): Promise<void> {
    const values = {
      theme: settings.theme,
      desktopSortBy: settings.desktopPrefs.sortBy,
      desktopViewMode: settings.desktopPrefs.viewMode,
      desktopGroups: settings.desktopPrefs.groups,
      desktopCustomOrder: settings.desktopPrefs.customOrder,
      todoWidgetEnabled: settings.todoWidgetEnabled,
    };
    const existing = await this.SysUserSetting.findOne({ userId });
    if (existing) {
      await this.SysUserSetting.update({ id: existing.id }, values);
    } else {
      await this.SysUserSetting.create({ userId, ...values });
    }
  }

  /** 容错读取数据库中的桌面分组：跳过非法分组，标识重复的后者丢弃，跨组冲突的菜单 id 从后者移除 */
  private normalizeStoredGroups(raw: unknown): DesktopGroup[] {
    const groups: DesktopGroup[] = [];
    const groupIds = new Set<string>();
    const claimedMenuIds = new Set<number>();
    for (const item of readJsonArray<unknown>(raw)) {
      let group: DesktopGroup;
      try {
        group = parseGroup(item);
      } catch {
        continue;
      }
      if (groupIds.has(group.id)) continue;
      const menuIds = group.menuIds.filter((menuId) => !claimedMenuIds.has(menuId));
      groupIds.add(group.id);
      for (const menuId of menuIds) claimedMenuIds.add(menuId);
      groups.push({ ...group, menuIds });
    }
    return groups;
  }

  private toUserSettings(row: SysUserSetting): UserSettings {
    const theme = (THEME_MODES as readonly string[]).includes(row.theme) ? (row.theme as ThemeMode) : DEFAULT_THEME;
    const sortBy = (DESKTOP_SORT_MODES as readonly string[]).includes(row.desktopSortBy)
      ? (row.desktopSortBy as DesktopSortBy)
      : DEFAULT_DESKTOP_PREFS.sortBy;
    const viewMode = (DESKTOP_VIEW_MODES as readonly string[]).includes(row.desktopViewMode)
      ? (row.desktopViewMode as DesktopViewMode)
      : DEFAULT_DESKTOP_PREFS.viewMode;
    return {
      theme,
      desktopPrefs: {
        sortBy,
        viewMode,
        groups: this.normalizeStoredGroups(row.desktopGroups),
        customOrder: this.normalizeStoredCustomOrder(row.desktopCustomOrder),
      },
      todoWidgetEnabled: Boolean(row.todoWidgetEnabled),
    };
  }

  /** 容错读取数据库中的手动排序顺序：非数组回退 []，非法 key 与重复 key 丢弃 */
  private normalizeStoredCustomOrder(raw: unknown): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of readJsonArray<unknown>(raw)) {
      if (typeof item !== 'string' || !CUSTOM_ORDER_ITEM_PATTERN.test(item) || seen.has(item)) continue;
      seen.add(item);
      result.push(item);
      if (result.length >= CUSTOM_ORDER_MAX_LENGTH) break;
    }
    return result;
  }
}
