import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { adminSession, apiPost, cleanupTestData, loginAsAdmin, openWindowByIcon } from '../helpers';

const SIMPLE_FIELDS = [{ name: 'title', label: '标题', type: 'input', required: true }];

/** 管理列表列排序用例后清理测试数据：用户 → 角色 → 菜单 → 视图 → 看板 → 流程 → 表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    menus: true,
    views: true,
    dashboards: true,
    flows: true,
    forms: true,
  });
});

function tableRows(table: Locator): Locator {
  return table.locator('.el-table__body tbody tr');
}

function headerCell(table: Locator, title: string): Locator {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return table.locator('.el-table__header th').filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
}

/** 按行文本中的记录标识提取当前行顺序（A/B/C），避免依赖复选框列与图标列 */
async function rowOrder(table: Locator, marker: string): Promise<string[]> {
  return tableRows(table).evaluateAll((rows, value) => {
    const pattern = new RegExp(`${value}([ABC])`);
    return rows.map((row) => {
      const match = (row.textContent ?? '').match(pattern);
      return match ? match[1] : `?${(row.textContent ?? '').trim()}`;
    });
  }, marker);
}

function waitForListQuery(page: Page, path: string, expected: Record<string, string>): Promise<unknown> {
  return page.waitForRequest((req) => {
    const url = new URL(req.url());
    if (url.pathname !== path) {
      return false;
    }
    return Object.entries(expected).every(([key, value]) => url.searchParams.get(key) === value);
  });
}

/** 断言一次列头点击：发出服务端排序请求、返回排序后的行序并更新指示器 */
async function clickHeaderAndExpect(
  page: Page,
  table: Locator,
  marker: string,
  header: string,
  query: {
    path: string;
    keyword: string;
    sortField: string;
    sortOrder: string;
    expectedOrder: string[];
    ariaSort?: 'ascending' | 'descending';
  },
): Promise<void> {
  const request = waitForListQuery(page, query.path, {
    keyword: query.keyword,
    sortField: query.sortField,
    sortOrder: query.sortOrder,
  });
  await headerCell(table, header).click();
  await request;
  await expect.poll(() => rowOrder(table, marker)).toEqual(query.expectedOrder);
  if (query.ariaSort) {
    await expect(headerCell(table, header)).toHaveAttribute('aria-sort', query.ariaSort);
  } else {
    await expect(headerCell(table, header)).not.toHaveAttribute('aria-sort', /ascending|descending/);
  }
}

/** 按关键字搜索隔离测试数据并断言默认 createdAt 倒序（最新在前） */
async function searchAndExpectDefault(
  page: Page,
  win: Locator,
  options: {
    path: string;
    searchTestId: string;
    tableTestId: string;
    keyword: string;
    marker: string;
    defaultOrder: string[];
    editTestId: string;
    paginationTestId: string;
  },
): Promise<Locator> {
  const table = win.getByTestId(options.tableTestId);
  await win.getByTestId(options.searchTestId).fill(options.keyword);
  const request = waitForListQuery(page, options.path, {
    keyword: options.keyword,
    sortField: 'createdAt',
    sortOrder: 'desc',
  });
  await win.getByTestId(`${options.searchTestId.replace(/-input$/, '')}-btn`).click();
  await request;
  await expect(tableRows(table)).toHaveCount(3);
  await expect.poll(() => rowOrder(table, options.marker)).toEqual(options.defaultOrder);
  await expect(tableRows(table).first().getByTestId(options.editTestId)).toBeVisible();
  await expect(win.getByTestId(options.paginationTestId)).toBeVisible();
  return table;
}

async function closeWindow(win: Locator): Promise<void> {
  await win.getByTestId('window-close').click();
  await expect(win).toHaveCount(0);
}

async function createFlow(
  request: APIRequestContext,
  token: string,
  name: string,
  formId: number,
  approverId: number,
): Promise<void> {
  await apiPost(request, token, '/api/flows', {
    name,
    formId,
    definition: {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始' },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          approver: { type: 'user', userIds: [approverId] },
        },
        { id: 'end', type: 'end', name: '结束' },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
      ],
    },
  });
}

test.describe('管理列表列排序（Seam B）', () => {
  test('菜单/表单/视图/流程/看板列表：默认 createdAt 倒序、点击列头 asc→desc→取消回默认、搜索与操作列保持可用', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token, adminId } = await adminSession(request);

    // 菜单数据：排序值 A=30、B=10、C=20（A→B→C 创建，默认最新 C,B,A）
    for (const [name, sort] of [
      ['E2E排序菜单A', 30],
      ['E2E排序菜单B', 10],
      ['E2E排序菜单C', 20],
    ] as const) {
      await apiPost(request, token, '/api/menus', {
        name,
        icon: '📋',
        sort,
        contentType: 'external',
        target: `https://example.com/${sort}`,
      });
    }

    // 表单数据：业务表名倒挂（A→c、B→a、C→b）
    for (const [name, tableName] of [
      ['E2E排序表单A', 'e2e_sort_form_c'],
      ['E2E排序表单B', 'e2e_sort_form_a'],
      ['E2E排序表单C', 'e2e_sort_form_b'],
    ] as const) {
      await apiPost(request, token, '/api/forms', { name, tableName, fields: SIMPLE_FIELDS });
    }

    // 视图数据依托基础表单，分页大小 A=20、B=10、C=50
    const baseForm = (await apiPost(request, token, '/api/forms', {
      name: 'E2E排序基础表单',
      fields: SIMPLE_FIELDS,
    })) as { id: number };
    for (const [name, pageSize] of [
      ['E2E排序视图A', 20],
      ['E2E排序视图B', 10],
      ['E2E排序视图C', 50],
    ] as const) {
      await apiPost(request, token, '/api/views', { name, formId: baseForm.id, pageSize });
    }

    // 流程数据：按 B、A、C 顺序创建（默认 createdAt/id 倒序为 C,A,B）
    await createFlow(request, token, 'E2E排序流程B', baseForm.id, adminId);
    await createFlow(request, token, 'E2E排序流程A', baseForm.id, adminId);
    await createFlow(request, token, 'E2E排序流程C', baseForm.id, adminId);

    // 看板数据：按 B、A、C 顺序创建（默认 createdAt/id 倒序为 C,A,B）
    for (const name of ['E2E排序看板B', 'E2E排序看板A', 'E2E排序看板C']) {
      await apiPost(request, token, '/api/dashboards', { name, charts: [] });
    }

    await loginAsAdmin(page);

    // ---------- 菜单管理：数值列「排序」 ----------
    const menuWin = await openWindowByIcon(page, 'app-manage');
    await menuWin.getByTestId('window-maximize').click();
    await expect(menuWin.getByTestId('menu-manage-page')).toBeVisible();
    const menuTable = await searchAndExpectDefault(page, menuWin, {
      path: '/api/menus',
      searchTestId: 'menu-search-input',
      tableTestId: 'menu-table',
      keyword: 'E2E排序菜单',
      marker: 'E2E排序菜单',
      defaultOrder: ['C', 'B', 'A'],
      editTestId: 'menu-edit-btn',
      paginationTestId: 'menu-pagination',
    });
    await clickHeaderAndExpect(page, menuTable, 'E2E排序菜单', '排序', {
      path: '/api/menus',
      keyword: 'E2E排序菜单',
      sortField: 'sort',
      sortOrder: 'asc',
      expectedOrder: ['B', 'C', 'A'],
      ariaSort: 'ascending',
    });
    await clickHeaderAndExpect(page, menuTable, 'E2E排序菜单', '排序', {
      path: '/api/menus',
      keyword: 'E2E排序菜单',
      sortField: 'sort',
      sortOrder: 'desc',
      expectedOrder: ['A', 'C', 'B'],
      ariaSort: 'descending',
    });
    await clickHeaderAndExpect(page, menuTable, 'E2E排序菜单', '排序', {
      path: '/api/menus',
      keyword: 'E2E排序菜单',
      sortField: 'createdAt',
      sortOrder: 'desc',
      expectedOrder: ['C', 'B', 'A'],
    });
    await closeWindow(menuWin);

    // ---------- 表单管理：字符串列「业务表名」 ----------
    const formWin = await openWindowByIcon(page, 'form-design');
    await formWin.getByTestId('window-maximize').click();
    await expect(formWin.getByTestId('form-manage-page')).toBeVisible();
    const formTable = await searchAndExpectDefault(page, formWin, {
      path: '/api/forms',
      searchTestId: 'form-search-input',
      tableTestId: 'form-table',
      keyword: 'E2E排序表单',
      marker: 'E2E排序表单',
      defaultOrder: ['C', 'B', 'A'],
      editTestId: 'form-edit-btn',
      paginationTestId: 'form-pagination',
    });
    await clickHeaderAndExpect(page, formTable, 'E2E排序表单', '业务表名', {
      path: '/api/forms',
      keyword: 'E2E排序表单',
      sortField: 'tableName',
      sortOrder: 'asc',
      expectedOrder: ['B', 'C', 'A'],
      ariaSort: 'ascending',
    });
    await clickHeaderAndExpect(page, formTable, 'E2E排序表单', '业务表名', {
      path: '/api/forms',
      keyword: 'E2E排序表单',
      sortField: 'tableName',
      sortOrder: 'desc',
      expectedOrder: ['A', 'C', 'B'],
      ariaSort: 'descending',
    });
    await clickHeaderAndExpect(page, formTable, 'E2E排序表单', '业务表名', {
      path: '/api/forms',
      keyword: 'E2E排序表单',
      sortField: 'createdAt',
      sortOrder: 'desc',
      expectedOrder: ['C', 'B', 'A'],
    });
    await closeWindow(formWin);

    // ---------- 视图管理：数值列「分页大小」 ----------
    const viewWin = await openWindowByIcon(page, 'view-design');
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-manage-page')).toBeVisible();
    const viewTable = await searchAndExpectDefault(page, viewWin, {
      path: '/api/views',
      searchTestId: 'view-search-input',
      tableTestId: 'view-table',
      keyword: 'E2E排序视图',
      marker: 'E2E排序视图',
      defaultOrder: ['C', 'B', 'A'],
      editTestId: 'view-edit-btn',
      paginationTestId: 'view-pagination',
    });
    await clickHeaderAndExpect(page, viewTable, 'E2E排序视图', '分页大小', {
      path: '/api/views',
      keyword: 'E2E排序视图',
      sortField: 'pageSize',
      sortOrder: 'asc',
      expectedOrder: ['B', 'A', 'C'],
      ariaSort: 'ascending',
    });
    await clickHeaderAndExpect(page, viewTable, 'E2E排序视图', '分页大小', {
      path: '/api/views',
      keyword: 'E2E排序视图',
      sortField: 'pageSize',
      sortOrder: 'desc',
      expectedOrder: ['C', 'A', 'B'],
      ariaSort: 'descending',
    });
    await clickHeaderAndExpect(page, viewTable, 'E2E排序视图', '分页大小', {
      path: '/api/views',
      keyword: 'E2E排序视图',
      sortField: 'createdAt',
      sortOrder: 'desc',
      expectedOrder: ['C', 'B', 'A'],
    });
    await closeWindow(viewWin);

    // ---------- 流程管理：字符串列「流程名称」 ----------
    const flowWin = await openWindowByIcon(page, 'flow-design');
    await flowWin.getByTestId('window-maximize').click();
    await expect(flowWin.getByTestId('flow-manage-page')).toBeVisible();
    const flowTable = await searchAndExpectDefault(page, flowWin, {
      path: '/api/flows',
      searchTestId: 'flow-search-input',
      tableTestId: 'flow-table',
      keyword: 'E2E排序流程',
      marker: 'E2E排序流程',
      defaultOrder: ['C', 'A', 'B'],
      editTestId: 'flow-edit-btn',
      paginationTestId: 'flow-pagination',
    });
    await clickHeaderAndExpect(page, flowTable, 'E2E排序流程', '流程名称', {
      path: '/api/flows',
      keyword: 'E2E排序流程',
      sortField: 'name',
      sortOrder: 'asc',
      expectedOrder: ['A', 'B', 'C'],
      ariaSort: 'ascending',
    });
    await clickHeaderAndExpect(page, flowTable, 'E2E排序流程', '流程名称', {
      path: '/api/flows',
      keyword: 'E2E排序流程',
      sortField: 'name',
      sortOrder: 'desc',
      expectedOrder: ['C', 'B', 'A'],
      ariaSort: 'descending',
    });
    await clickHeaderAndExpect(page, flowTable, 'E2E排序流程', '流程名称', {
      path: '/api/flows',
      keyword: 'E2E排序流程',
      sortField: 'createdAt',
      sortOrder: 'desc',
      expectedOrder: ['C', 'A', 'B'],
    });
    await closeWindow(flowWin);

    // ---------- 看板管理：字符串列「看板名称」 ----------
    const dashboardWin = await openWindowByIcon(page, 'dashboard-design');
    await dashboardWin.getByTestId('window-maximize').click();
    await expect(dashboardWin.getByTestId('dashboard-manage-page')).toBeVisible();
    const dashboardTable = await searchAndExpectDefault(page, dashboardWin, {
      path: '/api/dashboards',
      searchTestId: 'dashboard-search-input',
      tableTestId: 'dashboard-table',
      keyword: 'E2E排序看板',
      marker: 'E2E排序看板',
      defaultOrder: ['C', 'A', 'B'],
      editTestId: 'dashboard-edit-btn',
      paginationTestId: 'dashboard-pagination',
    });
    await clickHeaderAndExpect(page, dashboardTable, 'E2E排序看板', '看板名称', {
      path: '/api/dashboards',
      keyword: 'E2E排序看板',
      sortField: 'name',
      sortOrder: 'asc',
      expectedOrder: ['A', 'B', 'C'],
      ariaSort: 'ascending',
    });
    await clickHeaderAndExpect(page, dashboardTable, 'E2E排序看板', '看板名称', {
      path: '/api/dashboards',
      keyword: 'E2E排序看板',
      sortField: 'name',
      sortOrder: 'desc',
      expectedOrder: ['C', 'B', 'A'],
      ariaSort: 'descending',
    });
    await clickHeaderAndExpect(page, dashboardTable, 'E2E排序看板', '看板名称', {
      path: '/api/dashboards',
      keyword: 'E2E排序看板',
      sortField: 'createdAt',
      sortOrder: 'desc',
      expectedOrder: ['C', 'A', 'B'],
    });
    await closeWindow(dashboardWin);
  });
});
