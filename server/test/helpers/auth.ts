import type { MockApplication } from '@eggjs/mock';

export interface LoginResponseBody {
  code: number;
  message: string;
  data: {
    token: string;
    expiresIn: number;
    user: {
      id: number;
      username: string;
      name: string;
      isSuperAdmin: boolean;
    };
  };
}

/** 通过 HTTP 接口指定账号登录并返回令牌（Seam A：只走 /api/*） */
export async function loginAs(
  app: MockApplication,
  username: string,
  password: string,
): Promise<{ token: string; body: LoginResponseBody }> {
  const res = await app.httpRequest().post('/api/auth/login').send({ username, password });
  if (res.status !== 200) {
    throw new Error(`login failed for "${username}": status=${res.status} body=${JSON.stringify(res.body)}`);
  }
  const body = res.body as LoginResponseBody;
  return { token: body.data.token, body };
}

/** 通过 HTTP 接口以 admin/123456 登录并返回令牌（Seam A：只走 /api/*） */
export async function loginAsAdmin(app: MockApplication): Promise<{ token: string; body: LoginResponseBody }> {
  return loginAs(app, 'admin', '123456');
}
