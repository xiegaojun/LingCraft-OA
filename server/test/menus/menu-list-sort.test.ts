import type { MockApplication } from '@eggjs/mock';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  sort: number;
  contentType: string;
  isBuiltin: boolean;
}

interface MenuListBody {
  list: MenuItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

describe('菜单管理列表列排序：默认 createdAt 倒序、白名单排序与非法参数 400（Seam A）', () => {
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

  async function createMenu(name: string, sort: number): Promise<MenuItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send({
      name,
      icon: '🔗',
      sort,
      contentType: 'external',
      target: 'https://example.com/sort-test',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as MenuItemBody;
  }

  function list(query: string) {
    return withAuth(app.httpRequest().get(`/api/menus${query}`));
  }

  async function listOk(query: string): Promise<MenuListBody> {
    const res = await list(query);
    expect(res.status, query).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as MenuListBody;
  }

  test('默认按 createdAt 倒序（最新在前）；显式白名单字段升/降序生效且跨分页正确', async () => {
    const alpha = await createMenu('sortmenu Alpha', 30);
    const bravo = await createMenu('sortmenu Bravo', 10);
    const charlie = await createMenu('sortmenu Charlie', 20);
    // 固定创建时间：Bravo 最新，Charlie 居中，Alpha 最早（与 id 顺序不同，验证按 createdAt 排序）
    await executeSql('UPDATE sys_menu SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:01', alpha.id]);
    await executeSql('UPDATE sys_menu SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:03', bravo.id]);
    await executeSql('UPDATE sys_menu SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:02', charlie.id]);

    const keyword = encodeURIComponent('sortmenu');
    const defaultList = await listOk(`?keyword=${keyword}`);
    expect(defaultList.list.map((menu) => menu.id)).toEqual([bravo.id, charlie.id, alpha.id]);
    expect(defaultList.total).toBe(3);

    // 显式默认参数等价默认顺序；分页按全量排序切片
    expect((await listOk(`?keyword=${keyword}&sortField=createdAt&sortOrder=desc`)).list.map((menu) => menu.id)).toEqual(
      [bravo.id, charlie.id, alpha.id],
    );
    const page1 = await listOk(`?keyword=${keyword}&sortField=createdAt&sortOrder=desc&page=1&pageSize=10`);
    expect(page1.list.map((menu) => menu.id)).toEqual([bravo.id, charlie.id, alpha.id]);
    const ascList = await listOk(`?keyword=${keyword}&sortField=createdAt&sortOrder=asc`);
    expect(ascList.list.map((menu) => menu.id)).toEqual([alpha.id, charlie.id, bravo.id]);

    // 文本列 name 升/降序
    expect((await listOk(`?keyword=${keyword}&sortField=name&sortOrder=asc`)).list.map((menu) => menu.name)).toEqual([
      'sortmenu Alpha',
      'sortmenu Bravo',
      'sortmenu Charlie',
    ]);
    expect((await listOk(`?keyword=${keyword}&sortField=name&sortOrder=desc`)).list.map((menu) => menu.name)).toEqual([
      'sortmenu Charlie',
      'sortmenu Bravo',
      'sortmenu Alpha',
    ]);

    // 数字列 sort 升/降序
    expect((await listOk(`?keyword=${keyword}&sortField=sort&sortOrder=asc`)).list.map((menu) => menu.sort)).toEqual([
      10, 20, 30,
    ]);
    expect((await listOk(`?keyword=${keyword}&sortField=sort&sortOrder=desc`)).list.map((menu) => menu.sort)).toEqual([
      30, 20, 10,
    ]);

    // 仅传 sortField 时方向默认 desc；仅传 sortOrder 时字段默认 createdAt
    expect((await listOk(`?keyword=${keyword}&sortField=sort`)).list.map((menu) => menu.sort)).toEqual([30, 20, 10]);
    expect((await listOk(`?keyword=${keyword}&sortOrder=asc`)).list.map((menu) => menu.id)).toEqual([
      alpha.id,
      charlie.id,
      bravo.id,
    ]);
  });

  test('分页按全量排序切片（服务端排序作用于整个分页数据集）', async () => {
    for (let index = 1; index <= 11; index += 1) {
      const created = await createMenu(`sortpage ${String(index).padStart(2, '0')}`, index);
      await executeSql('UPDATE sys_menu SET created_at = ? WHERE id = ?', [
        `2026-03-01 00:00:${String(index).padStart(2, '0')}`,
        created.id,
      ]);
    }

    const keyword = encodeURIComponent('sortpage');
    const sortedPage1 = await listOk(`?keyword=${keyword}&sortField=sort&sortOrder=asc&page=1&pageSize=10`);
    expect(sortedPage1).toMatchObject({ total: 11, page: 1, pageSize: 10 });
    expect(sortedPage1.list.map((menu) => menu.sort)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const sortedPage2 = await listOk(`?keyword=${keyword}&sortField=sort&sortOrder=asc&page=2&pageSize=10`);
    expect(sortedPage2.list.map((menu) => menu.sort)).toEqual([11]);

    const defaultPage1 = await listOk(`?keyword=${keyword}&page=1&pageSize=10`);
    expect(defaultPage1.list.map((menu) => menu.sort)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const defaultPage2 = await listOk(`?keyword=${keyword}&page=2&pageSize=10`);
    expect(defaultPage2.list.map((menu) => menu.sort)).toEqual([1]);
  });

  test('非法排序字段或方向返回 400 明确提示', async () => {
    const cases: Array<{ query: string; message: string }> = [
      { query: '?sortField=ghost&sortOrder=asc', message: '不支持的排序字段「ghost」' },
      { query: `?sortField=${encodeURIComponent("name' OR 1=1 --")}&sortOrder=asc`, message: '不支持的排序字段' },
      { query: '?sortField=name&sortOrder=ASC', message: '不支持的排序方向' },
      { query: '?sortField=name&sortOrder=up', message: '不支持的排序方向' },
      { query: '?sortOrder=ascending', message: '不支持的排序方向' },
    ];
    for (const item of cases) {
      const res = await list(item.query);
      expect(res.status, item.query).toBe(400);
      expect(res.body.code, item.query).toBe(400);
      expect(res.body.message, item.query).toContain(item.message);
    }
  });
});
