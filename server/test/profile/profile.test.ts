import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetOrgFixtures, resetRbacFixtures } from '../helpers/database.ts';

interface ProfileBody {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  idCard: string | null;
  deptId: number | null;
  deptName: string | null;
  isSuperAdmin: boolean;
  avatarUrl: string | null;
}

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  sort: number;
}

interface RoleItemBody {
  id: number;
  name: string;
}

interface UserItemBody {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  roleIds: number[];
}

const VALID_PASSWORD = 'alice-pass-1';
const NEW_PASSWORD = 'alice-pass-2';
const VALID_ID_CARD = '11010519491231002X';

describe('个人中心：本人资料、修改密码、越权防护与菜单权限（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let profileMenuId: number;
  let userManageMenuId: number;
  let rootDeptId: number;
  let profileButtons: { saveProfile: number; changePassword: number };

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetOrgFixtures();
    await resetRbacFixtures();
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    profileMenuId = menus.find((menu) => menu.code === 'profile')!.id;
    userManageMenuId = menus.find((menu) => menu.code === 'user-manage')!.id;
    const treeRes = await withAuth(app.httpRequest().get('/api/depts/tree'));
    expect(treeRes.status).toBe(200);
    rootDeptId = treeRes.body.data[0].id as number;
    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const grantTree = (
      grantRes.body.data as {
        tree: Array<{ code: string | null; children: Array<{ code: string; configId: number }> }>;
      }
    ).tree;
    const profileNode = grantTree.find((node) => node.code === 'profile')!;
    const configId = (action: string): number =>
      profileNode.children.find((child) => child.code === `menu:${profileMenuId}:${action}`)!.configId;
    profileButtons = { saveProfile: configId('saveProfile'), changePassword: configId('changePassword') };
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createDept(name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId: rootDeptId });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createRole(payload: Record<string, unknown>): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function createUser(payload: Record<string, unknown>): Promise<UserItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as UserItemBody;
  }

  async function fetchMine(token: string): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/mine'), token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as MenuItemBody[];
  }

  function getProfile(token: string) {
    return withAuth(app.httpRequest().get('/api/profile'), token);
  }

  function updateProfile(token: string, payload: unknown) {
    return withAuth(app.httpRequest().put('/api/profile'), token).send(payload as object);
  }

  function changePassword(token: string, payload: unknown) {
    return withAuth(app.httpRequest().put('/api/profile/password'), token).send(payload as object);
  }

  function loginRequest(username: string, password: string) {
    return app.httpRequest().post('/api/auth/login').send({ username, password });
  }

  /** 夹具：研发部 + 仅拥有「个人中心」菜单权限及固定按钮权限的角色 + 用户 alice（含手机/邮箱/部门） */
  async function seedAlice() {
    const deptId = await createDept('研发部');
    const role = await createRole({
      name: '普通员工',
      menuIds: [profileMenuId],
      buttonConfigIds: [profileButtons.saveProfile, profileButtons.changePassword],
    });
    const user = await createUser({
      username: 'alice',
      name: '爱丽丝',
      password: VALID_PASSWORD,
      phone: '13800000001',
      email: 'alice@example.com',
      deptId,
      roleIds: [role.id],
    });
    const login = await loginAs(app, 'alice', VALID_PASSWORD);
    return { deptId, role, user, token: login.token };
  }

  test('有个人中心菜单权限的用户可见该菜单并读取本人资料（含所属部门，不含密码哈希）；admin 亦可读取本人资料', async () => {
    const { deptId, user, token } = await seedAlice();

    // 菜单权限过滤：有「个人中心」菜单权限 → 桌面可见该菜单
    const mine = await fetchMine(token);
    expect(mine.map((menu) => menu.code)).toEqual(['profile']);
    expect(mine[0]).toMatchObject({ id: profileMenuId, name: '个人中心' });

    const res = await getProfile(token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toEqual({
      id: user.id,
      username: 'alice',
      name: '爱丽丝',
      phone: '13800000001',
      email: 'alice@example.com',
      idCard: null,
      deptId,
      deptName: '研发部',
      deptIds: [deptId],
      primaryDeptId: deptId,
      deptNames: ['研发部'],
      isSuperAdmin: false,
      avatarUrl: null,
    });
    // 不泄漏密码哈希
    expect(JSON.stringify(res.body.data)).not.toContain('$2');

    // admin（超管绕过权限校验）读取本人资料：归属种子部门「总部」
    const adminRes = await getProfile(adminToken);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data).toMatchObject({
      username: 'admin',
      name: '超级管理员',
      phone: null,
      email: null,
      deptId: rootDeptId,
      deptName: '总部',
      isSuperAdmin: true,
    });
    expect(JSON.stringify(adminRes.body.data)).not.toContain('$2');
  });

  test('个人中心菜单图标受菜单权限控制，接口仅需登录且只能操作本人；写接口需固定按钮权限；未登录返回 401', async () => {
    // 仅有「用户管理」菜单权限的用户：桌面看不到个人中心，读接口仅需登录；写接口缺固定按钮权限 403
    const role = await createRole({ name: '用户管理员', menuIds: [userManageMenuId] });
    await createUser({ username: 'bob', name: '鲍勃', password: 'bob-pass-1', roleIds: [role.id] });
    const bobToken = (await loginAs(app, 'bob', 'bob-pass-1')).token;
    const bobMine = await fetchMine(bobToken);
    expect(bobMine.map((menu) => menu.code)).toEqual(['user-manage']);
    expect(bobMine.some((menu) => menu.code === 'profile')).toBe(false);

    const bobProfile = await getProfile(bobToken);
    expect(bobProfile.status).toBe(200);
    expect(bobProfile.body.data).toMatchObject({ username: 'bob', name: '鲍勃', isSuperAdmin: false });
    const deniedProfile = await updateProfile(bobToken, { name: '鲍勃本人修改' });
    expect(deniedProfile.status).toBe(403);
    expect(deniedProfile.body.message).toContain(`menu:${profileMenuId}:saveProfile`);
    const deniedPassword = await changePassword(bobToken, { oldPassword: 'bob-pass-1', newPassword: 'bob-pass-2' });
    expect(deniedPassword.status).toBe(403);
    expect(deniedPassword.body.message).toContain(`menu:${profileMenuId}:changePassword`);

    // 授予个人中心固定按钮（无需个人中心菜单权限）：仅能操作本人
    const granted = await withAuth(app.httpRequest().put(`/api/roles/${role.id}`)).send({
      buttonConfigIds: [profileButtons.saveProfile, profileButtons.changePassword],
    });
    expect(granted.status).toBe(200);
    expect((await updateProfile(bobToken, { name: '鲍勃本人修改' })).status).toBe(200);
    expect((await changePassword(bobToken, { oldPassword: 'bob-pass-1', newPassword: 'bob-pass-2' })).status).toBe(200);
    await loginAs(app, 'bob', 'bob-pass-2');

    // 未分配任何角色的普通用户：桌面无图标，读接口仅需登录；写接口无按钮权限 403
    await createUser({ username: 'carol', name: '卡罗尔', password: 'carol-pass-1' });
    const carolToken = (await loginAs(app, 'carol', 'carol-pass-1')).token;
    expect(await fetchMine(carolToken)).toEqual([]);
    const carolProfile = await getProfile(carolToken);
    expect(carolProfile.status).toBe(200);
    expect(carolProfile.body.data).toMatchObject({ username: 'carol', name: '卡罗尔' });
    const carolUpdate = await updateProfile(carolToken, { name: '卡罗尔自改' });
    expect(carolUpdate.status).toBe(403);
    expect(carolUpdate.body.message).toContain(`menu:${profileMenuId}:saveProfile`);

    // 未登录访问个人中心接口返回 401
    const anon = await app.httpRequest().get('/api/profile');
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });
  });

  test('修改本人资料：保存姓名/手机/邮箱并持久化（重新获取、/api/auth/me 与用户列表一致）；清空手机/邮箱保存为 null', async () => {
    const { deptId, user, token } = await seedAlice();

    const res = await updateProfile(token, {
      name: ' 爱丽丝（改） ',
      phone: '13900000002',
      email: 'alice.new@example.com',
    });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toEqual({
      id: user.id,
      username: 'alice',
      name: '爱丽丝（改）',
      phone: '13900000002',
      email: 'alice.new@example.com',
      idCard: null,
      deptId,
      deptName: '研发部',
      deptIds: [deptId],
      primaryDeptId: deptId,
      deptNames: ['研发部'],
      isSuperAdmin: false,
      avatarUrl: null,
    });

    // 重新获取（模拟刷新页面/重新打开窗口）仍为已保存的资料
    const again = await getProfile(token);
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual(res.body.data);

    // /api/auth/me 与用户管理列表同步反映新资料
    const me = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ name: '爱丽丝（改）' });
    const list = await withAuth(app.httpRequest().get('/api/users?keyword=alice'));
    expect(list.status).toBe(200);
    const listData = list.body.data as { list: UserItemBody[]; total: number };
    expect(listData.list).toHaveLength(1);
    expect(listData.total).toBe(1);
    expect(listData.list[0]).toMatchObject({
      name: '爱丽丝（改）',
      phone: '13900000002',
      email: 'alice.new@example.com',
      deptId,
      username: 'alice',
    });

    // 未提交的字段保持不变；空手机/邮箱保存为 null
    const cleared = await updateProfile(token, { phone: '  ', email: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ name: '爱丽丝（改）', phone: null, email: null, deptId });
    const afterClear = await getProfile(token);
    expect(afterClear.body.data).toMatchObject({ name: '爱丽丝（改）', phone: null, email: null });

    // 只更新单个字段（姓名）不影响已保存的手机/邮箱
    await updateProfile(token, { phone: '13900000003', email: 'alice.back@example.com' });
    const nameOnly = await updateProfile(token, { name: '爱丽丝' });
    expect(nameOnly.status).toBe(200);
    expect(nameOnly.body.data).toMatchObject({
      name: '爱丽丝',
      phone: '13900000003',
      email: 'alice.back@example.com',
    });
  });

  test('个人中心身份证：非必填默认 null；合法 18 位保存并回显（小写 x 规范为 X）；清空保存为 null；非法值 400 且不落库', async () => {
    const { user, token } = await seedAlice();

    // 读取：未设置身份证号时为 null
    const initial = await getProfile(token);
    expect(initial.status).toBe(200);
    expect(initial.body.data).toMatchObject({ id: user.id, idCard: null });

    // 保存合法身份证号（小写 x 规范化大写 X），重新获取回显一致
    const saved = await updateProfile(token, { idCard: VALID_ID_CARD.toLowerCase() });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ idCard: VALID_ID_CARD });
    const refetched = await getProfile(token);
    expect(refetched.body.data).toMatchObject({
      username: 'alice',
      name: '爱丽丝',
      phone: '13800000001',
      email: 'alice@example.com',
      idCard: VALID_ID_CARD,
    });

    // 用户管理列表同步可见本人身份证号
    const list = await withAuth(app.httpRequest().get('/api/users?keyword=alice'));
    expect(list.status).toBe(200);
    const aliceRow = (list.body.data as { list: Array<{ id: number; idCard: string | null }> }).list.find(
      (item) => item.id === user.id,
    )!;
    expect(aliceRow.idCard).toBe(VALID_ID_CARD);

    // 只更新身份证号不影响其他资料；更新其他资料也不影响已保存的身份证号
    await updateProfile(token, { name: '爱丽丝新名' });
    expect((await getProfile(token)).body.data).toMatchObject({
      name: '爱丽丝新名',
      phone: '13800000001',
      email: 'alice@example.com',
      idCard: VALID_ID_CARD,
    });
    const phoneOnly = await updateProfile(token, { phone: '13900000002' });
    expect(phoneOnly.body.data).toMatchObject({ name: '爱丽丝新名', phone: '13900000002', idCard: VALID_ID_CARD });

    // 非法值（长度/字符/出生日期/校验位/类型错误）：400「身份证号格式不正确」（与用户管理一致）且不落库
    const invalidValues: unknown[] = [
      '12345',
      '1101051949123100',
      '11010519491231002Y',
      '11010519991331002X',
      '11010519490231002X',
      '110105194912310021',
      123456789,
      { value: VALID_ID_CARD },
    ];
    for (const idCard of invalidValues) {
      const res = await updateProfile(token, { idCard });
      expect(res.status, JSON.stringify(idCard)).toBe(400);
      expect(res.body, JSON.stringify(idCard)).toEqual({ code: 400, message: '身份证号格式不正确', data: null });
    }
    expect((await getProfile(token)).body.data).toMatchObject({ idCard: VALID_ID_CARD });

    // 非必填：空白/空串/null 保存为 null，其他资料不受影响
    const clearedBlank = await updateProfile(token, { idCard: '  ' });
    expect(clearedBlank.status).toBe(200);
    expect(clearedBlank.body.data).toMatchObject({ idCard: null, name: '爱丽丝新名', phone: '13900000002' });
    expect((await getProfile(token)).body.data).toMatchObject({ idCard: null });
    await updateProfile(token, { idCard: VALID_ID_CARD });
    const clearedNull = await updateProfile(token, { idCard: null });
    expect(clearedNull.status).toBe(200);
    expect(clearedNull.body.data).toMatchObject({ idCard: null });
    await updateProfile(token, { idCard: VALID_ID_CARD });
    const clearedEmpty = await updateProfile(token, { idCard: '' });
    expect(clearedEmpty.body.data).toMatchObject({ idCard: null });

    // 修改密码不影响已保存的身份证号，保存身份证号也不影响密码修改
    await updateProfile(token, { idCard: VALID_ID_CARD });
    const changed = await changePassword(token, { oldPassword: VALID_PASSWORD, newPassword: NEW_PASSWORD });
    expect(changed.status).toBe(200);
    expect((await getProfile(token)).body.data).toMatchObject({ idCard: VALID_ID_CARD });
    await loginAs(app, 'alice', NEW_PASSWORD);

    // 身份证号随本人令牌隔离：bob 读取不到 alice 的身份证号
    const role = await createRole({ name: '普通员工-邻居', menuIds: [profileMenuId] });
    await createUser({ username: 'bob', name: '鲍勃', password: 'bob-pass-1', roleIds: [role.id] });
    const bobToken = (await loginAs(app, 'bob', 'bob-pass-1')).token;
    expect((await getProfile(bobToken)).body.data).toMatchObject({ username: 'bob', idCard: null });
  });

  test('资料修改校验与用户管理一致：姓名必填且不超长、邮箱格式、手机超长与类型错误返回 400 且不落库', async () => {
    const { token } = await seedAlice();

    const invalidCases: Array<[Record<string, unknown>, string]> = [
      [{ name: '' }, '请输入姓名'],
      [{ name: '   ' }, '请输入姓名'],
      [{ name: null }, '请输入姓名'],
      [{ name: 'a'.repeat(65) }, '姓名不能超过 64 个字符'],
      [{ email: 'not-an-email' }, '邮箱格式不正确'],
      [{ email: 'a b@example.com' }, '邮箱格式不正确'],
      [{ email: 123 }, '邮箱格式不正确'],
      [{ email: 'a'.repeat(120) + '@example.com' }, '邮箱不能超过 128 个字符'],
      [{ phone: '1'.repeat(33) }, '手机号不能超过 32 个字符'],
      [{ phone: 13800000001 }, '手机号格式不正确'],
    ];
    for (const [payload, message] of invalidCases) {
      const res = await updateProfile(token, payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body, JSON.stringify(payload)).toEqual({ code: 400, message, data: null });
    }

    // 非对象请求体
    const badBody = await updateProfile(token, ['爱丽丝']);
    expect(badBody.status).toBe(400);
    expect(badBody.body).toEqual({ code: 400, message: '请求参数格式错误', data: null });

    // 校验失败不落库：资料仍为初始值
    const current = await getProfile(token);
    expect(current.body.data).toMatchObject({
      name: '爱丽丝',
      phone: '13800000001',
      email: 'alice@example.com',
    });

    // 个人中心写接口按保存资料按钮校验：无按钮权限 403；授予后仅能修改本人（改不到他人）
    const role = await createRole({ name: '用户管理员', menuIds: [userManageMenuId] });
    await createUser({ username: 'bob', name: '鲍勃', password: 'bob-pass-1', roleIds: [role.id] });
    const bobToken = (await loginAs(app, 'bob', 'bob-pass-1')).token;
    const deniedSelfUpdate = await updateProfile(bobToken, { name: '鲍勃改自己', id: 1, userId: 1 });
    expect(deniedSelfUpdate.status).toBe(403);
    expect(deniedSelfUpdate.body.message).toContain(`menu:${profileMenuId}:saveProfile`);
    await withAuth(app.httpRequest().put(`/api/roles/${role.id}`)).send({
      buttonConfigIds: [profileButtons.saveProfile],
    });
    const selfUpdate = await updateProfile(bobToken, { name: '鲍勃改自己', id: 1, userId: 1 });
    expect(selfUpdate.status).toBe(200);
    expect(selfUpdate.body.data).toMatchObject({ username: 'bob', name: '鲍勃改自己' });
    const aliceAfter = await getProfile(token);
    expect(aliceAfter.body.data).toMatchObject({ username: 'alice', name: '爱丽丝' });
    const anon = await app.httpRequest().put('/api/profile').send({ name: '匿名' });
    expect(anon.status).toBe(401);
  });

  test('资料接口只作用于当前令牌用户：传入他人标识（id/userId/username）与部门、状态、角色、密码等字段均被忽略，他人资料不受影响', async () => {
    const { deptId, user, token } = await seedAlice();
    const admin = (await getProfile(adminToken)).body.data as ProfileBody;

    // alice 以本人令牌提交含 admin 标识与其他特权字段的请求
    const res = await updateProfile(token, {
      id: admin.id,
      userId: admin.id,
      username: 'hacker',
      name: '爱丽丝新名',
      phone: '13900000002',
      email: 'alice2@example.com',
      idCard: '11010519491231002x',
      deptId: null,
      status: 'disabled',
      roleIds: [],
      isBuiltin: 1,
      password: 'hacked-pass',
      passwordHash: 'hacked-hash',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      id: user.id,
      username: 'alice',
      name: '爱丽丝新名',
      phone: '13900000002',
      email: 'alice2@example.com',
      idCard: VALID_ID_CARD,
      deptId,
      deptName: '研发部',
      deptIds: [deptId],
      primaryDeptId: deptId,
      deptNames: ['研发部'],
      isSuperAdmin: false,
      avatarUrl: null,
    });

    // admin 资料、账号、状态、密码均未被篡改，仍可登录
    const adminAfter = await getProfile(adminToken);
    expect(adminAfter.body.data).toEqual(admin);
    await loginAs(app, 'admin', '123456');
    // alice 仍可用原密码登录，账号与部门、角色权限未被修改（仍可见个人中心菜单）
    const aliceLogin = await loginAs(app, 'alice', VALID_PASSWORD);
    expect((await fetchMine(aliceLogin.token)).map((menu) => menu.code)).toEqual(['profile']);
    const usersRes = await withAuth(app.httpRequest().get('/api/users?keyword=alice'));
    const aliceRow = (usersRes.body.data as { list: UserItemBody[] }).list.find((item) => item.id === user.id)!;
    expect(aliceRow).toMatchObject({ username: 'alice', deptId, status: 'enabled' });
    const hackLogin = await loginRequest('alice', 'hacked-pass');
    expect(hackLogin.status).toBe(401);

    // 个人中心没有按 id 寻址的路由：尝试通过 /api/profile/<id> 改他人资料不被接受
    const byPath = await withAuth(app.httpRequest().put(`/api/profile/${admin.id}`), token).send({ name: '被篡改' });
    expect(byPath.status).toBe(404);
    expect((await getProfile(adminToken)).body.data).toEqual(admin);

    // 越权通过用户管理接口改 admin：无 user-manage 菜单权限 → 403，admin 不受影响
    const hijack = await withAuth(app.httpRequest().put(`/api/users/${admin.id}`), token).send({ name: '被篡改' });
    expect(hijack.status).toBe(403);
    expect(hijack.body).toEqual({ code: 403, message: '无权限访问「用户管理」', data: null });
    expect((await getProfile(adminToken)).body.data).toEqual(admin);
  });

  test('修改密码：需正确原密码；成功后旧密码不能登录、新密码可登录，且不影响其他用户', async () => {
    const { role, token } = await seedAlice();
    await createUser({ username: 'bob', name: '鲍勃', password: 'bob-pass-1', roleIds: [role.id] });

    // 原密码错误 → 400 明确提示，密码不变（旧密码仍可登录、新密码不可登录）
    const wrong = await changePassword(token, { oldPassword: 'wrong-old-1', newPassword: NEW_PASSWORD });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toEqual({ code: 400, message: '原密码不正确', data: null });
    await loginAs(app, 'alice', VALID_PASSWORD);
    expect((await loginRequest('alice', NEW_PASSWORD)).status).toBe(401);

    // 参数校验：原密码必填、新密码 6-64 个字符、请求体必须为对象
    const invalidCases: Array<[Record<string, unknown>, string]> = [
      [{ newPassword: NEW_PASSWORD }, '请输入原密码'],
      [{ oldPassword: '', newPassword: NEW_PASSWORD }, '请输入原密码'],
      [{ oldPassword: 123456, newPassword: NEW_PASSWORD }, '请输入原密码'],
      [{ oldPassword: VALID_PASSWORD }, '请输入新密码'],
      [{ oldPassword: VALID_PASSWORD, newPassword: '' }, '请输入新密码'],
      [{ oldPassword: VALID_PASSWORD, newPassword: '12345' }, '新密码长度需为 6-64 个字符'],
      [{ oldPassword: VALID_PASSWORD, newPassword: 'x'.repeat(65) }, '新密码长度需为 6-64 个字符'],
    ];
    for (const [payload, message] of invalidCases) {
      const res = await changePassword(token, payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body, JSON.stringify(payload)).toEqual({ code: 400, message, data: null });
    }
    const badBody = await changePassword(token, ['alice-pass-2']);
    expect(badBody.status).toBe(400);
    expect(badBody.body).toEqual({ code: 400, message: '请求参数格式错误', data: null });

    // 校验失败后旧密码仍可登录
    await loginAs(app, 'alice', VALID_PASSWORD);

    // 使用正确原密码修改成功
    const ok = await changePassword(token, { oldPassword: VALID_PASSWORD, newPassword: NEW_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ code: 0, message: 'ok', data: null });

    // 旧密码不能登录、新密码可登录
    const oldLogin = await loginRequest('alice', VALID_PASSWORD);
    expect(oldLogin.status).toBe(401);
    expect(oldLogin.body).toEqual({ code: 401, message: '账号或密码错误', data: null });
    const newLogin = await loginAs(app, 'alice', NEW_PASSWORD);
    expect(newLogin.body.data.user).toMatchObject({ username: 'alice', name: '爱丽丝' });

    // 再次改密需提供新密码作为原密码；bob 的密码不受影响
    const oldAgain = await changePassword(newLogin.token, { oldPassword: VALID_PASSWORD, newPassword: 'alice-pass-3' });
    expect(oldAgain.status).toBe(400);
    expect(oldAgain.body.message).toBe('原密码不正确');
    await loginAs(app, 'bob', 'bob-pass-1');

    // 改密后本人令牌仍可读取资料（JWT 无状态）
    const after = await getProfile(newLogin.token);
    expect(after.status).toBe(200);
    expect(after.body.data).toMatchObject({ username: 'alice' });
  });

  test('改密接口只作用于当前令牌用户：传入他人标识/账号被忽略，不能改他人密码；仅需登录；未登录 401', async () => {
    const { role, token } = await seedAlice();
    const bob = await createUser({ username: 'bob', name: '鲍勃', password: 'bob-pass-1', roleIds: [role.id] });

    // alice 以本人令牌提交携带 bob 标识与账号的请求：仅修改 alice 自己的密码
    const res = await changePassword(token, {
      id: bob.id,
      userId: bob.id,
      username: 'bob',
      oldPassword: VALID_PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(200);

    // bob 的密码未被修改，仍可用原密码登录；alice 新密码生效、旧密码失效
    await loginAs(app, 'bob', 'bob-pass-1');
    expect((await loginRequest('bob', NEW_PASSWORD)).status).toBe(401);
    await loginAs(app, 'alice', NEW_PASSWORD);
    expect((await loginRequest('alice', VALID_PASSWORD)).status).toBe(401);

    // 用 bob 的原密码 + alice 的令牌：原密码按当前用户（alice）校验 → 拒绝，双方密码均不变
    const cross = await changePassword(token, { oldPassword: 'bob-pass-1', newPassword: 'bob-pass-2' });
    expect(cross.status).toBe(400);
    expect(cross.body).toEqual({ code: 400, message: '原密码不正确', data: null });
    await loginAs(app, 'bob', 'bob-pass-1');

    // 没有按 id 寻址的改密路由
    const byPath = await withAuth(app.httpRequest().put(`/api/profile/password/${bob.id}`), token).send({
      oldPassword: NEW_PASSWORD,
      newPassword: 'x-pass-123',
    });
    expect(byPath.status).toBe(404);
    await loginAs(app, 'bob', 'bob-pass-1');

    // 个人中心改密按修改密码按钮校验：无按钮权限 403；授予后仅能修改本人密码（不能改他人）
    const noPermRole = await createRole({ name: '用户管理员', menuIds: [userManageMenuId] });
    await createUser({ username: 'carol', name: '卡罗尔', password: 'carol-pass-1', roleIds: [noPermRole.id] });
    const carolToken = (await loginAs(app, 'carol', 'carol-pass-1')).token;
    const deniedSelfChange = await changePassword(carolToken, {
      oldPassword: 'carol-pass-1',
      newPassword: 'carol-pass-2',
      id: bob.id,
      userId: bob.id,
    });
    expect(deniedSelfChange.status).toBe(403);
    expect(deniedSelfChange.body.message).toContain(`menu:${profileMenuId}:changePassword`);
    await withAuth(app.httpRequest().put(`/api/roles/${noPermRole.id}`)).send({
      buttonConfigIds: [profileButtons.changePassword],
    });
    const selfChange = await changePassword(carolToken, {
      oldPassword: 'carol-pass-1',
      newPassword: 'carol-pass-2',
      id: bob.id,
      userId: bob.id,
    });
    expect(selfChange.status).toBe(200);
    await loginAs(app, 'carol', 'carol-pass-2');
    // bob 的密码未被 carol 的改密请求影响
    await loginAs(app, 'bob', 'bob-pass-1');
    const anon = await app.httpRequest().put('/api/profile/password').send({ oldPassword: 'x', newPassword: 'y' });
    expect(anon.status).toBe(401);
  });
});
