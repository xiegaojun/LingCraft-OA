import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetRbacFixtures } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
  isBuiltin: boolean;
}

interface RoleItemBody {
  id: number;
  name: string;
  remark: string | null;
  menuIds: number[];
  buttonIds: number[];
  userCount: number;
}

interface RoleListBody {
  list: RoleItemBody[];
  total: number;
  page: number;
  pageSize: number;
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

  async function createButton(menuId: number, name: string, code: string): Promise<{ id: number }> {
    const id = await insertLegacyButton({
      menuId,
      name,
      code,
      type: 'custom',
      category: 'menu',
      position: 'toolbar',
    });
    return { id };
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

  async function listRolesPage(query = '?pageSize=100'): Promise<RoleListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/roles${query}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RoleListBody;
  }

  async function listRoles(): Promise<RoleItemBody[]> {
    return (await listRolesPage()).list;
  }

  async function batchDeleteRoles(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/roles/batch-delete')).send({ ids });
  }

  async function createUserWithRole(username: string, roleId: number): Promise<void> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: `用户${username}`,
      password: `${username}-pass-1`,
      roleIds: [roleId],
    });
    expect(res.status).toBe(200);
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

  test('删除角色（软删进入回收站）：列表与详情隐藏、保留授权关系；名称占位到彻底删除', async () => {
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

    // 软删保留菜单/按钮授权关系（恢复原样，彻底删除时清理）
    const softDeleted = await queryRows<Record<string, unknown>>(
      'SELECT is_deleted, deleted_by, deleted_at FROM sys_role WHERE id = ?',
      [created.id],
    );
    expect(Number(softDeleted[0].is_deleted)).toBe(1);
    expect(softDeleted[0].deleted_by).not.toBeNull();
    expect(await queryRows('SELECT id FROM sys_role_menu WHERE role_id = ?', [created.id])).toHaveLength(1);
    expect(await queryRows('SELECT id FROM sys_role_button WHERE role_id = ?', [created.id])).not.toHaveLength(0);

    // 软删期间同名角色名称被占用，提示在回收站中
    const occupied = await createRole({ name: '待删除' });
    expect(occupied.status).toBe(400);
    expect(occupied.body.message).toContain('回收站');

    // 彻底删除后名称释放，可重新创建同名角色
    const purged = await withAuth(app.httpRequest().delete(`/api/recycle/builtin/role/${created.id}`));
    expect(purged.status).toBe(200);
    expect(await queryRows('SELECT id FROM sys_role_menu WHERE role_id = ?', [created.id])).toHaveLength(0);
    expect(await queryRows('SELECT id FROM sys_role_button WHERE role_id = ?', [created.id])).toHaveLength(0);
    const recreated = await createRole({ name: '待删除' });
    expect(recreated.status).toBe(200);
  });

  test('删除菜单（软删）保留角色上的菜单与按钮授权，恢复菜单后授权原样生效', async () => {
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

    // 软删菜单：授权关系保留（彻底删除菜单时才级联清理）
    const removeMenu = await withAuth(app.httpRequest().delete(`/api/menus/${orderMenu.id}`));
    expect(removeMenu.status).toBe(200);
    const afterMenuDelete = await getRole(created.id);
    expect(afterMenuDelete.menuIds).toEqual([userMenuId, orderMenu.id].sort((a, b) => a - b));
    expect(afterMenuDelete.buttonIds).toEqual([exportBtn.id, printBtn.id].sort((a, b) => a - b));
  });

  describe('角色列表分页搜索与批量删除', () => {
    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片', async () => {
      const empty = await listRolesPage('');
      expect(empty).toEqual({ list: [], total: 0, page: 1, pageSize: 10 });

      for (let index = 1; index <= 11; index += 1) {
        const res = await createRole({ name: `批量角色${String(index).padStart(2, '0')}` });
        expect(res.status).toBe(200);
      }

      const all = await listRolesPage();
      expect(all.total).toBe(11);
      const first = await listRolesPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 11, page: 1, pageSize: 10 });
      expect(first.list.map((role) => role.id)).toEqual(all.list.slice(0, 10).map((role) => role.id));
      const second = await listRolesPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      // 默认最新在前：page 1 为批量角色11..02，page 2 只剩最早的批量角色01
      expect(second.list.map((role) => role.name)).toEqual(['批量角色01']);

      const beyond = await listRolesPage('?page=5&pageSize=10');
      expect(beyond).toMatchObject({ total: 11, page: 5, pageSize: 10, list: [] });

      for (const size of [10, 20, 50, 100]) {
        expect((await listRolesPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('关键字搜索：按角色名称或备注模糊匹配（忽略大小写与首尾空白），与分页组合', async () => {
      await createRole({ name: '人事专员', remark: '负责入职与组织维护' });
      await createRole({ name: 'AdminRole', remark: null });
      await createRole({ name: '访客' });

      const byName = await listRolesPage(`?keyword=${encodeURIComponent('  人事  ')}`);
      expect(byName.total).toBe(1);
      expect(byName.list.map((role) => role.name)).toEqual(['人事专员']);

      const byRemark = await listRolesPage(`?keyword=${encodeURIComponent('入职')}`);
      expect(byRemark.list.map((role) => role.name)).toEqual(['人事专员']);

      const byCase = await listRolesPage('?keyword=adminrole');
      expect(byCase.list.map((role) => role.name)).toEqual(['AdminRole']);

      const none = await listRolesPage(`?keyword=${encodeURIComponent('不存在')}`);
      expect(none).toMatchObject({ total: 0, list: [] });

      for (let index = 1; index <= 11; index += 1) {
        await createRole({ name: `分页角色${String(index).padStart(2, '0')}` });
      }
      const paged = await listRolesPage(`?keyword=${encodeURIComponent('分页角色')}&page=2&pageSize=10`);
      expect(paged).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(paged.list.map((role) => role.name)).toEqual(['分页角色01']);
    });

    test('分页参数非法返回 400 明确提示', async () => {
      for (const query of ['?pageSize=15', '?pageSize=0', '?pageSize=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/roles${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '每页条数只能是 10/20/50/100', data: null });
      }
      for (const query of ['?page=0', '?page=-1', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/roles${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '页码参数不正确', data: null });
      }
    });

    test('批量删除角色成功：整批删除并清理授权关系，详情 404', async () => {
      const orderMenu = await createExternalMenu('订单管理');
      const exportBtn = await createButton(orderMenu.id, '导出', 'order:export');
      const first = (
        await createRole({
          name: '待删一',
          menuIds: [menuIdByCode['user-manage']],
          buttonIds: [exportBtn.id],
        })
      ).body.data as RoleItemBody;
      const second = (await createRole({ name: '待删二' })).body.data as RoleItemBody;

      const res = await batchDeleteRoles([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect(await listRoles()).toEqual([]);
      expect((await withAuth(app.httpRequest().get(`/api/roles/${first.id}`))).status).toBe(404);
      expect((await withAuth(app.httpRequest().get(`/api/roles/${second.id}`))).status).toBe(404);
    });

    test('整批原子：包含被用户引用的角色时整批失败并返回具体原因，其他角色不被删除', async () => {
      const free = (await createRole({ name: '空闲角色' })).body.data as RoleItemBody;
      const inUse = (await createRole({ name: '在用角色' })).body.data as RoleItemBody;
      await createUserWithRole('roletest', inUse.id);

      const res = await batchDeleteRoles([free.id, inUse.id]);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        code: 400,
        message: '角色「在用角色」已分配给用户，无法删除，请先取消用户的该角色',
        data: null,
      });

      const names = (await listRoles()).map((role) => role.name);
      // 默认最新在前（ADR-0026）：后创建的在用角色排在前面
      expect(names).toEqual(['在用角色', '空闲角色']);
    });

    test('整批原子：包含不存在的角色时整批失败并指出缺失 ID，其他角色不被删除', async () => {
      const free = (await createRole({ name: '空闲角色' })).body.data as RoleItemBody;

      const res = await batchDeleteRoles([free.id, 999999]);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: 404, message: '角色不存在（ID：999999）', data: null });
      expect((await listRoles()).map((role) => role.name)).toEqual(['空闲角色']);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/roles/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/roles/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
    });
  });
});
