import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  icon: string;
  iconType: string;
  sort: number;
  contentType: string;
  target: string | null;
  code: string | null;
  isBuiltin: boolean;
}

interface MenuListBody {
  list: MenuItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface FileItemBody {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  mime: string;
  folderPath: string[];
  source: string;
}

interface UploadSpec {
  filename: string;
  content: Buffer;
  contentType: string;
}

/** 1x1 透明 PNG（有效图片字节） */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const EXTERNAL_BASE = {
  name: '图标菜单',
  sort: 15,
  contentType: 'external',
  target: 'https://example.com/icons',
};

describe('菜单图标三来源：字段校验、存读与图片上传约束（Seam A）', () => {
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
    await executeSql('DELETE FROM sys_menu_button');
    await executeSql('DELETE FROM sys_button');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM sys_file');
    await executeSql('DELETE FROM sys_file_folder WHERE parent_id IS NOT NULL');
    await executeSql('DELETE FROM sys_file_folder WHERE kind = ?', ['user']);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function uploadFiles(fields: Record<string, string>, specs: UploadSpec[]) {
    let req = app.httpRequest().post('/api/files/upload').set('Authorization', `Bearer ${adminToken}`);
    for (const [key, value] of Object.entries(fields)) {
      req = req.field(key, value);
    }
    for (const spec of specs) {
      req = req.attach('files', spec.content, { filename: spec.filename, contentType: spec.contentType });
    }
    return req;
  }

  async function uploadMenuIconImage(): Promise<FileItemBody> {
    const res = await uploadFiles({ source: 'system', purpose: 'menu-icon' }, [
      { filename: 'icon.png', content: PNG_BYTES, contentType: 'image/png' },
    ]);
    expect(res.status).toBe(200);
    return (res.body.data as FileItemBody[])[0];
  }

  async function createMenu(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/menus')).send({ ...EXTERNAL_BASE, ...payload });
  }

  async function listMenus(): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(res.status).toBe(200);
    return (res.body.data as MenuListBody).list;
  }

  test('三种图标类型（文字/Element 图标/上传图片）可创建并按原类型回显到列表与桌面菜单', async () => {
    const textRes = await createMenu({ name: '文字图标', icon: '🧭', iconType: 'text' });
    expect(textRes.status).toBe(200);
    expect(textRes.body.data).toMatchObject({ icon: '🧭', iconType: 'text' });

    const elementRes = await createMenu({ name: 'Element 图标', icon: 'HomeFilled', iconType: 'element' });
    expect(elementRes.status).toBe(200);
    expect(elementRes.body.data).toMatchObject({ icon: 'HomeFilled', iconType: 'element' });

    const image = await uploadMenuIconImage();
    const imageRes = await createMenu({ name: '图片图标', icon: image.url, iconType: 'image' });
    expect(imageRes.status).toBe(200);
    expect(imageRes.body.data).toMatchObject({ icon: image.url, iconType: 'image' });

    const menus = await listMenus();
    expect(menus.find((menu) => menu.name === '文字图标')).toMatchObject({ icon: '🧭', iconType: 'text' });
    expect(menus.find((menu) => menu.name === 'Element 图标')).toMatchObject({
      icon: 'HomeFilled',
      iconType: 'element',
    });
    expect(menus.find((menu) => menu.name === '图片图标')).toMatchObject({ icon: image.url, iconType: 'image' });

    const mineRes = await withAuth(app.httpRequest().get('/api/menus/mine'));
    expect(mineRes.status).toBe(200);
    const mine = mineRes.body.data as MenuItemBody[];
    expect(mine.find((menu) => menu.name === 'Element 图标')?.iconType).toBe('element');
    expect(mine.find((menu) => menu.name === '图片图标')).toMatchObject({ icon: image.url, iconType: 'image' });
  });

  test('旧客户端/旧数据缺省 iconType 视为 text，编辑时可切换图标类型', async () => {
    const legacyRes = await createMenu({ name: '旧客户端菜单', icon: '🔗' });
    expect(legacyRes.status).toBe(200);
    expect(legacyRes.body.data).toMatchObject({ icon: '🔗', iconType: 'text' });
    const menuId = (legacyRes.body.data as MenuItemBody).id;

    const toElement = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`)).send({
      icon: 'Setting',
      iconType: 'element',
    });
    expect(toElement.status).toBe(200);
    expect(toElement.body.data).toMatchObject({ icon: 'Setting', iconType: 'element' });

    // 切换 iconType 但不提供 icon：旧 emoji 对新类型非法 → 400
    const invalidSwitch = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`)).send({
      iconType: 'image',
    });
    expect(invalidSwitch.status).toBe(400);

    // 只改图标文字（不传 iconType）：沿用当前类型校验
    const keepType = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`)).send({ icon: 'Star' });
    expect(keepType.status).toBe(200);
    expect(keepType.body.data).toMatchObject({ icon: 'Star', iconType: 'element' });
  });

  test('非法 iconType 与不存在的 Element 图标名被拒绝（400）', async () => {
    const badType = await createMenu({ name: '非法类型', icon: '🔗', iconType: 'emoji' });
    expect(badType.status).toBe(400);

    const badElement = await createMenu({ name: '非法图标', icon: 'NotARealElementIcon', iconType: 'element' });
    expect(badElement.status).toBe(400);
    expect(String(badElement.body.message)).toContain('Element');

    const emptyElement = await createMenu({ name: '空图标', icon: '', iconType: 'element' });
    expect(emptyElement.status).toBe(400);

    const created = await createMenu({ name: '合法菜单', icon: '🏠', iconType: 'text' });
    expect(created.status).toBe(200);
    const menuId = (created.body.data as MenuItemBody).id;
    const badUpdateType = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`)).send({ iconType: 'emoji' });
    expect(badUpdateType.status).toBe(400);
    const badUpdateElement = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`)).send({
      icon: 'MissingIconName',
      iconType: 'element',
    });
    expect(badUpdateElement.status).toBe(400);
  });

  test('图片图标必须是文件域内非软删的 JPG/PNG/WebP 图片直链或文件 key，否则 400', async () => {
    const nonFileDomain = await createMenu({
      name: '外站图片',
      icon: 'https://example.com/icon.png',
      iconType: 'image',
    });
    expect(nonFileDomain.status).toBe(400);

    const fakeKey = await createMenu({
      name: '未知文件',
      icon: '/files/00000000-0000-4000-8000-000000000000',
      iconType: 'image',
    });
    expect(fakeKey.status).toBe(400);

    const txtRes = await uploadFiles({ source: 'system' }, [
      { filename: 'note.txt', content: Buffer.from('plain text'), contentType: 'text/plain' },
    ]);
    expect(txtRes.status).toBe(200);
    const txt = (txtRes.body.data as FileItemBody[])[0];
    const nonImage = await createMenu({ name: '文本文件当图标', icon: txt.url, iconType: 'image' });
    expect(nonImage.status).toBe(400);

    const image = await uploadMenuIconImage();
    // 接受裸文件 key 并规范化为直链
    const byKey = await createMenu({ name: '文件 key 图标', icon: image.key, iconType: 'image' });
    expect(byKey.status).toBe(200);
    expect(byKey.body.data).toMatchObject({ icon: image.url, iconType: 'image' });

    // 软删后的图片不可作为图标
    await withAuth(app.httpRequest().delete(`/api/files/${image.id}`));
    const deleted = await createMenu({ name: '已删图片', icon: image.url, iconType: 'image' });
    expect(deleted.status).toBe(400);
  });

  test('菜单图标上传复用文件域（source=system 日期归档）：仅接受 png/jpg/webp 且 ≤2MB', async () => {
    const image = await uploadMenuIconImage();
    expect(image.source).toBe('system');
    expect(image.mime).toBe('image/png');
    expect(image.folderPath).toEqual([
      '系统文件',
      String(new Date().getFullYear()).padStart(4, '0'),
      String(new Date().getMonth() + 1).padStart(2, '0'),
      String(new Date().getDate()).padStart(2, '0'),
    ]);
    expect(image.url).toMatch(/^\/files\/[0-9a-f-]{36}$/);

    // 直链免登录可访问
    const direct = await app.httpRequest().get(image.url);
    expect(direct.status).toBe(200);

    const nonImage = await uploadFiles({ source: 'system', purpose: 'menu-icon' }, [
      { filename: 'icon.txt', content: Buffer.from('not image'), contentType: 'text/plain' },
    ]);
    expect(nonImage.status).toBe(400);

    const oversize = await uploadFiles({ source: 'system', purpose: 'menu-icon' }, [
      {
        filename: 'big.png',
        content: Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)]),
        contentType: 'image/png',
      },
    ]);
    expect(oversize.status).toBe(400);
    expect(String(oversize.body.message)).toContain('2MB');
  });

  test('内置菜单默认图标为扁平彩色 SVG（iconType=svg，键名对齐样例 14 应用）', async () => {
    const menus = await listMenus();
    const builtins = menus.filter((menu) => menu.isBuiltin);
    expect(builtins).toHaveLength(14);
    const expectedIcons: Record<string, string> = {
      'app-manage': 'app',
      'user-manage': 'user',
      'org-manage': 'org',
      'role-manage': 'role',
      'release-manage': 'release',
      profile: 'profile',
      'form-design': 'form',
      'view-design': 'view',
      'flow-design': 'flow',
      'dashboard-design': 'kanban',
      'flow-center': 'workbench',
      'file-manage': 'file',
      settings: 'setting',
      'recycle-bin': 'trash',
    };
    for (const builtin of builtins) {
      expect(builtin.iconType).toBe('svg');
      expect(builtin.icon).toBe(expectedIcons[builtin.code as string]);
    }
  });

  test('扁平彩色 SVG 图标可创建/编辑并按 svg 类型回显；非法图标键被拒绝（400）', async () => {
    const created = await createMenu({ name: 'SVG 图标菜单', icon: 'kanban', iconType: 'svg' });
    expect(created.status).toBe(200);
    expect(created.body.data).toMatchObject({ icon: 'kanban', iconType: 'svg' });
    const menuId = (created.body.data as MenuItemBody).id;

    const mineRes = await withAuth(app.httpRequest().get('/api/menus/mine'));
    expect(mineRes.status).toBe(200);
    const mine = mineRes.body.data as MenuItemBody[];
    expect(mine.find((menu) => menu.name === 'SVG 图标菜单')).toMatchObject({ icon: 'kanban', iconType: 'svg' });

    const badKey = await createMenu({ name: '非法 SVG 键', icon: 'not-a-real-svg-icon', iconType: 'svg' });
    expect(badKey.status).toBe(400);
    expect(String(badKey.body.message)).toContain('扁平彩色');

    const emptyKey = await createMenu({ name: '空 SVG 键', icon: '', iconType: 'svg' });
    expect(emptyKey.status).toBe(400);

    // 切换为 svg 类型并提供合法键
    const toSvg = await withAuth(app.httpRequest().put(`/api/menus/${menuId}`)).send({ icon: 'flow', iconType: 'svg' });
    expect(toSvg.status).toBe(200);
    expect(toSvg.body.data).toMatchObject({ icon: 'flow', iconType: 'svg' });

    // 仅切换 iconType=svg 但现有图标键非法 → 400
    const textMenu = await createMenu({ name: '文字转 SVG', icon: '🧭', iconType: 'text' });
    const textId = (textMenu.body.data as MenuItemBody).id;
    const invalidSwitch = await withAuth(app.httpRequest().put(`/api/menus/${textId}`)).send({ iconType: 'svg' });
    expect(invalidSwitch.status).toBe(400);
  });
});
