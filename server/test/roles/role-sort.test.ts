import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, resetRbacFixtures } from '../helpers/database.ts';

interface RoleRow {
  id: number;
  name: string;
  remark: string | null;
  userCount: number;
}

interface RoleListBody {
  list: RoleRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 角色管理列表列排序（ADR-0026，Seam A）：
 * - 默认 createdAt 倒序（最新在前），同时间按 id 倒序稳定兜底；
 * - 白名单支持 id/name/remark/createdAt/updatedAt，派生统计列（菜单/按钮/引用用户）非法 400；
 * - 方向仅接受小写 asc / desc，非法方向 400；搜索与分页行为保持不变。
 */
describe('角色管理列表列排序：默认最新在前、白名单校验与非法 400（Seam A）', () => {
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
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createRole(payload: Record<string, unknown>): Promise<RoleRow> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RoleRow;
  }

  async function setCreatedAt(id: number, value: string): Promise<void> {
    await executeSql('UPDATE sys_role SET created_at = ? WHERE id = ?', [value, id]);
  }

  async function listRoles(query = ''): Promise<{ status: number; body: any }> {
    return withAuth(app.httpRequest().get(`/api/roles${query ? `?${query}` : ''}`));
  }

  async function seedThreeRoles(): Promise<{ alpha: RoleRow; bravo: RoleRow; charlie: RoleRow }> {
    const bravo = await createRole({ name: 'bravo-role', remark: 'b remark' });
    const alpha = await createRole({ name: 'alpha-role', remark: null });
    const charlie = await createRole({ name: 'charlie-role', remark: 'a remark' });
    // 明确创建时间：alpha 最旧、bravo 居中、charlie 最新（与 id 顺序不一致，确保排序字段真实生效）
    await setCreatedAt(alpha.id, '2026-01-02 09:00:00');
    await setCreatedAt(bravo.id, '2026-01-03 09:00:00');
    await setCreatedAt(charlie.id, '2026-01-04 09:00:00');
    return { alpha, bravo, charlie };
  }

  test('默认按 createdAt 倒序（最新在前），同时间按 id 倒序兜底', async () => {
    const { alpha, bravo, charlie } = await seedThreeRoles();
    const defaults = await listRoles('pageSize=100');
    expect(defaults.status).toBe(200);
    expect((defaults.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'charlie-role',
      'bravo-role',
      'alpha-role',
    ]);

    // 同创建时间（alpha 与 bravo 均为 2026-01-02，alpha 的 id 更大）：按 id 倒序兜底，alpha 在前
    await setCreatedAt(bravo.id, '2026-01-02 09:00:00');
    const tied = await listRoles('pageSize=100');
    expect(tied.status).toBe(200);
    expect((tied.body.data as RoleListBody).list.map((role) => role.id)).toEqual([charlie.id, alpha.id, bravo.id]);
  });

  test('白名单字段排序生效：name / remark / createdAt / id 升序与降序，且与搜索、分页组合', async () => {
    const { alpha, bravo, charlie } = await seedThreeRoles();

    const nameAsc = await listRoles('sortField=name&sortOrder=asc&pageSize=100');
    expect(nameAsc.status).toBe(200);
    expect((nameAsc.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'alpha-role',
      'bravo-role',
      'charlie-role',
    ]);

    const nameDesc = await listRoles('sortField=name&sortOrder=desc&pageSize=100');
    expect(nameDesc.status).toBe(200);
    expect((nameDesc.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'charlie-role',
      'bravo-role',
      'alpha-role',
    ]);

    const remarkAsc = await listRoles('sortField=remark&sortOrder=asc&pageSize=100');
    expect(remarkAsc.status).toBe(200);
    // NULL 最小在升序最前（与 MySQL ORDER BY 一致）
    expect((remarkAsc.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'alpha-role',
      'charlie-role',
      'bravo-role',
    ]);

    const createdAsc = await listRoles('sortField=createdAt&sortOrder=asc&pageSize=100');
    expect(createdAsc.status).toBe(200);
    expect((createdAsc.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'alpha-role',
      'bravo-role',
      'charlie-role',
    ]);

    // 仅传 sortField 时方向取默认 desc；仅传 sortOrder 时字段取默认 createdAt
    const onlyField = await listRoles('sortField=name&pageSize=100');
    expect(onlyField.status).toBe(200);
    expect((onlyField.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'charlie-role',
      'bravo-role',
      'alpha-role',
    ]);

    const onlyOrder = await listRoles('sortOrder=asc&pageSize=100');
    expect(onlyOrder.status).toBe(200);
    expect((onlyOrder.body.data as RoleListBody).list.map((role) => role.name)).toEqual([
      'alpha-role',
      'bravo-role',
      'charlie-role',
    ]);

    const byIdDesc = await listRoles('sortField=id&sortOrder=desc&pageSize=100');
    expect(byIdDesc.status).toBe(200);
    expect((byIdDesc.body.data as RoleListBody).list.map((role) => role.id)).toEqual(
      [alpha.id, bravo.id, charlie.id].sort((a, b) => b - a),
    );

    // 关键字搜索 + 排序 + 分页：total 为过滤后总数，搜索仍按名称/备注忽略大小写
    const searched = await listRoles('keyword=ROLE&sortField=name&sortOrder=asc&page=1&pageSize=10');
    expect(searched.status).toBe(200);
    const searchedBody = searched.body.data as RoleListBody;
    expect(searchedBody.total).toBe(3);
    expect(searchedBody.list.map((role) => role.name)).toEqual(['alpha-role', 'bravo-role', 'charlie-role']);
    expect(searchedBody.page).toBe(1);
    expect(searchedBody.pageSize).toBe(10);

    const byRemark = await listRoles('keyword=remark&sortField=createdAt&sortOrder=desc&pageSize=100');
    expect(byRemark.status).toBe(200);
    expect((byRemark.body.data as RoleListBody).total).toBe(2);
    expect((byRemark.body.data as RoleListBody).list.map((role) => role.name)).toEqual(['charlie-role', 'bravo-role']);
  });

  test('非法排序字段（派生统计列、未知列、注入片段与原型链键）返回 400', async () => {
    const invalidFields = [
      'menus',
      'buttons',
      'users',
      'userCount',
      'menuCount',
      'id; DROP TABLE sys_role',
      'toString',
    ];
    for (const field of invalidFields) {
      const res = await listRoles(`sortField=${encodeURIComponent(field)}`);
      expect(res.status, field).toBe(400);
      expect(res.body, field).toEqual({ code: 400, message: `不支持的排序字段「${field}」`, data: null });
    }
  });

  test('非法排序方向（大写/别名/未知值）返回 400', async () => {
    for (const order of ['ASC', 'DESC', 'ascending', 'descending', 'up', '1']) {
      const res = await listRoles(`sortField=name&sortOrder=${order}`);
      expect(res.status, order).toBe(400);
      expect(res.body, order).toEqual({ code: 400, message: `不支持的排序方向「${order}」`, data: null });
    }
  });
});
