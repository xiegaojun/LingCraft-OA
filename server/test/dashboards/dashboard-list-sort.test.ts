import type { MockApplication } from '@eggjs/mock';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, executeSql, resetRbacFixtures } from '../helpers/database.ts';

interface DashboardItemBody {
  id: number;
  name: string;
  createdAt: string | null;
  updatedAt: string | null;
}

interface DashboardListBody {
  list: DashboardItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
]);

describe('看板设计列表列排序：默认 createdAt 倒序、白名单排序与非法参数 400（Seam A）', () => {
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
    await resetRbacFixtures();
    await dropBusinessTables(METADATA_TABLES);
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM dashboard_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createDashboard(name: string): Promise<DashboardItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/dashboards')).send({ name, charts: [] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as DashboardItemBody;
  }

  function list(query: string) {
    return withAuth(app.httpRequest().get(`/api/dashboards${query}`));
  }

  async function listOk(query: string): Promise<DashboardListBody> {
    const res = await list(query);
    expect(res.status, query).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DashboardListBody;
  }

  test('默认按 createdAt 倒序（最新在前）；name/id/updatedAt 白名单排序生效', async () => {
    const alpha = await createDashboard('sortdash Alpha');
    const bravo = await createDashboard('sortdash Bravo');
    const charlie = await createDashboard('sortdash Charlie');
    await executeSql('UPDATE dashboard_def SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:01', alpha.id]);
    await executeSql('UPDATE dashboard_def SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:03', bravo.id]);
    await executeSql('UPDATE dashboard_def SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:02', charlie.id]);
    await executeSql('UPDATE dashboard_def SET updated_at = ? WHERE id = ?', ['2026-02-01 00:00:01', alpha.id]);
    await executeSql('UPDATE dashboard_def SET updated_at = ? WHERE id = ?', ['2026-02-01 00:00:03', bravo.id]);
    await executeSql('UPDATE dashboard_def SET updated_at = ? WHERE id = ?', ['2026-02-01 00:00:02', charlie.id]);

    const keyword = encodeURIComponent('sortdash');
    expect((await listOk(`?keyword=${keyword}`)).list.map((item) => item.id)).toEqual([
      bravo.id,
      charlie.id,
      alpha.id,
    ]);
    expect((await listOk(`?keyword=${keyword}&sortField=name&sortOrder=asc`)).list.map((item) => item.name)).toEqual([
      'sortdash Alpha',
      'sortdash Bravo',
      'sortdash Charlie',
    ]);
    expect((await listOk(`?keyword=${keyword}&sortField=id&sortOrder=desc`)).list.map((item) => item.id)).toEqual([
      charlie.id,
      bravo.id,
      alpha.id,
    ]);
    expect(
      (await listOk(`?keyword=${keyword}&sortField=updatedAt&sortOrder=desc`)).list.map((item) => item.id),
    ).toEqual([bravo.id, charlie.id, alpha.id]);
    expect((await listOk(`?keyword=${keyword}&sortOrder=asc`)).list.map((item) => item.id)).toEqual([
      alpha.id,
      charlie.id,
      bravo.id,
    ]);
  });

  test('非法排序字段或方向返回 400 明确提示', async () => {
    const cases: Array<{ query: string; message: string }> = [
      { query: '?sortField=ghost&sortOrder=asc', message: '不支持的排序字段「ghost」' },
      { query: `?sortField=${encodeURIComponent("name' OR 1=1 --")}&sortOrder=asc`, message: '不支持的排序字段' },
      { query: '?sortField=name&sortOrder=ASC', message: '不支持的排序方向' },
      { query: '?sortOrder=down', message: '不支持的排序方向' },
    ];
    for (const item of cases) {
      const res = await list(item.query);
      expect(res.status, item.query).toBe(400);
      expect(res.body.code, item.query).toBe(400);
      expect(res.body.message, item.query).toContain(item.message);
    }
  });
});
