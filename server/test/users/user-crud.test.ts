import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetOrgFixtures } from '../helpers/database.ts';

interface UserItemBody {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  status: 'enabled' | 'disabled';
  isBuiltin: boolean;
  isSuperAdmin: boolean;
}

interface UserListBody {
  list: UserItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface DeptTreeNodeBody {
  id: number;
  name: string;
  leaderId: number | null;
  leaderName: string | null;
  userCount: number;
  children: DeptTreeNodeBody[];
}

const VALID_USER = {
  username: 'zhangsan',
  name: '张三',
  password: 'zs-pass-123',
  phone: '13800000001',
  email: 'zhangsan@example.com',
};

describe('用户管理：用户 CRUD、搜索、启停、重置密码与 admin 保护（Seam A）', () => {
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
    await resetOrgFixtures();
    const tree = await getDeptTree();
    rootDeptId = tree[0].id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function getDeptTree(): Promise<DeptTreeNodeBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/depts/tree'));
    expect(res.status).toBe(200);
    return res.body.data as DeptTreeNodeBody[];
  }

  async function createDept(payload: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function getUsersPage(query = '?pageSize=100'): Promise<UserListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/users${query}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as UserListBody;
  }

  async function getUsers(keyword?: string): Promise<UserItemBody[]> {
    const sep = keyword === undefined ? '' : `&keyword=${encodeURIComponent(keyword)}`;
    return (await getUsersPage(`?pageSize=100${sep}`)).list;
  }

  async function batchDeleteUsers(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/users/batch-delete')).send({ ids });
  }

  async function createUser(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/users')).send(payload);
  }

  async function updateUser(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/users/${id}`)).send(payload);
  }

  async function deleteUser(id: number) {
    return withAuth(app.httpRequest().delete(`/api/users/${id}`));
  }

  async function resetPassword(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post(`/api/users/${id}/reset-password`)).send(payload);
  }

  async function login(username: string, password: string) {
    return app.httpRequest().post('/api/auth/login').send({ username, password });
  }

  describe('用户列表与搜索', () => {
    test('用户列表包含内置 admin（归属总部、不泄漏密码哈希），支持按账号/姓名/手机/邮箱搜索', async () => {
      const initial = await getUsers();
      expect(initial).toHaveLength(1);
      expect(initial[0]).toMatchObject({
        username: 'admin',
        name: '超级管理员',
        deptId: rootDeptId,
        deptName: '总部',
        status: 'enabled',
        isBuiltin: true,
        isSuperAdmin: true,
        phone: null,
        email: null,
      });
      expect(initial[0]).not.toHaveProperty('passwordHash');
      expect(JSON.stringify(initial[0])).not.toContain('$2a$');
      expect(JSON.stringify(initial[0])).not.toContain('$2b$');

      const rd = await createDept({ name: '研发部', parentId: rootDeptId });
      const created = await createUser({ ...VALID_USER, deptId: rd });
      expect(created.status).toBe(200);
      await createUser({
        username: 'lisi',
        name: '李四',
        password: 'ls-pass-123',
        phone: '13900000002',
        email: 'lisi@example.org',
        deptId: rootDeptId,
      });

      const all = await getUsers();
      // 默认按 createdAt 倒序（最新在前），同时间按 id 倒序兜底（ADR-0026）
      expect(all.map((user) => user.username)).toEqual(['lisi', 'zhangsan', 'admin']);
      expect(all.find((user) => user.username === 'zhangsan')).toMatchObject({
        name: '张三',
        phone: '13800000001',
        email: 'zhangsan@example.com',
        deptId: rd,
        deptName: '研发部',
        status: 'enabled',
        isBuiltin: false,
        isSuperAdmin: false,
      });

      // 关键字搜索：账号、姓名、手机、邮箱、部门名称，忽略首尾空白与大小写
      expect((await getUsers('zhang')).map((user) => user.username)).toEqual(['zhangsan']);
      expect((await getUsers('  李四  ')).map((user) => user.username)).toEqual(['lisi']);
      expect((await getUsers('1390000')).map((user) => user.username)).toEqual(['lisi']);
      expect((await getUsers('zhangsan@example')).map((user) => user.username)).toEqual(['zhangsan']);
      expect((await getUsers('研发部')).map((user) => user.username)).toEqual(['zhangsan']);
      expect(await getUsers('查无此人')).toHaveLength(0);
    });

    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片并返回过滤后 total', async () => {
      const defaults = await getUsersPage('');
      expect(defaults).toMatchObject({ total: 1, page: 1, pageSize: 10 });
      expect(defaults.list.map((user) => user.username)).toEqual(['admin']);

      for (let index = 1; index <= 11; index += 1) {
        const res = await createUser({
          username: `bulk${String(index).padStart(2, '0')}`,
          name: `批量用户${index}`,
          password: 'bulk-pass-1',
        });
        expect(res.status).toBe(200);
      }
      const all = await getUsersPage('?pageSize=100');
      expect(all.total).toBe(12);
      expect(all.list).toHaveLength(12);

      const first = await getUsersPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 12, page: 1, pageSize: 10 });
      expect(first.list.map((user) => user.id)).toEqual(all.list.slice(0, 10).map((user) => user.id));

      const second = await getUsersPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 12, page: 2, pageSize: 10 });
      expect(second.list.map((user) => user.id)).toEqual(all.list.slice(10, 20).map((user) => user.id));

      const filtered = await getUsersPage(`?keyword=${encodeURIComponent('批量用户')}&page=2&pageSize=10`);
      expect(filtered).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      // 默认最新在前：page 1 为 bulk11..bulk02，page 2 只剩最早的 bulk01
      expect(filtered.list.map((user) => user.username)).toEqual(['bulk01']);

      const beyond = await getUsersPage('?page=9&pageSize=10');
      expect(beyond).toMatchObject({ total: 12, page: 9, pageSize: 10 });
      expect(beyond.list).toEqual([]);

      for (const size of [10, 20, 50, 100]) {
        expect((await getUsersPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('分页参数非法返回 400 明确提示', async () => {
      for (const query of ['?pageSize=15', '?pageSize=0', '?pageSize=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/users${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '每页条数只能是 10/20/50/100', data: null });
      }
      for (const query of ['?page=0', '?page=-1', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/users${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '页码参数不正确', data: null });
      }
    });

    test('未登录访问用户接口返回 401 统一响应', async () => {
      const list = await app.httpRequest().get('/api/users');
      expect(list.status).toBe(401);
      expect(list.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });

      const create = await app.httpRequest().post('/api/users').send(VALID_USER);
      expect(create.status).toBe(401);

      const update = await app.httpRequest().put('/api/users/1').send({ name: 'x' });
      expect(update.status).toBe(401);

      const reset = await app.httpRequest().post('/api/users/1/reset-password').send({ password: 'abcdef' });
      expect(reset.status).toBe(401);

      const remove = await app.httpRequest().delete('/api/users/1');
      expect(remove.status).toBe(401);

      const batch = await app
        .httpRequest()
        .post('/api/users/batch-delete')
        .send({ ids: [1] });
      expect(batch.status).toBe(401);
    });

    test('用户/部门接口需对应系统菜单权限：未授权普通用户返回 403，登录即可的 /api/auth/me 仍可用', async () => {
      await createUser(VALID_USER);
      const loginRes = await login(VALID_USER.username, VALID_USER.password);
      const userToken = loginRes.body.data.token as string;

      const users = await app.httpRequest().get('/api/users').set('Authorization', `Bearer ${userToken}`);
      expect(users.status).toBe(403);
      expect(users.body.code).toBe(403);
      expect(users.body.data).toBeNull();

      const tree = await app.httpRequest().get('/api/depts/tree').set('Authorization', `Bearer ${userToken}`);
      expect(tree.status).toBe(403);
      expect(tree.body.code).toBe(403);

      // 登录即可的当前用户接口不受影响
      const me = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${userToken}`);
      expect(me.status).toBe(200);
      expect(me.body.data).toMatchObject({
        username: VALID_USER.username,
        menuIds: [],
        menuCodes: [],
        buttonCodes: [],
      });
    });
  });

  describe('新增用户', () => {
    test('新增用户：落库字段完整、默认启用，可用新账号密码登录（非超管）', async () => {
      const rd = await createDept({ name: '研发部', parentId: rootDeptId });

      const res = await createUser({ ...VALID_USER, deptId: rd });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const created = res.body.data as UserItemBody;
      expect(typeof created.id).toBe('number');
      expect(created).toMatchObject({
        username: 'zhangsan',
        name: '张三',
        phone: '13800000001',
        email: 'zhangsan@example.com',
        deptId: rd,
        deptName: '研发部',
        status: 'enabled',
        isBuiltin: false,
        isSuperAdmin: false,
      });
      expect(created).not.toHaveProperty('passwordHash');

      const listed = (await getUsers()).find((user) => user.id === created.id);
      expect(listed).toMatchObject({ username: 'zhangsan', deptName: '研发部', status: 'enabled' });

      // 新用户可登录，且不是超管
      const loginRes = await login('zhangsan', VALID_USER.password);
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.user).toMatchObject({ username: 'zhangsan', name: '张三', isSuperAdmin: false });

      // 可选字段缺省：无部门、无手机、无邮箱时可创建
      const minimal = await createUser({ username: 'minimal', name: '极简用户', password: 'min-pass-1' });
      expect(minimal.status).toBe(200);
      expect(minimal.body.data).toMatchObject({
        username: 'minimal',
        phone: null,
        email: null,
        deptId: null,
        deptName: null,
        status: 'enabled',
      });
    });

    test('新增用户校验：必填、密码长度、部门存在、邮箱格式、状态合法', async () => {
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { ...VALID_USER, username: '' }, message: '请输入账号' },
        { payload: { ...VALID_USER, username: '   ' }, message: '请输入账号' },
        { payload: { ...VALID_USER, username: 'a'.repeat(65) }, message: '账号不能超过 64 个字符' },
        { payload: { ...VALID_USER, username: 'zhang san' }, message: '账号不能包含空白字符' },
        { payload: { ...VALID_USER, name: '' }, message: '请输入姓名' },
        { payload: { ...VALID_USER, name: '  ' }, message: '请输入姓名' },
        { payload: { ...VALID_USER, name: '名'.repeat(65) }, message: '姓名不能超过 64 个字符' },
        { payload: { ...VALID_USER, password: '' }, message: '请输入密码' },
        { payload: { ...VALID_USER, password: '12345' }, message: '密码长度需为 6-64 个字符' },
        { payload: { ...VALID_USER, password: 'p'.repeat(65) }, message: '密码长度需为 6-64 个字符' },
        { payload: { ...VALID_USER, deptId: 999999 }, message: '部门不存在' },
        { payload: { ...VALID_USER, deptId: 'abc' }, message: '部门不存在' },
        { payload: { ...VALID_USER, email: 'not-an-email' }, message: '邮箱格式不正确' },
        { payload: { ...VALID_USER, email: `${'a'.repeat(120)}@example.com` }, message: '邮箱不能超过 128 个字符' },
        { payload: { ...VALID_USER, phone: '1'.repeat(33) }, message: '手机号不能超过 32 个字符' },
        { payload: { ...VALID_USER, status: 'frozen' }, message: '用户状态不合法' },
      ];

      for (const { payload, message } of cases) {
        const res = await createUser(payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(payload)).toBe(message);
      }

      expect((await getUsers()).map((user) => user.username)).toEqual(['admin']);
      // 校验失败时不得创建可登录的账号
      expect((await login(VALID_USER.username, VALID_USER.password)).status).toBe(401);
    });

    test('账号唯一：重复创建同名账号（含 admin）返回 400 明确报错', async () => {
      const first = await createUser(VALID_USER);
      expect(first.status).toBe(200);

      const duplicate = await createUser({ ...VALID_USER, name: '张三二号', email: 'other@example.com' });
      expect(duplicate.status).toBe(400);
      expect(duplicate.body).toEqual({ code: 400, message: '账号「zhangsan」已存在', data: null });

      const duplicateAdmin = await createUser({ ...VALID_USER, username: 'admin' });
      expect(duplicateAdmin.status).toBe(400);
      expect(duplicateAdmin.body).toEqual({ code: 400, message: '账号「admin」已存在', data: null });

      expect((await getUsers()).map((user) => user.username)).toEqual(['zhangsan', 'admin']);
    });
  });

  describe('编辑用户与启用/停用', () => {
    test('编辑用户：可修改账号、姓名、手机、邮箱与部门；账号仍保持全局唯一', async () => {
      const rd = await createDept({ name: '研发部', parentId: rootDeptId });
      const market = await createDept({ name: '市场部', parentId: rootDeptId });
      const created = (await createUser({ ...VALID_USER, deptId: rd })).body.data as UserItemBody;
      await createUser({ username: 'lisi', name: '李四', password: 'ls-pass-123' });

      const updated = await updateUser(created.id, {
        username: 'zhangsan2',
        name: '张三（改）',
        phone: '13700000003',
        email: 'zhangsan2@example.com',
        deptId: market,
      });
      expect(updated.status).toBe(200);
      expect(updated.body.code).toBe(0);
      expect(updated.body.data).toMatchObject({
        id: created.id,
        username: 'zhangsan2',
        name: '张三（改）',
        phone: '13700000003',
        email: 'zhangsan2@example.com',
        deptId: market,
        deptName: '市场部',
        status: 'enabled',
      });

      // 用新账号登录
      expect((await login('zhangsan2', VALID_USER.password)).status).toBe(200);
      expect((await login('zhangsan', VALID_USER.password)).status).toBe(401);

      // 改为他人已占用的账号被拒绝，原值不变
      const conflict = await updateUser(created.id, { username: 'lisi' });
      expect(conflict.status).toBe(400);
      expect(conflict.body).toEqual({ code: 400, message: '账号「lisi」已存在', data: null });

      // 保留自身账号允许
      const keepOwn = await updateUser(created.id, { username: 'zhangsan2', name: '张三三' });
      expect(keepOwn.status).toBe(200);
      expect(keepOwn.body.data).toMatchObject({ username: 'zhangsan2', name: '张三三' });

      // 清空部门与联系方式
      const cleared = await updateUser(created.id, { deptId: null, phone: null, email: '' });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toMatchObject({ deptId: null, deptName: null, phone: null, email: null });

      const listed = (await getUsers()).find((user) => user.id === created.id);
      expect(listed).toMatchObject({ username: 'zhangsan2', name: '张三三', deptId: null });

      // 不存在与参数非法
      const missing = await updateUser(999999, { name: '不存在' });
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '用户不存在', data: null });

      const invalidId = await updateUser('abc' as unknown as number, { name: '不存在' });
      expect(invalidId.status).toBe(404);
      expect(invalidId.body.code).toBe(404);

      const badDept = await updateUser(created.id, { deptId: 999999 });
      expect(badDept.status).toBe(400);
      expect(badDept.body.message).toBe('部门不存在');

      const badStatus = await updateUser(created.id, { status: 'frozen' });
      expect(badStatus.status).toBe(400);
      expect(badStatus.body.message).toBe('用户状态不合法');

      const badName = await updateUser(created.id, { name: '  ' });
      expect(badName.status).toBe(400);
      expect(badName.body.message).toBe('请输入姓名');
    });

    test('启用/停用：停用用户无法登录且已签发令牌失效；重新启用后可再次登录', async () => {
      const created = (await createUser(VALID_USER)).body.data as UserItemBody;
      const loginRes = await login(VALID_USER.username, VALID_USER.password);
      expect(loginRes.status).toBe(200);
      const userToken = loginRes.body.data.token as string;

      // 停用
      const disabled = await updateUser(created.id, { status: 'disabled' });
      expect(disabled.status).toBe(200);
      expect(disabled.body.data).toMatchObject({ id: created.id, status: 'disabled' });
      expect((await getUsers()).find((user) => user.id === created.id)?.status).toBe('disabled');

      // 停用后无法登录
      const rejectedLogin = await login(VALID_USER.username, VALID_USER.password);
      expect(rejectedLogin.status).toBe(403);
      expect(rejectedLogin.body).toEqual({ code: 403, message: '账号已停用，请联系管理员', data: null });

      // 停用前签发的令牌再访问受保护接口：401
      const meAfterDisable = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${userToken}`);
      expect(meAfterDisable.status).toBe(401);
      expect(meAfterDisable.body).toEqual({ code: 401, message: '账号已停用，请联系管理员', data: null });

      // 重新启用
      const enabled = await updateUser(created.id, { status: 'enabled' });
      expect(enabled.status).toBe(200);
      expect(enabled.body.data).toMatchObject({ id: created.id, status: 'enabled' });

      const relogin = await login(VALID_USER.username, VALID_USER.password);
      expect(relogin.status).toBe(200);
      expect(relogin.body.data.user).toMatchObject({ username: 'zhangsan' });
    });

    test('admin 保护：内置超管不可停用、不可修改账号，但可修改姓名等资料', async () => {
      const admin = (await getUsers('admin'))[0];
      expect(admin.username).toBe('admin');

      const disable = await updateUser(admin.id, { status: 'disabled' });
      expect(disable.status).toBe(400);
      expect(disable.body).toEqual({ code: 400, message: '内置超管 admin 不可停用', data: null });

      const rename = await updateUser(admin.id, { username: 'root' });
      expect(rename.status).toBe(400);
      expect(rename.body).toEqual({ code: 400, message: '内置超管 admin 不可修改账号', data: null });

      const after = (await getUsers('admin'))[0];
      expect(after).toMatchObject({ username: 'admin', status: 'enabled', isSuperAdmin: true, isBuiltin: true });
      expect((await login('admin', '123456')).status).toBe(200);

      // 修改 admin 的姓名与部门允许，并可还原
      const editProfile = await updateUser(admin.id, { name: '超级管理员（改）', deptId: null });
      expect(editProfile.status).toBe(200);
      expect(editProfile.body.data).toMatchObject({ username: 'admin', name: '超级管理员（改）', deptId: null });
      const restored = await updateUser(admin.id, { name: '超级管理员', deptId: rootDeptId });
      expect(restored.status).toBe(200);
      expect(restored.body.data).toMatchObject({ name: '超级管理员', deptId: rootDeptId, deptName: '总部' });
    });
  });

  describe('重置密码', () => {
    test('重置密码：旧密码失效、新密码可登录；校验必填与长度；不存在返回 404', async () => {
      const created = (await createUser(VALID_USER)).body.data as UserItemBody;

      const missing = await resetPassword(created.id, {});
      expect(missing.status).toBe(400);
      expect(missing.body.message).toBe('请输入密码');

      const tooShort = await resetPassword(created.id, { password: '12345' });
      expect(tooShort.status).toBe(400);
      expect(tooShort.body.message).toBe('密码长度需为 6-64 个字符');

      const notFound = await resetPassword(999999, { password: 'new-pass-123' });
      expect(notFound.status).toBe(404);
      expect(notFound.body).toEqual({ code: 404, message: '用户不存在', data: null });

      const reset = await resetPassword(created.id, { password: 'new-pass-123' });
      expect(reset.status).toBe(200);
      expect(reset.body).toEqual({ code: 0, message: 'ok', data: null });

      expect((await login(VALID_USER.username, VALID_USER.password)).status).toBe(401);
      const newLogin = await login(VALID_USER.username, 'new-pass-123');
      expect(newLogin.status).toBe(200);
      expect(newLogin.body.data.user).toMatchObject({ username: 'zhangsan' });
    });

    test('重置密码：允许重置 admin 密码（重置后可登录，随后还原）', async () => {
      const admin = (await getUsers('admin'))[0];

      const reset = await resetPassword(admin.id, { password: 'admin-new-123' });
      expect(reset.status).toBe(200);

      expect((await login('admin', '123456')).status).toBe(401);
      expect((await login('admin', 'admin-new-123')).status).toBe(200);

      const restore = await resetPassword(admin.id, { password: '123456' });
      expect(restore.status).toBe(200);
      expect((await login('admin', '123456')).status).toBe(200);
    });
  });

  describe('删除用户', () => {
    test('admin 不可删除：返回 400 明确错误，admin 仍存在且可登录', async () => {
      const admin = (await getUsers('admin'))[0];

      const res = await deleteUser(admin.id);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 400, message: '内置超管 admin 不可删除', data: null });

      expect((await getUsers()).map((user) => user.username)).toEqual(['admin']);
      expect((await login('admin', '123456')).status).toBe(200);
    });

    test('删除普通用户：从列表移除、已签发令牌失效；被删除用户不再作为部门负责人', async () => {
      const rd = await createDept({ name: '研发部', parentId: rootDeptId });
      const created = (await createUser({ ...VALID_USER, deptId: rd })).body.data as UserItemBody;
      const userToken = (await login(VALID_USER.username, VALID_USER.password)).body.data.token as string;

      // 指定为部门负责人
      const assigned = await withAuth(app.httpRequest().put(`/api/depts/${rd}`)).send({ leaderId: created.id });
      expect(assigned.status).toBe(200);
      expect(assigned.body.data).toMatchObject({ id: rd, leaderId: created.id, leaderName: '张三' });

      const removed = await deleteUser(created.id);
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ code: 0, message: 'ok', data: null });
      expect((await getUsers()).map((user) => user.username)).toEqual(['admin']);

      // 已删除用户的令牌失效
      const me = await app.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${userToken}`);
      expect(me.status).toBe(401);
      expect(me.body).toEqual({ code: 401, message: '登录凭证无效，请重新登录', data: null });

      // 部门负责人引用被清理
      const tree = await getDeptTree();
      const rdNode = tree[0].children.find((dept) => dept.id === rd)!;
      expect(rdNode).toMatchObject({ leaderId: null, leaderName: null, userCount: 0 });

      const again = await deleteUser(created.id);
      expect(again.status).toBe(404);
      expect(again.body).toEqual({ code: 404, message: '用户不存在', data: null });

      const invalidId = await deleteUser('abc' as unknown as number);
      expect(invalidId.status).toBe(404);
      expect(invalidId.body.code).toBe(404);
    });
  });

  describe('批量删除用户', () => {
    test('整批删除成功：删除多个普通用户（清理角色关联与部门负责人引用），返回 data: null', async () => {
      const rd = await createDept({ name: '研发部', parentId: rootDeptId });
      const first = (await createUser({ ...VALID_USER, deptId: rd })).body.data as UserItemBody;
      const second = (await createUser({ username: 'lisi', name: '李四', password: 'ls-pass-123' })).body
        .data as UserItemBody;
      const assigned = await withAuth(app.httpRequest().put(`/api/depts/${rd}`)).send({ leaderId: first.id });
      expect(assigned.status).toBe(200);

      const res = await batchDeleteUsers([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect((await getUsers()).map((user) => user.username)).toEqual(['admin']);
      expect((await getDeptTree())[0].children.find((dept) => dept.id === rd)).toMatchObject({
        leaderId: null,
        leaderName: null,
        userCount: 0,
      });
    });

    test('整批原子：包含 admin 时整批失败并返回「内置超管 admin 不可删除」，其他用户不被删除', async () => {
      const custom = (await createUser(VALID_USER)).body.data as UserItemBody;
      const admin = (await getUsers('admin'))[0];

      const res = await batchDeleteUsers([custom.id, admin.id]);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 400, message: '内置超管 admin 不可删除', data: null });

      expect((await getUsers()).map((user) => user.username)).toEqual(['zhangsan', 'admin']);
      expect((await login('admin', '123456')).status).toBe(200);
    });

    test('整批原子：包含不存在的用户时整批失败并指出缺失 ID，其他用户不被删除', async () => {
      const custom = (await createUser(VALID_USER)).body.data as UserItemBody;

      const res = await batchDeleteUsers([custom.id, 999999]);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: 404, message: '用户不存在（ID：999999）', data: null });

      expect((await getUsers()).map((user) => user.username)).toEqual(['zhangsan', 'admin']);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/users/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/users/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
      expect((await getUsers()).map((user) => user.username)).toEqual(['admin']);
    });
  });
});
