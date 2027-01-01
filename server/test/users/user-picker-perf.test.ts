import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface PickerItem {
  id: number;
  name: string;
  username: string;
  deptName: string | null;
  primaryDeptId: number | null;
  roleNames: string[];
  status: string;
}

interface BriefItem {
  id: number;
  name: string;
  username: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  roleNames: string[];
  status: string;
}

describe('用户远程选择器、详情与 SQL 分页（票 #69 切片 B，Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;
  let deptAId: number;
  let deptBId: number;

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
    deptAId = await createDept('选择器一部', rootDeptId);
    deptBId = await createDept('选择器二部', rootDeptId);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createDept(name: string, parentId: number | null): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createUser(payload: Record<string, unknown>): Promise<{ id: number; username: string }> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      name: payload.username,
      password: 'picker-pass-123',
      ...payload,
    });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; username: string };
  }

  async function createPlainUserToken(): Promise<{ token: string; userId: number }> {
    const user = await createUser({ username: `plain-${Date.now()}-${Math.floor(Math.random() * 10000)}` });
    const login = await loginAs(app, user.username, 'picker-pass-123');
    return { token: login.token, userId: user.id };
  }

  test('GET /api/users/search：默认 20 条分页、仅启用、精简字段、普通无角色用户可访问且不被 /:id 吞掉', async () => {
    const { token: plainToken } = await createPlainUserToken();
    await createUser({ username: 'search-disabled-user', name: '停用候选', status: 'disabled' });
    const adminHash = (
      await queryRows<{ password_hash: string }>("SELECT password_hash FROM sys_user WHERE username = 'admin'")
    )[0].password_hash;
    const fillerRows = Array.from(
      { length: 30 },
      (_, index) => [index] as unknown as [string, string, string, string, number],
    ).map((_, index) => [
      `search-filler-${String(index).padStart(2, '0')}`,
      `分页填充${index}`,
      adminHash,
      'enabled',
      0,
    ]);
    const fillerPlaceholders = fillerRows.map(() => '(?, ?, ?, ?, ?, NOW(), NOW())').join(', ');
    await executeSql(
      `INSERT INTO sys_user (username, name, password_hash, status, is_builtin, created_at, updated_at) VALUES ${fillerPlaceholders}`,
      fillerRows.flat(),
    );

    const first = await app.httpRequest().get('/api/users/search').set('Authorization', `Bearer ${plainToken}`);
    expect(first.status).toBe(200);
    expect(first.body.data.page).toBe(1);
    expect(first.body.data.pageSize).toBe(20);
    expect(first.body.data.list).toHaveLength(20);
    expect(first.body.data.total).toBeGreaterThan(20);

    const firstIds = (first.body.data.list as PickerItem[]).map((item) => item.id);
    const second = await app.httpRequest().get('/api/users/search?page=2').set('Authorization', `Bearer ${plainToken}`);
    expect(second.status).toBe(200);
    const secondIds = (second.body.data.list as PickerItem[]).map((item) => item.id);
    expect(secondIds.some((id) => firstIds.includes(id))).toBe(false);

    for (const item of first.body.data.list as PickerItem[]) {
      expect(Object.keys(item).sort()).toEqual(
        ['deptName', 'id', 'name', 'primaryDeptId', 'roleNames', 'status', 'username'].sort(),
      );
      expect(item.roleNames).toEqual([]);
      expect(item.status).toBe('enabled');
      expect(item.username).not.toBe('search-disabled-user');
    }

    const badPageSize = await app
      .httpRequest()
      .get('/api/users/search?pageSize=200')
      .set('Authorization', `Bearer ${plainToken}`);
    expect(badPageSize.status).toBe(400);
    const badExclude = await app
      .httpRequest()
      .get('/api/users/search?excludeIds=1,abc')
      .set('Authorization', `Bearer ${plainToken}`);
    expect(badExclude.status).toBe(400);
  });

  test('GET /api/users/search：keyword、excludeIds（逗号与重复参数）、excludeDeptId 排除兼任成员、精简字段无敏感信息', async () => {
    const { token: plainToken } = await createPlainUserToken();
    const searchRoleRes = await withAuth(app.httpRequest().post('/api/roles')).send({ name: '搜索带出角色' });
    expect(searchRoleRes.status).toBe(200);
    const searchRoleId = searchRoleRes.body.data.id as number;
    const u1 = await createUser({
      username: 'picker-kw-alpha',
      name: '选人张三',
      deptId: deptAId,
      roleIds: [searchRoleId],
    });
    const u2 = await createUser({
      username: 'picker-kw-beta',
      name: '选人张四',
      deptIds: [deptBId, deptAId],
      primaryDeptId: deptBId,
    });
    const u3 = await createUser({ username: 'picker-kw-gamma', name: '选人李四', deptId: deptBId });

    const kw = await app
      .httpRequest()
      .get('/api/users/search?keyword=%E9%80%89%E4%BA%BA%E5%BC%A0')
      .set('Authorization', `Bearer ${plainToken}`);
    expect(kw.status).toBe(200);
    expect(kw.body.data.total).toBe(2);
    const kwIds = (kw.body.data.list as PickerItem[]).map((item) => item.id).sort();
    expect(kwIds).toEqual([u1.id, u2.id].sort());
    const item = kw.body.data.list.find((entry: PickerItem) => entry.id === u1.id) as PickerItem;
    expect(item.deptName).toBe('选择器一部');
    expect(item.primaryDeptId).toBe(deptAId);
    expect(item.roleNames).toEqual(['搜索带出角色']);
    const noRoleItem = kw.body.data.list.find((entry: PickerItem) => entry.id === u2.id) as PickerItem;
    expect(noRoleItem.roleNames).toEqual([]);

    const excluded = await app
      .httpRequest()
      .get(`/api/users/search?keyword=${encodeURIComponent('picker-kw')}&excludeIds=${u1.id},${u3.id}`)
      .set('Authorization', `Bearer ${plainToken}`);
    expect(excluded.status).toBe(200);
    expect(excluded.body.data.total).toBe(1);
    expect(excluded.body.data.list[0].id).toBe(u2.id);

    const repeated = await app
      .httpRequest()
      .get(`/api/users/search?keyword=${encodeURIComponent('picker-kw')}&excludeIds=${u1.id}&excludeIds=${u2.id}`)
      .set('Authorization', `Bearer ${plainToken}`);
    expect(repeated.status).toBe(200);
    expect((repeated.body.data.list as PickerItem[]).map((entry) => entry.id)).toEqual([u3.id]);

    const excludedDept = await app
      .httpRequest()
      .get(`/api/users/search?keyword=${encodeURIComponent('picker-kw')}&excludeDeptId=${deptAId}`)
      .set('Authorization', `Bearer ${plainToken}`);
    expect(excludedDept.status).toBe(200);
    expect(excludedDept.body.data.total).toBe(1);
    expect(excludedDept.body.data.list[0].id).toBe(u3.id);

    const badDept = await app
      .httpRequest()
      .get('/api/users/search?excludeDeptId=abc')
      .set('Authorization', `Bearer ${plainToken}`);
    expect(badDept.status).toBe(400);

    const bodyText = JSON.stringify(excluded.body.data);
    expect(bodyText).not.toContain('password');
    expect(bodyText).not.toContain('idCard');
    expect(bodyText).not.toContain('phone');
    expect(bodyText).not.toContain('email');
  });

  test('GET /api/users/brief：回显含停用用户与带出字段、空 ids、非法与超过 200 上限、仅登录可访问', async () => {
    const { token: plainToken } = await createPlainUserToken();
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({ name: '简报回显角色' });
    expect(roleRes.status).toBe(200);
    const roleId = roleRes.body.data.id as number;
    const enabled = await createUser({
      username: 'brief-enabled',
      name: '启用回显',
      deptId: deptAId,
      phone: '13812345678',
      email: 'brief-enabled@example.com',
      roleIds: [roleId],
    });
    const disabled = await createUser({
      username: 'brief-disabled',
      name: '停用回显',
      deptId: deptBId,
      status: 'disabled',
    });

    const res = await app
      .httpRequest()
      .get(`/api/users/brief?ids=${disabled.id},${enabled.id}`)
      .set('Authorization', `Bearer ${plainToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    const items = res.body.data as BriefItem[];
    const disabledItem = items.find((entry) => entry.id === disabled.id)!;
    expect(disabledItem).toMatchObject({ username: 'brief-disabled', status: 'disabled', deptName: '选择器二部' });
    const enabledItem = items.find((entry) => entry.id === enabled.id)!;
    expect(enabledItem).toMatchObject({
      name: '启用回显',
      phone: '13812345678',
      email: 'brief-enabled@example.com',
      deptId: deptAId,
      deptName: '选择器一部',
      roleNames: ['简报回显角色'],
      status: 'enabled',
    });
    for (const entry of items) {
      expect(Object.keys(entry).sort()).toEqual(
        ['deptId', 'deptName', 'email', 'id', 'name', 'phone', 'roleNames', 'status', 'username'].sort(),
      );
    }
    const briefText = JSON.stringify(res.body.data);
    expect(briefText).not.toContain('password');
    expect(briefText).not.toContain('idCard');

    const empty = await app.httpRequest().get('/api/users/brief?ids=').set('Authorization', `Bearer ${plainToken}`);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual([]);

    for (const bad of [
      'ids=1,abc',
      'ids=0',
      'ids=-1',
      `ids=${Array.from({ length: 201 }, (_, i) => i + 1).join(',')}`,
    ]) {
      const badRes = await app
        .httpRequest()
        .get(`/api/users/brief?${bad}`)
        .set('Authorization', `Bearer ${plainToken}`);
      expect(badRes.status, bad).toBe(400);
    }
  });

  test('GET /api/users/:id：返回完整单用户字段、权限与列表一致、不存在 404', async () => {
    const created = await createUser({ username: 'detail-user', name: '详情用户', deptId: deptAId });
    const plain = await createPlainUserToken();

    const res = await withAuth(app.httpRequest().get(`/api/users/${created.id}`));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: created.id,
      username: 'detail-user',
      name: '详情用户',
      primaryDeptId: deptAId,
      deptIds: [deptAId],
      deptNames: ['选择器一部'],
      status: 'enabled',
    });
    expect(res.body.data.passwordHash).toBeUndefined();

    expect((await withAuth(app.httpRequest().get('/api/users/99999999'))).status).toBe(404);
    expect(
      (await app.httpRequest().get(`/api/users/${created.id}`).set('Authorization', `Bearer ${plain.token}`)).status,
    ).toBe(403);
  });

  test('轻量部门树：GET /api/depts/tree?basic=1 与 /api/users/options 不含重型统计且结构兼容', async () => {
    await createUser({ username: 'basic-tree-user', name: '树用户', deptId: deptAId });
    const basic = await withAuth(app.httpRequest().get('/api/depts/tree?basic=1'));
    expect(basic.status).toBe(200);
    const root = basic.body.data[0] as Record<string, unknown>;
    expect(Object.keys(root).sort()).toEqual(['children', 'dataPermission', 'id', 'name', 'parentId', 'sort'].sort());

    const options = await withAuth(app.httpRequest().get('/api/users/options'));
    expect(options.status).toBe(200);
    expect(Array.isArray(options.body.data.depts)).toBe(true);
    expect(Array.isArray(options.body.data.roles)).toBe(true);
    expect(Object.keys(options.body.data.depts[0]).sort()).toEqual(
      ['children', 'dataPermission', 'id', 'name', 'parentId', 'sort'].sort(),
    );
  });

  test('GET /api/users SQL 分页：300 用户分页 total/深页去重/兼任部门过滤/keyword 字面 % 与 _ 匹配', async () => {
    const adminRows = await queryRows<{ password_hash: string }>(
      "SELECT password_hash FROM sys_user WHERE username = 'admin'",
    );
    const hash = adminRows[0].password_hash;
    for (let batch = 0; batch < 3; batch += 1) {
      const rows = Array.from({ length: 100 }, (_, offset) => {
        const index = batch * 100 + offset;
        const primaryDept = index % 2 === 0 ? deptAId : deptBId;
        return [`sqlbulk-${String(index).padStart(3, '0')}`, `批量姓名${index}`, hash, 'enabled', 0, primaryDept];
      });
      const placeholders = rows.map(() => '(?, ?, ?, ?, ?, ?, NOW(), NOW())').join(', ');
      await executeSql(
        `INSERT INTO sys_user (username, name, password_hash, status, is_builtin, dept_id, created_at, updated_at)
         VALUES ${placeholders}`,
        rows.flat(),
      );
    }
    const inserted = await queryRows<{ id: number }>(
      "SELECT id FROM sys_user WHERE username LIKE 'sqlbulk-%' ORDER BY id ASC",
    );
    expect(inserted).toHaveLength(300);

    // 默认主部门关系 + 部分兼任选择器一部（i%4===1 的奇数用户兼任 deptA）
    const relValues: Array<[number, number, number]> = [];
    inserted.forEach((row, index) => {
      const primaryDept = index % 2 === 0 ? deptAId : deptBId;
      relValues.push([row.id, primaryDept, 1]);
      if (index % 4 === 1) {
        relValues.push([row.id, deptAId, 0]);
      }
    });
    const relPlaceholders = relValues.map(() => '(?, ?, ?, NOW(), NOW())').join(', ');
    await executeSql(
      `INSERT INTO sys_user_dept (user_id, dept_id, is_primary, created_at, updated_at) VALUES ${relPlaceholders}`,
      relValues.flat(),
    );

    const page1 = await withAuth(app.httpRequest().get('/api/users?keyword=sqlbulk&page=1&pageSize=20'));
    expect(page1.status).toBe(200);
    expect(page1.body.data).toMatchObject({ total: 300, page: 1, pageSize: 20 });
    expect(page1.body.data.list).toHaveLength(20);
    const page3 = await withAuth(app.httpRequest().get('/api/users?keyword=sqlbulk&page=3&pageSize=20'));
    const ids1 = (page1.body.data.list as Array<{ id: number }>).map((item) => item.id);
    const ids3 = (page3.body.data.list as Array<{ id: number }>).map((item) => item.id);
    expect(ids1.some((id) => ids3.includes(id))).toBe(false);
    // 默认按 createdAt 倒序（同时间按 id 倒序兜底，ADR-0026）：页内 id 严格降序
    expect(ids3.every((id, idx) => idx === 0 || id < ids3[idx - 1])).toBe(true);

    // deptA = 偶数 150 人主部门 + index%4===1 的 75 人兼任 = 225
    const deptPage = await withAuth(
      app.httpRequest().get(`/api/users?keyword=sqlbulk&deptId=${deptAId}&page=1&pageSize=100`),
    );
    expect(deptPage.status).toBe(200);
    expect(deptPage.body.data.total).toBe(225);
    expect(deptPage.body.data.list).toHaveLength(100);
    for (const entry of deptPage.body.data.list as Array<{ deptIds: number[] }>) {
      expect(entry.deptIds).toContain(deptAId);
    }

    const missingDept = await withAuth(app.httpRequest().get('/api/users?deptId=99999999'));
    expect(missingDept.status).toBe(200);
    expect(missingDept.body.data).toMatchObject({ total: 0, list: [] });

    await createUser({ username: 'lit-percent-100%done', name: '百分号字面用户' });
    await createUser({ username: 'lit-percent-100xdone', name: '百分号误配用户' });
    const literalPercent = await withAuth(
      app.httpRequest().get(`/api/users?keyword=${encodeURIComponent('100%done')}&pageSize=100`),
    );
    expect(literalPercent.body.data.total).toBe(1);
    expect(literalPercent.body.data.list[0].username).toBe('lit-percent-100%done');

    await createUser({ username: 'lit-under-a_b', name: '下划线字面用户' });
    await createUser({ username: 'lit-under-aXb', name: '下划线误配用户' });
    const literalUnder = await withAuth(
      app.httpRequest().get(`/api/users?keyword=${encodeURIComponent('under-a_b')}&pageSize=100`),
    );
    expect(literalUnder.body.data.total).toBe(1);
    expect(literalUnder.body.data.list[0].username).toBe('lit-under-a_b');
  });

  test('form-options/users 短 TTL 缓存随用户与部门写操作立即失效', async () => {
    const created = await createUser({ username: 'cache-user', name: '缓存原姓名', deptId: deptAId });
    const initial = await withAuth(app.httpRequest().get('/api/form-options/users'));
    expect(initial.status).toBe(200);
    expect(
      (initial.body.data.users as Array<{ id: number; name: string; deptName: string }>).find(
        (u) => u.id === created.id,
      ),
    ).toMatchObject({ name: '缓存原姓名', deptName: '选择器一部' });

    const renamed = await withAuth(app.httpRequest().put(`/api/users/${created.id}`)).send({ name: '缓存新姓名' });
    expect(renamed.status).toBe(200);
    const afterUser = await withAuth(app.httpRequest().get('/api/form-options/users'));
    expect(
      (afterUser.body.data.users as Array<{ id: number; name: string }>).find((u) => u.id === created.id)?.name,
    ).toBe('缓存新姓名');

    const deptRenamed = await withAuth(app.httpRequest().put(`/api/depts/${deptAId}`)).send({ name: '一部新名称' });
    expect(deptRenamed.status).toBe(200);
    const afterDept = await withAuth(app.httpRequest().get('/api/form-options/users'));
    expect(
      (afterDept.body.data.users as Array<{ id: number; deptName: string }>).find((u) => u.id === created.id)?.deptName,
    ).toBe('一部新名称');
  });
});
