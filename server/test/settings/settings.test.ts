import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, deleteNonBuiltinUsers, executeSql } from '../helpers/database.ts';

interface DesktopPrefsBody {
  sortBy: string;
  viewMode: string;
}

interface SettingsBody {
  theme: string;
  desktopPrefs: DesktopPrefsBody;
  todoWidgetEnabled: boolean;
}

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  contentType: string;
  isBuiltin: boolean;
}

const DEFAULT_SETTINGS: SettingsBody = {
  theme: 'dark',
  desktopPrefs: { sortBy: 'default', viewMode: 'large' },
  todoWidgetEnabled: true,
};

const BOB_PASSWORD = 'bob-pass-1';

describe('设置：用户偏好读写、校验与用户隔离（Seam A）', () => {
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
    await executeSql('DELETE FROM sys_user_setting');
    await deleteNonBuiltinUsers();
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  function getSettings(token?: string) {
    return token ? withAuth(app.httpRequest().get('/api/settings'), token) : app.httpRequest().get('/api/settings');
  }

  function putSettings(payload: unknown, token?: string) {
    const request = app
      .httpRequest()
      .put('/api/settings')
      .send(payload as object);
    return token ? withAuth(request, token) : request;
  }

  async function createUser(username: string, password: string, name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({ username, password, name });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  test('未登录访问 GET/PUT /api/settings 返回 401', async () => {
    const getRes = await getSettings();
    expect(getRes.status).toBe(401);
    expect(getRes.body).toMatchObject({ code: 401, message: '未登录，请先登录', data: null });

    const putRes = await putSettings({ theme: 'light' });
    expect(putRes.status).toBe(401);
    expect(putRes.body).toMatchObject({ code: 401, message: '未登录，请先登录', data: null });
  });

  test('未设置偏好时 GET /api/settings 返回默认值（深色主题、默认排序/大图标、待办浮窗开启）', async () => {
    const res = await getSettings(adminToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ code: 0, message: 'ok', data: DEFAULT_SETTINGS });
  });

  test('PUT /api/settings 保存主题、桌面偏好与待办浮窗开关并持久化（部分更新保留其他字段）', async () => {
    const first = await putSettings(
      { theme: 'light', desktopPrefs: { sortBy: 'name', viewMode: 'small' }, todoWidgetEnabled: false },
      adminToken,
    );
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small' },
      todoWidgetEnabled: false,
    });

    const read = await getSettings(adminToken);
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small' },
      todoWidgetEnabled: false,
    });

    // 部分更新：仅改主题，其余字段保持不变
    const second = await putSettings({ theme: 'dark' }, adminToken);
    expect(second.status).toBe(200);
    expect(second.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'name', viewMode: 'small' },
      todoWidgetEnabled: false,
    });

    // 部分更新：仅改桌面偏好中的单个子字段，另一子字段保持不变
    const third = await putSettings({ desktopPrefs: { sortBy: 'type' } }, adminToken);
    expect(third.status).toBe(200);
    expect(third.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'small' },
      todoWidgetEnabled: false,
    });

    // 空对象更新：不改变任何字段
    const fourth = await putSettings({}, adminToken);
    expect(fourth.status).toBe(200);
    expect(fourth.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'small' },
      todoWidgetEnabled: false,
    });

    const finalRead = await getSettings(adminToken);
    expect(finalRead.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'small' },
      todoWidgetEnabled: false,
    });
  });

  test('PUT /api/settings 非法值返回 400 且不修改已保存偏好', async () => {
    const saved = await putSettings(
      { theme: 'light', desktopPrefs: { sortBy: 'name', viewMode: 'small' }, todoWidgetEnabled: true },
      adminToken,
    );
    expect(saved.status).toBe(200);

    const invalidCases: Array<{ payload: unknown; message: string }> = [
      { payload: { theme: 'blue' }, message: '主题只能是 dark 或 light' },
      { payload: { theme: '' }, message: '主题只能是 dark 或 light' },
      { payload: { desktopPrefs: { sortBy: 'size' } }, message: '图标排序只能是 default、name 或 type' },
      { payload: { desktopPrefs: { viewMode: 'grid' } }, message: '图标显示方式只能是 large 或 small' },
      { payload: { desktopPrefs: { viewMode: 'list' } }, message: '图标显示方式只能是 large 或 small' },
      { payload: { desktopPrefs: 'name' }, message: '请求参数格式错误' },
      { payload: { desktopPrefs: [] }, message: '请求参数格式错误' },
      { payload: { todoWidgetEnabled: 'yes' }, message: '待办浮窗开关必须是布尔值' },
      { payload: { todoWidgetEnabled: 1 }, message: '待办浮窗开关必须是布尔值' },
      { payload: [], message: '请求参数格式错误' },
      { payload: { theme: 123 }, message: '主题只能是 dark 或 light' },
    ];
    for (const { payload, message } of invalidCases) {
      const res = await putSettings(payload, adminToken);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.code, JSON.stringify(payload)).toBe(400);
      expect(res.body.message, JSON.stringify(payload)).toBe(message);
      expect(res.body.data, JSON.stringify(payload)).toBeNull();
    }

    const read = await getSettings(adminToken);
    expect(read.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small' },
      todoWidgetEnabled: true,
    });
  });

  test('旧偏好 viewMode=list 从数据库读取时回退为大图标，PUT list 返回 400', async () => {
    const admin = await loginAsAdmin(app);
    const adminId = admin.body.data.user.id;
    await executeSql(
      `INSERT INTO sys_user_setting (user_id, theme, desktop_sort_by, desktop_view_mode, todo_widget_enabled, created_at, updated_at)
       VALUES (?, 'dark', 'name', 'list', 1, NOW(), NOW())`,
      [adminId],
    );

    const read = await getSettings(admin.token);
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'name', viewMode: 'large' },
      todoWidgetEnabled: true,
    });

    const put = await putSettings({ desktopPrefs: { viewMode: 'list' } }, admin.token);
    expect(put.status).toBe(400);
    expect(put.body.message).toBe('图标显示方式只能是 large 或 small');
  });

  test('用户隔离：偏好仅作用于当前登录用户，请求体中的 userId 等他人标识被忽略', async () => {
    const adminId = (await loginAsAdmin(app)).body.data.user.id;
    const bobId = await createUser('bob', BOB_PASSWORD, '鲍勃');
    const bobToken = (await loginAs(app, 'bob', BOB_PASSWORD)).token;

    // admin 保存自己的偏好
    const adminPut = await putSettings(
      { theme: 'light', desktopPrefs: { sortBy: 'name', viewMode: 'small' }, todoWidgetEnabled: false },
      adminToken,
    );
    expect(adminPut.status).toBe(200);

    // 新用户 bob 未设置过偏好 → 读取默认值（不受 admin 影响）
    const bobGet = await getSettings(bobToken);
    expect(bobGet.status).toBe(200);
    expect(bobGet.body.data).toEqual(DEFAULT_SETTINGS);

    // bob 更新自己的偏好（请求体夹带 userId=adminId，应被忽略）
    const bobPut = await putSettings(
      {
        userId: adminId,
        id: adminId,
        theme: 'dark',
        desktopPrefs: { sortBy: 'type', viewMode: 'large' },
        todoWidgetEnabled: false,
      },
      bobToken,
    );
    expect(bobPut.status).toBe(200);
    expect(bobPut.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'large' },
      todoWidgetEnabled: false,
    });

    // admin 偏好保持不变
    const adminGet = await getSettings(adminToken);
    expect(adminGet.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small' },
      todoWidgetEnabled: false,
    });

    // bob 自己的偏好已保存
    const bobRead = await getSettings(bobToken);
    expect(bobRead.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'large' },
      todoWidgetEnabled: false,
    });

    // bob 再改不影响 admin，且持久化按用户 id 隔离
    expect(bobId).not.toBe(adminId);
    const bobPutAgain = await putSettings({ theme: 'light', todoWidgetEnabled: true }, bobToken);
    expect(bobPutAgain.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'type', viewMode: 'large' },
      todoWidgetEnabled: true,
    });
    const adminFinal = await getSettings(adminToken);
    expect(adminFinal.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small' },
      todoWidgetEnabled: false,
    });
  });

  test('启动种子包含内置菜单「设置」（code=settings，builtin 类型，受菜单权限过滤）', async () => {
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = menusRes.body.data.list as MenuItemBody[];
    expect(menus.find((menu) => menu.code === 'settings')).toMatchObject({
      name: '设置',
      code: 'settings',
      contentType: 'builtin',
      isBuiltin: true,
    });

    const mineRes = await withAuth(app.httpRequest().get('/api/menus/mine'));
    expect(mineRes.status).toBe(200);
    const mine = mineRes.body.data as MenuItemBody[];
    expect(mine.map((menu) => menu.code)).toContain('settings');

    // 未授予「设置」菜单权限的普通用户：桌面图标不可见（/api/menus/mine 过滤），但设置接口仅需登录仍可用
    const bobId = await createUser('carol', 'carol-pass-1', '卡罗尔');
    expect(bobId).toBeGreaterThan(0);
    const carolToken = (await loginAs(app, 'carol', 'carol-pass-1')).token;
    const carolMine = await withAuth(app.httpRequest().get('/api/menus/mine'), carolToken);
    expect(carolMine.status).toBe(200);
    expect((carolMine.body.data as MenuItemBody[]).some((menu) => menu.code === 'settings')).toBe(false);
    const carolSettings = await getSettings(carolToken);
    expect(carolSettings.status).toBe(200);
    expect(carolSettings.body.data).toEqual(DEFAULT_SETTINGS);
  });
});
