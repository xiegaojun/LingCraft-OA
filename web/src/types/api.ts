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
