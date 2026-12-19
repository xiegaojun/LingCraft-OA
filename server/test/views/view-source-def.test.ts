import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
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
  label?: string;
  param?: string;
}

interface ViewApiConfigBody {
  url: string;
  method: string;
  headers: Array<{ name: string; value: string }>;
  pageParam: string;
  pageSizeParam: string;
  listPath: string;
  totalPath: string | null;
  timeoutMs: number;
}

interface ViewItemBody {
  id: number;
  name: string;
  sourceType: string;
  formId: number | null;
  formName: string | null;
  apiConfig: ViewApiConfigBody | null;
  columns: ViewColumnBody[];
  searchItems: ViewSearchItemBody[];
  joinedFields: Array<{ name: string; label: string; type: string }>;
  pageSize: number;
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

const CUSTOMER_FIELDS = [
  { name: 'customer_name', label: '客户名称', type: 'input', required: true },
  {
    name: 'level',
    label: '客户等级',
    type: 'select',
    options: [
      { label: '重点客户', value: 'vip' },
      { label: '普通客户', value: 'normal' },
    ],
  },
  { name: 'credit', label: '授信额度', type: 'number' },
  { name: 'remark', label: '备注', type: 'textarea', hidden: true },
];

function orderFields(customerFormId: number) {
  return [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
    { name: 'customer', label: '客户', type: 'relation', targetFormId: customerFormId },
  ];
}

const API_CONFIG = {
  url: 'http://127.0.0.1:9999/api/items?fixed=1',
  method: 'post',
  headers: [{ name: 'X-Api-Key', value: 'secret' }],
  pageParam: 'p',
  pageSizeParam: 'size',
  listPath: 'data.records',
  totalPath: 'data.total',
  timeoutMs: 3000,
};

describe('视图数据源类型：单表单 / 组合多个表单（join）/ 自定义 API 的配置校验与持久化（Seam A）', () => {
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

  async function createForm(name: string, fields: unknown[]): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ name, fields });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createView(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/views')).send(payload);
  }

  async function listViews(): Promise<ViewItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/views?pageSize=100'));
    expect(res.status).toBe(200);
    return (res.body.data as { list: ViewItemBody[] }).list;
  }

  async function getView(id: number): Promise<ViewItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/views/${id}`));
    expect(res.status).toBe(200);
    return res.body.data as ViewItemBody;
  }

  async function updateView(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/views/${id}`)).send(payload);
  }

  async function seedForms(): Promise<{ customerFormId: number; orderFormId: number }> {
    const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
    const orderFormId = await createForm('订单', orderFields(customerFormId));
    return { customerFormId, orderFormId };
  }

  test('单表单视图缺省 sourceType=single，返回 apiConfig=null 与空 joinedFields（兼容旧配置）', async () => {
    const { orderFormId } = await seedForms();
    const res = await createView({ name: '订单列表', formId: orderFormId });
    expect(res.status).toBe(200);
    const view = res.body.data as ViewItemBody;
    expect(view).toMatchObject({ sourceType: 'single', formId: orderFormId, formName: '订单', apiConfig: null });
    expect(view.joinedFields).toEqual([]);
    expect(view.columns.map((col) => col.field)).toEqual(['title', 'amount', 'customer']);
    // 旧表单视图仍可正常读取
    expect(await getView(view.id)).toMatchObject({ sourceType: 'single', formId: orderFormId });
  });

  test('组合多个表单（join）：被关联表单字段以 relation.target 寻址，列与搜索项按元数据规范化，并返回 joinedFields', async () => {
    const { customerFormId, orderFormId } = await seedForms();
    const res = await createView({
      name: '订单组合视图',
      sourceType: 'join',
      formId: orderFormId,
      columns: [
        { field: 'title', title: '订单标题' },
        { field: 'customer.customer_name', title: '客户名称' },
        { field: 'customer.level', format: 'option' },
        { field: 'customer.credit', format: 'none', width: 120 },
      ],
      searchItems: [
        { field: 'customer.customer_name', operator: 'contains', control: 'input' },
        { field: 'customer.credit', operator: 'gte' },
        { field: 'customer.level', operator: 'eq', control: 'select' },
      ],
      pageSize: 50,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const view = res.body.data as ViewItemBody;
    expect(view).toMatchObject({
      name: '订单组合视图',
      sourceType: 'join',
      formId: orderFormId,
      formName: '订单',
      apiConfig: null,
      pageSize: 50,
    });
    expect(view.columns.map((col) => [col.field, col.title, col.order])).toEqual([
      ['title', '订单标题', 0],
      ['customer.customer_name', '客户名称', 1],
      ['customer.level', '客户 / 客户等级', 2],
      ['customer.credit', '客户 / 授信额度', 3],
    ]);
    expect(view.columns[2]).toMatchObject({ format: 'option', width: null });
    expect(view.columns[3]).toMatchObject({ format: 'none', width: 120 });
    expect(view.searchItems).toEqual([
      { field: 'customer.customer_name', operator: 'contains', control: 'input' },
      { field: 'customer.credit', operator: 'gte', control: 'number' },
      { field: 'customer.level', operator: 'eq', control: 'select' },
    ]);
    // 被关联表单未隐藏字段可作为组合字段元数据返回（不含隐藏字段 remark）
    expect(view.joinedFields.map((field) => field.name)).toEqual([
      'customer.customer_name',
      'customer.level',
      'customer.credit',
    ]);
    expect(view.joinedFields[0]).toMatchObject({ label: '客户 / 客户名称', type: 'input' });
    expect(view.joinedFields[1]).toMatchObject({ label: '客户 / 客户等级', type: 'select' });

    // 重新加载：详情与列表保持一致
    expect(await getView(view.id)).toMatchObject({ sourceType: 'join', formId: orderFormId });
    const listed = (await listViews()).find((item) => item.id === view.id)!;
    expect(listed.sourceType).toBe('join');
    expect(listed.columns.map((col) => col.field)).toContain('customer.customer_name');
    expect(listed.joinedFields.map((field) => field.name)).toEqual([
      'customer.customer_name',
      'customer.level',
      'customer.credit',
    ]);
    expect(customerFormId).toBeGreaterThan(0);
  });

  test('组合视图非法配置被明确拒绝（不存在的关联字段/非关联字段/被关联字段/隐藏字段/已删除目标表单）', async () => {
    const { customerFormId, orderFormId } = await seedForms();

    // 带隐藏关联字段的主表单 + 指向将被删除目标表单的关联字段
    const archivedFormId = await createForm('归档单', [{ name: 'subject', label: '主题', type: 'input' }]);
    const extraFormId = await createForm('扩展单', [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'archived', label: '归档', type: 'relation', targetFormId: archivedFormId },
      { name: 'secret_rel', label: '机密关联', type: 'relation', targetFormId: customerFormId, hidden: true },
    ]);
    const delRes = await withAuth(app.httpRequest().delete(`/api/forms/${archivedFormId}`));
    expect(delRes.status).toBe(200);

    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      {
        payload: { name: 'j', sourceType: 'join', formId: orderFormId, columns: [{ field: 'ghost.x' }] },
        message: '列字段「ghost.x」不存在：主表单不存在关联字段「ghost」',
      },
      {
        payload: { name: 'j', sourceType: 'join', formId: orderFormId, columns: [{ field: 'title.x' }] },
        message: '列字段「title.x」不存在：「title」不是关联表单字段',
      },
      {
        payload: { name: 'j', sourceType: 'join', formId: orderFormId, columns: [{ field: 'customer.nope' }] },
        message: '列字段「customer.nope」不存在：关联表单「客户」中不存在字段「nope」',
      },
      {
        payload: { name: 'j', sourceType: 'join', formId: orderFormId, columns: [{ field: 'customer.remark' }] },
        message: '列字段「customer.remark」不存在：关联表单「客户」的字段「备注」已隐藏',
      },
      {
        payload: { name: 'j', sourceType: 'join', formId: orderFormId, columns: [{ field: 'customer.a.b' }] },
        message: '列字段「customer.a.b」不存在',
      },
      {
        payload: {
          name: 'j',
          sourceType: 'join',
          formId: orderFormId,
          searchItems: [{ field: 'customer.level', operator: 'contains' }],
        },
        message: '字段「客户 / 客户等级」不支持运算符「contains」',
      },
      {
        payload: {
          name: 'j',
          sourceType: 'join',
          formId: orderFormId,
          searchItems: [{ field: 'customer.ghost', operator: 'eq' }],
        },
        message: '搜索项字段「customer.ghost」不存在：关联表单「客户」中不存在字段「ghost」',
      },
      {
        payload: {
          name: 'j',
          sourceType: 'join',
          formId: orderFormId,
          columns: [{ field: 'customer.customer_name' }, { field: 'customer.customer_name' }],
        },
        message: '列字段「customer.customer_name」重复',
      },
      {
        payload: { name: 'j', sourceType: 'join', formId: extraFormId, columns: [{ field: 'archived.subject' }] },
        message: '列字段「archived.subject」不存在：关联字段「归档」的目标表单不存在或已删除',
      },
      {
        payload: {
          name: 'j',
          sourceType: 'join',
          formId: extraFormId,
          columns: [{ field: 'secret_rel.customer_name' }],
        },
        message: '列字段「secret_rel.customer_name」不存在：关联字段「机密关联」已隐藏',
      },
      {
        payload: { name: 'j', sourceType: 'join', formId: 999999 },
        message: '目标表单不存在',
      },
      {
        payload: { name: 'j', sourceType: 'join' },
        message: '请选择数据源表单',
      },
      { payload: { name: 'j', sourceType: 'graphql', formId: orderFormId }, message: '数据源类型不支持' },
    ];

    for (const item of cases) {
      const res = await createView(item.payload);
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
    }
    expect(await listViews()).toEqual([]);
  });

  test('自定义 API 数据源：配置规范化/缺省值/持久化与重载', async () => {
    const res = await createView({
      name: '外部列表',
      sourceType: 'api',
      apiConfig: API_CONFIG,
      columns: [
        { field: 'id', title: '编号', width: 80 },
        { field: 'name', title: '名称' },
        { field: 'created_at', format: 'date', dateFormat: 'YYYY-MM-DD' },
      ],
      searchItems: [
        { field: 'keyword', label: '关键字', param: 'q', operator: 'contains', control: 'input' },
        { field: 'status', operator: 'eq', control: 'switch' },
      ],
      pageSize: 50,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const view = res.body.data as ViewItemBody;
    expect(view).toMatchObject({
      name: '外部列表',
      sourceType: 'api',
      formId: null,
      formName: null,
      pageSize: 50,
      joinedFields: [],
    });
    expect(view.apiConfig).toEqual({
      url: API_CONFIG.url,
      method: 'POST',
      headers: [{ name: 'X-Api-Key', value: 'secret' }],
      pageParam: 'p',
      pageSizeParam: 'size',
      listPath: 'data.records',
      totalPath: 'data.total',
      timeoutMs: 3000,
    });
    expect(view.columns.map((col) => [col.field, col.title, col.format, col.dateFormat])).toEqual([
      ['id', '编号', 'none', null],
      ['name', '名称', 'none', null],
      ['created_at', 'created_at', 'date', 'YYYY-MM-DD'],
    ]);
    expect(view.searchItems).toEqual([
      { field: 'keyword', operator: 'contains', control: 'input', label: '关键字', param: 'q' },
      { field: 'status', operator: 'eq', control: 'switch', label: 'status', param: 'status' },
    ]);

    // 重新加载
    expect(await getView(view.id)).toEqual(view);
    const listed = (await listViews()).find((item) => item.id === view.id)!;
    expect(listed).toMatchObject({ sourceType: 'api', formId: null, apiConfig: view.apiConfig });

    // 缺省值：method=GET、headers=[]、pageParam=page、pageSizeParam=pageSize、totalPath=null、timeoutMs=5000、columns=[]
    const minimal = await createView({
      name: '最小 API 视图',
      sourceType: 'api',
      apiConfig: { url: 'https://example.com/items', listPath: 'items' },
    });
    expect(minimal.status, JSON.stringify(minimal.body)).toBe(200);
    const minimalView = minimal.body.data as ViewItemBody;
    expect(minimalView.apiConfig).toEqual({
      url: 'https://example.com/items',
      method: 'GET',
      headers: [],
      pageParam: 'page',
      pageSizeParam: 'pageSize',
      listPath: 'items',
      totalPath: null,
      timeoutMs: 5000,
    });
    expect(minimalView.columns).toEqual([]);
    expect(minimalView.searchItems).toEqual([]);
    expect(minimalView.formId).toBeNull();
  });

  test('自定义 API 非法配置被拒绝（协议/URL/方法/请求头/JSON Path/超时/列/搜索项）', async () => {
    const validConfig = { url: 'http://127.0.0.1:9999/items', listPath: 'items' };
    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      {
        payload: { name: 'a', sourceType: 'api', formId: 1, apiConfig: validConfig },
        message: '自定义 API 数据源不能指定表单',
      },
      { payload: { name: 'a', sourceType: 'api' }, message: '请配置 API 数据源' },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, url: 'ftp://example.com/items' } },
        message: 'API 地址仅支持 http/https 协议',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, url: 'file:///etc/passwd' } },
        message: 'API 地址仅支持 http/https 协议',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, url: 'javascript:alert(1)' } },
        message: 'API 地址仅支持 http/https 协议',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, url: 'not a url' } },
        message: 'API 地址格式不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, url: '' } },
        message: '请填写 API 地址',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, method: 'DELETE' } },
        message: '请求方法仅支持 GET、POST',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, headers: 'bad' } },
        message: '请求头格式错误',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: { ...validConfig, headers: [{ name: 'Bad Header', value: 'x' }] },
        },
        message: '请求头名称不合法',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: { ...validConfig, headers: [{ name: 'X-A', value: 'a\r\nb' }] },
        },
        message: '请求头「X-A」的值不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, headers: [{ name: 'X-A', value: '' }] } },
        message: '请求头「X-A」的值不能为空',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, pageParam: 'a b' } },
        message: '页码参数名不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, pageSizeParam: 'a b' } },
        message: '分页大小参数名不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { url: validConfig.url } },
        message: '列表 JSON Path不能为空',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, listPath: 'data..list' } },
        message: '列表 JSON Path不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, totalPath: 'a.b[' } },
        message: '总数 JSON Path不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, timeoutMs: 50 } },
        message: '超时时间必须是 100-30000 的整数',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: { ...validConfig, timeoutMs: 60000 } },
        message: '超时时间必须是 100-30000 的整数',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: validConfig,
          columns: [{ field: 'id', format: 'relation' }],
        },
        message: '列「id」的格式化方式不支持',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: validConfig, columns: [{ field: 'bad field' }] },
        message: '列字段「bad field」格式不合法',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: validConfig, columns: [{ field: 'id' }, { field: 'id' }] },
        message: '列字段「id」重复',
      },
      {
        payload: { name: 'a', sourceType: 'api', apiConfig: validConfig, searchItems: [{ operator: 'eq' }] },
        message: '搜索项字段不能为空',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: validConfig,
          searchItems: [
            { field: 'keyword', operator: 'eq' },
            { field: 'keyword', operator: 'contains' },
          ],
        },
        message: '搜索项字段「keyword」重复',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: validConfig,
          searchItems: [{ field: 'keyword', operator: 'like' }],
        },
        message: '不支持的筛选运算符「like」',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: validConfig,
          searchItems: [{ field: 'keyword', operator: 'eq', param: 'q q' }],
        },
        message: '搜索项字段「keyword」的查询参数名不合法',
      },
      {
        payload: {
          name: 'a',
          sourceType: 'api',
          apiConfig: validConfig,
          searchItems: [{ field: 'keyword', operator: 'eq', control: 'slider' }],
        },
        message: '搜索项字段「keyword」的控件「slider」不支持',
      },
    ];

    for (const item of cases) {
      const res = await createView(item.payload);
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
    }
    expect(await listViews()).toEqual([]);
  });

  test('更新视图：可在单表单/组合/API 间切换并重新校验；非法更新不改变原配置', async () => {
    const { orderFormId } = await seedForms();
    const created = await createView({
      name: '切换视图',
      formId: orderFormId,
      columns: [{ field: 'title', title: '订单标题' }],
      searchItems: [{ field: 'title', operator: 'contains' }],
    });
    expect(created.status).toBe(200);
    const view = created.body.data as ViewItemBody;

    // 单表单 → 组合（沿用主表单，新增被关联列）
    const toJoin = await updateView(view.id, {
      sourceType: 'join',
      columns: [{ field: 'title' }, { field: 'customer.customer_name' }],
      searchItems: [{ field: 'customer.customer_name', operator: 'contains' }],
    });
    expect(toJoin.status, JSON.stringify(toJoin.body)).toBe(200);
    expect(toJoin.body.data).toMatchObject({ sourceType: 'join', formId: orderFormId, apiConfig: null });
    expect((toJoin.body.data as ViewItemBody).columns.map((col) => col.field)).toEqual([
      'title',
      'customer.customer_name',
    ]);

    // 组合 → 单表单但保留组合列：明确拒绝（原配置不变）
    const badBack = await updateView(view.id, { sourceType: 'single' });
    expect(badBack.status).toBe(400);
    expect(badBack.body.message).toContain('列字段「customer.customer_name」不存在');
    expect((await getView(view.id)).sourceType).toBe('join');

    // 组合非法列：拒绝且原配置不变
    const badJoin = await updateView(view.id, { columns: [{ field: 'customer.ghost' }] });
    expect(badJoin.status).toBe(400);
    expect(badJoin.body.message).toContain('关联表单「客户」中不存在字段「ghost」');
    expect((await getView(view.id)).columns.map((col) => col.field)).toEqual(['title', 'customer.customer_name']);

    // 组合 → 单表单并提供合法列
    const backToSingle = await updateView(view.id, {
      sourceType: 'single',
      columns: [{ field: 'title' }],
      searchItems: [{ field: 'title', operator: 'contains' }],
    });
    expect(backToSingle.status).toBe(200);
    expect(backToSingle.body.data).toMatchObject({ sourceType: 'single', formId: orderFormId, apiConfig: null });

    // 单表单 → 自定义 API：清空 formId，需合法 apiConfig，既有列按 API 规则重校验
    const apiMissingConfig = await updateView(view.id, { sourceType: 'api' });
    expect(apiMissingConfig.status).toBe(400);
    expect(apiMissingConfig.body.message).toContain('请配置 API 数据源');

    const apiWithForm = await updateView(view.id, { sourceType: 'api', formId: orderFormId, apiConfig: API_CONFIG });
    expect(apiWithForm.status).toBe(400);
    expect(apiWithForm.body.message).toContain('自定义 API 数据源不能指定表单');

    const toApi = await updateView(view.id, {
      sourceType: 'api',
      apiConfig: API_CONFIG,
      searchItems: [{ field: 'keyword', param: 'q', operator: 'contains', control: 'input' }],
    });
    expect(toApi.status, JSON.stringify(toApi.body)).toBe(200);
    expect(toApi.body.data).toMatchObject({
      sourceType: 'api',
      formId: null,
      formName: null,
      apiConfig: { ...API_CONFIG, method: 'POST' },
    });
    // 既有列 field=title 是合法 API 列标识，被保留
    expect((toApi.body.data as ViewItemBody).columns.map((col) => col.field)).toEqual(['title']);

    // API 更新非法地址被拒，原配置不变
    const badApi = await updateView(view.id, { apiConfig: { ...API_CONFIG, url: 'gopher://example.com' } });
    expect(badApi.status).toBe(400);
    expect(badApi.body.message).toContain('仅支持 http/https 协议');
    expect((await getView(view.id)).apiConfig?.url).toBe(API_CONFIG.url);

    // API → 单表单：必须提供 formId
    const apiToSingleMissing = await updateView(view.id, { sourceType: 'single', columns: [{ field: 'title' }] });
    expect(apiToSingleMissing.status).toBe(400);
    expect(apiToSingleMissing.body.message).toContain('请选择数据源表单');

    const apiToSingle = await updateView(view.id, {
      sourceType: 'single',
      formId: orderFormId,
      columns: [{ field: 'title' }],
      searchItems: [],
    });
    expect(apiToSingle.status, JSON.stringify(apiToSingle.body)).toBe(200);
    expect(apiToSingle.body.data).toMatchObject({ sourceType: 'single', formId: orderFormId, apiConfig: null });
    expect((apiToSingle.body.data as ViewItemBody).searchItems).toEqual([]);
  });
});
