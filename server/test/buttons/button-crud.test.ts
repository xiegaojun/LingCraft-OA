import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
}

interface ButtonItemBody {
  id: number;
  menuId: number;
  menuName: string;
  name: string;
  code: string;
  isDefault: boolean;
}

interface ButtonListBody {
  list: ButtonItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

describe('按钮管理：按钮 CRUD、权限码唯一性与删除菜单级联（Seam A）', () => {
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
    await executeSql('DELETE FROM sys_menu_button');
    await executeSql('DELETE FROM sys_button');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createMenu(name: string): Promise<MenuItemBody> {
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

  async function createButton(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/buttons')).send(payload);
  }

  async function listButtonsPage(query = '?pageSize=100'): Promise<ButtonListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/buttons${query}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as ButtonListBody;
  }

  async function listButtons(menuId?: number): Promise<ButtonItemBody[]> {
    const query = menuId === undefined ? '?pageSize=100' : `?pageSize=100&menuId=${menuId}`;
    return (await listButtonsPage(query)).list;
  }

  async function batchDeleteButtons(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/buttons/batch-delete')).send({ ids });
  }

  async function updateButton(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/buttons/${id}`)).send(payload);
  }

  async function deleteButton(id: number) {
    return withAuth(app.httpRequest().delete(`/api/buttons/${id}`));
  }

  test('新建按钮：归属菜单与名称/权限码落库，默认非默认按钮；列表可按菜单筛选', async () => {
    const orderMenu = await createMenu('订单管理');
    const stockMenu = await createMenu('库存管理');

    const first = await createButton({ menuId: orderMenu.id, name: '导出', code: 'order:export' });
    expect(first.status).toBe(200);
    expect(first.body.code).toBe(0);
    expect(first.body.data).toMatchObject({
      menuId: orderMenu.id,
      menuName: '订单管理',
      name: '导出',
      code: 'order:export',
      isDefault: false,
    });
    expect(typeof first.body.data.id).toBe('number');

    const second = await createButton({ menuId: stockMenu.id, name: '打印', code: 'stock:print' });
    expect(second.status).toBe(200);
    const secondItem = second.body.data as ButtonItemBody;
    expect(secondItem).toMatchObject({ menuId: stockMenu.id, menuName: '库存管理', name: '打印', code: 'stock:print' });

    const all = await listButtons();
    expect(all.map((button) => button.code)).toEqual(['order:export', 'stock:print']);

    const orderButtons = await listButtons(orderMenu.id);
    expect(orderButtons).toHaveLength(1);
    expect(orderButtons[0]).toMatchObject({ id: first.body.data.id, name: '导出', code: 'order:export' });

    const stockButtons = await listButtons(stockMenu.id);
    expect(stockButtons).toHaveLength(1);
    expect(stockButtons[0]).toMatchObject({ id: secondItem.id, name: '打印', code: 'stock:print' });

    // 筛选参数非法时返回 400
    const invalidFilter = await withAuth(app.httpRequest().get('/api/buttons?menuId=abc'));
    expect(invalidFilter.status).toBe(400);
    expect(invalidFilter.body.code).toBe(400);
  });

  test('权限码全系统唯一：重复创建或编辑为已有权限码返回 400 明确报错', async () => {
    const orderMenu = await createMenu('订单管理');
    const stockMenu = await createMenu('库存管理');

    const created = await createButton({ menuId: orderMenu.id, name: '导出', code: 'order:export' });
    expect(created.status).toBe(200);

    // 同一菜单下重复权限码
    const duplicateSameMenu = await createButton({ menuId: orderMenu.id, name: '再次导出', code: 'order:export' });
    expect(duplicateSameMenu.status).toBe(400);
    expect(duplicateSameMenu.body).toEqual({ code: 400, message: '权限码「order:export」已存在', data: null });

    // 跨菜单重复权限码
    const duplicateOtherMenu = await createButton({ menuId: stockMenu.id, name: '导出', code: 'order:export' });
    expect(duplicateOtherMenu.status).toBe(400);
    expect(duplicateOtherMenu.body.message).toBe('权限码「order:export」已存在');

    const second = await createButton({ menuId: orderMenu.id, name: '打印', code: 'order:print' });
    expect(second.status).toBe(200);
    const secondId = second.body.data.id as number;

    // 编辑为他人已占用的权限码：拒绝且原值不变
    const conflict = await updateButton(secondId, { name: '打印', code: 'order:export' });
    expect(conflict.status).toBe(400);
    expect(conflict.body).toEqual({ code: 400, message: '权限码「order:export」已存在', data: null });

    // 编辑时保留自身权限码（仅改名）允许
    const keepOwnCode = await updateButton(secondId, { name: '打印（新）', code: 'order:print' });
    expect(keepOwnCode.status).toBe(200);
    expect(keepOwnCode.body.data).toMatchObject({ id: secondId, name: '打印（新）', code: 'order:print' });

    const all = await listButtons();
    expect(all.map((button) => button.code)).toEqual(['order:export', 'order:print']);
    expect(all.find((button) => button.id === secondId)?.name).toBe('打印（新）');
  });

  test('按钮校验：所属菜单必须存在，名称与权限码必填，权限码须为 <模块>:<动作> 形式', async () => {
    const menu = await createMenu('订单管理');

    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      { payload: { name: '导出', code: 'order:export' }, message: '请选择所属菜单' },
      { payload: { menuId: 'abc', name: '导出', code: 'order:export' }, message: '请选择所属菜单' },
      { payload: { menuId: 999999, name: '导出', code: 'order:export' }, message: '所属菜单不存在' },
      { payload: { menuId: menu.id, name: '  ', code: 'order:export' }, message: '请输入按钮名称' },
      { payload: { menuId: menu.id, name: '导出', code: '' }, message: '请输入权限码' },
      {
        payload: { menuId: menu.id, name: '导出', code: 'export' },
        message: '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号',
      },
      {
        payload: { menuId: menu.id, name: '导出', code: 'order: export' },
        message: '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号',
      },
      {
        payload: { menuId: menu.id, name: '导出', code: 'order:' },
        message: '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号',
      },
      {
        payload: { menuId: menu.id, name: '导出', code: `${'a'.repeat(122)}:export` },
        message: '权限码不能超过 128 个字符',
      },
    ];

    for (const { payload, message } of cases) {
      const res = await createButton(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.message, JSON.stringify(payload)).toBe(message);
    }

    expect(await listButtons()).toHaveLength(0);
  });

  test('编辑按钮：可修改名称、权限码与所属菜单', async () => {
    const orderMenu = await createMenu('订单管理');
    const stockMenu = await createMenu('库存管理');
    const created = (await createButton({ menuId: orderMenu.id, name: '导出', code: 'order:export' })).body
      .data as ButtonItemBody;

    const res = await updateButton(created.id, { menuId: stockMenu.id, name: '库存导出', code: 'stock:export' });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toMatchObject({
      id: created.id,
      menuId: stockMenu.id,
      menuName: '库存管理',
      name: '库存导出',
      code: 'stock:export',
      isDefault: false,
    });

    expect(await listButtons(orderMenu.id)).toHaveLength(0);
    expect((await listButtons(stockMenu.id)).map((button) => button.code)).toEqual(['stock:export']);

    // 编辑校验：所属菜单必须存在、权限码格式合法；不存在按钮返回 404
    const badMenu = await updateButton(created.id, { menuId: 999999, name: '库存导出', code: 'stock:export' });
    expect(badMenu.status).toBe(400);
    expect(badMenu.body.message).toBe('所属菜单不存在');

    const badCode = await updateButton(created.id, { name: '库存导出', code: 'bad code' });
    expect(badCode.status).toBe(400);
    expect(badCode.body.message).toContain('权限码格式');

    const missing = await updateButton(999999, { name: '不存在', code: 'ghost:action' });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ code: 404, message: '按钮不存在', data: null });
  });

  test('删除按钮：删除后不再出现在列表；不存在返回 404', async () => {
    const menu = await createMenu('订单管理');
    const created = (await createButton({ menuId: menu.id, name: '导出', code: 'order:export' })).body
      .data as ButtonItemBody;

    const res = await deleteButton(created.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ code: 0, message: 'ok', data: null });
    expect(await listButtons()).toHaveLength(0);

    const again = await deleteButton(created.id);
    expect(again.status).toBe(404);
    expect(again.body).toEqual({ code: 404, message: '按钮不存在', data: null });
  });

  test('删除菜单时级联清理其按钮，不影响其它菜单的按钮', async () => {
    const orderMenu = await createMenu('订单管理');
    const stockMenu = await createMenu('库存管理');
    await createButton({ menuId: orderMenu.id, name: '新增', code: 'order:add' });
    await createButton({ menuId: orderMenu.id, name: '导出', code: 'order:export' });
    await createButton({ menuId: stockMenu.id, name: '打印', code: 'stock:print' });
    expect(await listButtons()).toHaveLength(3);

    const res = await withAuth(app.httpRequest().delete(`/api/menus/${orderMenu.id}`));
    expect(res.status).toBe(200);

    expect(await listButtons(orderMenu.id)).toHaveLength(0);
    const remaining = await listButtons();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ menuId: stockMenu.id, menuName: '库存管理', code: 'stock:print' });

    // 权限码被清理后可重新使用
    const reused = await createButton({ menuId: stockMenu.id, name: '订单导出', code: 'order:export' });
    expect(reused.status).toBe(200);
  });

  test('未登录访问按钮管理接口返回 401 统一响应', async () => {
    const list = await app.httpRequest().get('/api/buttons');
    expect(list.status).toBe(401);
    expect(list.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });

    const create = await app.httpRequest().post('/api/buttons').send({ menuId: 1, name: '导出', code: 'order:export' });
    expect(create.status).toBe(401);

    const update = await app.httpRequest().put('/api/buttons/1').send({ name: '改名', code: 'order:rename' });
    expect(update.status).toBe(401);

    const remove = await app.httpRequest().delete('/api/buttons/1');
    expect(remove.status).toBe(401);

    const batch = await app
      .httpRequest()
      .post('/api/buttons/batch-delete')
      .send({ ids: [1] });
    expect(batch.status).toBe(401);
  });

  describe('按钮列表分页搜索与批量删除', () => {
    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片并与 menuId 筛选组合', async () => {
      const empty = await listButtonsPage('');
      expect(empty).toEqual({ list: [], total: 0, page: 1, pageSize: 20 });

      const orderMenu = await createMenu('订单管理');
      const stockMenu = await createMenu('库存管理');
      for (let index = 1; index <= 11; index += 1) {
        const res = await createButton({
          menuId: orderMenu.id,
          name: `批量按钮${String(index).padStart(2, '0')}`,
          code: `order:bulk${String(index).padStart(2, '0')}`,
        });
        expect(res.status).toBe(200);
      }
      await createButton({ menuId: stockMenu.id, name: '库存打印', code: 'stock:print' });

      const all = await listButtonsPage('?pageSize=100');
      expect(all.total).toBe(12);
      const first = await listButtonsPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 12, page: 1, pageSize: 10 });
      expect(first.list.map((button) => button.id)).toEqual(all.list.slice(0, 10).map((button) => button.id));
      const second = await listButtonsPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 12, page: 2, pageSize: 10 });
      expect(second.list.map((button) => button.code)).toEqual(['order:bulk11', 'stock:print']);

      const byMenu = await listButtonsPage(`?menuId=${stockMenu.id}&page=1&pageSize=10`);
      expect(byMenu).toMatchObject({ total: 1, page: 1, pageSize: 10 });
      expect(byMenu.list.map((button) => button.code)).toEqual(['stock:print']);

      const beyond = await listButtonsPage('?page=5&pageSize=10');
      expect(beyond).toMatchObject({ total: 12, page: 5, pageSize: 10, list: [] });

      for (const size of [10, 20, 50, 100]) {
        expect((await listButtonsPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('关键字搜索：按按钮名称/权限码/所属菜单名称模糊匹配（忽略大小写与首尾空白），与 menuId 组合', async () => {
      const orderMenu = await createMenu('订单管理');
      const stockMenu = await createMenu('库存管理');
      await createButton({ menuId: orderMenu.id, name: '导出', code: 'order:export' });
      await createButton({ menuId: stockMenu.id, name: '打印', code: 'stock:print' });

      expect((await listButtonsPage(`?keyword=${encodeURIComponent(' 导出 ')}`)).list.map((b) => b.code)).toEqual([
        'order:export',
      ]);
      expect((await listButtonsPage('?keyword=EXPORT')).list.map((b) => b.code)).toEqual(['order:export']);
      expect((await listButtonsPage(`?keyword=${encodeURIComponent('库存')}`)).list.map((b) => b.code)).toEqual([
        'stock:print',
      ]);
      const none = await listButtonsPage(`?keyword=${encodeURIComponent('不存在')}`);
      expect(none).toMatchObject({ total: 0, list: [] });

      const combined = await listButtonsPage(`?keyword=${encodeURIComponent('导出')}&menuId=${stockMenu.id}`);
      expect(combined).toMatchObject({ total: 0, list: [] });
      const combinedMatch = await listButtonsPage(`?keyword=${encodeURIComponent('库存')}&menuId=${stockMenu.id}`);
      expect(combinedMatch.total).toBe(1);
      expect(combinedMatch.list[0]).toMatchObject({ code: 'stock:print' });
    });

    test('分页参数非法返回 400 明确提示', async () => {
      for (const query of ['?pageSize=15', '?pageSize=0', '?pageSize=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/buttons${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '每页条数只能是 10/20/50/100', data: null });
      }
      for (const query of ['?page=0', '?page=-1', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/buttons${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '页码参数不正确', data: null });
      }
    });

    test('批量删除按钮成功：整批删除并清理角色授权关系', async () => {
      const menu = await createMenu('订单管理');
      const first = (await createButton({ menuId: menu.id, name: '导出', code: 'order:export' })).body
        .data as ButtonItemBody;
      const second = (await createButton({ menuId: menu.id, name: '打印', code: 'order:print' })).body
        .data as ButtonItemBody;
      const role = await withAuth(app.httpRequest().post('/api/roles')).send({
        name: '按钮角色',
        buttonIds: [first.id],
      });
      expect(role.status).toBe(200);

      const res = await batchDeleteButtons([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });
      expect(await listButtons()).toEqual([]);

      const roleDetail = await withAuth(app.httpRequest().get(`/api/roles/${role.body.data.id}`));
      expect(roleDetail.status).toBe(200);
      expect((roleDetail.body.data as { buttonIds: number[] }).buttonIds).toEqual([]);
      await withAuth(app.httpRequest().delete(`/api/roles/${role.body.data.id}`));
    });

    test('内置（默认）按钮不可删除：单个删除与批量删除均整批拒绝并返回具体原因', async () => {
      const formRes = await withAuth(app.httpRequest().post('/api/forms')).send({
        name: '报销单',
        fields: [{ name: 'reason', label: '事由', type: 'input' }],
      });
      expect(formRes.status).toBe(200);
      const formId = formRes.body.data.id as number;
      const formMenu = await withAuth(app.httpRequest().post('/api/menus')).send({
        name: '报销申请',
        icon: '📝',
        sort: 500,
        contentType: 'form',
        target: formId,
      });
      expect(formMenu.status).toBe(200);
      const defaultButton = (await listButtons(formMenu.body.data.id as number))[0];
      expect(defaultButton).toMatchObject({ isDefault: true, code: `menu:${formMenu.body.data.id}:submit` });

      const single = await deleteButton(defaultButton.id);
      expect(single.status).toBe(400);
      expect(single.body).toEqual({ code: 400, message: '内置按钮「提交审批」不可删除', data: null });

      const orderMenu = await createMenu('订单管理');
      const custom = (await createButton({ menuId: orderMenu.id, name: '导出', code: 'order:export' })).body
        .data as ButtonItemBody;
      const batch = await batchDeleteButtons([custom.id, defaultButton.id]);
      expect(batch.status).toBe(400);
      expect(batch.body).toEqual({ code: 400, message: '内置按钮「提交审批」不可删除', data: null });

      // 整批原子：自定义按钮未被删除
      expect((await listButtons()).map((button) => button.id)).toEqual([defaultButton.id, custom.id]);

      // 内置按钮默认按钮仍可编辑（如改名称），不影响删除保护
      const update = await updateButton(defaultButton.id, { name: '提交审批（改）' });
      expect(update.status).toBe(200);
    });

    test('整批原子：包含不存在的按钮时整批失败并指出缺失 ID，其他按钮不被删除', async () => {
      const menu = await createMenu('订单管理');
      const custom = (await createButton({ menuId: menu.id, name: '导出', code: 'order:export' })).body
        .data as ButtonItemBody;

      const res = await batchDeleteButtons([custom.id, 999999]);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: 404, message: '按钮不存在（ID：999999）', data: null });
      expect((await listButtons()).map((button) => button.id)).toEqual([custom.id]);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/buttons/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/buttons/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
    });
  });
});
