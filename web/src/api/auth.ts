import { request } from './http';
import type { LoginResult, UserInfo } from '@/types/api';

export function login(username: string, password: string): Promise<LoginResult> {
  return request<LoginResult>({
    url: '/auth/login',
    method: 'POST',
    data: { username, password },
  });
}

export function fetchCurrentUser(): Promise<UserInfo> {
  return request<UserInfo>({
    url: '/auth/me',
    method: 'GET',
  });
}

export function logout(): Promise<null> {
  return request<null>({
    url: '/auth/logout',
    method: 'POST',
  });
}
