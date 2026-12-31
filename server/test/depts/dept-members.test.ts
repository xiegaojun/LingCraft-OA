import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface DeptBody {
  id: number;
  name: string;
  userCount: number;
}

interface UserItemBody {
  id: number;
  username: string;
  deptIds: number[];
  primaryDeptId: number | null;
}

interface GrantButtonNode {
  configId: number;
  code: string;
}

interface GrantMenuNode {
  code: string | null;
  children: GrantButtonNode[];
}

describe('部门成员批量添加与移除（票 #69 切片 C1，Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;
  let deptAId: number;
  let deptBId: number;
  let menuIdByCode: Record<string, number>;
  let treeByCode: Record<string, GrantMenuNode>;
  let sequence = 0;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = menusRes.body.data.list as Array<{ id: number; code: string | null }>;
    menuIdByCode = Object.fromEntries(menus.map((menu) => [menu.code ?? '', menu.id]));
    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = grantRes.body.data.tree as GrantMenuNode[];
    treeByCode = Object.fromEntries(tree.map((node) => [node.code ?? '', node]));
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'));
    rootDeptId = (tree.body.data as DeptBody[])[0].id;
    deptAId = await createDept('成员一部', rootDeptId, 10);
    deptBId = await createDept('成员二部', rootDeptId, 20);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createDept(name: string, parentId: number | null, sort = 0): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId, sort });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createUser(payload: Record<string, unknown>): Promise<UserItemBody> {
    sequence += 1;
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username: `member-user-${sequence}`,
      name: `成员用户${sequence}`,
      password: 'member-pass-123',
      ...payload,
    });
    expect(res.status).toBe(200);
    return res.body.data as UserItemBody;
  }

  function fixedConfigId(menuCode: string, action: string): number {
    const node = treeByCode[menuCode];
    expect(node, menuCode).toBeTruthy();
    const child = node.children.find((item) => item.code === `menu:${menuIdByCode[menuCode]}:${action}`);
    expect(child, `${menuCode}/${action}`).toBeTruthy();
    return child!.configId;
  }

  async function userWithGrants(
    prefix: string,
    grants: Record<string, string[]>,
  ): Promise<{ token: string; userId: number }> {
    sequence += 1;
    const username = `${prefix}-${sequence}`;
    const menuCodes = Object.keys(grants);
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: `${username}-role`,
      menuIds: menuCodes.map((menuCode) => menuIdByCode[menuCode]),
      buttonConfigIds: menuCodes.flatMap((menuCode) =>
        grants[menuCode].map((action) => fixedConfigId(menuCode, action)),
      ),
    });
    expect(roleRes.status).toBe(200);
    const user = await createUser({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds: [roleRes.body.data.id],
    });
    const login = await loginAs(app, user.username, `${username}-pass`);
    return { token: login.token, userId: user.id };
  }

  async function getUser(userId: number): Promise<UserItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/users/${userId}`));
    expect(res.status).toBe(200);
    return res.body.data as UserItemBody;
  }

  test('POST /api/depts/:id/members：仅 org-manage + org:user 权限即可批量添加、幂等跳过且不改变已有主部门', async () => {
    const operator = await userWithGrants('member-adder', { 'org-manage': ['user'] });
    const noDeptUser = await createUser({ deptIds: [], primaryDeptId: null });
    const otherDeptUser = await createUser({ deptIds: [deptBId], primaryDeptId: deptBId });

    const res = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members`), operator.token).send({
      userIds: [noDeptUser.id, otherDeptUser.id, noDeptUser.id],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ deptId: deptAId, addedCount: 2, userCount: 2 });

    const afterNoDept = await getUser(noDeptUser.id);
    expect(afterNoDept.deptIds).toEqual([deptAId]);
    expect(afterNoDept.primaryDeptId).toBe(deptAId);

    const afterOtherDept = await getUser(otherDeptUser.id);
    expect(afterOtherDept.deptIds.sort((a, b) => a - b)).toEqual([deptAId, deptBId].sort((a, b) => a - b));
    expect(afterOtherDept.primaryDeptId).toBe(deptBId);

    const repeat = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members`), operator.token).send({
      userIds: [noDeptUser.id, otherDeptUser.id],
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body.data).toMatchObject({ deptId: deptAId, addedCount: 0, userCount: 2 });
    const links = await queryRows<{ n: number }>(
      'SELECT COUNT(*) AS n FROM sys_user_dept WHERE user_id = ? AND dept_id = ?',
      [noDeptUser.id, deptAId],
    );
    expect(Number(links[0].n)).toBe(1);

    // admin 超管正常调用
    const byAdmin = await withAuth(app.httpRequest().post(`/api/depts/${deptBId}/members`)).send({
      userIds: [noDeptUser.id],
    });
    expect(byAdmin.status).toBe(200);
    expect((await getUser(noDeptUser.id)).primaryDeptId).toBe(deptAId);
  });

  test('POST /api/depts/:id/members：权限严格限定 org:user，缺按钮/仅用户管理权限 403，参数非法或用户不存在整批 400', async () => {
    const orgNoUserBtn = await userWithGrants('org-no-user-btn', { 'org-manage': ['add', 'edit', 'delete'] });
    const userManageOnly = await userWithGrants('user-manage-only', { 'user-manage': ['add', 'delete'] });
    const plain = await createUser({});
    const plainLogin = await loginAs(app, plain.username, 'member-pass-123');
    const target = await createUser({ deptIds: [], primaryDeptId: null });

    for (const token of [orgNoUserBtn.token, userManageOnly.token, plainLogin.token]) {
      const denied = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members`), token).send({
        userIds: [target.id],
      });
      expect(denied.status).toBe(403);
    }

    const missingDept = await withAuth(app.httpRequest().post('/api/depts/99999999/members')).send({
      userIds: [target.id],
    });
    expect(missingDept.status).toBe(404);

    for (const userIds of [[], [0], [-1], ['abc'], 123, Array.from({ length: 501 }, (_, i) => i + 1)]) {
      const bad = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members`)).send({ userIds });
      expect(bad.status, JSON.stringify(userIds).slice(0, 40)).toBe(400);
    }

    const partial = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members`)).send({
      userIds: [target.id, 99999999],
    });
    expect(partial.status).toBe(400);
    expect(partial.body.message).toContain('用户不存在');
    expect((await getUser(target.id)).deptIds).toEqual([]);
  });

  test('POST /api/depts/:id/members/remove：仅 org:user 可移除；移非主部门保留主部门、移主部门按 sort/id 递补、无剩余清空 dept_id 且不删账号', async () => {
    const deptCId = await createDept('成员零部', rootDeptId, 5);
    const operator = await userWithGrants('member-remover', { 'org-manage': ['user'] });

    // u1：主部门 deptB + 兼任 deptA（移除兼任不动主部门）
    const u1 = await createUser({
      username: 'remove-keep-b',
      name: '保留主部门',
      deptIds: [deptBId, deptAId],
      primaryDeptId: deptBId,
    });
    // u2：主部门 deptA + 兼任 deptB(sort 20) 与 deptC(sort 5)（移除主部门后 sort 最小的 deptC 递补，而非 id 最小）
    const u2 = await createUser({
      username: 'remove-promote-c',
      name: '递补主部门',
      deptIds: [deptBId, deptAId, deptCId],
      primaryDeptId: deptAId,
    });
    // u3：仅属于 deptA（移除后无任何部门且账号仍在）
    const u3 = await createUser({
      username: 'remove-last-dept',
      name: '最后部门移除',
      deptIds: [deptAId],
      primaryDeptId: deptAId,
    });
    // u4：关系在 deptC，但遗留 sys_user.dept_id 冗余指向 deptA（移除时清理并纠正回 deptC）
    const u4 = await createUser({
      username: 'remove-legacy-orphan',
      name: '遗留字段纠正',
      deptIds: [deptCId],
      primaryDeptId: deptCId,
    });
    await executeLegacyDept(u4.id, deptAId);

    const res = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members/remove`), operator.token).send({
      userIds: [u1.id, u2.id, u3.id, u4.id, u3.id],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ deptId: deptAId, removedCount: 4, userCount: 0 });

    expect(await getUser(u1.id)).toMatchObject({ deptIds: [deptBId], primaryDeptId: deptBId });
    expect(await getUser(u2.id)).toMatchObject({ primaryDeptId: deptCId });
    expect((await getUser(u2.id)).deptIds.sort((a, b) => a - b)).toEqual([deptBId, deptCId].sort((a, b) => a - b));
    expect(await getUser(u3.id)).toMatchObject({ deptIds: [], primaryDeptId: null });
    expect(await getUser(u4.id)).toMatchObject({ deptIds: [deptCId], primaryDeptId: deptCId });

    const rawDeptIds = await queryRows<{ id: number; dept_id: number | null }>(
      'SELECT id, dept_id FROM sys_user WHERE id IN (?, ?, ?, ?) ORDER BY id ASC',
      [u1.id, u2.id, u3.id, u4.id],
    );
    const rawById = new Map(
      rawDeptIds.map((row) => [Number(row.id), row.dept_id === null ? null : Number(row.dept_id)]),
    );
    expect(rawById.get(u1.id)).toBe(deptBId);
    expect(rawById.get(u2.id)).toBe(deptCId);
    expect(rawById.get(u3.id)).toBeNull();
    expect(rawById.get(u4.id)).toBe(deptCId);

    const primaryCounts = await queryRows<{ user_id: number; n: number }>(
      'SELECT user_id, COUNT(*) AS n FROM sys_user_dept WHERE user_id IN (?, ?, ?, ?) AND is_primary = 1 GROUP BY user_id',
      [u1.id, u2.id, u3.id, u4.id],
    );
    expect(primaryCounts.map((row) => `${Number(row.user_id)}:${Number(row.n)}`).sort()).toEqual(
      [`${u1.id}:1`, `${u2.id}:1`, `${u4.id}:1`].sort(),
    );

    // 账号仍存在（可通过公开用户列表 keyword 查到）
    const listRes = await withAuth(app.httpRequest().get('/api/users?keyword=remove-last-dept'));
    expect(listRes.status).toBe(200);
    expect((listRes.body.data.list as UserItemBody[]).map((item) => item.id)).toEqual([u3.id]);

    // 幂等重复移除不报错也不改其它主部门
    const repeat = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members/remove`), operator.token).send({
      userIds: [u1.id, u3.id],
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body.data).toMatchObject({ deptId: deptAId, removedCount: 0, userCount: 0 });
    expect((await getUser(u1.id)).primaryDeptId).toBe(deptBId);
  });

  test('POST /api/depts/:id/members/remove：仅用户管理 delete 权限 403，非法批次整批 400 不部分移除，admin 可用', async () => {
    const userDeleter = await userWithGrants('only-user-delete', { 'user-manage': ['delete'] });
    const orgNoBtn = await userWithGrants('org-without-user', { 'org-manage': ['edit'] });
    const member = await createUser({ deptIds: [deptAId], primaryDeptId: deptAId });

    for (const token of [userDeleter.token, orgNoBtn.token]) {
      const denied = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members/remove`), token).send({
        userIds: [member.id],
      });
      expect(denied.status).toBe(403);
    }

    const partial = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members/remove`)).send({
      userIds: [member.id, 99999999],
    });
    expect(partial.status).toBe(400);
    expect((await getUser(member.id)).deptIds).toEqual([deptAId]);

    for (const body of [{ userIds: [] }, { userIds: [0] }, {}]) {
      const bad = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members/remove`)).send(body);
      expect(bad.status).toBe(400);
    }
    expect(
      (await withAuth(app.httpRequest().post('/api/depts/99999999/members/remove')).send({ userIds: [member.id] }))
        .status,
    ).toBe(404);

    const ok = await withAuth(app.httpRequest().post(`/api/depts/${deptAId}/members/remove`)).send({
      userIds: [member.id],
    });
    expect(ok.status).toBe(200);
    expect((await getUser(member.id)).primaryDeptId).toBeNull();
  });
});

async function executeLegacyDept(userId: number, deptId: number | null): Promise<void> {
  await executeSql('UPDATE sys_user SET dept_id = ? WHERE id = ?', [deptId, userId]);
}
