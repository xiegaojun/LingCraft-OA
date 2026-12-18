import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { requireObject } from '../../../lib/validation.ts';
import type { SysUser } from '../../auth/model/SysUser.ts';
import { SysUserSetting } from '../model/SysUserSetting.ts';

/** 界面主题：dark = 深色「玄岩」（默认）/ light = 浅色 */
export type ThemeMode = 'dark' | 'light';
/** 桌面图标排序方式：default（菜单排序值）/ name（名称）/ type（内容类型） */
export type DesktopSortBy = 'default' | 'name' | 'type';
/** 桌面图标显示方式：large（大图标）/ small（小图标）/ list（列表） */
export type DesktopViewMode = 'large' | 'small' | 'list';

/** 桌面偏好（桌面图标排序与显示方式） */
export interface DesktopPrefs {
  sortBy: DesktopSortBy;
  viewMode: DesktopViewMode;
}

/** 用户偏好设置（未设置过的字段返回默认值） */
export interface UserSettings {
  theme: ThemeMode;
  desktopPrefs: DesktopPrefs;
  todoWidgetEnabled: boolean;
}

export const DEFAULT_THEME: ThemeMode = 'dark';
export const DEFAULT_DESKTOP_PREFS: Readonly<DesktopPrefs> = { sortBy: 'default', viewMode: 'large' };
export const DEFAULT_TODO_WIDGET_ENABLED = true;

const THEME_MODES: readonly ThemeMode[] = ['dark', 'light'];
const DESKTOP_SORT_MODES: readonly DesktopSortBy[] = ['default', 'name', 'type'];
const DESKTOP_VIEW_MODES: readonly DesktopViewMode[] = ['large', 'small', 'list'];

function defaultSettings(): UserSettings {
  return {
    theme: DEFAULT_THEME,
    desktopPrefs: { ...DEFAULT_DESKTOP_PREFS },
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
  throw new ApiError(400, '图标排序只能是 default、name 或 type');
}

function parseViewMode(value: unknown): DesktopViewMode {
  if (typeof value === 'string' && (DESKTOP_VIEW_MODES as readonly string[]).includes(value)) {
    return value as DesktopViewMode;
  }
  throw new ApiError(400, '图标显示方式只能是 large、small 或 list');
}

function parseTodoWidgetEnabled(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  throw new ApiError(400, '待办浮窗开关必须是布尔值');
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
   * 更新当前登录用户的偏好设置（部分更新）：theme / desktopPrefs（sortBy、viewMode 可只传其一）/
   * todoWidgetEnabled 均做合法值校验，非法值返回 400 且不修改已保存偏好。请求体中的他人标识字段忽略。
   */
  async updateSettings(user: SysUser, input: unknown): Promise<UserSettings> {
    const payload = requireObject(input);
    const current = await this.getSettings(user);
    const next: UserSettings = {
      theme: current.theme,
      desktopPrefs: { ...current.desktopPrefs },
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
      todoWidgetEnabled: settings.todoWidgetEnabled,
    };
    const existing = await this.SysUserSetting.findOne({ userId });
    if (existing) {
      await this.SysUserSetting.update({ id: existing.id }, values);
    } else {
      await this.SysUserSetting.create({ userId, ...values });
    }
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
      desktopPrefs: { sortBy, viewMode },
      todoWidgetEnabled: Boolean(row.todoWidgetEnabled),
    };
  }
}
