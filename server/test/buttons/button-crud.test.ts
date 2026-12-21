import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  isBuiltin: boolean;
}

interface GrantNode {
  code: string | null;
  name: string;
}

/**
 * v3（Issue #48）移除内置应用「按钮管理」：内置菜单种子不再包含 button-manage，
 * 按钮管理写接口/候选项接口随应用移除；旧按钮目录数据保留只读兼容（列表/目录接口仅需登录读取）。
 */
describe('按钮管理应用移除：内置菜单与接口收缩、旧按钮目录只读兼容（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  test('内置菜单不再包含「按钮管理」：菜单列表/桌面可见菜单/角色授权树均无 button-manage', async () => {
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    const builtinMenus = menus.filter((menu) => menu.isBuiltin);
    expect(builtinMenus).toHaveLength(13);
    expect(builtinMenus.some((menu) => menu.code === 'button-manage' || menu.name === '按钮管理')).toBe(false);
    expect(builtinMenus.map((menu) => menu.code)).toEqual([
      'app-manage',
      'user-manage',
      'org-manage',
      'role-manage',
      'profile',
      'form-design',
      'view-design',
      'flow-design',
      'dashboard-design',
      'flow-center',
      'file-manage',
      'settings',
      'recycle-bin',
    ]);

    const mineRes = await withAuth(app.httpRequest().get('/api/menus/mine'));
    expect(mineRes.status).toBe(200);
    const mine = mineRes.body.data as MenuItemBody[];
    expect(mine.some((menu) => menu.code === 'button-manage')).toBe(false);

    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = (grantRes.body.data as { tree: GrantNode[] }).tree;
    expect(tree.some((node) => node.code === 'button-manage' || node.name === '按钮管理')).toBe(false);
  });

  test('按钮管理接口收缩：写接口与候选项接口返回 404；旧按钮目录列表仍可按所属菜单只读查询', async () => {
    const legacyMenuId = 1;
    const legacyId = await insertLegacyButton({
      menuId: legacyMenuId,
      name: '旧菜单导出',
      code: 'legacy:menu-export',
      type: 'custom',
      category: 'menu',
      position: 'toolbar',
      sort: 880,
    });

    // 未登录访问旧按钮目录列表返回 401 统一响应
    const unauth = await app.httpRequest().get('/api/buttons');
    expect(unauth.status).toBe(401);
    expect(unauth.body).toMatchObject({ code: 401, data: null });

    // 旧按钮目录列表保留只读兼容：可按 v1 所属菜单筛选
    const listRes = await withAuth(app.httpRequest().get(`/api/buttons?menuId=${legacyMenuId}&pageSize=100`));
    expect(listRes.status).toBe(200);
    const list = (listRes.body.data as { list: Array<{ id: number; code: string; menuId: number }> }).list;
    expect(list.find((button) => button.id === legacyId)).toMatchObject({
      code: 'legacy:menu-export',
      menuId: legacyMenuId,
    });

    // 旧按钮管理写接口/候选项接口已移除
    const create = await withAuth(app.httpRequest().post('/api/buttons')).send({
      menuId: legacyMenuId,
      name: '导出',
      code: 'order:export',
    });
    expect(create.status).toBe(404);
    expect(create.body).toMatchObject({ code: 404, data: null });
    const update = await withAuth(app.httpRequest().put(`/api/buttons/${legacyId}`)).send({ name: '改名' });
    expect(update.status).toBe(404);
    const remove = await withAuth(app.httpRequest().delete(`/api/buttons/${legacyId}`));
    expect(remove.status).toBe(404);
    const batch = await withAuth(app.httpRequest().post('/api/buttons/batch-delete')).send({ ids: [legacyId] });
    expect(batch.status).toBe(404);
    const options = await withAuth(app.httpRequest().get('/api/buttons/options'));
    expect(options.status).toBe(404);

    // 旧数据未被删除
    const after = await withAuth(app.httpRequest().get(`/api/buttons?menuId=${legacyMenuId}&pageSize=100`));
    expect((after.body.data as { list: Array<{ id: number }> }).list.some((button) => button.id === legacyId)).toBe(
      true,
    );
  });
});
