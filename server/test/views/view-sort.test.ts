import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface RecordPageBody {
  list: Array<Record<string, unknown> & { id: number }>;
  total: number;
  page: number;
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
  { name: 'credit', label: '授信额度', type: 'number' },
];

function orderFields(customerFormId: number) {
  return [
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
    { name: 'attachments', label: '附件', type: 'upload' },
    { name: 'customer', label: '客户', type: 'relation', targetFormId: customerFormId },
  ];
}

interface CapturedRequest {
  method: string;
  url: string;
  body: string;
}

describe('视图列排序：single/join 默认 createdAt 倒序、白名单校验与分页排序；API 数据源排序参数透传（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let stub: http.Server;
  let stubPort: number;
  let captured: CapturedRequest[] = [];

  beforeAll(async () => {
    stub = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        captured.push({
          method: req.method ?? '',
          url: req.url ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { records: [{ id: 1, name: '苹果' }], total: 1 } }));
      });
    });
    await new Promise<void>((resolve) => {
      stub.listen(0, '127.0.0.1', () => resolve());
    });
    stubPort = (stub.address() as AddressInfo).port;

    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
    stub.closeAllConnections();
    await new Promise<void>((resolve) => {
      stub.close(() => resolve());
    });
  });

  beforeEach(async () => {
    captured = [];
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM sys_menu_button');
    await executeSql('DELETE FROM sys_button');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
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

  async function createRecord(formId: number, data: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(data);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createView(payload: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/views')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function dataQuery(
    viewId: number,
    params: { page?: number; pageSize?: number; filters?: unknown; sortField?: unknown; sortOrder?: unknown } = {},
  ) {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.pageSize !== undefined) search.set('pageSize', String(params.pageSize));
    if (params.filters !== undefined) {
      search.set('filters', typeof params.filters === 'string' ? params.filters : JSON.stringify(params.filters));
    }
    if (params.sortField !== undefined) search.set('sortField', String(params.sortField));
    if (params.sortOrder !== undefined) search.set('sortOrder', String(params.sortOrder));
    const qs = search.toString();
    return withAuth(app.httpRequest().get(`/api/views/${viewId}/data${qs ? `?${qs}` : ''}`));
  }

  async function queryOk(
    viewId: number,
    params: { page?: number; pageSize?: number; filters?: unknown; sortField?: unknown; sortOrder?: unknown } = {},
  ): Promise<RecordPageBody> {
    const res = await dataQuery(viewId, params);
    expect(res.status, JSON.stringify(params)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RecordPageBody;
  }

  function idsOf(page: RecordPageBody): number[] {
    return page.list.map((record) => record.id);
  }

  interface SingleSeed {
    viewId: number;
    ids: { alpha: number; beta: number; gamma: number; delta: number };
  }

  async function seedSingle(): Promise<SingleSeed> {
    const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
    const formId = await createForm('订单', orderFields(customerFormId));
    const alpha = await createRecord(formId, { title: 'Alpha 订单', amount: 100, status: 'todo' });
    const beta = await createRecord(formId, { title: 'Beta 订单', amount: 250.5, status: 'done' });
    const gamma = await createRecord(formId, { title: 'Gamma 订单', amount: 50, status: 'todo' });
    const delta = await createRecord(formId, { title: 'Delta 订单', amount: 100, status: 'done' });
    const viewId = await createView({ name: '订单列表', formId, pageSize: 20 });
    return { viewId, ids: { alpha, beta, gamma, delta } };
  }

  async function seedJoin(): Promise<{
    viewId: number;
    ids: { o1: number; o2: number; o3: number };
  }> {
    const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
    const c1 = await createRecord(customerFormId, { customer_name: 'ACustomer', credit: 300 });
    const c2 = await createRecord(customerFormId, { customer_name: 'BCustomer', credit: 100 });
    const formId = await createForm('订单', orderFields(customerFormId));
    const o1 = await createRecord(formId, { title: 'Alpha 订单', amount: 100, customer: c1 });
    const o2 = await createRecord(formId, { title: 'Beta 订单', amount: 250, customer: c2 });
    const o3 = await createRecord(formId, { title: 'Gamma 订单', amount: 50 });
    const viewId = await createView({
      name: '订单组合视图',
      sourceType: 'join',
      formId,
      joins: [{ alias: 'customer', formId: customerFormId, leftField: 'customer', rightField: 'id' }],
      // 不把 customer.credit 配成列/搜索项：排序字段仍应触发关联并生效
      columns: [
        { field: 'title', title: '订单标题' },
        { field: 'amount', title: '金额' },
        { field: 'customer.customer_name', title: '客户名称' },
      ],
      pageSize: 20,
    });
    return { viewId, ids: { o1, o2, o3 } };
  }

  test('single：默认 createdAt 倒序（即使未展示 createdAt 列）；显式 asc/desc 生效且跨分页正确，同值按 id 稳定兜底', async () => {
    const { viewId, ids } = await seedSingle();

    // 默认顺序：创建时间倒序（同秒按 id 倒序）
    expect(idsOf(await queryOk(viewId))).toEqual([ids.delta, ids.gamma, ids.beta, ids.alpha]);
    // 显式默认参数等价默认顺序
    expect(idsOf(await queryOk(viewId, { sortField: 'createdAt', sortOrder: 'desc' }))).toEqual([
      ids.delta,
      ids.gamma,
      ids.beta,
      ids.alpha,
    ]);

    // 数字列升序/降序（同值 100 按 id 兜底，方向随排序方向）
    expect(idsOf(await queryOk(viewId, { sortField: 'amount', sortOrder: 'asc' }))).toEqual([
      ids.gamma,
      ids.alpha,
      ids.delta,
      ids.beta,
    ]);
    expect(idsOf(await queryOk(viewId, { sortField: 'amount', sortOrder: 'desc' }))).toEqual([
      ids.beta,
      ids.delta,
      ids.alpha,
      ids.gamma,
    ]);

    // 文本 / 选项 / 系统字段排序
    expect(idsOf(await queryOk(viewId, { sortField: 'title', sortOrder: 'asc' }))).toEqual([
      ids.alpha,
      ids.beta,
      ids.delta,
      ids.gamma,
    ]);
    expect(idsOf(await queryOk(viewId, { sortField: 'id', sortOrder: 'asc' }))).toEqual([
      ids.alpha,
      ids.beta,
      ids.gamma,
      ids.delta,
    ]);
    expect(idsOf(await queryOk(viewId, { sortField: 'createdAt', sortOrder: 'asc' }))).toEqual([
      ids.alpha,
      ids.beta,
      ids.gamma,
      ids.delta,
    ]);

    // 服务端排序作用于整个分页数据集（跨页）
    const page1 = await queryOk(viewId, { page: 1, pageSize: 2, sortField: 'amount', sortOrder: 'asc' });
    expect(page1).toMatchObject({ total: 4, page: 1, pageSize: 2 });
    expect(idsOf(page1)).toEqual([ids.gamma, ids.alpha]);
    const page2 = await queryOk(viewId, { page: 2, pageSize: 2, sortField: 'amount', sortOrder: 'asc' });
    expect(idsOf(page2)).toEqual([ids.delta, ids.beta]);

    // 筛选与排序组合
    const filtered = await queryOk(viewId, {
      filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
      sortField: 'amount',
      sortOrder: 'desc',
    });
    expect(idsOf(filtered)).toEqual([ids.alpha, ids.gamma]);
  });

  test('single：非法排序字段（不存在/派生展示列/非标量列）与非法方向返回 400', async () => {
    const { viewId, ids } = await seedSingle();
    const cases: Array<{ params: { sortField?: unknown; sortOrder?: unknown }; message: string }> = [
      { params: { sortField: 'ghost', sortOrder: 'asc' }, message: '不支持的排序字段「ghost」' },
      { params: { sortField: 'customerTitle', sortOrder: 'asc' }, message: '不支持的排序字段「customerTitle」' },
      { params: { sortField: 'attachments', sortOrder: 'asc' }, message: '不支持的排序字段「attachments」' },
      { params: { sortField: 'amount', sortOrder: 'ASC' }, message: '不支持的排序方向' },
      { params: { sortField: 'amount', sortOrder: 'ascending' }, message: '不支持的排序方向' },
      { params: { sortField: 'amount', sortOrder: 'up' }, message: '不支持的排序方向' },
      { params: { sortField: 'x\' OR 1=1 --', sortOrder: 'asc' }, message: '不支持的排序字段' },
    ];
    for (const item of cases) {
      const res = await dataQuery(viewId, item.params);
      expect(res.status, JSON.stringify(item.params)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.params)).toContain(item.message);
    }
    // 缺省方向时按默认 desc 排序；仅传方向时按默认字段 createdAt 排序
    expect(idsOf(await queryOk(viewId, { sortField: 'amount' }))).toEqual([
      ids.beta,
      ids.delta,
      ids.alpha,
      ids.gamma,
    ]);
    expect(idsOf(await queryOk(viewId, { sortOrder: 'asc' }))).toEqual([ids.alpha, ids.beta, ids.gamma, ids.delta]);
  });

  test('join：支持按主表字段与 alias.field 排序（含未配置为列的标量关联字段），非法字段/方向 400', async () => {
    const { viewId, ids } = await seedJoin();

    // 默认 createdAt 倒序
    expect(idsOf(await queryOk(viewId))).toEqual([ids.o3, ids.o2, ids.o1]);

    // 主表字段排序
    expect(idsOf(await queryOk(viewId, { sortField: 'amount', sortOrder: 'asc' }))).toEqual([ids.o3, ids.o1, ids.o2]);
    expect(idsOf(await queryOk(viewId, { sortField: 'amount', sortOrder: 'desc' }))).toEqual([ids.o2, ids.o1, ids.o3]);

    // 被关联表 alias.field 排序：credit 升序（未关联记录 NULL 优先）/降序；customer_name 升序（NULL 优先）
    expect(idsOf(await queryOk(viewId, { sortField: 'customer.credit', sortOrder: 'asc' }))).toEqual([
      ids.o3,
      ids.o2,
      ids.o1,
    ]);
    expect(idsOf(await queryOk(viewId, { sortField: 'customer.credit', sortOrder: 'desc' }))).toEqual([
      ids.o1,
      ids.o2,
      ids.o3,
    ]);
    expect(idsOf(await queryOk(viewId, { sortField: 'customer.customer_name', sortOrder: 'asc' }))).toEqual([
      ids.o3,
      ids.o1,
      ids.o2,
    ]);

    // 分页 + 关联字段排序
    const page1 = await queryOk(viewId, { page: 1, pageSize: 2, sortField: 'customer.credit', sortOrder: 'desc' });
    expect(idsOf(page1)).toEqual([ids.o1, ids.o2]);
    const page2 = await queryOk(viewId, { page: 2, pageSize: 2, sortField: 'customer.credit', sortOrder: 'desc' });
    expect(idsOf(page2)).toEqual([ids.o3]);

    const badCases: Array<{ params: { sortField?: unknown; sortOrder?: unknown }; message: string }> = [
      { params: { sortField: 'customer.ghost', sortOrder: 'asc' }, message: '不支持的排序字段「customer.ghost」' },
      { params: { sortField: 'ghost.credit', sortOrder: 'asc' }, message: '不支持的排序字段「ghost.credit」' },
      { params: { sortField: 'customerTitle', sortOrder: 'asc' }, message: '不支持的排序字段「customerTitle」' },
      { params: { sortField: 'amount', sortOrder: 'descending' }, message: '不支持的排序方向' },
    ];
    for (const item of badCases) {
      const res = await dataQuery(viewId, item.params);
      expect(res.status, JSON.stringify(item.params)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.params)).toContain(item.message);
    }
  });

  async function createApiView(overrides: Record<string, unknown> = {}): Promise<number> {
    return createView({
      name: '外部物品列表',
      sourceType: 'api',
      apiConfig: {
        url: `http://127.0.0.1:${stubPort}/api/items`,
        method: 'GET',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
      columns: [
        { field: 'id', title: 'ID' },
        { field: 'name', title: '名称' },
      ],
      searchItems: [{ field: 'keyword', label: '关键字', param: 'q', operator: 'contains', control: 'input' }],
      pageSize: 20,
      ...overrides,
    });
  }

  function lastUpstream() {
    expect(captured.length).toBeGreaterThanOrEqual(1);
    return captured[captured.length - 1];
  }

  test('api（GET）：默认透传 sortField=createdAt&sortOrder=desc；保留配置 URL 原有参数并追加所选列排序参数，不校验字段是否存在', async () => {
    const viewId = await createApiView({
      apiConfig: {
        url: `http://127.0.0.1:${stubPort}/api/items?fixed=1`,
        method: 'GET',
        pageParam: 'p',
        pageSizeParam: 'ps',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
    });

    // 首次加载（未传排序参数）：按默认 sortField=createdAt&sortOrder=desc 转发
    const first = await queryOk(viewId, { page: 1, pageSize: 10 });
    expect(first).toMatchObject({ total: 1, page: 1, pageSize: 10 });
    const firstUrl = new URL(lastUpstream().url, 'http://127.0.0.1');
    expect(firstUrl.searchParams.get('fixed')).toBe('1');
    expect(firstUrl.searchParams.get('p')).toBe('1');
    expect(firstUrl.searchParams.get('ps')).toBe('10');
    expect(firstUrl.searchParams.get('sortField')).toBe('createdAt');
    expect(firstUrl.searchParams.get('sortOrder')).toBe('desc');
    expect(firstUrl.searchParams.getAll('sortField')).toEqual(['createdAt']);
    expect(firstUrl.searchParams.getAll('sortOrder')).toEqual(['desc']);

    // 显式传入排序字段与方向（任意字段，即便不是已配置列；保留原有参数与筛选参数）
    await queryOk(viewId, {
      page: 2,
      pageSize: 5,
      filters: [{ field: 'keyword', operator: 'contains', value: '苹果' }],
      sortField: 'name',
      sortOrder: 'asc',
    });
    const sortedUrl = new URL(lastUpstream().url, 'http://127.0.0.1');
    expect(sortedUrl.searchParams.get('fixed')).toBe('1');
    expect(sortedUrl.searchParams.get('p')).toBe('2');
    expect(sortedUrl.searchParams.get('ps')).toBe('5');
    expect(sortedUrl.searchParams.get('q')).toBe('苹果');
    expect(sortedUrl.searchParams.get('sortField')).toBe('name');
    expect(sortedUrl.searchParams.get('sortOrder')).toBe('asc');

    // 不校验字段存在：非列字段 / 特殊字段名原样转发
    await queryOk(viewId, { sortField: 'not_configured_column', sortOrder: 'desc' });
    const opaqueUrl = new URL(lastUpstream().url, 'http://127.0.0.1');
    expect(opaqueUrl.searchParams.get('sortField')).toBe('not_configured_column');
    expect(opaqueUrl.searchParams.get('sortOrder')).toBe('desc');

    // 非法方向仍被拒（400）且不向上游发起请求
    const before = captured.length;
    for (const sortOrder of ['ASC', 'ascending', 'up']) {
      const res = await dataQuery(viewId, { sortField: 'name', sortOrder });
      expect(res.status, sortOrder).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message).toContain('不支持的排序方向');
    }
    expect(captured).toHaveLength(before);
  });

  test('api（POST）：排序参数作为 JSON 请求体同名字段转发（默认 createdAt/desc，所选列原样透传），分页与筛选字段保持一致', async () => {
    const viewId = await createApiView({
      apiConfig: {
        url: `http://127.0.0.1:${stubPort}/api/items`,
        method: 'POST',
        pageParam: 'p',
        pageSizeParam: 'ps',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
      searchItems: [
        { field: 'keyword', label: '关键字', param: 'q', operator: 'contains', control: 'input' },
        { field: 'price', label: '价格', param: 'price', operator: 'between', control: 'number' },
      ],
    });

    // 默认参数：POST 请求体带 sortField=createdAt / sortOrder=desc（与分页/筛选同体）
    await queryOk(viewId, {
      page: 1,
      pageSize: 1,
      filters: [
        { field: 'keyword', operator: 'contains', value: '苹果' },
        { field: 'price', operator: 'between', value: [10, 30] },
      ],
    });
    const defaultReq = lastUpstream();
    expect(defaultReq.method).toBe('POST');
    expect(JSON.parse(defaultReq.body)).toEqual({
      p: 1,
      ps: 1,
      q: '苹果',
      price: [10, 30],
      sortField: 'createdAt',
      sortOrder: 'desc',
    });

    // 显式排序：原样透传字段与方向
    await queryOk(viewId, { page: 1, pageSize: 5, sortField: 'price', sortOrder: 'asc' });
    expect(JSON.parse(lastUpstream().body)).toEqual({
      p: 1,
      ps: 5,
      sortField: 'price',
      sortOrder: 'asc',
    });

    // 取消回默认（前端传默认参数）等价缺省默认
    await queryOk(viewId, { page: 1, pageSize: 5, sortField: 'createdAt', sortOrder: 'desc' });
    expect(JSON.parse(lastUpstream().body)).toEqual({
      p: 1,
      ps: 5,
      sortField: 'createdAt',
      sortOrder: 'desc',
    });
  });
});
