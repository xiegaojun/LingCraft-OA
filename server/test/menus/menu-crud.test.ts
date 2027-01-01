import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

/** 约定的 14 个内置菜单（顺序与菜单排序值一致；v3 移除按钮管理、新增回收站；v4 新增发布管理） */
const BUILTIN_MENU_NAMES = [
  '应用管理',
  '用户管理',
  '组织架构',
  '角色管理',
  '发布管理',
  '个人中心',
  '表单设计',
  '视图设计',
  '流程设计',
  '看板设计',
  '工作台',
  '文件管理',
  '设置',
  '回收站',
];

interface MenuItemBody {
  id: number;
  name: string;
  icon: string;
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

const EXTERNAL_MENU = {
  name: '订单查询',
  icon: '🔗',
  sort: 15,
  contentType: 'external',
  target: 'https://example.com/orders',
};

describe('菜单管理：菜单 CRUD 与内置菜单保护（Seam A）', () => {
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
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function listMenusPage(query = ''): Promise<MenuListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/menus${query}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as MenuListBody;
  }

  async function listMenus(): Promise<MenuItemBody[]> {
    return (await listMenusPage('?pageSize=100')).list;
  }

  async function batchDeleteMenus(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/menus/batch-delete')).send({ ids });
  }

  async function listMyMenus(): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/mine'));
    expect(res.status).toBe(200);
    return res.body.data as MenuItemBody[];
  }

  async function createMenu(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/menus')).send(payload);
  }

  async function updateMenu(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/menus/${id}`)).send(payload);
  }

  async function deleteMenu(id: number) {
    return withAuth(app.httpRequest().delete(`/api/menus/${id}`));
  }

  describe('菜单列表', () => {
    test('GET /api/menus 默认按 createdAt 倒序（最新在前）；显式 sort 字段升序按排序值升序', async () => {
      const menus = await listMenus();

      expect(menus).toHaveLength(14);
      expect(menus.map((menu) => menu.name)).toEqual([...BUILTIN_MENU_NAMES].reverse());
      for (const menu of menus) {
        expect(menu.isBuiltin).toBe(true);
        expect(menu.contentType).toBe('builtin');
        expect(menu.target).toBeNull();
        expect(menu.code).toBeTruthy();
      }
      const sorted = (await listMenusPage('?pageSize=100&sortField=sort&sortOrder=asc')).list;
      expect(sorted.map((menu) => menu.name)).toEqual(BUILTIN_MENU_NAMES);
      const sorts = sorted.map((menu) => menu.sort);
      expect([...sorts].sort((a, b) => a - b)).toEqual(sorts);
    });

    test('未传分页参数按默认分页返回 { list, total, page, pageSize }（page=1，pageSize=10）', async () => {
      const page = await listMenusPage();

      expect(page).toMatchObject({ total: 14, page: 1, pageSize: 10 });
      expect(page.list.map((menu) => menu.name)).toEqual([...BUILTIN_MENU_NAMES].reverse().slice(0, 10));

      const second = await listMenusPage('?page=2');
      expect(second).toMatchObject({ total: 14, page: 2, pageSize: 10 });
      expect(second.list.map((menu) => menu.name)).toEqual([...BUILTIN_MENU_NAMES].reverse().slice(10));
    });

    test('分页：page/pageSize 切片、total 为过滤后总数，超出页码返回空列表', async () => {
      for (const [index, name] of ['批量甲', '批量乙', '批量丙'].entries()) {
        const res = await createMenu({ ...EXTERNAL_MENU, name, sort: 200 + index * 10 });
        expect(res.status).toBe(200);
      }

      const all = await listMenusPage('?pageSize=100');
      expect(all.total).toBe(17);
      expect(all.list).toHaveLength(17);

      const first = await listMenusPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 17, page: 1, pageSize: 10 });
      expect(first.list.map((menu) => menu.id)).toEqual(all.list.slice(0, 10).map((menu) => menu.id));

      const second = await listMenusPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 17, page: 2, pageSize: 10 });
      expect(second.list.map((menu) => menu.id)).toEqual(all.list.slice(10, 20).map((menu) => menu.id));

      const beyond = await listMenusPage('?page=3&pageSize=10');
      expect(beyond).toMatchObject({ total: 17, page: 3, pageSize: 10 });
      expect(beyond.list).toEqual([]);

      // 支持的每页条数：10/20/50/100
      for (const size of [10, 20, 50, 100]) {
        const res = await listMenusPage(`?pageSize=${size}`);
        expect(res.pageSize).toBe(size);
      }
    });

    test('关键字搜索：按名称或内置 code 模糊匹配（忽略首尾空白），无匹配返回空列表', async () => {
      const created = (await createMenu({ ...EXTERNAL_MENU, name: '订单查询中心', sort: 200 })).body
        .data as MenuItemBody;

      const byName = await listMenusPage(`?keyword=${encodeURIComponent('订单')}`);
      expect(byName.total).toBe(1);
      expect(byName.list.map((menu) => menu.id)).toEqual([created.id]);

      const byBuiltinName = await listMenusPage(`?keyword=${encodeURIComponent('  用户管理  ')}`);
      expect(byBuiltinName.total).toBe(1);
      expect(byBuiltinName.list[0]).toMatchObject({ name: '用户管理', code: 'user-manage' });

      const byCode = await listMenusPage('?keyword=role-manage');
      expect(byCode.list.map((menu) => menu.code)).toEqual(['role-manage']);

      const byMultiline = await listMenusPage(`?keyword=${encodeURIComponent('个人')}`);
      expect(byMultiline.list.map((menu) => menu.name)).toEqual(['个人中心']);

      const none = await listMenusPage(`?keyword=${encodeURIComponent('不存在的菜单关键字')}`);
      expect(none).toMatchObject({ total: 0, page: 1, pageSize: 10 });
      expect(none.list).toEqual([]);

      // 关键字与分页组合：total 为过滤后总数
      const combined = await listMenusPage(`?keyword=${encodeURIComponent('用户')}&page=1&pageSize=10`);
      expect(combined.total).toBe(1);
      expect(combined.list).toHaveLength(1);
    });

    test('分页参数非法返回 400 明确提示', async () => {
      const badPageSize = await withAuth(app.httpRequest().get('/api/menus?pageSize=15'));
      expect(badPageSize.status).toBe(400);
      expect(badPageSize.body).toEqual({ code: 400, message: '每页条数只能是 10/20/50/100', data: null });

      for (const query of ['?pageSize=0', '?pageSize=abc', '?pageSize=25']) {
        const res = await withAuth(app.httpRequest().get(`/api/menus${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body.message, query).toBe('每页条数只能是 10/20/50/100');
      }
      for (const query of ['?page=0', '?page=-1', '?page=abc', '?page=1.5']) {
        const res = await withAuth(app.httpRequest().get(`/api/menus${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body.message, query).toBe('页码参数不正确');
      }
    });

    test('未登录访问菜单管理接口返回 401 统一响应', async () => {
      const list = await app.httpRequest().get('/api/menus');
      expect(list.status).toBe(401);
      expect(list.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });

      const create = await app.httpRequest().post('/api/menus').send(EXTERNAL_MENU);
      expect(create.status).toBe(401);

      const update = await app.httpRequest().put('/api/menus/1').send({ name: 'x' });
      expect(update.status).toBe(401);

      const remove = await app.httpRequest().delete('/api/menus/1');
      expect(remove.status).toBe(401);

      const batch = await app
        .httpRequest()
        .post('/api/menus/batch-delete')
        .send({ ids: [1] });
      expect(batch.status).toBe(401);
    });
  });

  describe('批量删除菜单', () => {
    test('整批删除成功（软删进入回收站）：不再出现在菜单列表，按钮保留待彻底删除时清理，返回 data: null', async () => {
      const first = (await createMenu({ ...EXTERNAL_MENU, name: '批量一', sort: 201 })).body.data as MenuItemBody;
      const second = (await createMenu({ ...EXTERNAL_MENU, name: '批量二', sort: 202 })).body.data as MenuItemBody;
      await insertLegacyButton({
        menuId: first.id,
        name: '导出',
        code: 'batch:export',
        type: 'custom',
        category: 'menu',
        position: 'toolbar',
      });

      const res = await batchDeleteMenus([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      const page = await listMenusPage('?pageSize=100');
      expect(page.total).toBe(14);
      expect(page.list.some((menu) => menu.id === first.id || menu.id === second.id)).toBe(false);
      const buttons = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
      expect(buttons.status).toBe(200);
      expect(
        (buttons.body.data as { buttons: Array<{ menuId: number | null }> }).buttons.filter(
          (button) => button.menuId === first.id,
        ),
      ).toHaveLength(1);
      const deletedRows = await queryRows<Record<string, unknown>>(
        'SELECT id, is_deleted FROM sys_menu WHERE id IN (?, ?)',
        [first.id, second.id],
      );
      expect(deletedRows.map((row) => Number(row.is_deleted))).toEqual([1, 1]);
    });

    test('整批原子：包含内置菜单时整批失败并返回具体原因，其他菜单不被删除', async () => {
      const custom = (await createMenu({ ...EXTERNAL_MENU, name: '应保留菜单', sort: 201 })).body.data as MenuItemBody;
      const builtin = (await listMenus()).find((menu) => menu.code === 'user-manage')!;

      const res = await batchDeleteMenus([custom.id, builtin.id]);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 400, message: '内置菜单「用户管理」不可删除', data: null });

      const page = await listMenusPage('?pageSize=100');
      expect(page.total).toBe(15);
      expect(page.list.some((menu) => menu.id === custom.id)).toBe(true);
      expect(page.list.some((menu) => menu.id === builtin.id)).toBe(true);
    });

    test('整批原子：包含不存在的菜单时整批失败并指出缺失 ID，其他菜单不被删除', async () => {
      const custom = (await createMenu({ ...EXTERNAL_MENU, name: '应保留菜单', sort: 201 })).body.data as MenuItemBody;

      const res = await batchDeleteMenus([custom.id, 999999]);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: 404, message: '菜单不存在（ID：999999）', data: null });

      const page = await listMenusPage('?pageSize=100');
      expect(page.total).toBe(15);
      expect(page.list.some((menu) => menu.id === custom.id)).toBe(true);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/menus/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/menus/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
      expect((await listMenusPage()).total).toBe(14);
    });
  });

  describe('新建菜单', () => {
    test('新建外链菜单：返回新菜单并出现在菜单列表与桌面可见菜单中（按排序值排序）', async () => {
      const res = await createMenu(EXTERNAL_MENU);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const created = res.body.data as MenuItemBody;
      expect(typeof created.id).toBe('number');
      expect(created).toMatchObject({
        name: '订单查询',
        icon: '🔗',
        sort: 15,
        contentType: 'external',
        target: 'https://example.com/orders',
        code: null,
        isBuiltin: false,
      });

      const menus = await listMenus();
      expect(menus).toHaveLength(15);
      expect(menus.map((menu) => menu.name)).toEqual(['订单查询', ...[...BUILTIN_MENU_NAMES].reverse()]);

      const myMenus = await listMyMenus();
      expect(myMenus.map((menu) => menu.name)).toEqual([
        '应用管理',
        '订单查询',
        '用户管理',
        '组织架构',
        '角色管理',
        '发布管理',
        '个人中心',
        '表单设计',
        '视图设计',
        '流程设计',
        '看板设计',
        '工作台',
        '文件管理',
        '设置',
        '回收站',
      ]);
      expect(myMenus[1]).toMatchObject({
        id: created.id,
        contentType: 'external',
        target: 'https://example.com/orders',
      });
    });

    test('新建菜单校验：名称/图标/排序必填，外链目标必须是合法的 http(s) URL', async () => {
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { ...EXTERNAL_MENU, name: '   ' }, message: '请输入菜单名称' },
        { payload: { ...EXTERNAL_MENU, icon: '' }, message: '请输入菜单图标' },
        { payload: { ...EXTERNAL_MENU, sort: 'abc' }, message: '排序必须是整数' },
        { payload: { ...EXTERNAL_MENU, sort: 1.5 }, message: '排序必须是整数' },
        { payload: { ...EXTERNAL_MENU, target: '' }, message: '外链菜单必须填写目标地址' },
        { payload: { ...EXTERNAL_MENU, target: '   ' }, message: '外链菜单必须填写目标地址' },
        { payload: { ...EXTERNAL_MENU, target: 'ftp://example.com' }, message: '外链目标必须是合法的 http(s) URL' },
        { payload: { ...EXTERNAL_MENU, target: 'javascript:alert(1)' }, message: '外链目标必须是合法的 http(s) URL' },
        { payload: { ...EXTERNAL_MENU, target: '/relative/path' }, message: '外链目标必须是合法的 http(s) URL' },
        { payload: { ...EXTERNAL_MENU, target: 'http://' }, message: '外链目标必须是合法的 http(s) URL' },
      ];

      for (const { payload, message } of cases) {
        const res = await createMenu(payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(payload)).toBe(message);
      }

      expect(await listMenus()).toHaveLength(14);
    });

    test('内容类型校验：看板/视图缺少目标时提示选择目标，内置类型不可创建，未知类型不支持', async () => {
      const dashboardNoTarget = await createMenu({ ...EXTERNAL_MENU, contentType: 'dashboard', target: null });
      expect(dashboardNoTarget.status).toBe(400);
      expect(dashboardNoTarget.body.code).toBe(400);
      expect(dashboardNoTarget.body.message).toBe('请选择目标看板');

      const dashboardMissing = await createMenu({ ...EXTERNAL_MENU, contentType: 'dashboard', target: 999999 });
      expect(dashboardMissing.status).toBe(400);
      expect(dashboardMissing.body.message).toBe('目标看板不存在');

      // 视图内容类型已接入：未提供目标时提示选择目标视图
      const view = await createMenu({ ...EXTERNAL_MENU, contentType: 'view', target: null });
      expect(view.status).toBe(400);
      expect(view.body.message).toBe('请选择目标视图');

      const builtin = await createMenu({ ...EXTERNAL_MENU, contentType: 'builtin', target: null });
      expect(builtin.status).toBe(400);
      expect(builtin.body.message).toBe('内置内容类型不可创建');

      const unknown = await createMenu({ ...EXTERNAL_MENU, contentType: 'page' });
      expect(unknown.status).toBe(400);
      expect(unknown.body.message).toBe('不支持的内容类型');

      expect(await listMenus()).toHaveLength(14);
    });
  });

  describe('编辑菜单', () => {
    test('编辑外链菜单：可修改名称/图标/排序/目标，修改后菜单列表与桌面可见菜单同步', async () => {
      const created = (await createMenu(EXTERNAL_MENU)).body.data as MenuItemBody;

      const res = await updateMenu(created.id, {
        name: '订单中心',
        icon: '📦',
        sort: 130,
        contentType: 'external',
        target: 'https://example.org/orders?tab=mine',
      });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data).toMatchObject({
        id: created.id,
        name: '订单中心',
        icon: '📦',
        sort: 130,
        contentType: 'external',
        target: 'https://example.org/orders?tab=mine',
        code: null,
        isBuiltin: false,
      });

      const menus = await listMenus();
      expect(menus).toHaveLength(15);
      expect(menus[0]).toMatchObject({ id: created.id, name: '订单中心', sort: 130 });
      const myMenus = await listMyMenus();
      expect(myMenus[myMenus.length - 2]).toMatchObject({ id: created.id, name: '订单中心', sort: 130 });

      // 编辑外链菜单时目标仍须是合法的 http(s) URL
      const invalidTarget = await updateMenu(created.id, { target: 'not-a-url' });
      expect(invalidTarget.status).toBe(400);
      expect(invalidTarget.body.message).toBe('外链目标必须是合法的 http(s) URL');
      const unchanged = (await listMenus()).find((menu) => menu.id === created.id);
      expect(unchanged?.target).toBe('https://example.org/orders?tab=mine');

      // 切换为视图/看板类型须提供目标；看板目标不存在时提示目标看板不存在
      const viewNoTarget = await updateMenu(created.id, { contentType: 'view' });
      expect(viewNoTarget.status).toBe(400);
      expect(viewNoTarget.body.message).toBe('请选择目标视图');
      const dashboardNoTarget = await updateMenu(created.id, { contentType: 'dashboard' });
      expect(dashboardNoTarget.status).toBe(400);
      expect(dashboardNoTarget.body.message).toBe('请选择目标看板');
      const dashboardMissing = await updateMenu(created.id, { contentType: 'dashboard', target: 999999 });
      expect(dashboardMissing.status).toBe(400);
      expect(dashboardMissing.body.message).toBe('目标看板不存在');
    });

    test('内置菜单可修改名称/图标/排序，但不可修改内容类型与目标', async () => {
      const builtin = (await listMenus()).find((menu) => menu.code === 'app-manage')!;

      // 内置菜单种子图标已是 svg 类型；改图标须声明 iconType（前端保存始终携带）
      const updated = await updateMenu(builtin.id, { name: '应用中心', icon: '🧱', iconType: 'text', sort: 5 });
      expect(updated.status).toBe(200);
      expect(updated.body.data).toMatchObject({
        id: builtin.id,
        name: '应用中心',
        icon: '🧱',
        iconType: 'text',
        sort: 5,
        contentType: 'builtin',
        target: null,
        code: 'app-manage',
        isBuiltin: true,
      });
      const menus = await listMenus();
      expect(menus.find((menu) => menu.id === builtin.id)).toMatchObject({
        id: builtin.id,
        name: '应用中心',
        icon: '🧱',
        sort: 5,
      });

      const changeType = await updateMenu(builtin.id, { contentType: 'external' });
      expect(changeType.status).toBe(400);
      expect(changeType.body.message).toBe('内置菜单不可修改内容类型');

      const changeTypeWithTarget = await updateMenu(builtin.id, {
        contentType: 'external',
        target: 'https://example.com',
      });
      expect(changeTypeWithTarget.status).toBe(400);
      expect(changeTypeWithTarget.body.message).toBe('内置菜单不可修改内容类型');

      const changeTarget = await updateMenu(builtin.id, { target: 'https://example.com' });
      expect(changeTarget.status).toBe(400);
      expect(changeTarget.body.message).toBe('内置菜单不可修改目标');

      // 被拒绝的修改不得落库：仍为内置菜单且名称保持上次成功修改的值
      const after = (await listMenus()).find((menu) => menu.id === builtin.id)!;
      expect(after).toMatchObject({
        name: '应用中心',
        contentType: 'builtin',
        target: null,
        isBuiltin: true,
        code: 'app-manage',
      });

      // 还原内置菜单的种子值，避免影响其它用例
      const restored = await updateMenu(builtin.id, { name: '应用管理', icon: '🧩', sort: 10 });
      expect(restored.status).toBe(200);
      expect((await listMenus()).find((menu) => menu.id === builtin.id)).toMatchObject({
        name: '应用管理',
        icon: '🧩',
        sort: 10,
      });
    });

    test('编辑不存在的菜单返回 404', async () => {
      const missing = await updateMenu(999999, { name: '不存在的菜单' });
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '菜单不存在', data: null });

      const invalidId = await updateMenu('abc' as unknown as number, { name: '不存在的菜单' });
      expect(invalidId.status).toBe(404);
      expect(invalidId.body.code).toBe(404);
    });
  });

  describe('删除菜单', () => {
    test('内置菜单不可删除：返回 400 明确错误，菜单仍存在', async () => {
      const builtin = (await listMenus()).find((menu) => menu.code === 'user-manage')!;

      const res = await deleteMenu(builtin.id);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 400, message: '内置菜单不可删除', data: null });

      const menus = await listMenus();
      expect(menus).toHaveLength(14);
      expect(menus.some((menu) => menu.id === builtin.id)).toBe(true);
    });

    test('删除业务菜单：从菜单列表与桌面可见菜单中移除；不存在返回 404', async () => {
      const created = (await createMenu(EXTERNAL_MENU)).body.data as MenuItemBody;

      const res = await deleteMenu(created.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect((await listMenus()).map((menu) => menu.name)).toEqual([...BUILTIN_MENU_NAMES].reverse());
      expect((await listMyMenus()).map((menu) => menu.name)).toEqual(BUILTIN_MENU_NAMES);

      const again = await deleteMenu(created.id);
      expect(again.status).toBe(404);
      expect(again.body).toEqual({ code: 404, message: '菜单不存在', data: null });
    });
  });
});
