import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, deleteNonBuiltinUsers, executeSql } from '../helpers/database.ts';

interface DesktopGroupBody {
  id: string;
  name: string;
  icon: string;
  iconType: string;
  sort: number;
  menuIds: number[];
}

interface DesktopPrefsBody {
  sortBy: string;
  viewMode: string;
  groups: DesktopGroupBody[];
  customOrder: string[];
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
  desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [], customOrder: [] },
  todoWidgetEnabled: true,
};

const BOB_PASSWORD = 'bob-pass-1';
const IMAGE_URL = '/files/0b8c9f1e-1234-4abc-8def-0123456789ab';

/** 合法桌面分组夹具（默认文字图标、空应用列表；可覆盖任意字段） */
function group(overrides: Partial<DesktopGroupBody> = {}): DesktopGroupBody {
  return {
    id: 'group-tools',
    name: '常用工具',
    icon: '🧰',
    iconType: 'text',
    sort: 10,
    menuIds: [],
    ...overrides,
  };
}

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
      desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    const read = await getSettings(adminToken);
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    // 部分更新：仅改主题，其余字段保持不变
    const second = await putSettings({ theme: 'dark' }, adminToken);
    expect(second.status).toBe(200);
    expect(second.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    // 部分更新：仅改桌面偏好中的单个子字段，另一子字段保持不变
    const third = await putSettings({ desktopPrefs: { sortBy: 'type' } }, adminToken);
    expect(third.status).toBe(200);
    expect(third.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    // 空对象更新：不改变任何字段
    const fourth = await putSettings({}, adminToken);
    expect(fourth.status).toBe(200);
    expect(fourth.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    const finalRead = await getSettings(adminToken);
    expect(finalRead.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });
  });

  test('PUT /api/settings 保存桌面分组（名称/图标类型/图标/排序/应用列表）并持久化，部分更新保留分组', async () => {
    const groups = [
      group({ id: 'group-tools', name: '  常用工具  ', icon: '🧰', iconType: 'text', sort: 10, menuIds: [1, 2] }),
      group({ id: 'group-admin', name: '系统管理', icon: 'Setting', iconType: 'element', sort: 20, menuIds: [3] }),
      group({ id: 'group-empty', name: '空分组', icon: IMAGE_URL, iconType: 'image', sort: 30, menuIds: [] }),
    ];
    const saved = await putSettings({ desktopPrefs: { groups } }, adminToken);
    expect(saved.status).toBe(200);
    expect(saved.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: {
        sortBy: 'default',
        viewMode: 'large',
        groups: [
          group({ id: 'group-tools', name: '常用工具', icon: '🧰', iconType: 'text', sort: 10, menuIds: [1, 2] }),
          group({ id: 'group-admin', name: '系统管理', icon: 'Setting', iconType: 'element', sort: 20, menuIds: [3] }),
          group({ id: 'group-empty', name: '空分组', icon: IMAGE_URL, iconType: 'image', sort: 30, menuIds: [] }),
        ],
        customOrder: [],
      },
      todoWidgetEnabled: true,
    });

    const read = await getSettings(adminToken);
    expect(read.body.data).toEqual(saved.body.data);

    // 部分更新其他偏好：分组保持不变
    const partial = await putSettings({ desktopPrefs: { sortBy: 'name' }, theme: 'light' }, adminToken);
    expect(partial.status).toBe(200);
    expect(partial.body.data).toEqual({
      theme: 'light',
      desktopPrefs: {
        sortBy: 'name',
        viewMode: 'large',
        groups: saved.body.data.desktopPrefs.groups,
        customOrder: [],
      },
      todoWidgetEnabled: true,
    });

    // 再次提交 groups：整体替换分组列表
    const replaced = await putSettings(
      { desktopPrefs: { groups: [group({ id: 'group-only', name: '仅此一组', menuIds: [2] })] } },
      adminToken,
    );
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.desktopPrefs).toEqual({
      sortBy: 'name',
      viewMode: 'large',
      groups: [group({ id: 'group-only', name: '仅此一组', menuIds: [2] })],
      customOrder: [],
    });

    // 空数组清空分组
    const cleared = await putSettings({ desktopPrefs: { groups: [] } }, adminToken);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.desktopPrefs.groups).toEqual([]);
  });

  test('PUT /api/settings 桌面分组结构校验：非法分组返回 400 且不修改已保存偏好', async () => {
    const saved = await putSettings(
      {
        theme: 'light',
        desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [group({ id: 'group-keep', menuIds: [7] })] },
        todoWidgetEnabled: false,
      },
      adminToken,
    );
    expect(saved.status).toBe(200);

    const invalidCases: Array<{ payload: unknown; message: string }> = [
      { payload: { desktopPrefs: { groups: '常用工具' } }, message: '桌面分组必须是数组' },
      { payload: { desktopPrefs: { groups: {} } }, message: '桌面分组必须是数组' },
      { payload: { desktopPrefs: { groups: [null] } }, message: '桌面分组格式错误' },
      { payload: { desktopPrefs: { groups: ['group'] } }, message: '桌面分组格式错误' },
      { payload: { desktopPrefs: { groups: [{ name: '无标识', icon: '📁' }] } }, message: '分组标识不能为空' },
      { payload: { desktopPrefs: { groups: [group({ id: 123 as unknown as string })] } }, message: '分组标识不能为空' },
      {
        payload: { desktopPrefs: { groups: [group({ id: 'x'.repeat(65) })] } },
        message: '分组标识不能超过 64 个字符',
      },
      {
        payload: { desktopPrefs: { groups: [group({ id: 'dup' }), group({ id: 'dup', name: '重复标识' })] } },
        message: '分组标识不能重复',
      },
      { payload: { desktopPrefs: { groups: [group({ name: '' })] } }, message: '请输入分组名称' },
      { payload: { desktopPrefs: { groups: [group({ name: '   ' })] } }, message: '请输入分组名称' },
      {
        payload: { desktopPrefs: { groups: [group({ name: '名'.repeat(65) })] } },
        message: '分组名称不能超过 64 个字符',
      },
      {
        payload: { desktopPrefs: { groups: [group({ iconType: 'video' as unknown as string })] } },
        message: '不支持的图标类型',
      },
      {
        payload: { desktopPrefs: { groups: [group({ iconType: 'svg', icon: '🧰' })] } },
        message: '不存在的扁平彩色图标：🧰',
      },
      { payload: { desktopPrefs: { groups: [group({ icon: '' })] } }, message: '请输入分组图标' },
      {
        payload: { desktopPrefs: { groups: [group({ icon: '图'.repeat(65) })] } },
        message: '分组图标不能超过 64 个字符',
      },
      {
        payload: { desktopPrefs: { groups: [group({ iconType: 'element', icon: 'NotARealIcon' })] } },
        message: '不存在的 Element 图标：NotARealIcon',
      },
      {
        payload: { desktopPrefs: { groups: [group({ iconType: 'image', icon: 'https://example.com/a.png' })] } },
        message: '分组图片图标须为文件域图片地址',
      },
      {
        payload: { desktopPrefs: { groups: [group({ iconType: 'image', icon: '/files/not-a-uuid' })] } },
        message: '分组图片图标须为文件域图片地址',
      },
      {
        payload: { desktopPrefs: { groups: [group({ sort: '10' as unknown as number })] } },
        message: '分组排序必须是整数',
      },
      { payload: { desktopPrefs: { groups: [group({ sort: 1.5 })] } }, message: '分组排序必须是整数' },
      {
        payload: { desktopPrefs: { groups: [group({ menuIds: '1,2' as unknown as number[] })] } },
        message: '分组应用列表格式错误',
      },
      {
        payload: { desktopPrefs: { groups: [group({ menuIds: [1, '2' as unknown as number] })] } },
        message: '分组应用列表格式错误',
      },
      { payload: { desktopPrefs: { groups: [group({ menuIds: [0] })] } }, message: '分组应用列表格式错误' },
      { payload: { desktopPrefs: { groups: [group({ menuIds: [-1] })] } }, message: '分组应用列表格式错误' },
      { payload: { desktopPrefs: { groups: [group({ menuIds: [1.5] })] } }, message: '分组应用列表格式错误' },
      { payload: { desktopPrefs: { groups: [group({ menuIds: [5, 5] })] } }, message: '分组内的应用不能重复' },
      {
        payload: {
          desktopPrefs: {
            groups: [group({ id: 'g1', menuIds: [5] }), group({ id: 'g2', name: '另一组', menuIds: [5] })],
          },
        },
        message: '同一应用只能属于一个分组',
      },
    ];
    for (const { payload, message } of invalidCases) {
      const res = await putSettings(payload, adminToken);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.code, JSON.stringify(payload)).toBe(400);
      expect(res.body.message, JSON.stringify(payload)).toBe(message);
      expect(res.body.data, JSON.stringify(payload)).toBeNull();
    }

    const read = await getSettings(adminToken);
    expect(read.body.data).toEqual(saved.body.data);
  });

  test('数据库中的非法桌面分组数据读取时回退为空数组', async () => {
    const admin = await loginAsAdmin(app);
    const adminId = admin.body.data.user.id;
    await executeSql(
      `INSERT INTO sys_user_setting (user_id, theme, desktop_sort_by, desktop_view_mode, todo_widget_enabled, desktop_groups, created_at, updated_at)
       VALUES (?, 'dark', 'default', 'large', 1, ?, NOW(), NOW())`,
      [adminId, JSON.stringify({ not: 'an array' })],
    );
    const badShape = await getSettings(admin.token);
    expect(badShape.status).toBe(200);
    expect(badShape.body.data).toEqual(DEFAULT_SETTINGS);

    await executeSql('UPDATE sys_user_setting SET desktop_groups = ? WHERE user_id = ?', [
      JSON.stringify([
        { id: '', name: '非法分组', icon: '📁', iconType: 'text', sort: 0, menuIds: [] },
        group({ id: 'ok' }),
      ]),
      adminId,
    ]);
    const mixed = await getSettings(admin.token);
    expect(mixed.status).toBe(200);
    expect(mixed.body.data.desktopPrefs.groups).toEqual([group({ id: 'ok' })]);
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
      { payload: { desktopPrefs: { sortBy: 'size' } }, message: '图标排序只能是 default、custom、name 或 type' },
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
      desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [], customOrder: [] },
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
      desktopPrefs: { sortBy: 'name', viewMode: 'large', groups: [], customOrder: [] },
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
      desktopPrefs: { sortBy: 'type', viewMode: 'large', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    // admin 偏好保持不变
    const adminGet = await getSettings(adminToken);
    expect(adminGet.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    // bob 自己的偏好已保存
    const bobRead = await getSettings(bobToken);
    expect(bobRead.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'type', viewMode: 'large', groups: [], customOrder: [] },
      todoWidgetEnabled: false,
    });

    // bob 再改不影响 admin，且持久化按用户 id 隔离
    expect(bobId).not.toBe(adminId);
    const bobPutAgain = await putSettings({ theme: 'light', todoWidgetEnabled: true }, bobToken);
    expect(bobPutAgain.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'type', viewMode: 'large', groups: [], customOrder: [] },
      todoWidgetEnabled: true,
    });
    const adminFinal = await getSettings(adminToken);
    expect(adminFinal.body.data).toEqual({
      theme: 'light',
      desktopPrefs: { sortBy: 'name', viewMode: 'small', groups: [], customOrder: [] },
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

  test('桌面手动排序：sortBy=custom 与 customOrder 合法写入、部分更新合并与切回默认保留手动顺序', async () => {
    const order = ['menu:12', 'group:g-office_1', 'menu:3'];
    const saved = await putSettings(
      { desktopPrefs: { sortBy: 'custom', customOrder: order, groups: [group({ id: 'g-office_1', menuIds: [12] })] } },
      adminToken,
    );
    expect(saved.status).toBe(200);
    expect(saved.body.data.desktopPrefs).toEqual({
      sortBy: 'custom',
      viewMode: 'large',
      groups: [group({ id: 'g-office_1', menuIds: [12] })],
      customOrder: order,
    });

    // 持久化后重新 GET 读取一致
    const read = await getSettings(adminToken);
    expect(read.body.data).toEqual(saved.body.data);

    // 单独传 customOrder（不传 sortBy）：保留当前 sortBy 与 groups
    const nextOrder = ['menu:3', 'menu:999999999999999', 'group:other-group'];
    const onlyOrder = await putSettings({ desktopPrefs: { customOrder: nextOrder } }, adminToken);
    expect(onlyOrder.status).toBe(200);
    expect(onlyOrder.body.data.desktopPrefs).toEqual({
      sortBy: 'custom',
      viewMode: 'large',
      groups: [group({ id: 'g-office_1', menuIds: [12] })],
      customOrder: nextOrder,
    });

    // 只传 sortBy='custom'：保留已存 customOrder
    const onlySort = await putSettings({ desktopPrefs: { sortBy: 'custom' } }, adminToken);
    expect(onlySort.status).toBe(200);
    expect(onlySort.body.data.desktopPrefs.customOrder).toEqual(nextOrder);

    // sortBy 非 custom 时传 customOrder 也允许保存；切回 default 不删除 customOrder
    const backToDefault = await putSettings(
      { desktopPrefs: { sortBy: 'default', customOrder: order }, theme: 'light' },
      adminToken,
    );
    expect(backToDefault.status).toBe(200);
    expect(backToDefault.body.data).toEqual({
      theme: 'light',
      desktopPrefs: {
        sortBy: 'default',
        viewMode: 'large',
        groups: [group({ id: 'g-office_1', menuIds: [12] })],
        customOrder: order,
      },
      todoWidgetEnabled: true,
    });

    // 同时提交 groups 与 customOrder（从分组拖出并插入顶层）：原子生效
    const combined = await putSettings(
      { desktopPrefs: { sortBy: 'custom', groups: [], customOrder: ['menu:12', 'group:g2'] } },
      adminToken,
    );
    expect(combined.status).toBe(200);
    expect(combined.body.data.desktopPrefs).toEqual({
      sortBy: 'custom',
      viewMode: 'large',
      groups: [],
      customOrder: ['menu:12', 'group:g2'],
    });

    // 未设置过的新用户仍返回 customOrder: []
    const bobId = await createUser('bob-order', BOB_PASSWORD, '手动排序新用户');
    expect(bobId).toBeGreaterThan(0);
    const bobToken = (await loginAs(app, 'bob-order', BOB_PASSWORD)).token;
    const bobGet = await getSettings(bobToken);
    expect(bobGet.body.data.desktopPrefs.customOrder).toEqual([]);
  });

  test('桌面手动排序：customOrder 非法格式/重复元素/超长/非数组均返回 400 且不修改已保存偏好', async () => {
    const saved = await putSettings(
      { desktopPrefs: { sortBy: 'custom', customOrder: ['menu:1', 'group:g1'] } },
      adminToken,
    );
    expect(saved.status).toBe(200);

    const invalidOrders: unknown[] = [
      'menu:1',
      { key: 'menu:1' },
      123,
      null,
      ['menu:0'],
      ['menu:-1'],
      ['menu:01'],
      ['menu:abc'],
      ['menu:1234567890123456'],
      ['group:'],
      ['group:has space'],
      [`group:${'a'.repeat(65)}`],
      ['other:1'],
      [1],
      [null],
      ['menu:1', 'menu:1'],
      ['group:g1', 'group:g1'],
      Array.from({ length: 501 }, (_, i) => `menu:${i + 1}`),
    ];
    for (const customOrder of invalidOrders) {
      const res = await putSettings({ desktopPrefs: { customOrder } }, adminToken);
      expect(res.status, JSON.stringify(customOrder)?.slice(0, 80)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(typeof res.body.message).toBe('string');
      expect(res.body.message.length).toBeGreaterThan(0);
      expect(res.body.data).toBeNull();
    }

    const read = await getSettings(adminToken);
    expect(read.body.data).toEqual(saved.body.data);
  });

  test('数据库中旧 desktop_sort_by 非法值或 customOrder 损坏数据读取时容错回退', async () => {
    const admin = await loginAsAdmin(app);
    const adminId = admin.body.data.user.id;
    await executeSql(
      `INSERT INTO sys_user_setting (user_id, theme, desktop_sort_by, desktop_view_mode, todo_widget_enabled, desktop_custom_order, created_at, updated_at)
       VALUES (?, 'dark', 'legacy-sort', 'list', 1, ?, NOW(), NOW())`,
      [adminId, JSON.stringify(['menu:8', 'bad-key', 'menu:8', 'group:ok'])],
    );
    const read = await getSettings(admin.token);
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({
      theme: 'dark',
      desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [], customOrder: ['menu:8', 'group:ok'] },
      todoWidgetEnabled: true,
    });
  });
});
