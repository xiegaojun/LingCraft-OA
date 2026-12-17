import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

async function loginAs(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
}

async function loginAsAdmin(page: Page): Promise<void> {
  await loginAs(page, 'admin', '123456');
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

async function adminSession(request: APIRequestContext): Promise<{ token: string }> {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  expect(login.ok()).toBeTruthy();
  const data = (await login.json()).data;
  return { token: data.token as string };
}

async function apiGet(request: APIRequestContext, token: string, url: string): Promise<unknown> {
  const res = await request.get(url, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok(), `GET ${url}`).toBeTruthy();
  return (await res.json()).data;
}

async function apiPost(request: APIRequestContext, token: string, url: string, data: unknown): Promise<unknown> {
  const res = await request.post(url, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok(), `POST ${url}`).toBeTruthy();
  return (await res.json()).data;
}

/**
 * 每个用例后清理测试数据：删除非内置用户（解除角色引用）→ 删除角色 → 删除非内置菜单（级联按钮）→ 删除视图 → 软删全部表单。
 */
test.afterEach(async ({ request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = { Authorization: `Bearer ${token}` };

  const usersRes = await request.get('/api/users', { headers });
  if (usersRes.ok()) {
    for (const user of (await usersRes.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!user.isBuiltin) {
        await request.delete(`/api/users/${user.id}`, { headers });
      }
    }
  }
  const rolesRes = await request.get('/api/roles', { headers });
  if (rolesRes.ok()) {
    for (const role of (await rolesRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/roles/${role.id}`, { headers });
    }
  }
  const menusRes = await request.get('/api/menus', { headers });
  if (menusRes.ok()) {
    for (const menu of (await menusRes.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!menu.isBuiltin) {
        await request.delete(`/api/menus/${menu.id}`, { headers });
      }
    }
  }
  const viewsRes = await request.get('/api/views', { headers });
  if (viewsRes.ok()) {
    for (const view of (await viewsRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/views/${view.id}`, { headers });
    }
  }
  const formsRes = await request.get('/api/forms', { headers });
  if (formsRes.ok()) {
    for (const form of (await formsRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/forms/${form.id}`, { headers });
    }
  }
});

function windowFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="window"][data-menu-code="${menuCode}"]`);
}

/** 点开指定下拉框并点选可见选项（先等待其它下拉框的关闭动画结束，避免点到正在关闭的选项） */
async function pickFrom(page: Page, trigger: Locator, optionText: string | RegExp): Promise<void> {
  await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
  await trigger.click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
}

async function pickSelectOption(page: Page, selectTestId: string, optionText: string | RegExp): Promise<void> {
  await pickFrom(page, page.getByTestId(selectTestId), optionText);
}

/** 填写输入框（兼容 data-testid 落在 input 本身或外层容器两种渲染） */
async function fillControl(trigger: Locator, value: string): Promise<void> {
  const tag = await trigger.evaluate((el) => el.tagName.toLowerCase());
  const input = tag === 'input' || tag === 'textarea' ? trigger : trigger.locator('input, textarea').first();
  await input.fill(value);
  await input.press('Tab');
}

interface ViewBody {
  id: number;
  name: string;
  sourceType: string;
  formId: number | null;
  formName: string | null;
  apiConfig: Record<string, unknown> | null;
  columns: Array<{ field: string; title: string; format: string }>;
  searchItems: Array<{ field: string; operator: string; control: string; label?: string; param?: string }>;
  joinedFields: Array<{ name: string; label: string }>;
  pageSize: number;
}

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
];

function orderFields(targetFormId: number) {
  return [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
    { name: 'customer', label: '客户', type: 'relation', targetFormId },
  ];
}

/** 通过应用管理 UI 创建视图类菜单 */
async function createViewMenuViaUi(page: Page, name: string, viewName: string): Promise<void> {
  await page.getByTestId('desktop-icon-app-manage').dblclick();
  const menuWin = windowFor(page, 'app-manage');
  await expect(menuWin.getByTestId('menu-manage-page')).toBeVisible();
  await menuWin.getByTestId('menu-create-btn').click();
  await expect(page.getByTestId('menu-form')).toBeVisible();
  await page.getByTestId('menu-form-name').fill(name);
  await page.getByTestId('menu-form-icon').fill('📋');
  const sortInput = page.getByTestId('menu-form-sort').locator('input');
  await sortInput.fill('15');
  await sortInput.press('Tab');
  await pickSelectOption(page, 'menu-form-content-type', /^视图$/);
  await pickSelectOption(page, 'menu-form-target-view', viewName);
  await page.getByTestId('menu-form-submit').click();
  await expect(page.getByTestId('menu-form')).toBeHidden();
  const menuRow = menuWin.getByTestId('menu-table').locator('.el-table__body tbody tr').filter({ hasText: name });
  await expect(menuRow).toHaveCount(1);
  await menuWin.getByTestId('window-close').click();
  await expect(page.getByTestId('window')).toHaveCount(0);
}

interface StubRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const STUB_ITEMS = Array.from({ length: 22 }, (_, index) => ({
  id: index + 1,
  name: ['苹果', '苹果派', '苹果汁'][index] ?? `物品${index + 1}`,
}));

test.describe('视图组合表单与自定义 API 数据源（Seam B 冒烟）', () => {
  let stub: http.Server;
  let stubPort: number;
  let stubRequests: StubRequest[] = [];

  test.beforeAll(async () => {
    stub = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        stubRequests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname !== '/api/items') {
          res.statusCode = 404;
          res.end(JSON.stringify({ message: 'not found' }));
          return;
        }
        const page = Number(url.searchParams.get('p') ?? url.searchParams.get('page') ?? '1');
        const pageSize = Number(url.searchParams.get('ps') ?? url.searchParams.get('pageSize') ?? '20');
        const q = url.searchParams.get('q') ?? url.searchParams.get('keyword') ?? '';
        const filtered = q ? STUB_ITEMS.filter((item) => item.name.includes(q)) : STUB_ITEMS.slice();
        const start = (page - 1) * pageSize;
        res.end(
          JSON.stringify({
            code: 0,
            data: { records: filtered.slice(start, start + pageSize), total: filtered.length },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => {
      stub.listen(0, '127.0.0.1', () => resolve());
    });
    stubPort = (stub.address() as AddressInfo).port;
  });

  test.afterAll(async () => {
    stub.closeAllConnections();
    await new Promise<void>((resolve) => {
      stub.close(() => resolve());
    });
  });

  test('组合多个表单：设计器选主表单与关联表单字段 → 保存并回显 → 运行时展示/搜索被关联字段（只读）', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const customerForm = (await apiPost(request, token, '/api/forms', {
      name: '客户',
      tableName: 'e2e_view_src_customer',
      fields: CUSTOMER_FIELDS,
    })) as { id: number };
    const customerA = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: '客户甲SBS',
      level: 'vip',
    })) as { id: number };
    const customerB = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: '客户乙SBS',
      level: 'normal',
    })) as { id: number };
    const orderForm = (await apiPost(request, token, '/api/forms', {
      name: '订单',
      tableName: 'e2e_view_src_order',
      fields: orderFields(customerForm.id),
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'SBS 订单甲',
      amount: 100,
      customer: customerA.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'SBS 订单乙',
      amount: 200,
      customer: customerB.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, { title: 'SBS 订单丙', amount: 300 });

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const designWin = windowFor(page, 'view-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('view-create-btn').click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();

    await designer.getByTestId('view-designer-name').fill('E2E 组合视图');
    await pickSelectOption(page, 'view-designer-source-type', '组合多个表单');
    await expect(designer.getByTestId('join-hint')).toBeVisible();
    await pickSelectOption(page, 'view-designer-form', '订单');

    // 默认列为主表单字段（标题 / 金额 / 客户）；移除关联字段原始列，改为添加被关联表单字段
    const columnTable = designer.getByTestId('designer-column-table');
    const columnRows = columnTable.locator('.el-table__body tbody tr');
    await expect(columnRows).toHaveCount(3);
    await columnRows.nth(2).getByTestId('column-remove-btn').click();
    await expect(columnRows).toHaveCount(2);
    await pickSelectOption(page, 'column-add-field', '客户 / 客户名称（customer.customer_name）');
    await designer.getByTestId('column-add-btn').click();
    await expect(columnRows).toHaveCount(3);
    await expect(columnRows.nth(2)).toContainText('客户 / 客户名称');
    await pickSelectOption(page, 'column-add-field', '客户 / 客户等级（customer.level）');
    await designer.getByTestId('column-add-btn').click();
    await expect(columnRows).toHaveCount(4);
    await expect(columnRows.nth(3)).toContainText('客户 / 客户等级');
    await pickFrom(page, columnRows.nth(3).getByTestId('column-format'), '选项文本');

    // 搜索项：被关联表单字段（包含）
    await designer.getByTestId('search-item-add-btn').click();
    const searchRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(searchRows).toHaveCount(1);
    await pickFrom(page, searchRows.nth(0).getByTestId('search-item-field'), '客户 / 客户名称');
    await pickFrom(page, searchRows.nth(0).getByTestId('search-item-operator'), '包含');

    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();
    const viewTableRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    const viewRow = viewTableRows.filter({ hasText: 'E2E 组合视图' });
    await expect(viewRow).toHaveCount(1);
    await expect(viewRow).toContainText('组合：订单');

    // 后端已保存组合视图配置
    const views = (await apiGet(request, token, '/api/views')) as ViewBody[];
    const savedView = views.find((view) => view.name === 'E2E 组合视图');
    expect(savedView).toBeTruthy();
    expect(savedView!.sourceType).toBe('join');
    expect(savedView!.formId).toBe(orderForm.id);
    expect(savedView!.columns.map((column) => column.field)).toEqual([
      'title',
      'amount',
      'customer.customer_name',
      'customer.level',
    ]);
    expect(savedView!.columns[2]).toMatchObject({ title: '客户 / 客户名称', format: 'none' });
    expect(savedView!.columns[3]).toMatchObject({ title: '客户 / 客户等级', format: 'option' });
    expect(savedView!.searchItems).toEqual([
      { field: 'customer.customer_name', operator: 'contains', control: 'input' },
    ]);
    expect(savedView!.joinedFields.map((field) => field.name)).toEqual(['customer.customer_name', 'customer.level']);

    // 编辑视图：设计器回填组合配置
    await viewRow.getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('view-designer-name')).toHaveValue('E2E 组合视图');
    await expect(designer.getByTestId('view-designer-source-type')).toContainText('组合多个表单');
    await expect(designer.getByTestId('view-designer-form')).toContainText('订单');
    await expect(columnTable.locator('.el-table__body tbody tr')).toHaveCount(4);
    await expect(designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr')).toHaveCount(1);
    await designer.getByTestId('designer-cancel-btn').click();
    await expect(designer).toBeHidden();
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 视图菜单 + 运行时：展示被关联表单列并可按被关联字段搜索
    await createViewMenuViaUi(page, '订单组合台账', 'E2E 组合视图');
    const menuIcon = page.locator('.desktop-icon').filter({ hasText: '订单组合台账' });
    await expect(menuIcon).toHaveCount(1);
    await menuIcon.dblclick();
    const viewWin = page.locator('[data-testid="window"]').filter({ hasText: '订单组合台账' });
    await expect(viewWin).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('E2E 组合视图');
    await expect(viewWin.getByTestId('view-runtime-view')).toHaveAttribute('data-source-type', 'join');

    const runtimeTable = viewWin.getByTestId('view-runtime-table');
    const rows = runtimeTable.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(3);
    const rowA = rows.filter({ hasText: 'SBS 订单甲' });
    await expect(rowA).toHaveCount(1);
    await expect(rowA.getByTestId('view-cell-customer.customer_name')).toHaveText('客户甲SBS');
    await expect(rowA.getByTestId('view-cell-customer.level')).toHaveText('重点客户');
    const rowB = rows.filter({ hasText: 'SBS 订单乙' });
    await expect(rowB.getByTestId('view-cell-customer.customer_name')).toHaveText('客户乙SBS');
    await expect(rowB.getByTestId('view-cell-customer.level')).toHaveText('普通客户');
    const rowC = rows.filter({ hasText: 'SBS 订单丙' });
    await expect(rowC.getByTestId('view-cell-customer.customer_name')).toHaveText('');

    // 按被关联字段搜索（包含）与重置
    await fillControl(viewWin.getByTestId('view-search-input-customer.customer_name'), '客户甲');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('SBS 订单甲');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(3);
  });

  test('自定义 API：设计器配置并回显 URL/方法/请求头/参数映射/JSON Path → 运行时读取外部数据、转发搜索、分页，无表单行操作', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    stubRequests = [];
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    await page.getByTestId('desktop-icon-view-design').dblclick();
    const designWin = windowFor(page, 'view-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('view-create-btn').click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();

    await designer.getByTestId('view-designer-name').fill('E2E 外部 API 视图');
    await pickSelectOption(page, 'view-designer-source-type', '自定义 API');
    await expect(designer.getByTestId('designer-api-config')).toBeVisible();
    await fillControl(designer.getByTestId('api-url'), `http://127.0.0.1:${stubPort}/api/items`);
    await fillControl(designer.getByTestId('api-page-param'), 'p');
    await fillControl(designer.getByTestId('api-page-size-param'), 'ps');
    await fillControl(designer.getByTestId('api-list-path'), 'data.records');
    await fillControl(designer.getByTestId('api-total-path'), 'data.total');

    // 请求头
    await designer.getByTestId('api-header-add-btn').click();
    await fillControl(designer.getByTestId('api-header-name'), 'X-Api-Key');
    await fillControl(designer.getByTestId('api-header-value'), 'e2e-key');

    // 列配置：添加两个响应字段列
    const apiColumnRows = designer.getByTestId('api-column-table').locator('.el-table__body tbody tr');
    await fillControl(designer.getByTestId('api-column-add-field'), 'id');
    await designer.getByTestId('api-column-add-btn').click();
    await expect(apiColumnRows).toHaveCount(1);
    await fillControl(designer.getByTestId('api-column-add-field'), 'name');
    await designer.getByTestId('api-column-add-btn').click();
    await expect(apiColumnRows).toHaveCount(2);
    await fillControl(apiColumnRows.nth(1).getByTestId('column-title'), '名称');

    // 搜索项：字段键 keyword → 显示名称 关键字 → 查询参数名 q（包含）
    await designer.getByTestId('search-item-add-btn').click();
    const searchRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(searchRows).toHaveCount(1);
    await fillControl(searchRows.nth(0).getByTestId('api-search-field'), 'keyword');
    await fillControl(searchRows.nth(0).getByTestId('api-search-label'), '关键字');
    await fillControl(searchRows.nth(0).getByTestId('api-search-param'), 'q');

    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();
    const viewTableRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    const viewRow = viewTableRows.filter({ hasText: 'E2E 外部 API 视图' });
    await expect(viewRow).toHaveCount(1);
    await expect(viewRow).toContainText('自定义 API');

    // 后端已保存 API 数据源配置
    const views = (await apiGet(request, token, '/api/views')) as ViewBody[];
    const savedView = views.find((view) => view.name === 'E2E 外部 API 视图');
    expect(savedView).toBeTruthy();
    expect(savedView!.sourceType).toBe('api');
    expect(savedView!.formId).toBeNull();
    expect(savedView!.apiConfig).toEqual({
      url: `http://127.0.0.1:${stubPort}/api/items`,
      method: 'GET',
      headers: [{ name: 'X-Api-Key', value: 'e2e-key' }],
      pageParam: 'p',
      pageSizeParam: 'ps',
      listPath: 'data.records',
      totalPath: 'data.total',
      timeoutMs: 5000,
    });
    expect(savedView!.columns.map((column) => [column.field, column.title])).toEqual([
      ['id', 'id'],
      ['name', '名称'],
    ]);
    expect(savedView!.searchItems).toEqual([
      { field: 'keyword', operator: 'contains', control: 'input', label: '关键字', param: 'q' },
    ]);

    // 编辑视图：设计器回填 API 配置（数据源类型/URL/参数映射/请求头/列/搜索项）
    await viewRow.getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('view-designer-source-type')).toContainText('自定义 API');
    await expect(designer.getByTestId('api-url')).toHaveValue(`http://127.0.0.1:${stubPort}/api/items`);
    await expect(designer.getByTestId('api-page-param')).toHaveValue('p');
    await expect(designer.getByTestId('api-page-size-param')).toHaveValue('ps');
    await expect(designer.getByTestId('api-list-path')).toHaveValue('data.records');
    await expect(designer.getByTestId('api-total-path')).toHaveValue('data.total');
    await expect(designer.getByTestId('api-header-name')).toHaveValue('X-Api-Key');
    await expect(designer.getByTestId('api-header-value')).toHaveValue('e2e-key');
    await expect(designer.getByTestId('api-column-table').locator('.el-table__body tbody tr')).toHaveCount(2);
    await expect(designer.getByTestId('api-search-field')).toHaveValue('keyword');
    await expect(designer.getByTestId('api-search-param')).toHaveValue('q');
    await designer.getByTestId('designer-cancel-btn').click();
    await expect(designer).toBeHidden();
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 视图菜单 + 运行时：数据来自后端代理转发的外部接口
    await createViewMenuViaUi(page, '外部物品台账', 'E2E 外部 API 视图');
    const menuIcon = page.locator('.desktop-icon').filter({ hasText: '外部物品台账' });
    await expect(menuIcon).toHaveCount(1);
    await menuIcon.dblclick();
    const viewWin = page.locator('[data-testid="window"]').filter({ hasText: '外部物品台账' });
    await expect(viewWin).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('E2E 外部 API 视图');
    await expect(viewWin.getByTestId('view-runtime-view')).toHaveAttribute('data-source-type', 'api');

    const runtimeTable = viewWin.getByTestId('view-runtime-table');
    const rows = runtimeTable.locator('.el-table__body tbody tr');
    await expect(runtimeTable.locator('.el-table__header')).toContainText('名称');
    await expect(rows).toHaveCount(20);
    const firstRow = rows.filter({ hasText: '苹果' }).first();
    await expect(firstRow.getByTestId('view-cell-id')).toHaveText('1');
    await expect(firstRow.getByTestId('view-cell-name')).toHaveText('苹果');

    // 自定义 API 视图无表单主体：不渲染新增/编辑/删除等表单行操作
    await expect(viewWin.getByTestId('view-add-btn')).toHaveCount(0);
    await expect(viewWin.getByTestId('view-row-edit-btn')).toHaveCount(0);
    await expect(viewWin.getByTestId('view-row-delete-btn')).toHaveCount(0);

    // 代理转发分页参数（p/ps）与请求头
    expect(stubRequests.length).toBeGreaterThanOrEqual(1);
    const firstUrl = new URL(stubRequests[0].url, 'http://127.0.0.1');
    expect(firstUrl.searchParams.get('p')).toBe('1');
    expect(firstUrl.searchParams.get('ps')).toBe('20');
    expect(stubRequests[0].headers['x-api-key']).toBe('e2e-key');

    // 分页：第 2 页为剩余 2 条
    await viewWin.getByTestId('view-pagination').locator('.btn-next').click();
    await expect(rows).toHaveCount(2);
    const secondUrl = new URL(stubRequests[stubRequests.length - 1].url, 'http://127.0.0.1');
    expect(secondUrl.searchParams.get('p')).toBe('2');

    // 搜索：关键字 → 映射参数 q 转发，列表来自外部响应；重置恢复
    await fillControl(viewWin.getByTestId('view-search-input-keyword'), '苹果');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: '苹果派' })).toHaveCount(1);
    const searchUrl = new URL(stubRequests[stubRequests.length - 1].url, 'http://127.0.0.1');
    expect(searchUrl.searchParams.get('q')).toBe('苹果');
    expect(searchUrl.searchParams.get('p')).toBe('1');
    expect(stubRequests[stubRequests.length - 1].headers['x-api-key']).toBe('e2e-key');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(20);
  });
});
