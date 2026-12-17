import { request } from './http';
import type { ChangePasswordPayload, ProfileInfo, ProfilePayload } from '@/types/api';

/** 个人中心：获取当前登录用户本人的资料 */
export function fetchProfile(): Promise<ProfileInfo> {
  return request<ProfileInfo>({
    url: '/profile',
    method: 'GET',
  });
}

/** 个人中心：保存本人姓名/手机/邮箱（仅作用于当前令牌用户） */
export function updateProfile(data: ProfilePayload): Promise<ProfileInfo> {
  return request<ProfileInfo>({
    url: '/profile',
    method: 'PUT',
    data,
  });
}

/** 个人中心：修改本人密码（需提供正确原密码） */
export function changePassword(data: ChangePasswordPayload): Promise<null> {
  return request<null>({
    url: '/profile/password',
    method: 'PUT',
    data,
  });
}
