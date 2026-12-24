import { request } from './http';
import type { UserSettings, UserSettingsPayload } from '@/types/api';

/** 当前登录用户的偏好设置（主题、桌面偏好、待办浮窗开关；未设置时返回默认值） */
export function fetchSettings(): Promise<UserSettings> {
  return request<UserSettings>({
    url: '/settings',
    method: 'GET',
  });
}

/** 更新当前登录用户的偏好设置（部分更新；仅作用于当前令牌用户本人） */
export function updateSettings(payload: UserSettingsPayload): Promise<UserSettings> {
  return request<UserSettings>({
    url: '/settings',
    method: 'PUT',
    data: payload,
  });
}
