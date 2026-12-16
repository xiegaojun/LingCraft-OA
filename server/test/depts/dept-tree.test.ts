import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetOrgFixtures } from '../helpers/database.ts';

interface DeptItemBody {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  leaderId: number | null;
  leaderName: string | null;
  userCount: number;
}

interface DeptTreeNodeBody extends DeptItemBody {
  children: DeptTreeNodeBody[];
}

describe('组织架构：部门树 CRUD、非法上级与删除保护（Seam A）', () => {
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
    await resetOrgFixtures();
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function getDeptTree(): Promise<DeptTreeNodeBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/depts/tree'));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DeptTreeNodeBody[];
  }

  async function createDept(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/depts')).send(payload);
  }

  async function updateDept(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/depts/${id}`)).send(payload);
  }

  async function deleteDept(id: number) {
    return withAuth(app.httpRequest().delete(`/api/depts/${id}`));
  }

  describe('默认部门与部门树', () => {
    test('空库启动种子默认部门「总部」；GET /api/depts/tree 返回部门树（admin 归属总部）', async () => {
      const tree = await getDeptTree();

      expect(tree).toHaveLength(1);
      expect(tree[0]).toMatchObject({
        name: '总部',
        parentId: null,
        sort: 10,
        leaderId: null,
        leaderName: null,
        userCount: 1,
        children: [],
      });
      expect(typeof tree[0].id).toBe('number');
    });

    test('未登录访问部门接口返回 401 统一响应', async () => {
      const tree = await app.httpRequest().get('/api/depts/tree');
      expect(tree.status).toBe(401);
      expect(tree.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });

      const create = await app.httpRequest().post('/api/depts').send({ name: '研发部' });
      expect(create.status).toBe(401);

      const update = await app.httpRequest().put('/api/depts/1').send({ name: '研发部' });
      expect(update.status).toBe(401);

      const remove = await app.httpRequest().delete('/api/depts/1');
      expect(remove.status).toBe(401);
    });
  });

  describe('新增部门', () => {
    test('新增多级部门树：支持指定上级、排序、负责人，树按排序值升序返回', async () => {
      const [root] = await getDeptTree();

      const rd = await createDept({ name: '研发部', parentId: root.id, sort: 20 });
      expect(rd.status).toBe(200);
      expect(rd.body.code).toBe(0);
      expect(rd.body.data).toMatchObject({
        name: '研发部',
        parentId: root.id,
        sort: 20,
        leaderId: null,
        leaderName: null,
        userCount: 0,
      });
      const rdId = rd.body.data.id as number;

      const market = await createDept({ name: '市场部', parentId: root.id, sort: 10 });
      expect(market.status).toBe(200);
      const marketId = market.body.data.id as number;

      const fe = await createDept({ name: '前端组', parentId: rdId, sort: 10 });
      expect(fe.status).toBe(200);
      const feId = fe.body.data.id as number;

      const tree = await getDeptTree();
      expect(tree).toHaveLength(1);
      expect(tree[0].name).toBe('总部');
      // 市场部(10) 排在 研发部(20) 之前
      expect(tree[0].children.map((dept) => dept.name)).toEqual(['市场部', '研发部']);
      const rdNode = tree[0].children.find((dept) => dept.id === rdId)!;
      expect(rdNode.children.map((dept) => dept.name)).toEqual(['前端组']);
      expect(rdNode.children[0]).toMatchObject({ id: feId, parentId: rdId, sort: 10, children: [] });
      expect(tree[0].children.find((dept) => dept.id === marketId)).toMatchObject({ children: [] });
    });

    test('新增部门校验：名称必填、上级部门须存在、负责人须存在、排序须为整数', async () => {
      const [root] = await getDeptTree();
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { name: '   ' }, message: '请输入部门名称' },
        { payload: {}, message: '请输入部门名称' },
        { payload: { name: 'a'.repeat(65) }, message: '部门名称不能超过 64 个字符' },
        { payload: { name: '研发部', parentId: 999999 }, message: '上级部门不存在' },
        { payload: { name: '研发部', parentId: 'abc' }, message: '非法的上级部门' },
        { payload: { name: '研发部', parentId: 0 }, message: '非法的上级部门' },
        { payload: { name: '研发部', parentId: root.id, leaderId: 999999 }, message: '负责人不存在' },
        { payload: { name: '研发部', leaderId: 'abc' }, message: '负责人不存在' },
        { payload: { name: '研发部', sort: 'abc' }, message: '排序必须是整数' },
        { payload: { name: '研发部', sort: 1.5 }, message: '排序必须是整数' },
      ];

      for (const { payload, message } of cases) {
        const res = await createDept(payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(payload)).toBe(message);
      }

      const tree = await getDeptTree();
      expect(tree).toHaveLength(1);
      expect(tree[0].children).toHaveLength(0);
    });
  });

  describe('编辑部门', () => {
    test('编辑部门：修改名称/排序/负责人（返回负责人姓名与直属用户数），并支持调整上级', async () => {
      const [root] = await getDeptTree();
      const rd = (await createDept({ name: '研发部', parentId: root.id, sort: 20 })).body.data as DeptItemBody;
      const market = (await createDept({ name: '市场部', parentId: root.id, sort: 10 })).body.data as DeptItemBody;
      const fe = (await createDept({ name: '前端组', parentId: rd.id, sort: 10 })).body.data as DeptItemBody;

      // 夹具：创建一名用户作为负责人（通过用户管理接口创建）
      const leaderRes = await withAuth(app.httpRequest().post('/api/users')).send({
        username: 'zhangsan',
        name: '张三',
        password: '123456',
        deptId: rd.id,
      });
      expect(leaderRes.status).toBe(200);
      const leaderId = leaderRes.body.data.id as number;

      const updated = await updateDept(rd.id, { name: '研发中心', sort: 5, leaderId });
      expect(updated.status).toBe(200);
      expect(updated.body.code).toBe(0);
      expect(updated.body.data).toMatchObject({
        id: rd.id,
        name: '研发中心',
        parentId: root.id,
        sort: 5,
        leaderId,
        leaderName: '张三',
        userCount: 1,
      });

      // 调整上级：把前端组从研发中心移到市场部
      const moved = await updateDept(fe.id, { parentId: market.id });
      expect(moved.status).toBe(200);
      expect(moved.body.data).toMatchObject({ id: fe.id, name: '前端组', parentId: market.id, sort: 10 });

      const tree = await getDeptTree();
      // 研发中心(5) 现在排在 市场部(10) 之前
      expect(tree[0].children.map((dept) => dept.name)).toEqual(['研发中心', '市场部']);
      const rdNode = tree[0].children.find((dept) => dept.id === rd.id)!;
      expect(rdNode).toMatchObject({ leaderId, leaderName: '张三', userCount: 1 });
      expect(rdNode.children).toHaveLength(0);
      const marketNode = tree[0].children.find((dept) => dept.id === market.id)!;
      expect(marketNode.children.map((dept) => dept.id)).toEqual([fe.id]);

      // 清空负责人与上级：parentId=null 变为根部门，leaderId=null 清除负责人
      const cleared = await updateDept(rd.id, { parentId: null, leaderId: null });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toMatchObject({ id: rd.id, parentId: null, leaderId: null, leaderName: null });
      const afterClear = await getDeptTree();
      expect(afterClear.map((dept) => dept.name)).toEqual(['研发中心', '总部']);
    });

    test('调整上级时防止成环：不能选择自身或自身的下级部门作为上级', async () => {
      const [root] = await getDeptTree();
      const a = (await createDept({ name: 'A部', parentId: root.id })).body.data as DeptItemBody;
      const b = (await createDept({ name: 'B部', parentId: a.id })).body.data as DeptItemBody;
      const c = (await createDept({ name: 'C组', parentId: b.id })).body.data as DeptItemBody;

      const self = await updateDept(a.id, { parentId: a.id });
      expect(self.status).toBe(400);
      expect(self.body.code).toBe(400);
      expect(self.body.data).toBeNull();
      expect(self.body.message).toBe('非法的上级部门：不能将部门设置为自己的上级');

      const directChild = await updateDept(a.id, { parentId: b.id });
      expect(directChild.status).toBe(400);
      expect(directChild.body.message).toBe('非法的上级部门：不能将部门移动到其下级部门');

      const deepDescendant = await updateDept(a.id, { parentId: c.id });
      expect(deepDescendant.status).toBe(400);
      expect(deepDescendant.body.message).toBe('非法的上级部门：不能将部门移动到其下级部门');

      const missingParent = await updateDept(b.id, { parentId: 999999 });
      expect(missingParent.status).toBe(400);
      expect(missingParent.body.message).toBe('上级部门不存在');

      // 被拒绝的调整不得落库
      const tree = await getDeptTree();
      const aNode = tree[0].children.find((dept) => dept.id === a.id)!;
      expect(aNode.parentId).toBe(root.id);
      expect(aNode.children.map((dept) => dept.id)).toEqual([b.id]);
      expect(aNode.children[0].children.map((dept) => dept.id)).toEqual([c.id]);
    });

    test('编辑不存在的部门返回 404；非法参数返回 400', async () => {
      const missing = await updateDept(999999, { name: '不存在' });
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '部门不存在', data: null });

      const invalidId = await updateDept('abc' as unknown as number, { name: '不存在' });
      expect(invalidId.status).toBe(404);
      expect(invalidId.body.code).toBe(404);

      const [root] = await getDeptTree();
      const blankName = await updateDept(root.id, { name: '  ' });
      expect(blankName.status).toBe(400);
      expect(blankName.body.message).toBe('请输入部门名称');

      const badSort = await updateDept(root.id, { sort: 'abc' });
      expect(badSort.status).toBe(400);
      expect(badSort.body.message).toBe('排序必须是整数');

      // 未传任何可修改字段时原样返回
      const unchanged = await updateDept(root.id, {});
      expect(unchanged.status).toBe(200);
      expect(unchanged.body.data).toMatchObject({ id: root.id, name: '总部' });
    });
  });

  describe('删除部门', () => {
    test('删除保护：存在子部门或用户时拒绝删除并给出明确提示', async () => {
      const [root] = await getDeptTree();
      const rd = (await createDept({ name: '研发部', parentId: root.id })).body.data as DeptItemBody;
      const fe = (await createDept({ name: '前端组', parentId: rd.id })).body.data as DeptItemBody;
      const market = (await createDept({ name: '市场部', parentId: root.id })).body.data as DeptItemBody;

      const hasChild = await deleteDept(rd.id);
      expect(hasChild.status).toBe(400);
      expect(hasChild.body).toEqual({ code: 400, message: '该部门下存在子部门，无法删除', data: null });

      const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
        username: 'lisi',
        name: '李四',
        password: '123456',
        deptId: market.id,
      });
      expect(userRes.status).toBe(200);

      const hasUser = await deleteDept(market.id);
      expect(hasUser.status).toBe(400);
      expect(hasUser.body).toEqual({ code: 400, message: '该部门下存在用户，无法删除', data: null });

      const tree = await getDeptTree();
      const rootNode = tree[0];
      expect(rootNode.children.map((dept) => dept.id)).toEqual([rd.id, market.id]);
      expect(rootNode.children.find((dept) => dept.id === fe.id)).toBeUndefined();

      // 删除空部门（前端组）成功，并从树中移除
      const removed = await deleteDept(fe.id);
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ code: 0, message: 'ok', data: null });
      const afterRemove = await getDeptTree();
      expect(afterRemove[0].children.find((dept) => dept.id === rd.id)?.children).toHaveLength(0);

      // 用户从市场部移走后即可删除市场部
      const users = await withAuth(app.httpRequest().get('/api/users?keyword=lisi'));
      const lisiId = users.body.data[0].id as number;
      const moved = await updateDept(rd.id, {});
      expect(moved.status).toBe(200);
      const reassigned = await withAuth(app.httpRequest().put(`/api/users/${lisiId}`)).send({ deptId: null });
      expect(reassigned.status).toBe(200);
      const removedMarket = await deleteDept(market.id);
      expect(removedMarket.status).toBe(200);
    });

    test('删除不存在的部门返回 404', async () => {
      const missing = await deleteDept(999999);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '部门不存在', data: null });

      const invalidId = await deleteDept('abc' as unknown as number);
      expect(invalidId.status).toBe(404);
      expect(invalidId.body.code).toBe(404);
    });
  });
});
