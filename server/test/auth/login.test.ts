import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import jwt from 'jsonwebtoken';
import type { MockApplication } from '@eggjs/mock';
import { closeTestApp, createTestApp, deleteNonBuiltinUsers, insertUser } from '../helpers/database.ts';

describe('认证：登录（Seam A）', () => {
  let app: MockApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await deleteNonBuiltinUsers();
  });

  test('GET /api/health 无需登录返回 200 且确认数据库可用', async () => {
    const res = await app.httpRequest().get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toEqual({ status: 'ok', db: true });
  });

  test('admin/123456 登录成功，签发 24h JWT 并返回当前用户（内置超管）', async () => {
    const res = await app.httpRequest().post('/api/auth/login').send({ username: 'admin', password: '123456' });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(typeof res.body.message).toBe('string');
    // ADR-0001：不使用 Cookie
    expect(res.headers['set-cookie']).toBeUndefined();

    const { token, expiresIn, user } = res.body.data;
    expect(typeof token).toBe('string');
    expect(token.split('.')).toHaveLength(3);
    expect(expiresIn).toBe(24 * 60 * 60);
    expect(user).toMatchObject({ username: 'admin', name: '超级管理员', isSuperAdmin: true });
    expect(typeof user.id).toBe('number');

    const decoded = jwt.decode(token) as { sub: string; username: string; iat: number; exp: number };
    expect(decoded.sub).toBe(String(user.id));
    expect(decoded.username).toBe('admin');
    expect(decoded.exp - decoded.iat).toBe(24 * 60 * 60);
  });

  test('密码错误返回 401 明确错误且不签发令牌', async () => {
    const res = await app.httpRequest().post('/api/auth/login').send({ username: 'admin', password: 'wrong-password' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '账号或密码错误', data: null });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('不存在的用户无法登录', async () => {
    const res = await app.httpRequest().post('/api/auth/login').send({ username: 'ghost', password: '123456' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '账号或密码错误', data: null });
  });

  test('停用用户即使密码正确也无法登录', async () => {
    await insertUser({ username: 'disabled-user', password: '123456', name: '停用用户', status: 'disabled' });

    const res = await app.httpRequest().post('/api/auth/login').send({ username: 'disabled-user', password: '123456' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ code: 403, message: '账号已停用，请联系管理员', data: null });
  });

  test('启用用户可登录，且不是超管', async () => {
    await insertUser({ username: 'alice', password: 'alice-pass', name: '爱丽丝' });

    const res = await app.httpRequest().post('/api/auth/login').send({ username: 'alice', password: 'alice-pass' });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data.user).toMatchObject({ username: 'alice', name: '爱丽丝', isSuperAdmin: false });
  });

  test('缺少账号或密码返回 400 参数错误', async () => {
    const missing = await app.httpRequest().post('/api/auth/login').send({ username: 'admin' });
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ code: 400, message: '请输入账号和密码', data: null });

    const blank = await app.httpRequest().post('/api/auth/login').send({ username: '   ', password: '' });
    expect(blank.status).toBe(400);
    expect(blank.body.code).toBe(400);
    expect(blank.body.data).toBeNull();
  });
});
