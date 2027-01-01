import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import ExcelJS from 'exceljs';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures } from '../flows/fixtures.ts';

interface RecordBody {
  id: number;
  createdBy?: number | null;
  [field: string]: unknown;
}

interface RecordPageBody {
  list: RecordBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface ViewUser {
  id: number;
  token: string;
}

interface GrantButtonNode {
  configId: number;
  buttonCode: string;
}

interface GrantMenuNode {
  id: number;
  children: GrantButtonNode[];
}

const ORDER_FIELDS = [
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
];

const CUSTOMER_FIELDS = [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }];

const CUSTOM_OPTION = {
  tooltip: {},
  xAxis: { type: 'category', data: ['A', 'B'] },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: [1, 2] }],
};

const API_DATASET = [
  { id: 1, name: '苹果', price: 10 },
  { id: 2, name: '香蕉', price: 20 },
  { id: 3, name: '橙子', price: 30 },
];

function binaryParser(res: any, callback: (error: Error | null, body?: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

async function parseWorkbook(res: { body: Buffer }): Promise<ExcelJS.Worksheet> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(res.body as unknown as ArrayBuffer);
  return workbook.worksheets[0];
}

function sheetRows(sheet: ExcelJS.Worksheet): unknown[][] {
  const rows: unknown[][] = [];
  sheet.eachRow((row) => {
    rows.push(row.values instanceof Array ? row.values.slice(1) : Object.values(row.values));
  });
  return rows;
}

async function buildXlsx(headers: string[], rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('数据');
  sheet.addRow(headers);
  for (const row of rows) {
    sheet.addRow(row);
  }
  const written = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(written) ? written : Buffer.from(written as ArrayBuffer);
}

describe('数据权限执行：视图运行时/导出过滤与豁免边界（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let fx: ReturnType<typeof flowFixtures>;
  let stub: http.Server;
  let stubPort: number;

  beforeAll(async () => {
    stub = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const send = (status: number, body: string) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(body);
      };
      if (url.pathname === '/api/items') {
        const page = Number(url.searchParams.get('page') ?? '1');
        const pageSize = Number(url.searchParams.get('pageSize') ?? '20');
        const start = (page - 1) * pageSize;
        send(
          200,
          JSON.stringify({ data: { records: API_DATASET.slice(start, start + pageSize), total: API_DATASET.length } }),
        );
        return;
      }
      send(404, JSON.stringify({ message: 'not found' }));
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
    await resetFlowFixtures();
    await executeSql('UPDATE `sys_user` SET `data_permission` = 0');
    await executeSql('UPDATE `sys_dept` SET `data_permission` = 0');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM dashboard_def');
    fx = flowFixtures(app, adminToken);
  });

  async function createView(payload: Record<string, unknown>): Promise<{ id: number; name: string }> {
    const res = await fx.post('/api/views', payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createViewMenu(viewId: number, name = '视图入口'): Promise<number> {
    const res = await fx.post('/api/menus', {
      name,
      icon: '📋',
      sort: 200,
      contentType: 'view',
      target: String(viewId),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function grantConfigId(menuId: number, action: string): Promise<number> {
    const res = await fx.get('/api/roles/grant-options');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const tree = (res.body.data as { tree: GrantMenuNode[] }).tree;
    const node = tree.find((item) => item.id === menuId);
    const child = node?.children.find((item) => item.buttonCode === `action:${action}`);
    if (!child) {
      throw new Error(`grant button config not found: menu=${menuId} action=${action}`);
    }
    return child.configId;
  }

  /** 创建工作台/视图用户：按菜单 id、按钮配置 id 建角色并赋给用户；restricted=true 时开启其自身数据权限开关 */
  async function createViewUser(
    username: string,
    options: {
      menuIds?: number[];
      buttonConfigIds?: number[];
      menuCodes?: string[];
      restricted?: boolean;
    } = {},
  ): Promise<ViewUser> {
    const menuIds = [...(options.menuIds ?? [])];
    if (options.menuCodes && options.menuCodes.length > 0) {
      const menusRes = await fx.get('/api/menus?pageSize=100');
      const menus = (menusRes.body.data as { list: Array<{ id: number; code: string | null }> }).list;
      for (const code of options.menuCodes) {
        const menu = menus.find((item) => item.code === code);
        if (!menu) throw new Error(`builtin menu not found: ${code}`);
        menuIds.push(menu.id);
      }
    }
    const roleRes = await fx.post('/api/roles', {
      name: `${username}-role`,
      menuIds,
      buttonConfigIds: options.buttonConfigIds ?? [],
    });
    expect(roleRes.status, JSON.stringify({ menuIds, body: roleRes.body })).toBe(200);
    const role = roleRes.body.data as { id: number };
    const user = await fx.createUser(username, [role.id]);
    if (options.restricted) {
      const updated = await fx.updateUser(user.id, { dataPermission: true });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    }
    return { id: user.id, token: await fx.login(username) };
  }

  async function viewData(
    viewId: number,
    token: string,
    params: {
      page?: number;
      pageSize?: number;
      filters?: unknown;
      sortField?: string;
      sortOrder?: string;
    } = {},
  ): Promise<RecordPageBody> {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.pageSize !== undefined) search.set('pageSize', String(params.pageSize));
    if (params.filters !== undefined) {
      search.set('filters', typeof params.filters === 'string' ? params.filters : JSON.stringify(params.filters));
    }
    if (params.sortField !== undefined) search.set('sortField', params.sortField);
    if (params.sortOrder !== undefined) search.set('sortOrder', params.sortOrder);
    const qs = search.toString();
    const res = await fx.get(`/api/views/${viewId}/data${qs ? `?${qs}` : ''}`, token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecordPageBody;
  }

  async function exportView(viewId: number, token: string, menuId: number, filters?: unknown) {
    const search = new URLSearchParams();
    if (filters !== undefined) {
      search.set('filters', typeof filters === 'string' ? filters : JSON.stringify(filters));
    }
    const qs = search.toString();
    return app
      .httpRequest()
      .get(`/api/views/${viewId}/export${qs ? `?${qs}` : ''}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Menu-Id', String(menuId))
      .buffer(true)
      .parse(binaryParser);
  }

  async function importView(viewId: number, token: string, menuId: number, content: Buffer) {
    return app
      .httpRequest()
      .post(`/api/views/${viewId}/import`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Menu-Id', String(menuId))
      .attach('file', content, {
        filename: 'import.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
  }

  describe('单表视图运行时', () => {
    test('受限用户只返回主表本人记录（total/分页/筛选/排序均基于本人数据），非受限用户与管理员可见全部', async () => {
      const form = await fx.createForm('订单单表视图', ORDER_FIELDS);
      const formMenu = await fx.createFormMenu(form.id, '订单表单入口');
      const view = await createView({
        name: '订单列表',
        formId: form.id,
        pageSize: 20,
        columns: [
          { field: 'title', title: '标题' },
          { field: 'amount', title: '金额' },
          { field: 'status', title: '状态', format: 'option' },
        ],
        searchItems: [
          { field: 'title', operator: 'contains', control: 'input' },
          { field: 'status', operator: 'eq', control: 'select' },
        ],
      });
      const viewMenu = await createViewMenu(view.id, '订单视图入口');
      const restricted = await createViewUser('restrView1', {
        menuIds: [formMenu.id, viewMenu],
        restricted: true,
      });
      const normal = await createViewUser('normalView1', { menuIds: [formMenu.id, viewMenu] });

      const admin1 = await fx.createRecord(form.id, { title: '管理员一', amount: 300, status: 'todo' });
      const admin2 = await fx.createRecord(form.id, { title: '管理员二', amount: 100, status: 'done' });
      const own1 = await fx.createRecord(
        form.id,
        { title: '本人一', amount: 50, status: 'todo' },
        { token: restricted.token, menuId: formMenu.id },
      );
      const own2 = await fx.createRecord(
        form.id,
        { title: '本人二', amount: 300, status: 'todo' },
        { token: restricted.token, menuId: formMenu.id },
      );
      const own3 = await fx.createRecord(
        form.id,
        { title: '本人三', amount: 100, status: 'done' },
        { token: restricted.token, menuId: formMenu.id },
      );
      const other = await fx.createRecord(
        form.id,
        { title: '他人的', amount: 200, status: 'done' },
        { token: normal.token, menuId: formMenu.id },
      );

      // 受限用户：总数与列表仅本人记录（创建时间倒序、同秒按 id 倒序）
      const restrictedAll = await viewData(view.id, restricted.token);
      expect(restrictedAll.total).toBe(3);
      expect(restrictedAll.list.map((item) => item.id)).toEqual([own3.id, own2.id, own1.id]);
      expect(restrictedAll.list.every((item) => item.createdBy === restricted.id)).toBe(true);
      expect(restrictedAll.list.map((item) => item.id)).not.toContain(admin1.id);

      // 分页
      const page1 = await viewData(view.id, restricted.token, { page: 1, pageSize: 2 });
      expect(page1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(page1.list.map((item) => item.id)).toEqual([own3.id, own2.id]);
      const page2 = await viewData(view.id, restricted.token, { page: 2, pageSize: 2 });
      expect(page2).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(page2.list.map((item) => item.id)).toEqual([own1.id]);

      // 筛选：基于本人数据
      const todo = await viewData(view.id, restricted.token, {
        filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
      });
      expect(todo.total).toBe(2);
      expect(todo.list.map((item) => item.id)).toEqual([own2.id, own1.id]);
      const byTitle = await viewData(view.id, restricted.token, {
        filters: [{ field: 'title', operator: 'contains', value: '管理员' }],
      });
      expect(byTitle.total).toBe(0);
      expect(byTitle.list).toEqual([]);

      // 排序：基于本人数据（金额升序）
      const sorted = await viewData(view.id, restricted.token, { sortField: 'amount', sortOrder: 'asc' });
      expect(sorted.total).toBe(3);
      expect(sorted.list.map((item) => item.id)).toEqual([own1.id, own3.id, own2.id]);

      // 非受限用户与管理员行为不变
      const normalAll = await viewData(view.id, normal.token);
      expect(normalAll.total).toBe(6);
      expect(normalAll.list.map((item) => item.id)).toContain(other.id);
      expect(normalAll.list.map((item) => item.id)).toContain(admin1.id);
      expect(normalAll.list.map((item) => item.id)).toContain(admin2.id);
      const adminAll = await viewData(view.id, adminToken);
      expect(adminAll.total).toBe(6);
    });
  });

  describe('组合多表单视图（join）', () => {
    test('受限用户只看到主表本人记录，被关联表带出字段不因创建人不同而缺失；筛选/排序/分页正确', async () => {
      const customerForm = await fx.createForm('客户表', CUSTOMER_FIELDS);
      const c1 = await fx.createRecord(customerForm.id, { customer_name: '客户甲' });
      const c2 = await fx.createRecord(customerForm.id, { customer_name: '客户乙' });
      const orderForm = await fx.createForm('订单表', [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'customer', label: '客户', type: 'relation', targetFormId: customerForm.id },
      ]);
      const orderFormMenu = await fx.createFormMenu(orderForm.id, '订单表入口');
      const view = await createView({
        name: '订单组合视图',
        sourceType: 'join',
        formId: orderForm.id,
        pageSize: 20,
        columns: [
          { field: 'title', title: '订单标题' },
          { field: 'amount', title: '金额' },
          { field: 'customer.customer_name', title: '客户名称' },
        ],
        searchItems: [{ field: 'customer.customer_name', operator: 'contains', control: 'input' }],
      });
      const viewMenu = await createViewMenu(view.id, '组合视图入口');
      const restricted = await createViewUser('restrJoin', {
        menuIds: [orderFormMenu.id, viewMenu],
        restricted: true,
      });
      const normal = await createViewUser('normalJoin', { menuIds: [orderFormMenu.id, viewMenu] });

      // 客户记录与被关联主记录均由管理员创建；受限用户创建自己的主记录并关联管理员的客户
      const adminOrder = await fx.createRecord(orderForm.id, { title: '管理员订单', amount: 400, customer: c1.id });
      const own1 = await fx.createRecord(
        orderForm.id,
        { title: '本人订单甲', amount: 200, customer: c1.id },
        { token: restricted.token, menuId: orderFormMenu.id },
      );
      const own2 = await fx.createRecord(
        orderForm.id,
        { title: '本人订单乙', amount: 100, customer: c2.id },
        { token: restricted.token, menuId: orderFormMenu.id },
      );

      const restrictedAll = await viewData(view.id, restricted.token);
      expect(restrictedAll.total).toBe(2);
      expect(restrictedAll.list.map((item) => item.id)).toEqual([own2.id, own1.id]);
      const byId = new Map(restrictedAll.list.map((record) => [record.id, record]));
      // 被关联记录创建人不同，带出字段仍正常展示
      expect(byId.get(own1.id)).toMatchObject({ title: '本人订单甲', 'customer.customer_name': '客户甲' });
      expect(byId.get(own2.id)).toMatchObject({ title: '本人订单乙', 'customer.customer_name': '客户乙' });
      expect(restrictedAll.list.map((item) => item.id)).not.toContain(adminOrder.id);

      // 被关联字段筛选 + 主表排序
      const filtered = await viewData(view.id, restricted.token, {
        filters: [{ field: 'customer.customer_name', operator: 'contains', value: '甲' }],
      });
      expect(filtered.total).toBe(1);
      expect(filtered.list.map((item) => item.id)).toEqual([own1.id]);
      const sorted = await viewData(view.id, restricted.token, { sortField: 'amount', sortOrder: 'asc' });
      expect(sorted.list.map((item) => item.id)).toEqual([own2.id, own1.id]);
      const page2 = await viewData(view.id, restricted.token, { page: 2, pageSize: 1 });
      expect(page2).toMatchObject({ total: 2, page: 2, pageSize: 1 });
      expect(page2.list.map((item) => item.id)).toEqual([own1.id]);

      // 非受限用户可见全部（含管理员的记录），带出字段同样正常
      const normalAll = await viewData(view.id, normal.token);
      expect(normalAll.total).toBe(3);
      const normalById = new Map(normalAll.list.map((record) => [record.id, record]));
      expect(normalById.get(adminOrder.id)).toMatchObject({
        title: '管理员订单',
        'customer.customer_name': '客户甲',
      });
    });
  });

  describe('视图导出', () => {
    test('受限用户导出仅包含本人记录（含筛选），非受限用户导出全部', async () => {
      const form = await fx.createForm('导出表单', [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
      ]);
      const formMenu = await fx.createFormMenu(form.id, '导出表单入口');
      const view = await createView({
        name: '导出视图',
        formId: form.id,
        pageSize: 20,
        columns: [
          { field: 'title', title: '标题' },
          { field: 'amount', title: '金额' },
        ],
        buttons: [
          { action: 'view', sort: 10 },
          { action: 'export', sort: 20 },
        ],
      });
      const viewMenu = await createViewMenu(view.id, '导出视图入口');
      const exportConfigId = await grantConfigId(viewMenu, 'export');
      const restricted = await createViewUser('restrExport', {
        menuIds: [formMenu.id, viewMenu],
        buttonConfigIds: [exportConfigId],
        restricted: true,
      });
      const normal = await createViewUser('normalExport', {
        menuIds: [formMenu.id, viewMenu],
        buttonConfigIds: [exportConfigId],
      });

      await fx.createRecord(form.id, { title: '管理员导出记录一', amount: 10 });
      await fx.createRecord(form.id, { title: '管理员导出记录二', amount: 20 });
      await fx.createRecord(
        form.id,
        { title: '本人导出记录一', amount: 30 },
        { token: restricted.token, menuId: formMenu.id },
      );
      await fx.createRecord(
        form.id,
        { title: '本人导出记录二', amount: 40 },
        { token: restricted.token, menuId: formMenu.id },
      );

      // 受限用户导出：仅本人 2 条（时间倒序）
      const restrictedRes = await exportView(view.id, restricted.token, viewMenu);
      expect(restrictedRes.status, JSON.stringify(restrictedRes.body)).toBe(200);
      const restrictedRows = sheetRows(await parseWorkbook(restrictedRes));
      expect(restrictedRows).toEqual([
        ['标题', '金额'],
        ['本人导出记录二', '40'],
        ['本人导出记录一', '30'],
      ]);

      // 受限用户带筛选导出：仅在本人可见范围内筛选
      const filteredRes = await exportView(view.id, restricted.token, viewMenu, [
        { field: 'title', operator: 'contains', value: '记录一' },
      ]);
      expect(filteredRes.status, JSON.stringify(filteredRes.body)).toBe(200);
      const filteredRows = sheetRows(await parseWorkbook(filteredRes));
      expect(filteredRows).toEqual([
        ['标题', '金额'],
        ['本人导出记录一', '30'],
      ]);
      const adminFilteredRes = await exportView(view.id, restricted.token, viewMenu, [
        { field: 'title', operator: 'contains', value: '管理员' },
      ]);
      const adminFilteredRows = sheetRows(await parseWorkbook(adminFilteredRes));
      expect(adminFilteredRows).toEqual([['标题', '金额']]);

      // 非受限用户与管理员导出全部 4 条
      const normalRes = await exportView(view.id, normal.token, viewMenu);
      expect(normalRes.status, JSON.stringify(normalRes.body)).toBe(200);
      const normalRows = sheetRows(await parseWorkbook(normalRes));
      expect(normalRows).toHaveLength(5);
      expect(normalRows[0]).toEqual(['标题', '金额']);
      expect(normalRows.map((row) => row[0])).toEqual(
        expect.arrayContaining(['管理员导出记录一', '管理员导出记录二', '本人导出记录一', '本人导出记录二']),
      );
      const adminRes = await exportView(view.id, adminToken, viewMenu);
      expect(adminRes.status, JSON.stringify(adminRes.body)).toBe(200);
      expect(sheetRows(await parseWorkbook(adminRes))).toHaveLength(5);
    });
  });

  describe('豁免边界：自定义 API 数据源与看板', () => {
    test('自定义 API 数据源视图对受限用户照常透传外部数据（不按 created_by 过滤）', async () => {
      const view = await createView({
        name: '外部物品视图',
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
      });
      const viewMenu = await createViewMenu(view.id, '外部物品入口');
      const restricted = await createViewUser('restrApi', {
        menuIds: [viewMenu],
        restricted: true,
      });
      const normal = await createViewUser('normalApi', { menuIds: [viewMenu] });

      const restrictedData = await viewData(view.id, restricted.token);
      expect(restrictedData.total).toBe(3);
      expect(restrictedData.list).toEqual(API_DATASET);
      const normalData = await viewData(view.id, normal.token);
      expect(normalData).toEqual(restrictedData);
      // 分页仍透传外部接口
      const paged = await viewData(view.id, restricted.token, { page: 2, pageSize: 2 });
      expect(paged).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(paged.list).toEqual([API_DATASET[2]]);
    });

    test('看板聚合数据（指标卡与自定义图表）对受限用户仍为全局口径', async () => {
      const form = await fx.createForm('看板表单', ORDER_FIELDS);
      const formMenu = await fx.createFormMenu(form.id, '看板表单入口');
      await fx.createRecord(form.id, { title: '管理员看板一', amount: 100, status: 'todo' });
      await fx.createRecord(form.id, { title: '管理员看板二', amount: 200, status: 'done' });
      const dashboardRes = await fx.post('/api/dashboards', {
        name: '数据权限看板',
        charts: [
          {
            id: 'total-count',
            type: 'metric',
            title: '订单总数',
            layout: { x: 0, y: 0, w: 6, h: 4 },
            formId: form.id,
            dimension: null,
            metric: { agg: 'count' },
          },
          {
            id: 'custom-rows',
            type: 'custom',
            title: '自定义数据源',
            layout: { x: 6, y: 0, w: 6, h: 4 },
            formId: form.id,
            custom: { option: CUSTOM_OPTION, fields: ['title', 'amount'] },
          },
        ],
      });
      expect(dashboardRes.status, JSON.stringify(dashboardRes.body)).toBe(200);
      const dashboardId = (dashboardRes.body.data as { id: number }).id;
      const dashboardMenu = await fx.post('/api/menus', {
        name: '数据权限看板菜单',
        icon: '📊',
        sort: 210,
        contentType: 'dashboard',
        target: String(dashboardId),
      });
      expect(dashboardMenu.status, JSON.stringify(dashboardMenu.body)).toBe(200);
      const dashMenuId = (dashboardMenu.body.data as { id: number }).id;
      const restricted = await createViewUser('restrDash', {
        menuIds: [formMenu.id, dashMenuId],
        restricted: true,
      });
      await fx.createRecord(
        form.id,
        { title: '本人看板一', amount: 50, status: 'todo' },
        { token: restricted.token, menuId: formMenu.id },
      );

      const dataRes = await fx.get(`/api/dashboards/${dashboardId}/data`, restricted.token);
      expect(dataRes.status, JSON.stringify(dataRes.body)).toBe(200);
      const charts = (dataRes.body.data as { charts: Array<Record<string, unknown>> }).charts;
      expect(charts[0]).toMatchObject({ chartId: 'total-count', value: 3 });
      expect(charts[1]).toMatchObject({ chartId: 'custom-rows', count: 3 });
      expect((charts[1].rows as Array<Record<string, unknown>>).map((row) => row.title)).toEqual([
        '管理员看板一',
        '管理员看板二',
        '本人看板一',
      ]);

      // 看板设计器预览（dashboard-design 权限）同为全局口径
      const restrictedDesigner = await createViewUser('restrDashDesigner', {
        menuCodes: ['dashboard-design'],
        restricted: true,
      });
      const previewRes = await fx.post(
        '/api/dashboards/preview',
        { type: 'metric', formId: form.id, dimension: null, metric: { agg: 'count' } },
        restrictedDesigner.token,
      );
      expect(previewRes.status, JSON.stringify(previewRes.body)).toBe(200);
      expect((previewRes.body.data as { value: number }).value).toBe(3);
    });
  });

  describe('视图导入', () => {
    test('导入记录归属导入人且导入人立即可见（受限范围不变），他人记录仍不可见', async () => {
      const form = await fx.createForm('导入表单', [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
      ]);
      const formMenu = await fx.createFormMenu(form.id, '导入表单入口');
      const view = await createView({
        name: '导入视图',
        formId: form.id,
        pageSize: 20,
        columns: [{ field: 'title', title: '标题' }],
        buttons: [
          { action: 'view', sort: 10 },
          { action: 'import', sort: 20 },
        ],
      });
      const viewMenu = await createViewMenu(view.id, '导入视图入口');
      const importConfigId = await grantConfigId(viewMenu, 'import');
      const restricted = await createViewUser('restrImport', {
        menuIds: [formMenu.id, viewMenu],
        buttonConfigIds: [importConfigId],
        restricted: true,
      });
      const adminRecord = await fx.createRecord(form.id, { title: '管理员旧记录', amount: 1 });

      const before = await viewData(view.id, restricted.token);
      expect(before.total).toBe(0);
      expect(before.list).toEqual([]);

      const content = await buildXlsx(
        ['标题', '金额'],
        [
          ['导入记录一', 11],
          ['导入记录二', 22],
        ],
      );
      const imported = await importView(view.id, restricted.token, viewMenu, content);
      expect(imported.status, JSON.stringify(imported.body)).toBe(200);
      expect(imported.body.data).toEqual({ total: 2, imported: 2, errors: [] });

      // 导入后本人立即可见，且记录归属导入人
      const after = await viewData(view.id, restricted.token);
      expect(after.total).toBe(2);
      expect(after.list.map((item) => item.title)).toEqual(['导入记录二', '导入记录一']);
      expect(after.list.every((item) => item.createdBy === restricted.id)).toBe(true);
      expect(after.list.map((item) => item.id)).not.toContain(adminRecord.id);

      // 管理员查看全部记录：导入记录 createdBy 为导入人
      const adminRecords = await fx.get(`/api/forms/${form.id}/records?pageSize=100`);
      expect(adminRecords.status).toBe(200);
      const rows = (adminRecords.body.data as RecordPageBody).list;
      expect(rows).toHaveLength(3);
      const importedRows = rows.filter((item) => item.id !== adminRecord.id);
      expect(importedRows.every((item) => item.createdBy === restricted.id)).toBe(true);
    });
  });

  describe('视图设计器同口径', () => {
    test('拥有视图设计权限的受限用户经同一数据接口预览同样只见本人数据；视图定义读取不变', async () => {
      const form = await fx.createForm('设计器表单', ORDER_FIELDS);
      const formMenu = await fx.createFormMenu(form.id, '设计器表单入口');
      const view = await createView({
        name: '设计器视图',
        formId: form.id,
        pageSize: 20,
        columns: [
          { field: 'title', title: '标题' },
          { field: 'amount', title: '金额' },
        ],
      });
      const restrictedDesigner = await createViewUser('restrDesigner', {
        menuIds: [formMenu.id],
        menuCodes: ['view-design'],
        restricted: true,
      });
      const normalDesigner = await createViewUser('normalDesigner', {
        menuIds: [formMenu.id],
        menuCodes: ['view-design'],
      });
      await fx.createRecord(form.id, { title: '管理员设计器记录', amount: 10 });
      await fx.createRecord(
        form.id,
        { title: '本人设计器记录', amount: 20 },
        { token: restrictedDesigner.token, menuId: formMenu.id },
      );

      // 视图定义读取接口不受数据权限影响
      const detailRes = await fx.get(`/api/views/${view.id}`, restrictedDesigner.token);
      expect(detailRes.status, JSON.stringify(detailRes.body)).toBe(200);
      expect(detailRes.body.data).toMatchObject({ id: view.id, name: '设计器视图', sourceType: 'single' });
      expect((detailRes.body.data as { columns: unknown[] }).columns).toHaveLength(2);

      // 与运行时同一查询接口（/api/views/:id/data）：受限用户只见本人数据
      const designerData = await viewData(view.id, restrictedDesigner.token);
      expect(designerData.total).toBe(1);
      expect(designerData.list.map((item) => item.title)).toEqual(['本人设计器记录']);
      const normalData = await viewData(view.id, normalDesigner.token);
      expect(normalData.total).toBe(2);
    });
  });
});
