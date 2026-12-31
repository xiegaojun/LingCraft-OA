import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface DeptBody {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  leaderId: number | null;
  leaderName: string | null;
  leaderIds: number[];
  leaderNames: string[];
  userCount: number;
}

interface DeptTreeNodeBody extends DeptBody {
  children: DeptTreeNodeBody[];
}

describe('组织架构：多负责人与拖拽移动（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;
  let userA: number;
  let userB: number;
  let userC: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    const tree = await getDeptTree();
    rootDeptId = tree[0].id;
    userA = await createUser('leaders_a', '甲');
    userB = await createUser('leaders_b', '乙');
    userC = await createUser('leaders_c', '丙');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createUser(username: string, name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({ username, name, password: 'pass-123456' });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function getDeptTree(): Promise<DeptTreeNodeBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/depts/tree'));
    expect(res.status).toBe(200);
    return res.body.data as DeptTreeNodeBody[];
  }

  async function createDept(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/depts')).send(payload);
  }

  async function updateDept(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/depts/${id}`)).send(payload);
  }

  async function moveDept(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post(`/api/depts/${id}/move`)).send(payload);
  }

  function childNames(nodes: DeptTreeNodeBody[]): string[] {
    return nodes.map((node) => node.name);
  }

  describe('多负责人', () => {
    test('部门可设置多名负责人：响应 leaderIds/leaderNames 与旧 leaderId/leaderName 兼容，持久化部门-负责人关系', async () => {
      const created = await createDept({ name: '研发部', parentId: rootDeptId, leaderIds: [userB, userA] });
      expect(created.status).toBe(200);
      const dept = created.body.data as DeptBody;
      expect(dept.leaderIds).toEqual([userA, userB]);
      expect(dept.leaderNames).toEqual(['甲', '乙']);
      expect(dept.leaderId).toBe(userA);
      expect(dept.leaderName).toBe('甲');

      const rows = await queryRows<{ user_id: number }>(
        'SELECT user_id FROM sys_dept_leader WHERE dept_id = ? ORDER BY user_id ASC',
        [dept.id],
      );
      expect(rows.map((row) => Number(row.user_id))).toEqual([userA, userB]);

      // 部门树节点同样返回多负责人（去重，忽略重复 id）
      const tree = await getDeptTree();
      const node = tree[0].children.find((item) => item.id === dept.id)!;
      expect(node).toMatchObject({
        leaderIds: [userA, userB],
        leaderNames: ['甲', '乙'],
        leaderId: userA,
        leaderName: '甲',
      });

      // 编辑：整体替换负责人集合；空数组清空负责人
      const replaced = await updateDept(dept.id, { leaderIds: [userC] });
      expect(replaced.status).toBe(200);
      expect(replaced.body.data).toMatchObject({
        leaderIds: [userC],
        leaderNames: ['丙'],
        leaderId: userC,
        leaderName: '丙',
      });
      const cleared = await updateDept(dept.id, { leaderIds: [] });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toMatchObject({
        leaderIds: [],
        leaderNames: [],
        leaderId: null,
        leaderName: null,
      });
      expect(await queryRows('SELECT id FROM sys_dept_leader WHERE dept_id = ?', [dept.id])).toHaveLength(0);

      // 旧 leaderId 入参兼容
      const legacy = await updateDept(dept.id, { leaderId: userB });
      expect(legacy.status).toBe(200);
      expect(legacy.body.data).toMatchObject({ leaderIds: [userB], leaderNames: ['乙'], leaderId: userB });
      const legacyClear = await updateDept(dept.id, { leaderId: null });
      expect(legacyClear.status).toBe(200);
      expect(legacyClear.body.data).toMatchObject({ leaderIds: [], leaderNames: [], leaderId: null });
    });

    test('负责人校验：不存在的用户返回 400「负责人不存在」；非法格式返回 400', async () => {
      for (const payload of [{ leaderIds: [999999] }, { leaderIds: [userA, 999999] }]) {
        const res = await createDept({ name: '研发部', leaderIds: payload.leaderIds });
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.message).toBe('负责人不存在');
      }
      for (const leaderIds of ['x', [0], ['abc']]) {
        const res = await createDept({ name: '研发部', leaderIds });
        expect(res.status, JSON.stringify(leaderIds)).toBe(400);
      }
      const created = (await createDept({ name: '研发部' })).body.data as DeptBody;
      const badUpdate = await updateDept(created.id, { leaderIds: [999999] });
      expect(badUpdate.status).toBe(400);
      expect(badUpdate.body.message).toBe('负责人不存在');
    });

    test('删除某位负责人不删除部门：仅移除该用户；删除首位负责人后旧 leaderId 同步为剩余首位', async () => {
      const dept = (await createDept({ name: '研发部', parentId: rootDeptId, leaderIds: [userA, userB] })).body
        .data as DeptBody;

      const removed = await withAuth(app.httpRequest().delete(`/api/users/${userA}`));
      expect(removed.status).toBe(200);
      const tree = await getDeptTree();
      const node = tree[0].children.find((item) => item.id === dept.id)!;
      expect(node.leaderIds).toEqual([userB]);
      expect(node.leaderNames).toEqual(['乙']);
      expect(node.leaderId).toBe(userB);
      expect(node.leaderName).toBe('乙');

      // 删除部门（软删进入回收站）保留负责人关系，恢复时可原样还原
      await updateDept(dept.id, { leaderIds: [userB] });
      const removedDept = await withAuth(app.httpRequest().delete(`/api/depts/${dept.id}`));
      expect(removedDept.status).toBe(200);
      expect(await queryRows('SELECT id FROM sys_dept_leader WHERE dept_id = ?', [dept.id])).toHaveLength(1);
      const deletedDept = await queryRows<Record<string, unknown>>('SELECT is_deleted FROM sys_dept WHERE id = ?', [
        dept.id,
      ]);
      expect(Number(deletedDept[0].is_deleted)).toBe(1);
    });
  });

  describe('拖拽移动部门', () => {
    test('拖到节点上：成为其子部门并排在末尾', async () => {
      const rd = (await createDept({ name: '研发部', parentId: rootDeptId, sort: 20 })).body.data as DeptBody;
      const fe = (await createDept({ name: '前端组', parentId: rd.id, sort: 10 })).body.data as DeptBody;
      const market = (await createDept({ name: '市场部', parentId: rootDeptId, sort: 30 })).body.data as DeptBody;

      const moved = await moveDept(market.id, { parentId: rd.id });
      expect(moved.status).toBe(200);
      expect(moved.body.data).toMatchObject({ id: market.id, parentId: rd.id });
      const tree = await getDeptTree();
      const rdNode = tree[0].children.find((node) => node.id === rd.id)!;
      expect(childNames(rdNode.children)).toEqual(['前端组', '市场部']);
      expect(rdNode.children[1].sort).toBeGreaterThan(rdNode.children[0].sort);
      expect(fe.parentId).toBe(rd.id);
    });

    test('拖到节点间隙：同级排序更新 sort 并按新顺序返回树', async () => {
      const a = (await createDept({ name: '甲部', parentId: rootDeptId, sort: 10 })).body.data as DeptBody;
      const b = (await createDept({ name: '乙部', parentId: rootDeptId, sort: 20 })).body.data as DeptBody;
      const c = (await createDept({ name: '丙部', parentId: rootDeptId, sort: 30 })).body.data as DeptBody;

      // 把甲部移动到末尾（同级排序）
      const moved = await moveDept(a.id, { parentId: rootDeptId, position: 2 });
      expect(moved.status).toBe(200);
      let tree = await getDeptTree();
      expect(childNames(tree[0].children)).toEqual(['乙部', '丙部', '甲部']);

      // 把甲部移到最前
      const first = await moveDept(a.id, { parentId: rootDeptId, position: 0 });
      expect(first.status).toBe(200);
      tree = await getDeptTree();
      expect(childNames(tree[0].children)).toEqual(['甲部', '乙部', '丙部']);
      const sorts = tree[0].children.map((node) => node.sort);
      expect(sorts[0]).toBeLessThan(sorts[1]);
      expect(sorts[1]).toBeLessThan(sorts[2]);
      expect(typeof b.id).toBe('number');
      expect(typeof c.id).toBe('number');

      // 跨父级移动到指定位置：乙部移到甲部与丙部之间（父级不变，同父级首位）
      const rd = (await createDept({ name: '研发部', parentId: rootDeptId, sort: 40 })).body.data as DeptBody;
      const grp1 = (await createDept({ name: '一组', parentId: rd.id, sort: 10 })).body.data as DeptBody;
      await createDept({ name: '二组', parentId: rd.id, sort: 20 });
      const cross = await moveDept(grp1.id, { parentId: rootDeptId, position: 1 });
      expect(cross.status).toBe(200);
      tree = await getDeptTree();
      expect(childNames(tree[0].children)).toEqual(['甲部', '一组', '乙部', '丙部', '研发部']);
    });

    test('禁止拖入自身或下级部门：返回 400 明确提示且部门结构不变', async () => {
      const rd = (await createDept({ name: '研发部', parentId: rootDeptId })).body.data as DeptBody;
      const fe = (await createDept({ name: '前端组', parentId: rd.id })).body.data as DeptBody;

      const intoSelf = await moveDept(rd.id, { parentId: rd.id });
      expect(intoSelf.status).toBe(400);
      expect(intoSelf.body.message).toBe('非法的上级部门：不能将部门设置为自己的上级');

      const intoChild = await moveDept(rd.id, { parentId: fe.id });
      expect(intoChild.status).toBe(400);
      expect(intoChild.body.message).toBe('非法的上级部门：不能将部门移动到其下级部门');

      const tree = await getDeptTree();
      expect(tree[0].children.find((node) => node.id === rd.id)?.parentId).toBe(rootDeptId);
    });

    test('移动到顶级（parentId=null）与入参校验', async () => {
      const rd = (await createDept({ name: '研发部', parentId: rootDeptId })).body.data as DeptBody;

      const movedRoot = await moveDept(rd.id, { parentId: null });
      expect(movedRoot.status).toBe(200);
      expect(movedRoot.body.data).toMatchObject({ id: rd.id, parentId: null });
      const tree = await getDeptTree();
      expect(tree.map((node) => node.name)).toContain('研发部');

      for (const body of [{ parentId: 'abc' }, { parentId: 0 }, {}]) {
        const res = await moveDept(rd.id, body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
      const missingParent = await moveDept(rd.id, { parentId: 999999 });
      expect(missingParent.status).toBe(400);
      expect(missingParent.body.message).toBe('上级部门不存在');
      const badPosition = await moveDept(rd.id, { parentId: null, position: -1 });
      expect(badPosition.status).toBe(400);
      expect(badPosition.body.message).toBe('排序位置不合法');
      const missingDept = await moveDept(999999, { parentId: null });
      expect(missingDept.status).toBe(404);
    });
  });
});
