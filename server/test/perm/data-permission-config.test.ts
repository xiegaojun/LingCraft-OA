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

      const rows = await queryRows<{ data_permission: number }>(
        'SELECT data_permission FROM `sys_user` WHERE id = ?',
        [adminId],
      );
      expect(Number(rows[0].data_permission)).toBe(0);
      expect((await getUser(adminId)).body.data.dataPermission).toBe(false);
    });
  });
});
