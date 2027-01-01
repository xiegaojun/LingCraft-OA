import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import {
  closeTestApp,
  createTestApp,
  executeSql,
  queryRows,
  resetOrgFixtures,
  resetRbacFixtures,
} from '../helpers/database.ts';

interface RoleItemBody {
  id: number;
  name: string;
  remark: string | null;
  dataPermission: boolean;
  userCount: number;
}

interface DeptNodeBody {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  dataPermission: boolean;
  children: DeptNodeBody[];
}

interface DataPermissionSourceBody {
  type: 'self' | 'role' | 'dept';
  id: number | null;
  name: string;
  enabled: boolean;
}

interface UserItemBody {
  id: number;
  username: string;
  name: string;
  dataPermission: boolean;
  dataPermissionRestricted: boolean;
  dataPermissionSources: DataPermissionSourceBody[];
  deptIds: number[];
  roleIds: number[];
}

interface UserListBody {
  list: UserItemBody[];
  total: number;
}

describe('数据权限配置：用户/角色/部门开关读写与生效判定（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    await resetOrgFixtures();
    // 复位内置基线（总部/admin）的数据权限开关，避免用例间串扰
    await executeSql('UPDATE `sys_dept` SET `data_permission` = 0');
    await executeSql('UPDATE `sys_user` SET `data_permission` = 0');
    const tree = await getDeptTree();
    rootDeptId = tree[0].id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token: string = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function getDeptTree(basic = false): Promise<DeptNodeBody[]> {
    const res = await withAuth(app.httpRequest().get(basic ? '/api/depts/tree?basic=1' : '/api/depts/tree'));
    expect(res.status).toBe(200);
    return res.body.data as DeptNodeBody[];
  }

  function findDept(nodes: DeptNodeBody[], id: number): DeptNodeBody | undefined {
    for (const node of nodes) {
      if (node.id === id) return node;
      const hit = findDept(node.children, id);
      if (hit) return hit;
    }
    return undefined;
  }

  async function createRole(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/roles')).send(payload);
  }

  async function updateRole(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/roles/${id}`)).send(payload);
  }

  async function getRole(id: number) {
    return withAuth(app.httpRequest().get(`/api/roles/${id}`));
  }

  async function listRoles(): Promise<RoleItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles?pageSize=100'));
    expect(res.status).toBe(200);
    return res.body.data.list as RoleItemBody[];
  }

  async function createDept(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/depts')).send(payload);
  }

  async function updateDept(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/depts/${id}`)).send(payload);
  }

  async function createUser(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/users')).send(payload);
  }

  async function updateUser(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/users/${id}`)).send(payload);
  }

  async function getUser(id: number) {
    return withAuth(app.httpRequest().get(`/api/users/${id}`));
  }

  async function listUsers(): Promise<UserItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/users?pageSize=100'));
    expect(res.status).toBe(200);
    return (res.body.data as UserListBody).list;
  }

  const VALID_USER_BASE = { name: '数据权限用户', password: 'dp-pass-123' };

  describe('角色接口 dataPermission', () => {
    test('新建默认关闭，开启/关闭可在详情与列表读回，更新未传时保持原值，非法类型 400', async () => {
      const created = await createRole({ name: '数据权限角色' });
      expect(created.status).toBe(200);
      expect(created.body.data).toMatchObject({ name: '数据权限角色', dataPermission: false });
      const roleId = created.body.data.id as number;

      const opened = await updateRole(roleId, { dataPermission: true });
      expect(opened.status).toBe(200);
      expect(opened.body.data.dataPermission).toBe(true);

      // 未传 dataPermission 的更新不清零
      const renamed = await updateRole(roleId, { remark: '仅改备注' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.data).toMatchObject({ remark: '仅改备注', dataPermission: true });

      const detail = await getRole(roleId);
      expect(detail.status).toBe(200);
      expect(detail.body.data.dataPermission).toBe(true);
      const listed = (await listRoles()).find((role) => role.id === roleId);
      expect(listed?.dataPermission).toBe(true);

      const closed = await updateRole(roleId, { dataPermission: false });
      expect(closed.status).toBe(200);
      expect(closed.body.data.dataPermission).toBe(false);

      const openedOnCreate = await createRole({ name: '新建即开启角色', dataPermission: true });
      expect(openedOnCreate.status).toBe(200);
      expect(openedOnCreate.body.data.dataPermission).toBe(true);
    });

    test('新增或更新传入非布尔 dataPermission 返回 400', async () => {
      const created = await createRole({ name: '非法类型角色' });
      const roleId = created.body.data.id as number;
      for (const invalid of ['true', 1, 0, null, {}, []]) {
        const createRes = await createRole({ name: `非法角色-${JSON.stringify(invalid)}`, dataPermission: invalid });
        expect(createRes.status).toBe(400);
        const updateRes = await updateRole(roleId, { dataPermission: invalid });
        expect(updateRes.status).toBe(400);
      }
      const detail = await getRole(roleId);
      expect(detail.body.data.dataPermission).toBe(false);
    });
  });

  describe('部门接口 dataPermission', () => {
    test('新建默认关闭，开启/关闭在部门详情、完整树与轻量树读回，更新未传时保持原值', async () => {
      const created = await createDept({ name: '数据权限部门', parentId: rootDeptId });
      expect(created.status).toBe(200);
      expect(created.body.data).toMatchObject({ name: '数据权限部门', dataPermission: false });
      const deptId = created.body.data.id as number;

      const opened = await updateDept(deptId, { dataPermission: true });
      expect(opened.status).toBe(200);
      expect(opened.body.data.dataPermission).toBe(true);

      // 未传 dataPermission 的更新不清零
      const sorted = await updateDept(deptId, { sort: 5 });
      expect(sorted.status).toBe(200);
      expect(sorted.body.data).toMatchObject({ sort: 5, dataPermission: true });

      const fullTree = await getDeptTree();
      expect(findDept(fullTree, deptId)?.dataPermission).toBe(true);
      const basicTree = await getDeptTree(true);
      expect(findDept(basicTree, deptId)?.dataPermission).toBe(true);

      const closed = await updateDept(deptId, { dataPermission: false });
      expect(closed.status).toBe(200);
      expect(closed.body.data.dataPermission).toBe(false);
      expect(findDept(await getDeptTree(), deptId)?.dataPermission).toBe(false);
      expect(findDept(await getDeptTree(true), deptId)?.dataPermission).toBe(false);

      const openedOnCreate = await createDept({ name: '新建即开启部门', parentId: rootDeptId, dataPermission: true });
      expect(openedOnCreate.status).toBe(200);
      expect(openedOnCreate.body.data.dataPermission).toBe(true);
    });

    test('新增或更新传入非布尔 dataPermission 返回 400', async () => {
      const created = await createDept({ name: '非法类型部门', parentId: rootDeptId });
      const deptId = created.body.data.id as number;
      for (const invalid of ['true', 1, 0, null, {}, []]) {
        const createRes = await createDept({ name: `非法部门-${JSON.stringify(invalid)}`, dataPermission: invalid });
        expect(createRes.status).toBe(400);
        const updateRes = await updateDept(deptId, { dataPermission: invalid });
        expect(updateRes.status).toBe(400);
      }
      const basicTree = await getDeptTree(true);
      expect(findDept(basicTree, deptId)?.dataPermission).toBe(false);
    });
  });

  describe('用户接口 dataPermission（自身开关）', () => {
    test('新建默认关闭，开启/关闭可在详情与列表读回，更新未传时保持原值', async () => {
      const created = await createUser({ ...VALID_USER_BASE, username: 'dpuser' });
      expect(created.status).toBe(200);
      expect(created.body.data.dataPermission).toBe(false);
      const userId = created.body.data.id as number;

      const opened = await updateUser(userId, { dataPermission: true });
      expect(opened.status).toBe(200);
      expect(opened.body.data.dataPermission).toBe(true);

      // 未传 dataPermission 的更新不清零
      const renamed = await updateUser(userId, { name: '改名用户' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.data).toMatchObject({ name: '改名用户', dataPermission: true });

      const detail = await getUser(userId);
      expect(detail.status).toBe(200);
      expect(detail.body.data.dataPermission).toBe(true);
      const listed = (await listUsers()).find((user) => user.id === userId);
      expect(listed?.dataPermission).toBe(true);

      const closed = await updateUser(userId, { dataPermission: false });
      expect(closed.status).toBe(200);
      expect(closed.body.data.dataPermission).toBe(false);

      const openedOnCreate = await createUser({
        ...VALID_USER_BASE,
        username: 'dpuser2',
        dataPermission: true,
      });
      expect(openedOnCreate.status).toBe(200);
      expect(openedOnCreate.body.data.dataPermission).toBe(true);
    });

    test('新增或更新传入非布尔 dataPermission 返回 400', async () => {
      const created = await createUser({ ...VALID_USER_BASE, username: 'dpinvalid' });
      const userId = created.body.data.id as number;
      for (const invalid of ['true', 1, 0, null, {}, []]) {
        const createRes = await createUser({
          ...VALID_USER_BASE,
          username: `dpinvalid-${JSON.stringify(invalid)}`,
          dataPermission: invalid,
        });
        expect(createRes.status).toBe(400);
        const updateRes = await updateUser(userId, { dataPermission: invalid });
        expect(updateRes.status).toBe(400);
      }
      expect((await getUser(userId)).body.data.dataPermission).toBe(false);
    });

    test('admin 无法被开启数据权限：传入 true 被忽略并保持存储 false', async () => {
      const users = await listUsers();
      const admin = users.find((user) => user.username === 'admin');
      expect(admin).toBeDefined();
      const adminId = admin!.id;

      const attempted = await updateUser(adminId, { dataPermission: true });
      expect(attempted.status).toBe(200);
      expect(attempted.body.data.dataPermission).toBe(false);

      const rows = await queryRows<{ data_permission: number }>('SELECT data_permission FROM `sys_user` WHERE id = ?', [
        adminId,
      ]);
      expect(Number(rows[0].data_permission)).toBe(0);
      expect((await getUser(adminId)).body.data.dataPermission).toBe(false);
    });
  });

  describe('数据权限生效判定与来源明细', () => {
    async function getUserDetailOrThrow(id: number): Promise<UserItemBody> {
      const res = await getUser(id);
      expect(res.status).toBe(200);
      return res.body.data as UserItemBody;
    }

    async function createUserWith(username: string, extra: Record<string, unknown> = {}): Promise<UserItemBody> {
      const res = await createUser({ ...VALID_USER_BASE, username, ...extra });
      expect(res.status).toBe(200);
      return res.body.data as UserItemBody;
    }

    async function createRoleWith(name: string, extra: Record<string, unknown> = {}): Promise<RoleItemBody> {
      const res = await createRole({ name, ...extra });
      expect(res.status).toBe(200);
      return res.body.data as RoleItemBody;
    }

    async function createDeptWith(name: string, extra: Record<string, unknown> = {}): Promise<DeptNodeBody> {
      const res = await createDept({ name, ...extra });
      expect(res.status).toBe(200);
      return res.body.data as DeptNodeBody;
    }

    test('仅自身开关开启即受限，关闭后下一次请求恢复不受限，来源含自身与所属部门', async () => {
      const user = await createUserWith('selfonly', { deptId: rootDeptId });
      expect(user.dataPermissionRestricted).toBe(false);
      expect(user.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'dept', id: rootDeptId, name: '总部', enabled: false },
      ]);

      const opened = await updateUser(user.id, { dataPermission: true });
      expect(opened.body.data).toMatchObject({ dataPermission: true, dataPermissionRestricted: true });
      expect(opened.body.data.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: true },
        { type: 'dept', id: rootDeptId, name: '总部', enabled: false },
      ]);

      const detail = await getUserDetailOrThrow(user.id);
      expect(detail.dataPermissionRestricted).toBe(true);
      expect(detail.dataPermissionSources[0]).toEqual({ type: 'self', id: null, name: '自身开关', enabled: true });

      const listed = (await listUsers()).find((item) => item.id === user.id);
      expect(listed).toMatchObject({
        dataPermission: true,
        dataPermissionRestricted: true,
        dataPermissionSources: detail.dataPermissionSources,
      });

      const closed = await updateUser(user.id, { dataPermission: false });
      expect(closed.body.data).toMatchObject({ dataPermission: false, dataPermissionRestricted: false });
    });

    test('仅角色开关开启即受限，角色开关切换后下一次请求实时生效', async () => {
      const role = await createRoleWith('数据权限角色A', { dataPermission: true });
      const user = await createUserWith('roleonly', { deptId: rootDeptId, roleIds: [role.id] });

      expect(user.dataPermissionRestricted).toBe(true);
      expect(user.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'role', id: role.id, name: '数据权限角色A', enabled: true },
        { type: 'dept', id: rootDeptId, name: '总部', enabled: false },
      ]);

      const closed = await updateRole(role.id, { dataPermission: false });
      expect(closed.status).toBe(200);
      expect((await getUserDetailOrThrow(user.id)).dataPermissionRestricted).toBe(false);

      const reopened = await updateRole(role.id, { dataPermission: true });
      expect(reopened.status).toBe(200);
      const detail = await getUserDetailOrThrow(user.id);
      expect(detail.dataPermissionRestricted).toBe(true);
      expect(detail.dataPermissionSources[1]).toEqual({
        type: 'role',
        id: role.id,
        name: '数据权限角色A',
        enabled: true,
      });
    });

    test('部门开关仅作用于直属成员（含兼任）：兼任命中、子部门不继承、非成员负责人不纳入', async () => {
      const parentDept = await createDeptWith('开启部门', { parentId: rootDeptId, dataPermission: true });
      const childDept = await createDeptWith('子部门', { parentId: parentDept.id });
      const otherDept = await createDeptWith('兼任部门', { parentId: rootDeptId });

      // 兼任成员：主部门为未开启部门，同时兼任开启部门 → 受限
      const concurrent = await createUserWith('concurrent', {
        deptIds: [otherDept.id, parentDept.id],
        primaryDeptId: otherDept.id,
      });
      expect(concurrent.dataPermissionRestricted).toBe(true);
      expect(concurrent.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'dept', id: otherDept.id, name: '兼任部门', enabled: false },
        { type: 'dept', id: parentDept.id, name: '开启部门', enabled: true },
      ]);

      // 子部门成员不继承父部门开关
      const childMember = await createUserWith('childmember', { deptId: childDept.id });
      expect(childMember.dataPermissionRestricted).toBe(false);
      expect(childMember.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'dept', id: childDept.id, name: '子部门', enabled: false },
      ]);

      // 部门负责人若非本部门直属成员不自动纳入
      const leaderCandidate = await createUserWith('deptleader', { deptId: rootDeptId });
      const ledDept = await createDeptWith('负责人部门', {
        parentId: rootDeptId,
        dataPermission: true,
        leaderIds: [leaderCandidate.id],
      });
      const leaderDetail = await getUserDetailOrThrow(leaderCandidate.id);
      expect(leaderDetail.dataPermissionRestricted).toBe(false);
      expect(leaderDetail.dataPermissionSources.map((source) => source.name)).toEqual(['自身开关', '总部']);
      expect(leaderDetail.dataPermissionSources.some((source) => source.id === ledDept.id)).toBe(false);
    });

    test('已软删的角色与部门不计入生效判定与来源明细', async () => {
      const deletedRole = await createRoleWith('将软删角色', { dataPermission: true });
      const roleUser = await createUserWith('softroleuser', { deptId: rootDeptId, roleIds: [deletedRole.id] });
      expect(roleUser.dataPermissionRestricted).toBe(true);
      await executeSql('UPDATE `sys_role` SET `is_deleted` = 1 WHERE `id` = ?', [deletedRole.id]);

      const afterRoleDelete = await getUserDetailOrThrow(roleUser.id);
      expect(afterRoleDelete.dataPermissionRestricted).toBe(false);
      expect(afterRoleDelete.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'dept', id: rootDeptId, name: '总部', enabled: false },
      ]);

      const deletedDept = await createDeptWith('将软删部门', { parentId: rootDeptId, dataPermission: true });
      const deptUser = await createUserWith('softdeptuser', {
        deptIds: [rootDeptId, deletedDept.id],
        primaryDeptId: rootDeptId,
      });
      expect(deptUser.dataPermissionRestricted).toBe(true);
      await executeSql('UPDATE `sys_dept` SET `is_deleted` = 1 WHERE `id` = ?', [deletedDept.id]);

      const afterDeptDelete = await getUserDetailOrThrow(deptUser.id);
      expect(afterDeptDelete.dataPermissionRestricted).toBe(false);
      expect(afterDeptDelete.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'dept', id: rootDeptId, name: '总部', enabled: false },
      ]);
    });

    test('多来源组合：自身、多个角色与多个部门按并集判定并完整列出来源', async () => {
      const roleA = await createRoleWith('组合角色A', { dataPermission: true });
      const roleB = await createRoleWith('组合角色B');
      const deptOn = await createDeptWith('组合开启部门', { parentId: rootDeptId, dataPermission: true });
      const deptOff = await createDeptWith('组合关闭部门', { parentId: rootDeptId });
      const user = await createUserWith('combo', {
        deptIds: [deptOn.id, deptOff.id],
        primaryDeptId: deptOn.id,
        roleIds: [roleB.id, roleA.id],
        dataPermission: true,
      });
      expect(user.dataPermissionRestricted).toBe(true);
      expect(user.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: true },
        { type: 'role', id: roleA.id, name: '组合角色A', enabled: true },
        { type: 'role', id: roleB.id, name: '组合角色B', enabled: false },
        { type: 'dept', id: deptOn.id, name: '组合开启部门', enabled: true },
        { type: 'dept', id: deptOff.id, name: '组合关闭部门', enabled: false },
      ]);

      // 全部关闭后不受限，来源仍完整保留且均未开启
      await updateUser(user.id, { dataPermission: false });
      await updateRole(roleA.id, { dataPermission: false });
      await updateDept(deptOn.id, { dataPermission: false });
      const detail = await getUserDetailOrThrow(user.id);
      expect(detail.dataPermissionRestricted).toBe(false);
      expect(detail.dataPermissionSources).toHaveLength(5);
      expect(detail.dataPermissionSources.every((source) => source.enabled === false)).toBe(true);
    });

    test('admin 始终豁免：角色或部门开启且自身开关尝试开启仍不受限', async () => {
      const admin = (await listUsers()).find((user) => user.username === 'admin')!;
      const role = await createRoleWith('超管角色', { dataPermission: true });
      await updateUser(admin.id, { roleIds: [role.id], dataPermission: true });
      await updateDept(rootDeptId, { dataPermission: true });

      const detail = await getUserDetailOrThrow(admin.id);
      expect(detail.dataPermission).toBe(false);
      expect(detail.dataPermissionRestricted).toBe(false);
      expect(detail.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'role', id: role.id, name: '超管角色', enabled: true },
        { type: 'dept', id: rootDeptId, name: '总部', enabled: true },
      ]);
      const listed = (await listUsers()).find((user) => user.id === admin.id);
      expect(listed?.dataPermissionRestricted).toBe(false);
    });

    test('用户无任何部门关系行时沿用 sys_user.dept_id 回退口径', async () => {
      const legacyDept = await createDeptWith('旧部门回退', { parentId: rootDeptId, dataPermission: true });
      const user = await createUserWith('legacyfallback', { deptId: legacyDept.id });
      // 清空关系行，模拟旧库仅有 sys_user.dept_id、无部门关系明细
      await executeSql('DELETE FROM `sys_user_dept` WHERE `user_id` = ?', [user.id]);
      const detail = await getUserDetailOrThrow(user.id);
      expect(detail.dataPermissionRestricted).toBe(true);
      expect(detail.dataPermissionSources).toEqual([
        { type: 'self', id: null, name: '自身开关', enabled: false },
        { type: 'dept', id: legacyDept.id, name: '旧部门回退', enabled: true },
      ]);

      // 关闭部门开关后下一次请求即不受限
      await updateDept(legacyDept.id, { dataPermission: false });
      expect((await getUserDetailOrThrow(user.id)).dataPermissionRestricted).toBe(false);
    });
  });

  describe('回收站恢复保留数据权限开关（US11）', () => {
    test('用户、角色、部门开启 dataPermission 后软删并经回收站恢复，开关原值保持 true', async () => {
      const createdRole = await createRole({ name: '回收站数据权限角色', dataPermission: true });
      expect(createdRole.status).toBe(200);
      const roleId = createdRole.body.data.id as number;
      const createdUser = await createUser({ ...VALID_USER_BASE, username: 'dprecycle', dataPermission: true });
      expect(createdUser.status).toBe(200);
      const userId = createdUser.body.data.id as number;
      const createdDept = await createDept({
        name: '回收站数据权限部门',
        parentId: rootDeptId,
        dataPermission: true,
      });
      expect(createdDept.status).toBe(200);
      const deptId = createdDept.body.data.id as number;

      // 软删进入回收站：常规详情不再可读
      expect((await withAuth(app.httpRequest().delete(`/api/roles/${roleId}`))).status).toBe(200);
      expect((await withAuth(app.httpRequest().delete(`/api/users/${userId}`))).status).toBe(200);
      expect((await withAuth(app.httpRequest().delete(`/api/depts/${deptId}`))).status).toBe(200);
      expect((await getRole(roleId)).status).toBe(404);
      expect((await getUser(userId)).status).toBe(404);
      expect(findDept(await getDeptTree(), deptId)).toBeUndefined();

      // 经回收站恢复（admin 具备内置应用恢复按钮权限）
      expect((await withAuth(app.httpRequest().post(`/api/recycle/builtin/role/${roleId}/restore`))).status).toBe(200);
      expect((await withAuth(app.httpRequest().post(`/api/recycle/builtin/user/${userId}/restore`))).status).toBe(200);
      expect((await withAuth(app.httpRequest().post(`/api/recycle/builtin/dept/${deptId}/restore`))).status).toBe(200);

      // 恢复后开关保持恢复前的 true，详情/列表/部门树均可读回
      const restoredRole = await getRole(roleId);
      expect(restoredRole.status).toBe(200);
      expect(restoredRole.body.data.dataPermission).toBe(true);
      expect((await listRoles()).find((role) => role.id === roleId)?.dataPermission).toBe(true);
      const restoredUser = await getUser(userId);
      expect(restoredUser.status).toBe(200);
      expect(restoredUser.body.data.dataPermission).toBe(true);
      expect((await listUsers()).find((user) => user.id === userId)?.dataPermission).toBe(true);
      expect(findDept(await getDeptTree(), deptId)?.dataPermission).toBe(true);
    });
  });
});
