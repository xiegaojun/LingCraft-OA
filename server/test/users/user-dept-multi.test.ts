import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface UserItemBody {
  id: number;
  username: string;
  name: string;
  deptId: number | null;
  deptName: string | null;
  deptIds: number[];
  primaryDeptId: number | null;
  deptNames: string[];
}

interface ProfileBody {
  deptId: number | null;
  deptName: string | null;
  deptIds: number[];
  primaryDeptId: number | null;
  deptNames: string[];
}

describe('用户多部门与主部门（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;
  let rdDeptId: number;
  let marketDeptId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'));
    rootDeptId = (tree.body.data as Array<{ id: number }>)[0].id;
    rdDeptId = await createDept({ name: '研发部', parentId: rootDeptId });
    marketDeptId = await createDept({ name: '市场部', parentId: rootDeptId });
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createDept(payload: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createUser(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/users')).send(payload);
  }

  async function updateUser(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/users/${id}`)).send(payload);
  }

  async function getUsers(keyword?: string): Promise<UserItemBody[]> {
    const sep = keyword === undefined ? '' : `&keyword=${encodeURIComponent(keyword)}`;
    const res = await withAuth(app.httpRequest().get(`/api/users?pageSize=100${sep}`));
    expect(res.status).toBe(200);
    return (res.body.data as { list: UserItemBody[] }).list;
  }

  async function login(username: string, password: string) {
    return app.httpRequest().post('/api/auth/login').send({ username, password });
  }

  const BASE_USER = { username: 'zhangsan', name: '张三', password: 'zs-pass-123' };

  test('admin 默认归属总部：响应包含 deptIds/primaryDeptId/deptNames 且兼容旧 deptId/deptName', async () => {
    const admin = (await getUsers('admin'))[0];
    expect(admin).toMatchObject({
      username: 'admin',
      deptId: rootDeptId,
      deptName: '总部',
      deptIds: [rootDeptId],
      primaryDeptId: rootDeptId,
      deptNames: ['总部'],
    });
  });

  test('新增用户可分配多个部门并指定主部门：主部门在 deptIds/deptNames 中排首位，旧字段兼容', async () => {
    const res = await createUser({ ...BASE_USER, deptIds: [rdDeptId, marketDeptId], primaryDeptId: marketDeptId });
    expect(res.status).toBe(200);
    const created = res.body.data as UserItemBody;
    expect(created.deptIds).toEqual([marketDeptId, rdDeptId]);
    expect(created.primaryDeptId).toBe(marketDeptId);
    expect(created.deptNames).toEqual(['市场部', '研发部']);
    expect(created.deptId).toBe(marketDeptId);
    expect(created.deptName).toBe('市场部');

    // 持久化在 sys_user_dept：至多一个 is_primary=1
    const rows = await queryRows<{ dept_id: number; is_primary: number }>(
      'SELECT dept_id, is_primary FROM sys_user_dept WHERE user_id = ? ORDER BY dept_id ASC',
      [created.id],
    );
    expect(rows.map((row) => ({ deptId: Number(row.dept_id), isPrimary: Number(row.is_primary) }))).toEqual([
      { deptId: rdDeptId, isPrimary: 0 },
      { deptId: marketDeptId, isPrimary: 1 },
    ]);

    // 列表按非主部门名称也能搜索到
    expect((await getUsers('研发部')).map((user) => user.username)).toContain('zhangsan');
  });

  test('旧版 deptId 入参兼容：创建/更新单部门与清空', async () => {
    const created = await createUser({ ...BASE_USER, deptId: rdDeptId });
    expect(created.status).toBe(200);
    const body = created.body.data as UserItemBody;
    expect(body).toMatchObject({
      deptId: rdDeptId,
      deptName: '研发部',
      deptIds: [rdDeptId],
      primaryDeptId: rdDeptId,
      deptNames: ['研发部'],
    });

    const updated = await updateUser(body.id, { deptId: marketDeptId });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({
      deptId: marketDeptId,
      deptName: '市场部',
      deptIds: [marketDeptId],
      primaryDeptId: marketDeptId,
      deptNames: ['市场部'],
    });
    const afterLegacy = await queryRows<{ dept_id: number }>('SELECT dept_id FROM sys_user_dept WHERE user_id = ?', [
      body.id,
    ]);
    expect(afterLegacy.map((row) => Number(row.dept_id))).toEqual([marketDeptId]);

    // deptIds 未传、仅通过旧 deptId=null 清空
    const cleared = await updateUser(body.id, { deptId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({
      deptId: null,
      deptName: null,
      deptIds: [],
      primaryDeptId: null,
      deptNames: [],
    });
    const rows = await queryRows('SELECT id FROM sys_user_dept WHERE user_id = ?', [body.id]);
    expect(rows).toHaveLength(0);
  });

  test('更新部门集合与主部门：可单独切换主部门，合法性校验明确', async () => {
    const created = (await createUser({ ...BASE_USER, deptIds: [rdDeptId] })).body.data as UserItemBody;
    expect(created.primaryDeptId).toBe(rdDeptId);

    // 新增部门集合，沿用原主部门（仍在新集合中）
    const expanded = await updateUser(created.id, { deptIds: [rdDeptId, marketDeptId] });
    expect(expanded.status).toBe(200);
    expect(expanded.body.data).toMatchObject({
      deptIds: [rdDeptId, marketDeptId],
      primaryDeptId: rdDeptId,
      deptNames: ['研发部', '市场部'],
    });

    // 仅传 primaryDeptId 切换主部门
    const switched = await updateUser(created.id, { primaryDeptId: marketDeptId });
    expect(switched.status).toBe(200);
    expect(switched.body.data).toMatchObject({
      deptId: marketDeptId,
      deptName: '市场部',
      deptIds: [marketDeptId, rdDeptId],
      primaryDeptId: marketDeptId,
      deptNames: ['市场部', '研发部'],
    });

    // 主部门不在所属部门中
    const badPrimary = await updateUser(created.id, { deptIds: [rdDeptId], primaryDeptId: marketDeptId });
    expect(badPrimary.status).toBe(400);
    expect(badPrimary.body.message).toBe('主部门必须是所属部门之一');

    // 主部门可显式清空（至多一个主部门）
    const noPrimary = await updateUser(created.id, { deptIds: [rdDeptId, marketDeptId], primaryDeptId: null });
    expect(noPrimary.status).toBe(200);
    expect(noPrimary.body.data).toMatchObject({ primaryDeptId: null, deptId: null, deptName: null });

    // 非法格式与不存在的部门
    for (const payload of [{ deptIds: 'x' }, { deptIds: [0] }, { deptIds: ['abc'] }, { primaryDeptId: 'abc' }]) {
      const res = await updateUser(created.id, payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }
    const missing = await updateUser(created.id, { deptIds: [999999] });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe('部门不存在');

    // 新增时非法主部门
    const badCreate = await createUser({ ...BASE_USER, deptIds: [rdDeptId], primaryDeptId: marketDeptId });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body.message).toBe('主部门必须是所属部门之一');
  });

  test('个人中心展示全部所属部门（主部门在前）', async () => {
    const created = (await createUser({ ...BASE_USER, deptIds: [rdDeptId, marketDeptId], primaryDeptId: rdDeptId }))
      .body.data as UserItemBody;
    const loginRes = await login('zhangsan', 'zs-pass-123');
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.data.token as string;
    const profile = await withAuth(app.httpRequest().get('/api/profile'), token);
    expect(profile.status).toBe(200);
    const body = profile.body.data as ProfileBody;
    expect(body).toMatchObject({
      deptId: rdDeptId,
      deptName: '研发部',
      deptIds: [rdDeptId, marketDeptId],
      primaryDeptId: rdDeptId,
      deptNames: ['研发部', '市场部'],
    });
    expect(created.deptIds).toEqual([rdDeptId, marketDeptId]);
  });

  test('部门删除校验按部门关系表判断；软删用户/部门保留关系记录（可在回收站恢复）', async () => {
    const created = (await createUser({ ...BASE_USER, deptIds: [rdDeptId, marketDeptId], primaryDeptId: rdDeptId }))
      .body.data as UserItemBody;

    // 市场部虽不是主部门，但存在用户关系 → 不可删除
    const denied = await withAuth(app.httpRequest().delete(`/api/depts/${marketDeptId}`));
    expect(denied.status).toBe(400);
    expect(denied.body.message).toBe('该部门下存在用户，无法删除');

    // 移出市场部后可删除
    const removedFromMarket = await updateUser(created.id, { deptIds: [rdDeptId] });
    expect(removedFromMarket.status).toBe(200);
    const deleted = await withAuth(app.httpRequest().delete(`/api/depts/${marketDeptId}`));
    expect(deleted.status).toBe(200);
    const remaining = await queryRows('SELECT id FROM sys_user_dept WHERE dept_id = ?', [marketDeptId]);
    expect(remaining).toHaveLength(0);

    // 删除用户（软删进入回收站）：保留其部门关系以便原样恢复
    const removed = await withAuth(app.httpRequest().delete(`/api/users/${created.id}`));
    expect(removed.status).toBe(200);
    const rows = await queryRows('SELECT id FROM sys_user_dept WHERE user_id = ?', [created.id]);
    expect(rows).toHaveLength(1);
    const deletedUserRows = await queryRows<Record<string, unknown>>(
      'SELECT is_deleted, deleted_by, deleted_at FROM sys_user WHERE id = ?',
      [created.id],
    );
    expect(Number(deletedUserRows[0].is_deleted)).toBe(1);
    expect(deletedUserRows[0].deleted_by).not.toBeNull();
    expect(deletedUserRows[0].deleted_at).not.toBeNull();

    // 研发部此时无未删除用户，可删除（保留关系记录，软删部门可在回收站恢复）
    const rdDeleted = await withAuth(app.httpRequest().delete(`/api/depts/${rdDeptId}`));
    expect(rdDeleted.status).toBe(200);
    const deletedDeptRows = await queryRows<Record<string, unknown>>(
      'SELECT is_deleted, deleted_by, deleted_at FROM sys_dept WHERE id = ?',
      [rdDeptId],
    );
    expect(Number(deletedDeptRows[0].is_deleted)).toBe(1);
    expect(deletedDeptRows[0].deleted_by).not.toBeNull();
  });

  test('部门树 userCount 按用户-部门关系统计（多部门用户计入各部门）', async () => {
    await createUser({ ...BASE_USER, deptIds: [rdDeptId, marketDeptId], primaryDeptId: rdDeptId });
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'));
    const roots = tree.body.data as Array<{
      id: number;
      userCount: number;
      children: Array<{ id: number; userCount: number }>;
    }>;
    const root = roots[0];
    expect(root.userCount).toBe(1); // admin
    const rd = root.children.find((dept) => dept.id === rdDeptId)!;
    const market = root.children.find((dept) => dept.id === marketDeptId)!;
    expect(rd.userCount).toBe(1);
    expect(market.userCount).toBe(1);
  });
});
