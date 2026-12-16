export interface ApiEnvelope<T = unknown> {
  code: number;
  message: string;
  data: T;
}

export interface UserInfo {
  id: number;
  username: string;
  name: string;
  isSuperAdmin: boolean;
}

export interface LoginResult {
  token: string;
  expiresIn: number;
  user: UserInfo;
}

export type MenuContentType = 'builtin' | 'external' | 'form' | 'view' | 'dashboard';

/** 菜单（GLOSSARY: 桌面上的一个应用图标，是用户打开功能的入口） */
export interface MenuItem {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: MenuContentType;
  target: string | null;
  code: string | null;
  isBuiltin: boolean;
}
