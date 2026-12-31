import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, resetOrgFixtures } from '../helpers/database.ts';

interface UserRow {
  id: number;
  username: string;
  name: string;
  status: string;
  deptId: number | null;
}

interface UserListBody {
  list: UserRow[];
  total: number;
  page: number;
  pageSize: number;
}

interface PickerRow {
  id: number;
  username: string;
  name: string;
  status: string;
}

interface PickerListBody {
  list: PickerRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 用户列表与远程选人选择器列排序（ADR-0026，Seam A）：
 * - 默认 createdAt 倒序（最新在前），同时间按 id 倒序稳定兜底；
 * - 白名单支持标量字段（id/username/name/phone/email/idCard/status/createdAt/updatedAt），派生列（部门/角色/在线）非法 400；
 * - 方向仅接受小写 asc / desc，非法方向 400；搜索、部门过滤、分页与勾选/排除等原有行为不变。
 */
describe('用户列表与选择器列排序：默认最新在前、白名单校验与非法 400（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;
  let sortDeptId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    await executeSql("UPDATE sys_user SET created_at = '2026-01-01 00:00:00' WHERE username = 'admin'");
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'));
    rootDeptId = (tree.body.data as Array<{ id: number }>)[0].id;
    const dept = await withAuth(app.httpRequest().post('/api/depts')).send({
      name: '排序测试部',
      parentId: rootDeptId,
    });
    expect(dept.status).toBe(200);
    sortDeptId = dept.body.data.id as number;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createUser(payload: Record<string, unknown>): Promise<UserRow> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      password: 'sort-pass-123',
      deptId: sortDeptId,
      ...payload,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as UserRow;
  }

  async function setCreatedAt(id: number, value: string): Promise<void> {
    await executeSql('UPDATE sys_user SET created_at = ? WHERE id = ?', [value, id]);
  }

  async function listUsers(query: string): Promise<{ status: number; body: any }> {
    return withAuth(app.httpRequest().get(`/api/users?${query}`));
  }

  async function listPicker(query: string): Promise<{ status: number; body: any }> {
    return withAuth(app.httpRequest().get(`/api/users/search?${query}`));
  }

  async function seedThreeUsers(): Promise<{ alpha: UserRow; bravo: UserRow; charlie: UserRow }> {
    const bravo = await createUser({ username: 'sort-bravo', name: 'Bravo' });
    const alpha = await createUser({ username: 'sort-alpha', name: 'Alpha' });
    const charlie = await createUser({ username: 'sort-charlie', name: 'Charlie', status: 'disabled' });
    // 明确创建时间：alpha 最旧、bravo 居中、charlie 最新（不与 id 顺序一致，确保排序字段真实生效）
    await setCreatedAt(alpha.id, '2026-01-02 09:00:00');
    await setCreatedAt(bravo.id, '2026-01-03 09:00:00');
    await setCreatedAt(charlie.id, '2026-01-04 09:00:00');
    return { alpha, bravo, charlie };
  }

  describe('GET /api/users 用户管理列表（含 deptId 过滤分支）', () => {
    test('默认按 createdAt 倒序（最新在前），同时间按 id 倒序兜底；部门过滤分支同样生效', async () => {
      const { alpha, bravo, charlie } = await seedThreeUsers();
      const general = await listUsers('keyword=sort-&pageSize=100');
      expect(general.status).toBe(200);
      expect((general.body.data as UserListBody).list.map((u) => u.username)).toEqual([
        charlie.username,
        bravo.username,
        alpha.username,
      ]);

      const byDept = await listUsers(`deptId=${sortDeptId}&pageSize=100`);
      expect(byDept.status).toBe(200);
      expect((byDept.body.data as UserListBody).list.map((u) => u.username)).toEqual([
        charlie.username,
        bravo.username,
        alpha.username,
      ]);

      // 同创建时间（alpha 与 bravo 均为 2026-01-02，alpha 的 id 更大）：按 id 倒序兜底，alpha 在前
      await setCreatedAt(bravo.id, '2026-01-02 09:00:00');
      const tied = await listUsers(`deptId=${sortDeptId}&pageSize=100`);
      expect(tied.status).toBe(200);
      expect((tied.body.data as UserListBody).list.map((u) => u.username)).toEqual([
        charlie.username,
        alpha.username,
        bravo.username,
      ]);
    });

    test('白名单字段排序生效：name / username / status / createdAt / id 升序与降序', async () => {
      const { alpha, bravo, charlie } = await seedThreeUsers();

      const nameAsc = await listUsers(`deptId=${sortDeptId}&sortField=name&sortOrder=asc&pageSize=100`);
      expect(nameAsc.status).toBe(200);
      expect((nameAsc.body.data as UserListBody).list.map((u) => u.name)).toEqual(['Alpha', 'Bravo', 'Charlie']);

      const nameDesc = await listUsers(`deptId=${sortDeptId}&sortField=name&sortOrder=desc&pageSize=100`);
      expect(nameDesc.status).toBe(200);
      expect((nameDesc.body.data as UserListBody).list.map((u) => u.name)).toEqual(['Charlie', 'Bravo', 'Alpha']);

      const usernameAsc = await listUsers(`keyword=sort-&sortField=username&sortOrder=asc&pageSize=100`);
      expect(usernameAsc.status).toBe(200);
      expect((usernameAsc.body.data as UserListBody).list.map((u) => u.username)).toEqual([
        'sort-alpha',
        'sort-bravo',
        'sort-charlie',
      ]);

      const statusAsc = await listUsers(`deptId=${sortDeptId}&sortField=status&sortOrder=asc&pageSize=100`);
      expect(statusAsc.status).toBe(200);
      expect((statusAsc.body.data as UserListBody).list.map((u) => u.username)[0]).toBe(charlie.username);

      const createdAsc = await listUsers(`deptId=${sortDeptId}&sortField=createdAt&sortOrder=asc&pageSize=100`);
      expect(createdAsc.status).toBe(200);
      expect((createdAsc.body.data as UserListBody).list.map((u) => u.username)).toEqual([
        alpha.username,
        bravo.username,
        charlie.username,
      ]);

      // 仅传 sortField 时方向取默认 desc；仅传 sortOrder 时字段取默认 createdAt
      const onlyField = await listUsers(`deptId=${sortDeptId}&sortField=name&pageSize=100`);
      expect(onlyField.status).toBe(200);
      expect((onlyField.body.data as UserListBody).list.map((u) => u.name)).toEqual(['Charlie', 'Bravo', 'Alpha']);

      const onlyOrder = await listUsers(`deptId=${sortDeptId}&sortOrder=asc&pageSize=100`);
      expect(onlyOrder.status).toBe(200);
      expect((onlyOrder.body.data as UserListBody).list.map((u) => u.username)).toEqual([
        alpha.username,
        bravo.username,
        charlie.username,
      ]);

      const idDesc = await listUsers(`deptId=${sortDeptId}&sortField=id&sortOrder=desc&pageSize=100`);
      expect(idDesc.status).toBe(200);
      expect((idDesc.body.data as UserListBody).list.map((u) => u.id)).toEqual(
        [alpha.id, bravo.id, charlie.id].sort((a, b) => b - a),
      );
    });

    test('排序与搜索、部门过滤、分页组合：total 为过滤后总数，搜索行为保持不变', async () => {
      const { alpha, bravo, charlie } = await seedThreeUsers();
      const searched = await listUsers(
        `deptId=${sortDeptId}&keyword=${encodeURIComponent('  a ')}&sortField=name&sortOrder=asc&page=1&pageSize=10`,
      );
      expect(searched.status).toBe(200);
      const body = searched.body.data as UserListBody;
      // 'a' 匹配 Alpha/Bravo/Charlie 三个姓名（忽略大小写），排序仍按 name 升序
      expect(body.total).toBe(3);
      expect(body.list.map((u) => u.username)).toEqual([alpha.username, bravo.username, charlie.username]);
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(10);

      const secondPage = await listUsers(`deptId=${sortDeptId}&sortField=name&sortOrder=asc&page=2&pageSize=10`);
      expect(secondPage.status).toBe(200);
      expect((secondPage.body.data as UserListBody).list).toEqual([]);
      expect((secondPage.body.data as UserListBody).total).toBe(3);
    });

    test('非法排序字段（含派生列、未知列、注入片段与原型链键）返回 400', async () => {
      const invalidFields = [
        'deptName',
        'roleNames',
        'online',
        'password_hash',
        'name; DROP TABLE sys_user',
        'toString',
      ];
      for (const field of invalidFields) {
        const res = await listUsers(`sortField=${encodeURIComponent(field)}`);
        expect(res.status, field).toBe(400);
        expect(res.body, field).toEqual({ code: 400, message: `不支持的排序字段「${field}」`, data: null });
      }
    });

    test('非法排序方向（大写/别名/未知值）返回 400', async () => {
      for (const order of ['ASC', 'DESC', 'ascending', 'descending', 'up', '1']) {
        const res = await listUsers(`sortField=name&sortOrder=${order}`);
        expect(res.status, order).toBe(400);
        expect(res.body, order).toEqual({ code: 400, message: `不支持的排序方向「${order}」`, data: null });
      }
    });
  });

  describe('GET /api/users/search 远程选人选择器', () => {
    test('默认按 createdAt 倒序（最新在前）；白名单字段排序生效且可与 keyword/excludeIds 组合', async () => {
      const { alpha, bravo, charlie } = await seedThreeUsers();

      const defaults = await listPicker('status=all&pageSize=100');
      expect(defaults.status).toBe(200);
      expect((defaults.body.data as PickerListBody).list.map((u) => u.username)).toEqual([
        charlie.username,
        bravo.username,
        alpha.username,
        'admin',
      ]);

      // 默认仅启用候选（停用的 charlie 不出现在默认选择器候选）
      const enabledOnly = await listPicker('keyword=sort-&pageSize=100');
      expect(enabledOnly.status).toBe(200);
      expect((enabledOnly.body.data as PickerListBody).list.map((u) => u.name)).toEqual(['Bravo', 'Alpha']);

      const nameAsc = await listPicker('status=all&keyword=sort-&sortField=name&sortOrder=asc&pageSize=100');
      expect(nameAsc.status).toBe(200);
      expect((nameAsc.body.data as PickerListBody).list.map((u) => u.name)).toEqual(['Alpha', 'Bravo', 'Charlie']);

      const excluded = await listPicker(
        `status=all&keyword=sort-&excludeIds=${alpha.id}&sortField=name&sortOrder=desc&pageSize=100`,
      );
      expect(excluded.status).toBe(200);
      const excludedBody = excluded.body.data as PickerListBody;
      expect(excludedBody.total).toBe(2);
      expect(excludedBody.list.map((u) => u.name)).toEqual(['Charlie', 'Bravo']);

      const createdAsc = await listPicker('status=all&keyword=sort-&sortField=createdAt&sortOrder=asc&pageSize=100');
      expect(createdAsc.status).toBe(200);
      expect((createdAsc.body.data as PickerListBody).list.map((u) => u.username)).toEqual([
        alpha.username,
        bravo.username,
        charlie.username,
      ]);
    });

    test('选择器非法排序字段/方向返回 400', async () => {
      for (const field of ['deptName', 'roleNames', 'password_hash', 'constructor']) {
        const res = await listPicker(`sortField=${encodeURIComponent(field)}`);
        expect(res.status, field).toBe(400);
        expect(res.body, field).toEqual({ code: 400, message: `不支持的排序字段「${field}」`, data: null });
      }
      for (const order of ['ASC', 'up']) {
        const res = await listPicker(`sortField=name&sortOrder=${order}`);
        expect(res.status, order).toBe(400);
        expect(res.body, order).toEqual({ code: 400, message: `不支持的排序方向「${order}」`, data: null });
      }
    });
  });
});
