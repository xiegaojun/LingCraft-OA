import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface RecordPageBody {
  list: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
}

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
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

const DATASET = [
  { id: 1, name: '苹果', price: 10 },
  { id: 2, name: '香蕉', price: 20 },
  { id: 3, name: '苹果派', price: 30 },
  { id: 4, name: '橙子', price: 40 },
  { id: 5, name: '苹果汁', price: 50 },
];

function filterItems(params: { page: number; pageSize: number; q?: string; prices?: number[] }) {
  let rows = DATASET.slice();
  if (params.q) {
    const keyword = params.q;
    rows = rows.filter((item) => item.name.includes(keyword));
  }
  if (params.prices && params.prices.length === 1) {
    const min = params.prices[0];
    rows = rows.filter((item) => item.price >= min);
  }
  if (params.prices && params.prices.length >= 2) {
    const [min, max] = params.prices;
    rows = rows.filter((item) => item.price >= min && item.price <= max);
  }
  const total = rows.length;
  const start = (params.page - 1) * params.pageSize;
  return { code: 0, data: { records: rows.slice(start, start + params.pageSize), total } };
}

describe('自定义 API 数据源：后端代理转发（分页/搜索/请求头/GET 查询串与 POST JSON）、JSON Path 映射与失败处理（Seam A）', () => {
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
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        captured.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: rawBody });
        const send = (status: number, body: string) => {
          try {
            res.statusCode = status;
            res.setHeader('Content-Type', 'application/json');
            res.end(body);
          } catch {
            // 连接可能已被超时的客户端关闭
          }
        };
        switch (url.pathname) {
          case '/api/items': {
            if (req.method === 'GET') {
              const page = Number(url.searchParams.get('p') ?? url.searchParams.get('page') ?? '1');
              const pageSize = Number(url.searchParams.get('ps') ?? url.searchParams.get('pageSize') ?? '20');
              const q = url.searchParams.get('q') ?? url.searchParams.get('keyword') ?? undefined;
              const prices = url.searchParams
                .getAll('price')
                .map(Number)
                .filter((n) => Number.isFinite(n));
              send(
                200,
                JSON.stringify(filterItems({ page, pageSize, q, prices: prices.length > 0 ? prices : undefined })),
              );
              return;
            }
            if (req.method === 'POST') {
              let body: Record<string, unknown>;
              try {
                body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
              } catch {
                send(400, JSON.stringify({ message: 'bad json body' }));
                return;
              }
              const page = Number(body.p ?? body.page ?? 1);
              const pageSize = Number(body.ps ?? body.pageSize ?? 20);
              const q =
                typeof body.q === 'string' ? body.q : typeof body.keyword === 'string' ? body.keyword : undefined;
              const rawPrice = body.price;
              const prices = Array.isArray(rawPrice)
                ? rawPrice.map(Number).filter((n) => Number.isFinite(n))
                : typeof rawPrice === 'number'
                  ? [rawPrice]
                  : [];
              send(
                200,
                JSON.stringify(filterItems({ page, pageSize, q, prices: prices.length > 0 ? prices : undefined })),
              );
              return;
            }
            send(405, JSON.stringify({ message: 'method not allowed' }));
            return;
          }
          case '/api/fail':
            send(500, JSON.stringify({ message: 'boom' }));
            return;
          case '/api/badjson':
            send(200, 'not-json{');
            return;
          case '/api/notarray':
            send(200, JSON.stringify({ data: { records: 'nope', total: 1 } }));
            return;
          case '/api/slow':
            setTimeout(() => send(200, JSON.stringify({ data: { records: [], total: 0 } })), 1500);
            return;
          default:
            send(404, JSON.stringify({ message: 'not found' }));
        }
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

  function stubUrl(path: string): string {
    return `http://127.0.0.1:${stubPort}${path}`;
  }

  const DEFAULT_SEARCH_ITEMS = [
    { field: 'keyword', label: '关键字', param: 'q', operator: 'contains', control: 'input' },
    { field: 'price', label: '价格', param: 'price', operator: 'between', control: 'number' },
    { field: 'status', label: '状态', param: 'status', operator: 'eq', control: 'input' },
  ];

  async function createApiView(overrides: Record<string, unknown> = {}): Promise<number> {
    const payload = {
      name: '外部物品列表',
      sourceType: 'api',
      apiConfig: {
        url: stubUrl('/api/items'),
        method: 'GET',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
      columns: [
        { field: 'id', title: 'ID' },
        { field: 'name', title: '名称' },
      ],
      searchItems: DEFAULT_SEARCH_ITEMS,
      pageSize: 20,
      ...overrides,
    };
    const res = await withAuth(app.httpRequest().post('/api/views')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function dataQuery(viewId: number, params: { page?: number; pageSize?: number; filters?: unknown } = {}) {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.pageSize !== undefined) search.set('pageSize', String(params.pageSize));
    if (params.filters !== undefined) {
      search.set('filters', typeof params.filters === 'string' ? params.filters : JSON.stringify(params.filters));
    }
    const qs = search.toString();
    return withAuth(app.httpRequest().get(`/api/views/${viewId}/data${qs ? `?${qs}` : ''}`));
  }

  async function queryOk(
    viewId: number,
    params: { page?: number; pageSize?: number; filters?: unknown } = {},
  ): Promise<RecordPageBody> {
    const res = await dataQuery(viewId, params);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RecordPageBody;
  }

  test('GET：代理转发 page/pageSize 与搜索参数（映射参数名、请求头、URL 原有查询串保留），响应按 JSON Path 映射为 { list, total, page, pageSize }', async () => {
    const viewId = await createApiView({
      apiConfig: {
        url: stubUrl('/api/items?fixed=1'),
        method: 'GET',
        headers: [
          { name: 'X-Api-Key', value: 'secret-123' },
          { name: 'X-Tenant', value: 'lc' },
        ],
        pageParam: 'p',
        pageSizeParam: 'ps',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
    });

    // 无筛选：第 2 页每页 2 条
    const page2 = await queryOk(viewId, { page: 2, pageSize: 2 });
    expect(page2).toEqual({
      list: [DATASET[2], DATASET[3]],
      total: 5,
      page: 2,
      pageSize: 2,
    });
    expect(captured).toHaveLength(1);
    const firstReq = captured[0];
    expect(firstReq.method).toBe('GET');
    const firstUrl = new URL(firstReq.url, 'http://127.0.0.1');
    expect(firstUrl.pathname).toBe('/api/items');
    expect(firstUrl.searchParams.get('fixed')).toBe('1');
    expect(firstUrl.searchParams.get('p')).toBe('2');
    expect(firstUrl.searchParams.get('ps')).toBe('2');
    expect(firstUrl.searchParams.getAll('q')).toEqual([]);
    expect(firstReq.headers['x-api-key']).toBe('secret-123');
    expect(firstReq.headers['x-tenant']).toBe('lc');

    // 搜索参数转发：关键字 contains → q；价格 between → 同名参数重复两次（起始/结束）；分页与筛选同时生效
    const filtered = await queryOk(viewId, {
      page: 1,
      pageSize: 1,
      filters: [
        { field: 'keyword', operator: 'contains', value: '苹果' },
        { field: 'price', operator: 'between', value: [10, 30] },
      ],
    });
    expect(filtered).toEqual({
      list: [DATASET[0]],
      total: 2,
      page: 1,
      pageSize: 1,
    });
    expect(captured).toHaveLength(2);
    const filteredUrl = new URL(captured[1].url, 'http://127.0.0.1');
    expect(filteredUrl.searchParams.get('fixed')).toBe('1');
    expect(filteredUrl.searchParams.get('p')).toBe('1');
    expect(filteredUrl.searchParams.get('ps')).toBe('1');
    expect(filteredUrl.searchParams.get('q')).toBe('苹果');
    expect(filteredUrl.searchParams.getAll('price')).toEqual(['10', '30']);

    // 单值搜索（eq）与第二页
    const secondFiltered = await queryOk(viewId, {
      page: 2,
      pageSize: 1,
      filters: [{ field: 'keyword', operator: 'contains', value: '苹果' }],
    });
    expect(secondFiltered).toEqual({ list: [DATASET[2]], total: 3, page: 2, pageSize: 1 });
    const secondUrl = new URL(captured[2].url, 'http://127.0.0.1');
    expect(secondUrl.searchParams.get('q')).toBe('苹果');
    expect(secondUrl.searchParams.get('p')).toBe('2');

    // 缺省参数名 page / pageSize：视图配置的分页大小作为默认 pageSize
    const defaultViewId = await createApiView({
      name: '默认参数名视图',
      apiConfig: {
        url: stubUrl('/api/items'),
        method: 'GET',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
      searchItems: [{ field: 'keyword', param: 'keyword', operator: 'contains', control: 'input' }],
      pageSize: 50,
    });
    const defaulted = await queryOk(defaultViewId, {
      filters: [{ field: 'keyword', operator: 'contains', value: '苹果' }],
    });
    expect(defaulted).toEqual({ list: [DATASET[0], DATASET[2], DATASET[4]], total: 3, page: 1, pageSize: 50 });
    const defaultedUrl = new URL(captured[captured.length - 1].url, 'http://127.0.0.1');
    expect(defaultedUrl.searchParams.get('page')).toBe('1');
    expect(defaultedUrl.searchParams.get('pageSize')).toBe('50');
    expect(defaultedUrl.searchParams.get('keyword')).toBe('苹果');
  });

  test('POST：以 JSON 请求体转发分页与搜索参数（between 为数组），自动补 Content-Type 并保留配置请求头，响应映射正确', async () => {
    const viewId = await createApiView({
      apiConfig: {
        url: stubUrl('/api/items'),
        method: 'POST',
        headers: [{ name: 'X-Api-Key', value: 'post-key' }],
        pageParam: 'p',
        pageSizeParam: 'ps',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
    });

    const result = await queryOk(viewId, {
      page: 1,
      pageSize: 1,
      filters: [
        { field: 'keyword', operator: 'contains', value: '苹果' },
        { field: 'price', operator: 'between', value: [10, 30] },
      ],
    });
    expect(result).toEqual({ list: [DATASET[0]], total: 2, page: 1, pageSize: 1 });
    expect(captured).toHaveLength(1);
    const req = captured[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/api/items');
    expect(req.headers['x-api-key']).toBe('post-key');
    expect(String(req.headers['content-type'] ?? '')).toContain('application/json');
    expect(JSON.parse(req.body)).toEqual({
      p: 1,
      ps: 1,
      q: '苹果',
      price: [10, 30],
      sortField: 'createdAt',
      sortOrder: 'desc',
    });

    // 单值搜索：POST 请求体保留原始类型（数字）
    const single = await queryOk(viewId, {
      page: 1,
      pageSize: 5,
      filters: [{ field: 'price', operator: 'between', value: [30, 50] }],
    });
    expect(single).toEqual({ list: [DATASET[2], DATASET[3], DATASET[4]], total: 3, page: 1, pageSize: 5 });
    expect(JSON.parse(captured[1].body)).toEqual({
      p: 1,
      ps: 5,
      price: [30, 50],
      sortField: 'createdAt',
      sortOrder: 'desc',
    });
  });

  test('失败处理：非 2xx、非法 JSON、缺少列表/总数路径、列表非数组、超时、连接失败与运行时非 http(s) 协议均返回明确错误', async () => {
    const cases: Array<{
      name: string;
      apiConfig: Record<string, unknown>;
      status: number;
      message: string;
    }> = [
      {
        name: 'non-2xx',
        apiConfig: { url: stubUrl('/api/fail'), listPath: 'data.records' },
        status: 502,
        message: 'HTTP 500',
      },
      {
        name: 'invalid-json',
        apiConfig: { url: stubUrl('/api/badjson'), listPath: 'data.records' },
        status: 502,
        message: '不是合法 JSON',
      },
      {
        name: 'missing-list-path',
        apiConfig: { url: stubUrl('/api/items'), listPath: 'data.nope', totalPath: 'data.total' },
        status: 502,
        message: '缺少列表数据（路径：data.nope）',
      },
      {
        name: 'list-not-array',
        apiConfig: { url: stubUrl('/api/notarray'), listPath: 'data.records' },
        status: 502,
        message: '列表数据不是数组',
      },
      {
        name: 'missing-total-path',
        apiConfig: { url: stubUrl('/api/items'), listPath: 'data.records', totalPath: 'data.nope' },
        status: 502,
        message: '缺少总数数据（路径：data.nope）',
      },
      {
        name: 'total-not-number',
        apiConfig: { url: stubUrl('/api/items'), listPath: 'data.records', totalPath: 'data.records' },
        status: 502,
        message: '总数数据不是数字',
      },
      {
        name: 'timeout',
        apiConfig: { url: stubUrl('/api/slow'), listPath: 'data.records', timeoutMs: 200 },
        status: 504,
        message: '超时',
      },
    ];

    for (const item of cases) {
      const viewId = await createApiView({
        name: `失败-${item.name}`,
        apiConfig: {
          method: 'GET',
          listPath: 'data.records',
          totalPath: 'data.total',
          ...item.apiConfig,
        },
      });
      const startedAt = Date.now();
      const res = await dataQuery(viewId);
      const elapsed = Date.now() - startedAt;
      expect(res.status, item.name).toBe(item.status);
      expect(res.body.code, item.name).toBe(item.status);
      expect(res.body.message, item.name).toContain(item.message);
      if (item.name === 'timeout') {
        // 超时按配置生效，不等待上游慢响应（1.5s）
        expect(elapsed).toBeLessThan(1200);
      }
    }

    // 连接失败（端口已关闭）
    const closedServer = http.createServer();
    await new Promise<void>((resolve) => closedServer.listen(0, '127.0.0.1', () => resolve()));
    const closedPort = (closedServer.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closedServer.close(() => resolve()));
    const refusedViewId = await createApiView({
      name: '失败-连接失败',
      apiConfig: { url: `http://127.0.0.1:${closedPort}/api/items`, listPath: 'data.records' },
    });
    const refused = await dataQuery(refusedViewId);
    expect(refused.status).toBe(502);
    expect(refused.body.message).toContain('外部 API 请求失败');

    // 运行时防御：库中配置被篡改为非 http/https 协议时，代理仍拒绝（不发起请求）
    const protocolViewId = await createApiView({ name: '协议防御' });
    await executeSql('UPDATE view_def SET api_config = ? WHERE id = ?', [
      JSON.stringify({ url: 'file:///etc/passwd', method: 'GET', listPath: 'data.records' }),
      protocolViewId,
    ]);
    const protocolRes = await dataQuery(protocolViewId);
    expect(protocolRes.status).toBe(400);
    expect(protocolRes.body.message).toContain('仅支持 http/https 协议');
  });

  test('查询校验：非法分页参数、未配置的筛选字段、运算符不匹配、空筛选值等被拒（400），且不向上游发起请求', async () => {
    const viewId = await createApiView();

    const pageCases: Array<{ params: { page?: number; pageSize?: number }; message: string }> = [
      { params: { pageSize: 101 }, message: '分页参数不合法' },
      { params: { page: 0 }, message: '分页参数不合法' },
    ];
    for (const item of pageCases) {
      const res = await dataQuery(viewId, item.params);
      expect(res.status, JSON.stringify(item.params)).toBe(400);
      expect(res.body.message).toContain(item.message);
    }

    const filterCases: Array<{ filters: unknown; message: string }> = [
      { filters: [{ field: 'ghost', operator: 'eq', value: 'x' }], message: '不支持的筛选字段「ghost」' },
      {
        filters: [{ field: 'keyword', operator: 'eq', value: 'x' }],
        message: '字段「关键字」不支持运算符「eq」',
      },
      {
        filters: [{ field: 'keyword', operator: 'like', value: 'x' }],
        message: '不支持的筛选运算符「like」',
      },
      {
        filters: [{ field: 'keyword', operator: 'contains', value: '' }],
        message: '筛选值不能为空',
      },
      {
        filters: [{ field: 'price', operator: 'between', value: [1] }],
        message: '筛选值必须是包含两个值的数组',
      },
      {
        filters: [{ field: 'price', operator: 'between', value: [1, null] }],
        message: '筛选值不能为空',
      },
      {
        filters: [{ field: 'status', operator: 'eq', value: { nested: true } }],
        message: '筛选值不合法',
      },
      { filters: 'not-json', message: '筛选条件格式错误' },
      { filters: '{"field":"keyword"}', message: '筛选条件格式错误' },
    ];
    for (const item of filterCases) {
      const res = await dataQuery(viewId, { filters: item.filters });
      expect(res.status, JSON.stringify(item.filters)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.filters)).toContain(item.message);
    }
    expect(captured).toHaveLength(0);

    // 空筛选等同不过滤
    const ok = await queryOk(viewId, { filters: [] });
    expect(ok.total).toBe(5);
    expect(captured).toHaveLength(1);
  });

  test('JSON Path 支持数组下标与顶层路径；未配置 totalPath 时总数取列表长度', async () => {
    // 顶层 listPath（响应为数组）且不配置 totalPath：总数 = 列表长度
    const listOnlyViewId = await createApiView({
      name: '顶层数组',
      apiConfig: { url: stubUrl('/api/items'), method: 'GET', listPath: 'data.records' },
      searchItems: [],
    });
    const res = await dataQuery(listOnlyViewId, { pageSize: 10 });
    expect(res.status).toBe(200);
    expect((res.body.data as RecordPageBody).total).toBe(5);
    expect((res.body.data as RecordPageBody).list).toHaveLength(5);

    // 不同路径与数组下标：totalPath 指向 data.records[0].price
    const indexedViewId = await createApiView({
      name: '数组下标路径',
      apiConfig: {
        url: stubUrl('/api/items'),
        method: 'GET',
        listPath: 'data.records',
        totalPath: 'data.records[0].price',
      },
      searchItems: [],
    });
    const indexed = await dataQuery(indexedViewId, { pageSize: 10 });
    expect(indexed.status).toBe(200);
    expect((indexed.body.data as RecordPageBody).total).toBe(10);
  });

  test('扩展运算符：API 视图支持 in/notIn/isNull/notNull/startsWith/notContains，GET/POST 转发与运行时校验', async () => {
    const extendedItems = [
      { field: 'name', label: '名称', param: 'name', operator: 'in', control: 'input' },
      { field: 'tag', label: '标签', param: 'tag', operator: 'notIn', control: 'input' },
      { field: 'code', label: '编码', param: 'code', operator: 'startsWith', control: 'input' },
      { field: 'status', label: '状态', param: 'status', operator: 'notContains', control: 'input' },
      { field: 'remark', label: '备注', param: 'remark', operator: 'isNull', control: 'input' },
      { field: 'owner', label: '负责人', param: 'owner', operator: 'notNull', control: 'input' },
    ];
    const viewId = await createApiView({ name: '扩展运算符视图', searchItems: extendedItems });
    const ok = await queryOk(viewId, {
      page: 1,
      pageSize: 5,
      filters: [
        { field: 'name', operator: 'in', value: ['苹果', '橙子'] },
        { field: 'tag', operator: 'notIn', value: ['x', 'y'] },
        { field: 'code', operator: 'startsWith', value: 'A' },
        { field: 'status', operator: 'notContains', value: 'done' },
        { field: 'remark', operator: 'isNull' },
        { field: 'owner', operator: 'notNull' },
      ],
    });
    expect(ok).toEqual({ list: DATASET, total: 5, page: 1, pageSize: 5 });
    const getUrl = new URL(captured[0].url, 'http://127.0.0.1');
    expect(getUrl.searchParams.getAll('name')).toEqual(['苹果', '橙子']);
    expect(getUrl.searchParams.getAll('tag')).toEqual(['x', 'y']);
    expect(getUrl.searchParams.get('code')).toBe('A');
    expect(getUrl.searchParams.get('status')).toBe('done');
    expect(getUrl.searchParams.has('remark')).toBe(true);
    expect(getUrl.searchParams.get('remark')).toBe('');
    expect(getUrl.searchParams.has('owner')).toBe(true);

    const postViewId = await createApiView({
      name: '扩展运算符POST视图',
      apiConfig: {
        url: stubUrl('/api/items'),
        method: 'POST',
        listPath: 'data.records',
        totalPath: 'data.total',
      },
      searchItems: extendedItems,
    });
    const posted = await queryOk(postViewId, {
      page: 1,
      pageSize: 3,
      filters: [
        { field: 'name', operator: 'in', value: ['苹果', '橙子'] },
        { field: 'tag', operator: 'notIn', value: ['x'] },
        { field: 'code', operator: 'startsWith', value: 'A' },
        { field: 'remark', operator: 'isNull' },
        { field: 'owner', operator: 'notNull' },
      ],
    });
    expect(posted).toMatchObject({ total: 5, page: 1, pageSize: 3 });
    expect(JSON.parse(captured[1].body)).toEqual({
      page: 1,
      pageSize: 3,
      name: ['苹果', '橙子'],
      tag: ['x'],
      code: 'A',
      remark: null,
      owner: null,
      sortField: 'createdAt',
      sortOrder: 'desc',
    });

    const badCases: Array<{ filters: unknown; message: string }> = [
      { filters: [{ field: 'name', operator: 'in', value: [] }], message: '筛选值不能为空' },
      { filters: [{ field: 'name', operator: 'in', value: '苹果' }], message: '筛选值必须是数组' },
      {
        filters: [{ field: 'name', operator: 'in', value: ['苹果', { nested: true }] }],
        message: '筛选值不合法',
      },
      { filters: [{ field: 'name', operator: 'eq', value: 'x' }], message: '字段「名称」不支持运算符「eq」' },
      { filters: [{ field: 'remark', operator: 'eq', value: 'x' }], message: '字段「备注」不支持运算符「eq」' },
      { filters: [{ field: 'code', operator: 'in', value: ['A'] }], message: '字段「编码」不支持运算符「in」' },
    ];
    for (const item of badCases) {
      const res = await dataQuery(viewId, { filters: item.filters });
      expect(res.status, JSON.stringify(item.filters)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.filters)).toContain(item.message);
    }
    expect(captured).toHaveLength(2);
  });
});
