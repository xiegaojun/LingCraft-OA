import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';

interface ViewColumnBody {
  field: string;
  title: string;
  visible: boolean;
  order: number;
  width: number | null;
  format: string;
  dateFormat: string | null;
}

interface ViewSearchItemBody {
  field: string;
  operator: string;
  control: string;
}

interface ViewItemBody {
  id: number;
  name: string;
  formId: number;
  formName: string | null;
  columns: ViewColumnBody[];
  searchItems: ViewSearchItemBody[];
  pageSize: number;
  createdAt: string | null;
  updatedAt: string | null;
}

interface ViewListBody {
  list: ViewItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface FormItemBody {
  id: number;
  name: string;
  fields: Array<{ name: string; label: string; type: string }>;
}

interface RoleItemBody {
  id: number;
  name: string;
}

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
]);

const FORM_PAYLOAD = {
  name: '订单',
  fields: [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
    {
      name: 'status',
      label: '状态',
      type: 'select',
      options: [
        { label: '待处理', value: 'todo' },
        { label: '已完成', value: 'done' },
      ],
    },
    { name: 'done', label: '是否完成', type: 'switch' },
    { name: 'due_date', label: '截止日期', type: 'date' },
    { name: 'submit_at', label: '提交时间', type: 'datetime' },
    {
      name: 'tags',
      label: '标签',
      type: 'multiSelect',
      options: [
        { label: 'A', value: 'a' },
        { label: 'B', value: 'b' },
      ],
    },
  ],
};

describe('视图定义：CRUD、配置校验与权限（Seam A）', () => {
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
    await resetRbacFixtures();
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(name = '订单'): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ ...FORM_PAYLOAD, name });
    expect(res.status).toBe(200);
    return res.body.data as FormItemBody;
  }

  async function createView(payload: Record<string, unknown>, token = adminToken) {
    return withAuth(app.httpRequest().post('/api/views'), token).send(payload);
  }

  async function listViewsPage(query = '?pageSize=100', token = adminToken): Promise<ViewListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/views${query}`), token);
    expect(res.status).toBe(200);
    return res.body.data as ViewListBody;
  }

  async function listViews(token = adminToken): Promise<ViewItemBody[]> {
    return (await listViewsPage('?pageSize=100', token)).list;
  }

  async function batchDeleteViews(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/views/batch-delete')).send({ ids });
  }

  async function createRole(name: string, payload: Record<string, unknown> = {}): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, ...payload });
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  /** 内置应用固定按钮配置 id（角色权限树） */
  async function fixedButtonConfigIds(menuCode: string): Promise<number[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status).toBe(200);
    const tree = (res.body.data as { tree: Array<{ code: string | null; children: Array<{ configId: number }> }> })
      .tree;
    return (tree.find((node) => node.code === menuCode)?.children ?? []).map((child) => child.configId);
  }

  async function createUser(username: string, roleIds: number[]): Promise<void> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds,
    });
    expect(res.status).toBe(200);
  }

  async function menuIdByCode(code: string): Promise<number> {
    const res = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(res.status).toBe(200);
    const menu = (res.body.data as { list: Array<{ id: number; code: string | null }> }).list.find(
      (item) => item.code === code,
    );
    expect(menu, `builtin menu ${code}`).toBeTruthy();
    return menu!.id;
  }

  test('新建视图：列与搜索项按表单元数据规范化，默认分页 10、列标题缺省取字段标签', async () => {
    const form = await createForm();
    const res = await createView({ name: '订单列表', formId: form.id });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const view = res.body.data as ViewItemBody;
    expect(view).toMatchObject({ name: '订单列表', formId: form.id, formName: '订单', pageSize: 10, searchItems: [] });
    expect(view.id).toBeGreaterThan(0);
    expect(typeof view.createdAt).toBe('string');
    // 省略列配置时默认取表单未隐藏字段（按字段顺序）
    expect(view.columns.map((col) => col.field)).toEqual([
      'title',
      'amount',
      'status',
      'done',
      'due_date',
      'submit_at',
      'tags',
    ]);
    expect(view.columns[0]).toEqual({
      field: 'title',
      title: '标题',
      visible: true,
      order: 0,
      width: null,
      format: 'none',
      dateFormat: null,
    });
    expect(view.columns[1]).toMatchObject({ field: 'amount', title: '金额', order: 1 });
  });

  test('新建视图完整配置：自定义列标题/顺序/宽度/格式化/日期格式、搜索项与分页 50', async () => {
    const form = await createForm();
    const res = await createView({
      name: '订单列表',
      formId: form.id,
      pageSize: 50,
      columns: [
        { field: 'title', title: '订单标题', order: 2, width: 180, format: 'none' },
        { field: 'amount', title: '金额（元）', order: 0, width: 120 },
        { field: 'status', title: '状态', order: 1, format: 'option' },
        { field: 'done', order: 3, format: 'switch' },
        { field: 'due_date', order: 4, format: 'date', dateFormat: 'YYYY年MM月DD日' },
        { field: 'submit_at', order: 5, format: 'date', visible: false },
      ],
      searchItems: [
        { field: 'title', operator: 'contains', control: 'input' },
        { field: 'amount', operator: 'between', control: 'number' },
        { field: 'due_date', operator: 'gte', control: 'date' },
        { field: 'status', operator: 'eq' },
        { field: 'done', operator: 'eq', control: 'switch' },
      ],
    });
    expect(res.status).toBe(200);
    const view = res.body.data as ViewItemBody;
    expect(view.pageSize).toBe(50);
    // 按 order 升序返回并规范化为 0..n-1
    expect(view.columns.map((col) => [col.field, col.order])).toEqual([
      ['amount', 0],
      ['status', 1],
      ['title', 2],
      ['done', 3],
      ['due_date', 4],
      ['submit_at', 5],
    ]);
    expect(view.columns.find((col) => col.field === 'title')).toMatchObject({
      title: '订单标题',
      width: 180,
      format: 'none',
      visible: true,
      dateFormat: null,
    });
    expect(view.columns.find((col) => col.field === 'amount')).toMatchObject({
      title: '金额（元）',
      width: 120,
      format: 'none',
      visible: true,
    });
    expect(view.columns.find((col) => col.field === 'status')).toMatchObject({ format: 'option' });
    expect(view.columns.find((col) => col.field === 'done')).toMatchObject({ format: 'switch', width: null });
    expect(view.columns.find((col) => col.field === 'due_date')).toMatchObject({
      title: '截止日期',
      format: 'date',
      dateFormat: 'YYYY年MM月DD日',
    });
    expect(view.columns.find((col) => col.field === 'submit_at')).toMatchObject({ visible: false, format: 'date' });
    expect(view.searchItems).toEqual([
      { field: 'title', operator: 'contains', control: 'input' },
      { field: 'amount', operator: 'between', control: 'number' },
      { field: 'due_date', operator: 'gte', control: 'date' },
      { field: 'status', operator: 'eq', control: 'select' },
      { field: 'done', operator: 'eq', control: 'switch' },
    ]);
  });

  test('非法视图配置被拒（名称/表单/列/搜索项/分页），且不落库', async () => {
    const form = await createForm();
    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      { payload: { formId: form.id }, message: '请输入视图名称' },
      { payload: { name: '视图', formId: 999999 }, message: '目标表单不存在' },
      { payload: { name: '视图' }, message: '请选择数据源表单' },
      {
        payload: { name: '视图', formId: form.id, columns: [{ field: 'not_exist' }] },
        message: '列字段「not_exist」不存在',
      },
      {
        payload: { name: '视图', formId: form.id, columns: [{ field: 'title' }, { field: 'title' }] },
        message: '列字段「title」重复',
      },
      {
        payload: { name: '视图', formId: form.id, columns: [{ field: 'title', format: 'money' }] },
        message: '列「标题」的格式化方式不支持',
      },
      {
        payload: { name: '视图', formId: form.id, columns: [{ field: 'title', width: 0 }] },
        message: '列「标题」的宽度必须是 1-2000 的整数',
      },
      {
        payload: { name: '视图', formId: form.id, columns: [{ field: 'due_date', dateFormat: 'QQ-2024' }] },
        message: '列「截止日期」的日期格式不合法',
      },
      {
        payload: { name: '视图', formId: form.id, searchItems: [{ field: 'nope', operator: 'eq' }] },
        message: '搜索项字段「nope」不存在',
      },
      {
        payload: { name: '视图', formId: form.id, searchItems: [{ field: 'title', operator: 'like' }] },
        message: '不支持的筛选运算符「like」',
      },
      {
        payload: { name: '视图', formId: form.id, searchItems: [{ field: 'amount', operator: 'contains' }] },
        message: '字段「金额」不支持运算符「contains」',
      },
      {
        payload: { name: '视图', formId: form.id, searchItems: [{ field: 'done', operator: 'between' }] },
        message: '字段「是否完成」不支持运算符「between」',
      },
      {
        payload: {
          name: '视图',
          formId: form.id,
          searchItems: [{ field: 'title', operator: 'eq', control: 'slider' }],
        },
        message: '搜索项字段「标题」的控件「slider」不支持',
      },
      { payload: { name: '视图', formId: form.id, pageSize: 15 }, message: '分页大小仅支持 10、20、50、100' },
    ];

    for (const item of cases) {
      const res = await createView(item.payload);
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
    }
    expect(await listViews()).toEqual([]);
  });

  test('搜索项运算符白名单：15 种统一运算符按字段类型校验（新运算符可保存、非法组合被拒）', async () => {
    const form = await createForm();
    const accepted = [
      { field: 'title', operator: 'notContains', control: 'input' },
      { field: 'title', operator: 'startsWith', control: 'input' },
      { field: 'title', operator: 'endsWith', control: 'input' },
      { field: 'title', operator: 'in', control: 'input' },
      { field: 'title', operator: 'notIn', control: 'input' },
      { field: 'title', operator: 'isNull', control: 'input' },
      // 兼容 v1 旧配置：文本类比较运算符仍被接受
      { field: 'title', operator: 'gt', control: 'input' },
      { field: 'title', operator: 'gte', control: 'input' },
      { field: 'title', operator: 'lt', control: 'input' },
      { field: 'title', operator: 'lte', control: 'input' },
      { field: 'title', operator: 'between', control: 'input' },
      { field: 'amount', operator: 'isNull', control: 'number' },
      { field: 'amount', operator: 'notNull', control: 'number' },
      { field: 'due_date', operator: 'isNull', control: 'date' },
      { field: 'status', operator: 'in', control: 'select' },
      { field: 'status', operator: 'notIn', control: 'select' },
      { field: 'tags', operator: 'notContains', control: 'select' },
      { field: 'tags', operator: 'in', control: 'select' },
      { field: 'done', operator: 'isNull', control: 'switch' },
    ];
    const res = await createView({ name: '扩展运算符视图', formId: form.id, searchItems: accepted });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body.data as ViewItemBody).searchItems).toEqual(accepted);

    const invalid = [
      { item: { field: 'amount', operator: 'in' }, message: '字段「金额」不支持运算符「in」' },
      { item: { field: 'amount', operator: 'startsWith' }, message: '字段「金额」不支持运算符「startsWith」' },
      { item: { field: 'status', operator: 'contains' }, message: '字段「状态」不支持运算符「contains」' },
      { item: { field: 'done', operator: 'in' }, message: '字段「是否完成」不支持运算符「in」' },
      { item: { field: 'tags', operator: 'eq' }, message: '字段「标签」不支持运算符「eq」' },
      { item: { field: 'title', operator: 'regex' }, message: '不支持的筛选运算符「regex」' },
    ];
    for (const { item, message } of invalid) {
      const bad = await createView({ name: '非法运算符视图', formId: form.id, searchItems: [item] });
      expect(bad.status, JSON.stringify(item)).toBe(400);
      expect(bad.body.message, JSON.stringify(item)).toContain(message);
    }
  });

  test('视图列表搜索、更新（重校验配置）与软删：删除后详情/更新/再次删除 404，列表排除', async () => {
    const form = await createForm();
    const firstRes = await createView({ name: '订单列表', formId: form.id });
    expect(firstRes.status).toBe(200);
    const first = firstRes.body.data as ViewItemBody;
    const secondRes = await createView({ name: '客户列表', formId: form.id, pageSize: 10 });
    expect(secondRes.status).toBe(200);
    const second = secondRes.body.data as ViewItemBody;

    expect((await listViews()).map((view) => view.id)).toEqual([first.id, second.id]);

    const searchRes = await withAuth(app.httpRequest().get('/api/views?keyword=客户'));
    expect(searchRes.status).toBe(200);
    expect((searchRes.body.data as ViewListBody).list.map((view) => view.name)).toEqual(['客户列表']);

    // 更新：名称/分页/列/搜索项
    const updateRes = await withAuth(app.httpRequest().put(`/api/views/${first.id}`)).send({
      name: '订单列表（新）',
      pageSize: 100,
      columns: [
        { field: 'title', title: '订单', format: 'none', order: 1 },
        { field: 'status', title: '状态', format: 'option', order: 0 },
      ],
      searchItems: [{ field: 'title', operator: 'eq', control: 'input' }],
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data).toMatchObject({
      id: first.id,
      name: '订单列表（新）',
      formId: form.id,
      formName: '订单',
      pageSize: 100,
      searchItems: [{ field: 'title', operator: 'eq', control: 'input' }],
    });
    expect((updateRes.body.data as ViewItemBody).columns.map((col) => col.field)).toEqual(['status', 'title']);

    // 更新时非法配置被拒，原配置保持不变
    const badUpdate = await withAuth(app.httpRequest().put(`/api/views/${first.id}`)).send({
      columns: [{ field: 'ghost' }],
    });
    expect(badUpdate.status).toBe(400);
    expect(badUpdate.body.message).toContain('列字段「ghost」不存在');
    const afterBad = await withAuth(app.httpRequest().get(`/api/views/${first.id}`));
    expect(afterBad.status).toBe(200);
    expect((afterBad.body.data as ViewItemBody).name).toBe('订单列表（新）');

    // 软删：列表排除，详情/更新/再次删除 404；被删除表单不可作为数据源
    const deleteRes = await withAuth(app.httpRequest().delete(`/api/views/${first.id}`));
    expect(deleteRes.status).toBe(200);
    expect((await listViews()).map((view) => view.id)).toEqual([second.id]);
    expect((await withAuth(app.httpRequest().get(`/api/views/${first.id}`))).status).toBe(404);
    expect((await withAuth(app.httpRequest().put(`/api/views/${first.id}`)).send({ name: 'x' })).status).toBe(404);
    expect((await withAuth(app.httpRequest().delete(`/api/views/${first.id}`))).status).toBe(404);

    const formDeleteRes = await withAuth(app.httpRequest().delete(`/api/forms/${form.id}`));
    expect(formDeleteRes.status).toBe(200);
    const deletedFormView = await createView({ name: '已删表单视图', formId: form.id });
    expect(deletedFormView.status).toBe(400);
    expect(deletedFormView.body.message).toContain('目标表单不存在');
  });

  test('权限：视图管理接口需 view-design 菜单权限；拥有 view-design 可读写并获取设计器表单候选项', async () => {
    const form = await createForm();
    const created = await createView({ name: '订单列表', formId: form.id });
    expect(created.status).toBe(200);
    const view = created.body.data as ViewItemBody;

    // 无任何权限的普通用户：全部拒绝 403
    const nobodyRole = await createRole('nobody-role', { menuIds: [] });
    await createUser('nobody', [nobodyRole.id]);
    const nobodyToken = (await loginAs(app, 'nobody', 'nobody-pass')).token;
    const deniedChecks: Array<{
      method: 'get' | 'post' | 'put' | 'delete';
      url: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'get', url: '/api/views' },
      { method: 'get', url: '/api/views/options' },
      { method: 'get', url: `/api/views/${view.id}` },
      { method: 'post', url: '/api/views', body: { name: 'x', formId: form.id } },
      { method: 'put', url: `/api/views/${view.id}`, body: { name: 'x' } },
      { method: 'delete', url: `/api/views/${view.id}` },
      { method: 'post', url: '/api/views/batch-delete', body: { ids: [view.id] } },
    ];
    for (const check of deniedChecks) {
      const res = await withAuth(app.httpRequest()[check.method](check.url), nobodyToken).send(check.body ?? {});
      expect(res.status, `${check.method.toUpperCase()} ${check.url}`).toBe(403);
      expect(res.body.code).toBe(403);
      expect(res.body.data).toBeNull();
      expect(res.body.message).toContain('无权限访问');
    }

    // 拥有 view-design 菜单及其固定按钮：视图 CRUD 与设计器候选项可用，但跨模块（表单/菜单/用户）仍 403
    const viewDesignId = await menuIdByCode('view-design');
    const designerRole = await createRole('view-designer-role', {
      menuIds: [viewDesignId],
      buttonConfigIds: await fixedButtonConfigIds('view-design'),
    });
    await createUser('view-designer', [designerRole.id]);
    const designerToken = (await loginAs(app, 'view-designer', 'view-designer-pass')).token;

    const optionsRes = await withAuth(app.httpRequest().get('/api/views/options'), designerToken);
    expect(optionsRes.status).toBe(200);
    const forms = optionsRes.body.data.forms as Array<{ id: number; name: string; fields: Array<{ name: string }> }>;
    expect(forms.map((item) => item.id)).toEqual([form.id]);
    expect(forms[0].name).toBe('订单');
    expect(forms[0].fields.map((field) => field.name)).toEqual([
      'title',
      'amount',
      'status',
      'done',
      'due_date',
      'submit_at',
      'tags',
    ]);

    const createdByDesigner = await createView(
      {
        name: '设计器视图',
        formId: form.id,
        columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
        searchItems: [{ field: 'title', operator: 'eq', control: 'input' }],
        pageSize: 20,
      },
      designerToken,
    );
    expect(createdByDesigner.status).toBe(200);
    const designerView = createdByDesigner.body.data as ViewItemBody;
    const list = await listViews(designerToken);
    expect(list.map((item) => item.id)).toEqual([view.id, designerView.id]);
    const detail = await withAuth(app.httpRequest().get(`/api/views/${designerView.id}`), designerToken);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ name: '设计器视图', formName: '订单' });
    const updated = await withAuth(app.httpRequest().put(`/api/views/${designerView.id}`), designerToken).send({
      name: '设计器视图（改）',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ name: '设计器视图（改）' });
    const removed = await withAuth(app.httpRequest().delete(`/api/views/${designerView.id}`), designerToken);
    expect(removed.status).toBe(200);

    for (const url of ['/api/forms', '/api/menus', '/api/users', '/api/roles']) {
      const denied = await withAuth(app.httpRequest().get(url), designerToken);
      expect(denied.status, url).toBe(403);
    }
  });

  describe('视图列表分页搜索、数据源筛选与批量删除', () => {
    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片', async () => {
      expect(await listViewsPage('')).toEqual({ list: [], total: 0, page: 1, pageSize: 10 });

      const form = await createForm();
      for (let index = 1; index <= 11; index += 1) {
        const res = await createView({ name: `批量视图${String(index).padStart(2, '0')}`, formId: form.id });
        expect(res.status).toBe(200);
      }
      const all = await listViewsPage();
      expect(all.total).toBe(11);
      const first = await listViewsPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 11, page: 1, pageSize: 10 });
      expect(first.list.map((view) => view.id)).toEqual(all.list.slice(0, 10).map((view) => view.id));
      const second = await listViewsPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(second.list.map((view) => view.name)).toEqual(['批量视图11']);
      expect(await listViewsPage('?page=5&pageSize=10')).toMatchObject({ total: 11, page: 5, pageSize: 10, list: [] });
      for (const size of [10, 20, 50, 100]) {
        expect((await listViewsPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('数据源筛选（formId）与名称搜索、重置语义、分页组合；api 数据源视图不匹配任何表单筛选', async () => {
      const formA = await createForm('订单表单');
      const formB = await createForm('客户表单');
      const viewsA: ViewItemBody[] = [];
      for (let index = 1; index <= 11; index += 1) {
        const res = await createView({ name: `订单视图${String(index).padStart(2, '0')}`, formId: formA.id });
        expect(res.status).toBe(200);
        viewsA.push(res.body.data as ViewItemBody);
      }
      const viewB1 = (await createView({ name: '客户列表', formId: formB.id })).body.data as ViewItemBody;
      const viewB2 = (await createView({ name: '客户导出', formId: formB.id })).body.data as ViewItemBody;

      // 仅按数据源筛选
      const filteredB = await listViewsPage(`?formId=${formB.id}`);
      expect(filteredB.total).toBe(2);
      expect(filteredB.list.map((view) => view.id)).toEqual([viewB1.id, viewB2.id]);

      // 数据源 + 名称关键字组合
      const combined = await listViewsPage(`?formId=${formB.id}&keyword=${encodeURIComponent('导出')}`);
      expect(combined.total).toBe(1);
      expect(combined.list.map((view) => view.id)).toEqual([viewB2.id]);

      // 数据源 + 分页组合
      const pagedA = await listViewsPage(`?formId=${formA.id}&page=2&pageSize=10`);
      expect(pagedA).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(pagedA.list.map((view) => view.id)).toEqual([viewsA[10].id]);

      // 不存在的表单 id 返回空列表
      expect(await listViewsPage('?formId=999999')).toMatchObject({ total: 0, list: [] });

      // 非法数据源参数与分页参数
      for (const query of ['?formId=abc', '?formId=0', '?formId=-1']) {
        const res = await withAuth(app.httpRequest().get(`/api/views${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '数据源表单参数不正确', data: null });
      }
      for (const query of ['?pageSize=15', '?pageSize=0', '?page=0', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/views${query}`));
        expect(res.status, query).toBe(400);
      }
    });

    test('批量删除视图：整批软删，返回 data: null；列表与详情不再可见', async () => {
      const form = await createForm();
      const first = (await createView({ name: '待删视图一', formId: form.id })).body.data as ViewItemBody;
      const second = (await createView({ name: '待删视图二', formId: form.id })).body.data as ViewItemBody;

      const res = await batchDeleteViews([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect(await listViews()).toEqual([]);
      expect((await withAuth(app.httpRequest().get(`/api/views/${first.id}`))).status).toBe(404);
      expect((await withAuth(app.httpRequest().get(`/api/views/${second.id}`))).status).toBe(404);
    });

    test('整批原子：包含不存在或已软删的视图时整批失败并指出具体 ID，其他视图不被删除', async () => {
      const form = await createForm();
      const active = (await createView({ name: '保留视图', formId: form.id })).body.data as ViewItemBody;
      const removed = (await createView({ name: '已删视图', formId: form.id })).body.data as ViewItemBody;
      expect((await withAuth(app.httpRequest().delete(`/api/views/${removed.id}`))).status).toBe(200);

      const missing = await batchDeleteViews([active.id, 999999]);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '视图不存在（ID：999999）', data: null });

      const deleted = await batchDeleteViews([active.id, removed.id]);
      expect(deleted.status).toBe(404);
      expect(deleted.body).toEqual({ code: 404, message: `视图不存在（ID：${removed.id}）`, data: null });

      expect((await listViews()).map((view) => view.id)).toEqual([active.id]);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/views/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/views/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
    });
  });
});
