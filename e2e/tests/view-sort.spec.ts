import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Locator, type Page, type Request } from '@playwright/test';
import { adminSession, apiPost, cleanupTestData, loginAsAdmin } from '../helpers';

/**
 * 视图运行时列排序（ADR-0026，Seam B）：
 * - single / join：默认 createdAt 倒序；标量列/系统字段/alias.field 显示排序箭头并可服务端排序（跨分页）；
 *   派生展示列与非标量列不显示排序箭头；点击列头 asc → desc → 取消回默认；
 * - api 自定义数据源：所有可见列显示排序箭头；首次加载与点击列头向 /api/views/:id/data 传 sortField/sortOrder，
 *   后端原样转发给自定义 API（GET 保留配置 URL 原有参数）；取消回默认。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, views: true, forms: true });
});

interface MenuBody {
  id: number;
}

interface StubRequest {
  method: string;
  url: string;
}

const STUB_ITEMS = [
  { id: 1, name: 'Bravo' },
  { id: 2, name: 'Alpha' },
  { id: 3, name: 'Delta' },
  { id: 4, name: 'Charlie' },
];

async function createViewMenu(
  request: APIRequestContext,
  token: string,
  name: string,
  viewId: number,
): Promise<number> {
  const menu = (await apiPost(request, token, '/api/menus', {
    name,
    icon: '📋',
    sort: 38,
    contentType: 'view',
    target: String(viewId),
  })) as MenuBody;
  return menu.id;
}

async function openViewWindow(page: Page, menuId: number, viewName: string): Promise<Locator> {
  await loginAsAdmin(page);
  const icon = page.locator(`.desktop-icon[data-menu-id="${menuId}"]`);
  await expect(icon).toBeVisible();
  await icon.dblclick();
  const win = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
  await expect(win).toBeVisible();
  await win.getByTestId('window-maximize').click();
  await expect(win.getByTestId('view-runtime-name')).toHaveText(viewName);
  return win;
}

/** 当前页表格行中按列 field 取单元格文本（按行序返回） */
async function columnTexts(table: Locator, field: string): Promise<string[]> {
  return table.locator(`.el-table__body tbody tr [data-testid="view-cell-${field}"]`).allTextContents();
}

function headerCell(table: Locator, title: string): Locator {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return table.locator('.el-table__header th').filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
}

function waitForDataRequest(page: Page, viewId: number, expected: { sortField: string; sortOrder: string }) {
  return page.waitForRequest((req) => {
    if (!req.url().includes(`/api/views/${viewId}/data`)) {
      return false;
    }
    const url = new URL(req.url());
    return (
      url.searchParams.get('sortField') === expected.sortField &&
      url.searchParams.get('sortOrder') === expected.sortOrder
    );
  });
}

test.describe('视图运行时列排序（Seam B）', () => {
  test('single 视图：默认 createdAt 倒序；点击标量列升序/降序/取消回默认；派生列与非标量列无排序箭头', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const customerForm = (await apiPost(request, token, '/api/forms', {
      name: '排序客户',
      tableName: 'e2e_view_sort_customer',
      fields: [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }],
    })) as { id: number };
    const customer = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: '客户甲',
    })) as { id: number };
    const orderForm = (await apiPost(request, token, '/api/forms', {
      name: '排序订单',
      tableName: 'e2e_view_sort_order',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'content', label: '正文', type: 'richText' },
        { name: 'customer', label: '客户', type: 'relation', targetFormId: customerForm.id },
      ],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'Alpha',
      amount: 100,
      content: '<p>A</p>',
      customer: customer.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'Beta',
      amount: 300,
      content: '<p>B</p>',
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'Gamma',
      amount: 50,
      content: '<p>C</p>',
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'Delta',
      amount: 200,
      content: '<p>D</p>',
    });
    const view = (await apiPost(request, token, '/api/views', {
      name: 'E2E 单表排序视图',
      formId: orderForm.id,
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
        { field: 'customerTitle', title: '客户标题' },
        { field: 'content', title: '正文' },
        { field: 'createdAt', title: '创建时间' },
      ],
      pageSize: 10,
    })) as { id: number };
    const menuId = await createViewMenu(request, token, 'E2E 单表排序台账', view.id);

    const firstDataRequest = waitForDataRequest(page, view.id, { sortField: 'createdAt', sortOrder: 'desc' });
    const win = await openViewWindow(page, menuId, 'E2E 单表排序视图');
    await firstDataRequest;
    const table = win.getByTestId('view-runtime-table');
    const rows = table.locator('.el-table__body tbody tr');

    // 默认 createdAt 倒序（最新在前：Delta、Gamma、Beta、Alpha）
    await expect(rows).toHaveCount(4);
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Delta', 'Gamma', 'Beta', 'Alpha']);
    // 默认排序指示器展示在 createdAt 列（可见时）
    await expect(headerCell(table, '创建时间')).toHaveAttribute('aria-sort', 'descending');
    // 标量列/系统字段显示排序箭头；派生展示列（关联标题）与非标量列（富文本）不显示
    await expect(headerCell(table, '标题').locator('.caret-wrapper')).toHaveCount(1);
    await expect(headerCell(table, '金额').locator('.caret-wrapper')).toHaveCount(1);
    await expect(headerCell(table, '创建时间').locator('.caret-wrapper')).toHaveCount(1);
    await expect(headerCell(table, '客户标题').locator('.caret-wrapper')).toHaveCount(0);
    await expect(headerCell(table, '正文').locator('.caret-wrapper')).toHaveCount(0);

    // 升序：金额 asc（Gamma 50、Alpha 100、Delta 200、Beta 300）
    const ascRequest = waitForDataRequest(page, view.id, { sortField: 'amount', sortOrder: 'asc' });
    await headerCell(table, '金额').click();
    await ascRequest;
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Gamma', 'Alpha', 'Delta', 'Beta']);

    // 再次点击：切换为降序
    const descRequest = waitForDataRequest(page, view.id, { sortField: 'amount', sortOrder: 'desc' });
    await headerCell(table, '金额').click();
    await descRequest;
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Beta', 'Delta', 'Alpha', 'Gamma']);
    await expect(headerCell(table, '金额')).toHaveAttribute('aria-sort', 'descending');

    // 第三次点击：取消排序并回到默认 createdAt 倒序
    const resetRequest = waitForDataRequest(page, view.id, { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(table, '金额').click();
    await resetRequest;
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Delta', 'Gamma', 'Beta', 'Alpha']);
    await expect(headerCell(table, '创建时间')).toHaveAttribute('aria-sort', 'descending');
    await expect(headerCell(table, '金额')).not.toHaveAttribute('aria-sort', /ascending|descending/);

    // 派生展示列不响应点击（不触发排序请求）
    let unexpectedRequests = 0;
    const listener = (req: Request) => {
      if (req.url().includes(`/api/views/${view.id}/data`)) {
        unexpectedRequests += 1;
      }
    };
    page.on('request', listener);
    await headerCell(table, '客户标题').click();
    await page.waitForTimeout(300);
    page.off('request', listener);
    expect(unexpectedRequests).toBe(0);
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Delta', 'Gamma', 'Beta', 'Alpha']);
  });

  test('join 视图：支持按 alias.field 排序，非法/派生列无箭头', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const customerForm = (await apiPost(request, token, '/api/forms', {
      name: '组合排序客户',
      tableName: 'e2e_view_sort_join_customer',
      fields: [
        { name: 'customer_name', label: '客户名称', type: 'input', required: true },
        { name: 'credit', label: '授信额度', type: 'number' },
      ],
    })) as { id: number };
    const c1 = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: 'ACustomer',
      credit: 300,
    })) as { id: number };
    const c2 = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: 'BCustomer',
      credit: 100,
    })) as { id: number };
    const orderForm = (await apiPost(request, token, '/api/forms', {
      name: '组合排序订单',
      tableName: 'e2e_view_sort_join_order',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'customer', label: '客户', type: 'relation', targetFormId: customerForm.id },
      ],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'Alpha',
      amount: 100,
      customer: c1.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'Beta',
      amount: 200,
      customer: c2.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, { title: 'Gamma', amount: 50 });
    const view = (await apiPost(request, token, '/api/views', {
      name: 'E2E 组合排序视图',
      sourceType: 'join',
      formId: orderForm.id,
      joins: [{ alias: 'customer', formId: customerForm.id, leftField: 'customer', rightField: 'id' }],
      columns: [
        { field: 'title', title: '订单标题' },
        { field: 'customer.customer_name', title: '客户名称' },
        { field: 'customer.credit', title: '授信额度' },
        { field: 'customerTitle', title: '客户标题' },
      ],
      pageSize: 20,
    })) as { id: number };
    const menuId = await createViewMenu(request, token, 'E2E 组合排序台账', view.id);

    const firstDataRequest = waitForDataRequest(page, view.id, { sortField: 'createdAt', sortOrder: 'desc' });
    const win = await openViewWindow(page, menuId, 'E2E 组合排序视图');
    await firstDataRequest;
    const table = win.getByTestId('view-runtime-table');
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Gamma', 'Beta', 'Alpha']);
    await expect(headerCell(table, '客户名称').locator('.caret-wrapper')).toHaveCount(1);
    await expect(headerCell(table, '客户标题').locator('.caret-wrapper')).toHaveCount(0);

    // 点击被关联表 alias.field 列头：customer.customer_name 升序（未关联记录 NULL 优先）
    const ascRequest = waitForDataRequest(page, view.id, {
      sortField: 'customer.customer_name',
      sortOrder: 'asc',
    });
    await headerCell(table, '客户名称').click();
    await ascRequest;
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Gamma', 'Alpha', 'Beta']);

    // 再次点击切换降序；第三次取消回默认 createdAt 倒序
    const descRequest = waitForDataRequest(page, view.id, {
      sortField: 'customer.customer_name',
      sortOrder: 'desc',
    });
    await headerCell(table, '客户名称').click();
    await descRequest;
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Beta', 'Alpha', 'Gamma']);

    const resetRequest = waitForDataRequest(page, view.id, { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(table, '客户名称').click();
    await resetRequest;
    await expect.poll(() => columnTexts(table, 'title')).toEqual(['Gamma', 'Beta', 'Alpha']);
  });

  test('API 自定义数据源视图：所有可见列显示排序箭头；首次与点击均传 sortField/sortOrder 并透传（GET 保留原 URL 参数），取消回默认', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const stubRequests: StubRequest[] = [];
    const stub = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      stubRequests.push({ method: req.method ?? '', url: req.url ?? '' });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname !== '/api/items') {
        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'not found' }));
        return;
      }
      const sortField = url.searchParams.get('sortField');
      const sortOrder = url.searchParams.get('sortOrder');
      let records = STUB_ITEMS.slice();
      if (sortField === 'name') {
        records = records.sort((a, b) =>
          sortOrder === 'desc' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name),
        );
      }
      res.end(JSON.stringify({ code: 0, data: { records, total: records.length } }));
    });
    await new Promise<void>((resolve) => {
      stub.listen(0, '127.0.0.1', () => resolve());
    });
    const stubPort = (stub.address() as AddressInfo).port;

    try {
      const { token } = await adminSession(request);
      const view = (await apiPost(request, token, '/api/views', {
        name: 'E2E 排序 API 视图',
        sourceType: 'api',
        apiConfig: {
          url: `http://127.0.0.1:${stubPort}/api/items?fixed=1`,
          method: 'GET',
          listPath: 'data.records',
          totalPath: 'data.total',
        },
        columns: [
          { field: 'id', title: 'ID' },
          { field: 'name', title: '名称' },
        ],
        searchItems: [],
        pageSize: 10,
      })) as { id: number };
      const menuId = await createViewMenu(request, token, 'E2E 排序 API 台账', view.id);

      const firstDataRequest = waitForDataRequest(page, view.id, { sortField: 'createdAt', sortOrder: 'desc' });
      const win = await openViewWindow(page, menuId, 'E2E 排序 API 视图');
      await firstDataRequest;
      const table = win.getByTestId('view-runtime-table');
      const rows = table.locator('.el-table__body tbody tr');

      // 首次加载：默认 sortField=createdAt&sortOrder=desc 透传给自定义 API（保留配置 URL 原有参数）
      await expect.poll(() => stubRequests.length).toBeGreaterThanOrEqual(1);
      const firstUrl = new URL(stubRequests[0].url, 'http://127.0.0.1');
      expect(firstUrl.searchParams.get('fixed')).toBe('1');
      expect(firstUrl.searchParams.get('page')).toBe('1');
      expect(firstUrl.searchParams.get('pageSize')).toBe('10');
      expect(firstUrl.searchParams.get('sortField')).toBe('createdAt');
      expect(firstUrl.searchParams.get('sortOrder')).toBe('desc');
      await expect(rows).toHaveCount(4);
      await expect.poll(() => columnTexts(table, 'name')).toEqual(['Bravo', 'Alpha', 'Delta', 'Charlie']);

      // 所有可见列显示排序箭头
      await expect(headerCell(table, 'ID').locator('.caret-wrapper')).toHaveCount(1);
      await expect(headerCell(table, '名称').locator('.caret-wrapper')).toHaveCount(1);

      // 点击列头：传所选列 field 与方向 asc；自定义 API 按参数排序（保留 fixed）
      const ascRequest = waitForDataRequest(page, view.id, { sortField: 'name', sortOrder: 'asc' });
      await headerCell(table, '名称').click();
      await ascRequest;
      await expect.poll(() => columnTexts(table, 'name')).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
      const ascUpstream = new URL(stubRequests[stubRequests.length - 1].url, 'http://127.0.0.1');
      expect(ascUpstream.searchParams.get('fixed')).toBe('1');
      expect(ascUpstream.searchParams.get('sortField')).toBe('name');
      expect(ascUpstream.searchParams.get('sortOrder')).toBe('asc');

      // 再次点击切换 desc
      const descRequest = waitForDataRequest(page, view.id, { sortField: 'name', sortOrder: 'desc' });
      await headerCell(table, '名称').click();
      await descRequest;
      await expect.poll(() => columnTexts(table, 'name')).toEqual(['Delta', 'Charlie', 'Bravo', 'Alpha']);

      // 第三次点击取消排序：回到默认 sortField=createdAt&sortOrder=desc
      const resetRequest = waitForDataRequest(page, view.id, { sortField: 'createdAt', sortOrder: 'desc' });
      await headerCell(table, '名称').click();
      await resetRequest;
      await expect.poll(() => columnTexts(table, 'name')).toEqual(['Bravo', 'Alpha', 'Delta', 'Charlie']);
      const resetUpstream = new URL(stubRequests[stubRequests.length - 1].url, 'http://127.0.0.1');
      expect(resetUpstream.searchParams.get('sortField')).toBe('createdAt');
      expect(resetUpstream.searchParams.get('sortOrder')).toBe('desc');
    } finally {
      stub.closeAllConnections();
      await new Promise<void>((resolve) => {
        stub.close(() => resolve());
      });
    }
  });
});
