import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import jwt from 'jsonwebtoken';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, deleteNonBuiltinUsers, executeSql, insertUser } from '../helpers/database.ts';

describe('认证：JWT 鉴权与当前用户（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await deleteNonBuiltinUsers();
  });

  function signTokenFor(
    userId: string | number,
    username: string,
    options: { secret?: string; expiresInSeconds?: number; issuer?: string } = {},
  ): string {
    return jwt.sign({ sub: String(userId), username }, options.secret ?? app.config.jwt.secret, {
      algorithm: 'HS256',
      expiresIn: options.expiresInSeconds ?? 3600,
      issuer: options.issuer ?? app.config.jwt.issuer,
    });
  }

  test('携带有效令牌访问当前用户接口返回当前用户', async () => {
    const res = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toMatchObject({ username: 'admin', name: '超级管理员', isSuperAdmin: true });
  });

  test('未携带令牌访问受保护接口返回 401 统一响应', async () => {
    const res = await app.httpRequest().get('/api/auth/me');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('Authorization 不是 Bearer 令牌时返回 401', async () => {
    const res = await app.httpRequest().get('/api/auth/me').set('Authorization', adminToken);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe(401);
  });

  test('无效令牌返回 401', async () => {
    const res = await app.httpRequest().get('/api/auth/me').set('Authorization', 'Bearer not-a-valid-jwt');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '登录凭证无效，请重新登录', data: null });
  });

  test('过期令牌返回 401', async () => {
    const expiredToken = signTokenFor(1, 'admin', { expiresInSeconds: -60 });
    const res = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${expiredToken}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '登录已过期，请重新登录', data: null });
  });

  test('错误密钥签名的令牌返回 401', async () => {
    const forgedToken = signTokenFor(1, 'admin', { secret: `${app.config.jwt.secret}-tampered` });
    const res = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${forgedToken}`);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe(401);
  });

  test('令牌对应的用户不存在或已被删除时返回 401', async () => {
    const orphanToken = signTokenFor(999999, 'ghost');
    const res = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${orphanToken}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '登录凭证无效，请重新登录', data: null });
  });

  test('令牌签发后用户被停用，再访问受保护接口返回 401', async () => {
    const userId = await insertUser({ username: 'soon-disabled', password: '123456', status: 'enabled' });
    const token = signTokenFor(userId, 'soon-disabled');

    const before = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({ username: 'soon-disabled', isSuperAdmin: false });

    await executeSql("UPDATE sys_user SET status = 'disabled' WHERE id = ?", [userId]);

    const after = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(401);
    expect(after.body).toEqual({ code: 401, message: '账号已停用，请联系管理员', data: null });
  });

  test('登出接口返回成功（JWT 无状态）', async () => {
    const res = await app.httpRequest().post('/api/auth/logout');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ code: 0, message: 'ok', data: null });
  });

  test('未知的 /api 路由返回 404 统一响应', async () => {
    const res = await app.httpRequest().get('/api/not-exist').set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 404, message: '接口不存在', data: null });
  });
});
