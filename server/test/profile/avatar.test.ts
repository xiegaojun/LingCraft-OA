import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, resetRbacFixtures } from '../helpers/database.ts';

interface ProfileBody {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  isSuperAdmin: boolean;
  avatarUrl: string | null;
}

interface UserInfoBody {
  id: number;
  username: string;
  name: string;
  avatarUrl: string | null;
}

interface FileItemBody {
  id: number;
  name: string;
  key: string;
  url: string;
  mime: string;
  source: string;
  folderPath: string[];
}

const AVATAR_URL_PATTERN = /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOB_PASSWORD = 'bob-pass-1';

function localDateParts(): [string, string, string] {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return [String(now.getFullYear()), pad(now.getMonth() + 1), pad(now.getDate())];
}

describe('个人中心头像：上传/更换/恢复默认、系统归档、直链失效与校验（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let profileMenuId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const adminLogin = await loginAsAdmin(app);
    adminToken = adminLogin.token;
    adminId = adminLogin.body.data.user.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    await executeSql('DELETE FROM sys_file');
    await executeSql('DELETE FROM sys_file_folder WHERE parent_id IS NOT NULL');
    await executeSql('DELETE FROM sys_file_folder WHERE kind = ?', ['user']);
    await executeSql('UPDATE sys_user SET avatar_file_id = NULL');
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: Array<{ id: number; code: string | null }> }).list;
    profileMenuId = menus.find((menu) => menu.code === 'profile')!.id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function seedBob(): Promise<{ token: string; userId: number }> {
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '普通员工',
      menuIds: [profileMenuId],
    });
    expect(roleRes.status).toBe(200);
    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'bob',
      name: '鲍勃',
      password: BOB_PASSWORD,
      roleIds: [roleRes.body.data.id as number],
    });
    expect(userRes.status).toBe(200);
    const login = await loginAs(app, 'bob', BOB_PASSWORD);
    return { token: login.token, userId: userRes.body.data.id as number };
  }

  function uploadAvatar(
    token: string,
    content: Buffer,
    filename: string,
    contentType: string,
    fields?: Record<string, string>,
  ) {
    let req = app.httpRequest().post('/api/profile/avatar').set('Authorization', `Bearer ${token}`);
    for (const [key, value] of Object.entries(fields ?? {})) {
      req = req.field(key, value);
    }
    return req.attach('file', content, { filename, contentType });
  }

  async function fetchProfile(token: string): Promise<ProfileBody> {
    const res = await withAuth(app.httpRequest().get('/api/profile'), token);
    expect(res.status).toBe(200);
    return res.body.data as ProfileBody;
  }

  async function fetchMe(token: string): Promise<UserInfoBody> {
    const res = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(res.status).toBe(200);
    return res.body.data as UserInfoBody;
  }

  test('未登录上传或恢复默认头像返回 401', async () => {
    const upload = await app
      .httpRequest()
      .post('/api/profile/avatar')
      .attach('file', Buffer.from('x'), { filename: 'a.png', contentType: 'image/png' });
    expect(upload.status).toBe(401);
    const remove = await app.httpRequest().delete('/api/profile/avatar');
    expect(remove.status).toBe(401);
  });

  test('上传头像：仅本人生效，返回 /files/<uuid> 直链，头像文件按「系统文件/YYYY/MM/DD」归档且 /api/auth/me 与登录响应一致带 avatarUrl', async () => {
    const bob = await seedBob();
    const content = Buffer.from('bob-avatar-bytes');
    const res = await uploadAvatar(bob.token, content, 'avatar.png', 'image/png');

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const profile = res.body.data as ProfileBody;
    expect(profile).toMatchObject({
      id: bob.userId,
      username: 'bob',
      name: '鲍勃',
      avatarUrl: expect.stringMatching(AVATAR_URL_PATTERN),
    });
    const avatarUrl = profile.avatarUrl!;

    // 免登录直链可访问（头像由 <img> 直接加载）
    const direct = await app.httpRequest().get(avatarUrl);
    expect(direct.status).toBe(200);
    expect(direct.headers['content-type']).toContain('image/png');
    expect(direct.body).toEqual(content);

    // profile / auth me / login 均返回同一 avatarUrl
    expect((await fetchProfile(bob.token)).avatarUrl).toBe(avatarUrl);
    expect((await fetchMe(bob.token)).avatarUrl).toBe(avatarUrl);
    const login = await loginAs(app, 'bob', BOB_PASSWORD);
    expect(login.body.data.user).toMatchObject({ avatarUrl });
    expect((await fetchProfile(adminToken)).avatarUrl).toBeNull();

    // 头像文件归入系统归档：系统文件/YYYY/MM/DD，source=system
    const listRes = await withAuth(app.httpRequest().get('/api/files?keyword=avatar.png'));
    expect(listRes.status).toBe(200);
    const list = listRes.body.data as { total: number; list: FileItemBody[] };
    expect(list.total).toBe(1);
    const [year, month, day] = localDateParts();
    expect(list.list[0]).toMatchObject({
      name: 'avatar.png',
      mime: 'image/png',
      source: 'system',
      url: avatarUrl,
      folderPath: ['系统文件', year, month, day],
    });
  });

  test('更换头像使旧直链失效；恢复默认头像清除引用并使当前直链失效（幂等）', async () => {
    const bob = await seedBob();
    const first = (await uploadAvatar(bob.token, Buffer.from('first'), 'first.png', 'image/png')).body
      .data as ProfileBody;
    const firstUrl = first.avatarUrl!;
    expect(firstUrl).toMatch(AVATAR_URL_PATTERN);

    const second = (await uploadAvatar(bob.token, Buffer.from('second'), 'second.webp', 'image/webp')).body
      .data as ProfileBody;
    const secondUrl = second.avatarUrl!;
    expect(secondUrl).toMatch(AVATAR_URL_PATTERN);
    expect(secondUrl).not.toBe(firstUrl);
    expect((await app.httpRequest().get(firstUrl)).status).toBe(404);
    const secondDirect = await app.httpRequest().get(secondUrl);
    expect(secondDirect.status).toBe(200);
    expect(secondDirect.body).toEqual(Buffer.from('second'));
    expect((await fetchMe(bob.token)).avatarUrl).toBe(secondUrl);

    const removed = await withAuth(app.httpRequest().delete('/api/profile/avatar'), bob.token);
    expect(removed.status).toBe(200);
    expect(removed.body.data).toMatchObject({ avatarUrl: null });
    expect((await fetchProfile(bob.token)).avatarUrl).toBeNull();
    expect((await fetchMe(bob.token)).avatarUrl).toBeNull();
    expect((await app.httpRequest().get(secondUrl)).status).toBe(404);

    // 已是默认头像时再次恢复默认：幂等成功
    const again = await withAuth(app.httpRequest().delete('/api/profile/avatar'), bob.token);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ avatarUrl: null });
  });

  test('头像校验：缺少文件、非 jpg/png/webp 类型、超过 2MB 均返回 400 且不改变头像；请求体中的他人标识被忽略', async () => {
    const bob = await seedBob();

    const noFile = await withAuth(app.httpRequest().post('/api/profile/avatar'), bob.token);
    expect(noFile.status).toBe(400);
    expect(noFile.body).toMatchObject({ code: 400, data: null });

    const wrongType = await uploadAvatar(bob.token, Buffer.from('not image'), 'note.txt', 'text/plain');
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.message).toContain('JPG/PNG/WebP');

    const oversize = await uploadAvatar(bob.token, Buffer.alloc(2 * 1024 * 1024 + 1, 1), 'big.png', 'image/png');
    expect(oversize.status).toBe(400);
    expect(oversize.body.message).toContain('2MB');

    expect((await fetchProfile(bob.token)).avatarUrl).toBeNull();
    expect((await fetchMe(bob.token)).avatarUrl).toBeNull();

    // 传入 userId（管理员 id）被忽略：只更新当前令牌用户本人，管理员不受影响
    const uploaded = await uploadAvatar(bob.token, Buffer.from('bob-ok'), 'ok.jpg', 'image/jpeg', {
      userId: String(adminId),
      id: String(adminId),
    });
    expect(uploaded.status).toBe(200);
    expect((uploaded.body.data as ProfileBody).id).toBe(bob.userId);
    expect((uploaded.body.data as ProfileBody).avatarUrl).toMatch(AVATAR_URL_PATTERN);
    expect((await fetchProfile(adminToken)).avatarUrl).toBeNull();
    expect((await fetchMe(adminToken)).avatarUrl).toBeNull();
  });
});
