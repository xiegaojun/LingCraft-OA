import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, resetRbacFixtures } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  isBuiltin: boolean;
}

interface ButtonItemBody {
  id: number;
  menuId: number;
  menuName: string;
  name: string;
  code: string;
}

interface RoleItemBody {
  id: number;
  name: string;
  remark: string | null;
  menuIds: number[];
  buttonIds: number[];
  userCount: number;
}

describe('角色管理：角色 CRUD 与菜单/按钮授权（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let menuIdByCode: Record<string, number>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const res = await app.httpRequest().get('/api/menus?pageSize=100').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    menuIdByCode = Object.fromEntries(
      (res.body.data as { list: MenuItemBody[] }).list.map((menu) => [menu.code ?? '', menu.id]),
    );
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createExternalMenu(name: string): Promise<MenuItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/menus')).send({
      name,
      icon: '🔗',
      sort: 500,
      contentType: 'external',
      target: 'https://example.com/orders',
    });
    expect(res.status).toBe(200);
    return res.body.data as MenuItemBody;
  }

  async function createButton(menuId: number, name: string, code: string): Promise<ButtonItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/buttons')).send({ menuId, name, code });
    expect(res.status).toBe(200);
    return res.body.data as ButtonItemBody;
  }

  async function createRole(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/roles')).send(payload);
  }

  async function updateRole(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/roles/${id}`)).send(payload);
  }

  async function deleteRole(id: number) {
    return withAuth(app.httpRequest().delete(`/api/roles/${id}`));
  }

  async function listRoles(): Promise<RoleItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles'));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RoleItemBody[];
  }

  async function getRole(id: number): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/roles/${id}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RoleItemBody;
  }

  test('新增角色：保存名称、备注与菜单/按钮权限，列表与详情可读回', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    const exportBtn = await createButton(orderMenu.id, '导出', 'order:export');
    const printBtn = await createButton(orderMenu.id, '打印', 'order:print');

    const userMenuId = menuIdByCode['user-manage'];
    const orgMenuId = menuIdByCode['org-manage'];
    const res = await createRole({
      name: '人事专员',
      remark: '负责入职与组织维护',
      menuIds: [orgMenuId, userMenuId],
      buttonIds: [printBtn.id, exportBtn.id],
    });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const created = res.body.data as RoleItemBody;
    expect(typeof created.id).toBe('number');
    expect(created).toMatchObject({
      name: '人事专员',
      remark: '负责入职与组织维护',
      menuIds: [userMenuId, orgMenuId].sort((a, b) => a - b),
      buttonIds: [exportBtn.id, printBtn.id].sort((a, b) => a - b),
      userCount: 0,
    });

    const roles = await listRoles();
    expect(roles).toHaveLength(1);
    expect(roles[0]).toEqual(created);

    const detail = await getRole(created.id);
    expect(detail).toEqual(created);
  });

  test('新增角色：未勾选权限时菜单/按钮权限为空集合，备注可省略', async () => {
    const res = await createRole({ name: '访客' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: '访客', remark: null, menuIds: [], buttonIds: [], userCount: 0 });
  });

  test('编辑角色：修改名称与备注，授权集合按提交内容整体替换', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    const exportBtn = await createButton(orderMenu.id, '导出', 'order:export');
    const printBtn = await createButton(orderMenu.id, '打印', 'order:print');
    const roleMenuId = menuIdByCode['role-manage'];
    const userMenuId = menuIdByCode['user-manage'];

    const createdRes = await createRole({
      name: '运营',
      remark: '初始备注',
      menuIds: [userMenuId],
      buttonIds: [exportBtn.id],
    });
    const created = createdRes.body.data as RoleItemBody;

    // 仅改名称与备注：授权保持不变
    const renameRes = await updateRole(created.id, { name: '运营主管', remark: '新备注' });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data).toMatchObject({
      id: created.id,
      name: '运营主管',
      remark: '新备注',
      menuIds: created.menuIds,
      buttonIds: created.buttonIds,
    });

    // 替换授权：菜单换成角色管理，按钮换成打印
    const grantsRes = await updateRole(created.id, {
      menuIds: [roleMenuId],
      buttonIds: [printBtn.id],
    });
    expect(grantsRes.status).toBe(200);
    expect(grantsRes.body.data).toMatchObject({
      name: '运营主管',
      remark: '新备注',
      menuIds: [roleMenuId],
      buttonIds: [printBtn.id],
    });

    // 清空授权
    const clearRes = await updateRole(created.id, { menuIds: [], buttonIds: [], remark: '' });
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.data).toMatchObject({ menuIds: [], buttonIds: [], remark: null });

    const roles = await listRoles();
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({ id: created.id, menuIds: [], buttonIds: [], remark: null });
  });

  test('角色校验：名称必填且唯一，菜单/按钮必须存在，参数类型错误返回 400', async () => {
    const emptyName = await createRole({ name: '   ' });
    expect(emptyName.status).toBe(400);
    expect(emptyName.body).toEqual({ code: 400, message: '请输入角色名称', data: null });

    const ok = await createRole({ name: '测试角色' });
    expect(ok.status).toBe(200);
    const roleId = ok.body.data.id as number;

    const duplicate = await createRole({ name: '测试角色' });
    expect(duplicate.status).toBe(400);
    expect(duplicate.body).toEqual({ code: 400, message: '角色名称「测试角色」已存在', data: null });

    const other = await createRole({ name: '另一角色' });
    expect(other.status).toBe(200);
    const renameToExisting = await updateRole(other.body.data.id as number, { name: '测试角色' });
    expect(renameToExisting.status).toBe(400);
    expect(renameToExisting.body.code).toBe(400);

    // 编辑自身时保持原名允许
    const keepName = await updateRole(roleId, { name: '测试角色', remark: '备注' });
    expect(keepName.status).toBe(200);

    const missingMenu = await createRole({ name: '坏菜单', menuIds: [999999] });
    expect(missingMenu.status).toBe(400);
    expect(missingMenu.body.code).toBe(400);

    const missingButton = await createRole({ name: '坏按钮', buttonIds: [999999] });
    expect(missingButton.status).toBe(400);
    expect(missingButton.body.code).toBe(400);

    const badMenuType = await createRole({ name: '类型错误', menuIds: 'user-manage' });
    expect(badMenuType.status).toBe(400);
    const badButtonElement = await createRole({ name: '元素错误', buttonIds: ['x'] });
    expect(badButtonElement.status).toBe(400);

    const tooLongName = await createRole({ name: '角'.repeat(65) });
    expect(tooLongName.status).toBe(400);
    const tooLongRemark = await createRole({ name: '长备注', remark: '备'.repeat(256) });
    expect(tooLongRemark.status).toBe(400);

    const notFoundUpdate = await updateRole(999999, { name: '不存在' });
    expect(notFoundUpdate.status).toBe(404);
    expect(notFoundUpdate.body).toEqual({ code: 404, message: '角色不存在', data: null });
    const notFoundDelete = await deleteRole(999999);
    expect(notFoundDelete.status).toBe(404);
    const notFoundDetail = await withAuth(app.httpRequest().get('/api/roles/999999'));
    expect(notFoundDetail.status).toBe(404);
  });

  test('删除角色：角色与其授权关系一并清理', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    const exportBtn = await createButton(orderMenu.id, '导出', 'order:export');
    const createdRes = await createRole({
      name: '待删除',
      menuIds: [menuIdByCode['user-manage']],
      buttonIds: [exportBtn.id],
    });
    const created = createdRes.body.data as RoleItemBody;

    const removed = await deleteRole(created.id);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ code: 0, message: 'ok', data: null });

    expect(await listRoles()).toEqual([]);
    const afterDelete = await withAuth(app.httpRequest().get(`/api/roles/${created.id}`));
    expect(afterDelete.status).toBe(404);

    // 可再次创建同名角色（名称已释放）
    const recreated = await createRole({ name: '待删除' });
    expect(recreated.status).toBe(200);
  });

  test('级联清理：删除菜单后角色上的菜单授权与该菜单按钮授权同时移除；删除按钮后对应按钮授权移除', async () => {
    const orderMenu = await createExternalMenu('订单管理');
    const exportBtn = await createButton(orderMenu.id, '导出', 'order:export');
    const printBtn = await createButton(orderMenu.id, '打印', 'order:print');
    const userMenuId = menuIdByCode['user-manage'];

    const createdRes = await createRole({
      name: '订单角色',
      menuIds: [userMenuId, orderMenu.id],
      buttonIds: [exportBtn.id, printBtn.id],
    });
    const created = createdRes.body.data as RoleItemBody;
    expect(created.menuIds).toEqual([userMenuId, orderMenu.id].sort((a, b) => a - b));
    expect(created.buttonIds).toEqual([exportBtn.id, printBtn.id].sort((a, b) => a - b));

    // 删除单个按钮：仅该按钮授权被清理
    const removeBtn = await withAuth(app.httpRequest().delete(`/api/buttons/${printBtn.id}`));
    expect(removeBtn.status).toBe(200);
    expect((await getRole(created.id)).buttonIds).toEqual([exportBtn.id]);

    // 删除菜单：菜单授权与剩余按钮授权一并清理，其余授权不受影响
    const removeMenu = await withAuth(app.httpRequest().delete(`/api/menus/${orderMenu.id}`));
    expect(removeMenu.status).toBe(200);
    const afterMenuDelete = await getRole(created.id);
    expect(afterMenuDelete.menuIds).toEqual([userMenuId]);
    expect(afterMenuDelete.buttonIds).toEqual([]);
  });
});
