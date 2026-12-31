import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiPost,
  apiPut,
  approveTodoOfRecord,
  buttonDefinitionByCode,
  cleanupTestData,
  loginAs,
  loginToken,
  menuIdByCode,
  openWindowByIcon,
} from '../helpers';

/**
 * 工作台五页签列排序（ADR-0026，Seam B）：
 * - 待办 / 已办 / 我发起的 / 抄送我的 / 草稿默认按记录创建时间倒序（最新在前）；
 * - 点击可排序列头：升序 → 降序 → 取消回默认（默认排序列 createdAt 为升/降两态）；请求携带 sortField/sortOrder；
 * - 取消后默认列（如草稿创建时间、抄送时间）恢复默认降序指示器；
 * - 搜索、分页、页签计数与行操作（处理待办打开只读详情）不受列排序影响。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, flows: true, forms: true });
});

interface FormWithFlowOptions {
  formName: string;
  tableName: string;
  flowName: string;
  nodeName: string;
  approverId: number;
  ccUserId: number;
  sort: number;
}

/** 表单（启用草稿）+ 单审批节点流程（同意出线抄送指定用户）+ 表单菜单 */
async function createFormWithFlow(
  request: APIRequestContext,
  token: string,
  options: FormWithFlowOptions,
): Promise<{ formId: number; menuId: number }> {
  const form = (await apiPost(request, token, '/api/forms', {
    name: options.formName,
    tableName: options.tableName,
    draftEnabled: true,
    fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
  })) as { id: number };
  await apiPost(request, token, '/api/flows', {
    name: options.flowName,
    formId: form.id,
    definition: {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: options.nodeName,
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: [options.approverId] },
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        {
          id: 'e2',
          sourceNodeId: 'approve_1',
          targetNodeId: 'end',
          button: { name: '同意' },
          cc: { type: 'user', userIds: [options.ccUserId] },
        },
      ],
    },
  });
  const menu = (await apiPost(request, token, '/api/menus', {
    name: `${options.formName}入口`,
    icon: '📝',
    sort: options.sort,
    contentType: 'form',
    target: form.id,
  })) as { id: number };
  return { formId: form.id, menuId: menu.id };
}

/** 以指定用户新建记录并提交审批（X-Menu-Id 为表单菜单 id） */
async function submitRecordApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  menuId: number,
  title: string,
): Promise<{ recordId: number; instanceId: number }> {
  const headers = { Authorization: `Bearer ${token}`, 'X-Menu-Id': String(menuId) };
  const record = (await (await request.post(`/api/forms/${formId}/records`, { headers, data: { title } })).json()) as {
    code: number;
    data: { id: number };
  };
  expect(record.code).toBe(0);
  const res = await request.post('/api/flows/submit', {
    headers,
    data: { formId, recordId: record.data.id },
  });
  expect(res.ok(), `POST /api/flows/submit (${title})`).toBeTruthy();
  const submitted = (await res.json()).data as { instance: { id: number } };
  return { recordId: record.data.id, instanceId: submitted.instance.id };
}

/** 以指定用户保存草稿（?draft=1；X-Menu-Id 为表单菜单 id） */
async function createDraftApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  menuId: number,
  title: string,
): Promise<void> {
  const res = await request.post(`/api/forms/${formId}/records?draft=1`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Menu-Id': String(menuId) },
    data: { title },
  });
  expect(res.ok(), `POST /api/forms/${formId}/records?draft=1 (${title})`).toBeTruthy();
}

/** 打开工作台窗口并最大化（等待页面就绪） */
async function openWorkbench(page: Page): Promise<Locator> {
  const win = await openWindowByIcon(page, 'flow-center');
  await win.getByTestId('window-maximize').click();
  await expect(win.getByTestId('flow-center-view')).toBeVisible();
  return win;
}

function headerCell(table: Locator, title: string): Locator {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return table.locator('.el-table__header th').filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
}

/** 等待工作台列表请求携带指定排序参数 */
function waitForListRequest(page: Page, path: string, expected: { sortField: string; sortOrder: string }) {
  return page.waitForRequest((req) => {
    if (!req.url().includes(`/api/flow-center/${path}`)) {
      return false;
    }
    const url = new URL(req.url());
    return (
      url.searchParams.get('sortField') === expected.sortField &&
      url.searchParams.get('sortOrder') === expected.sortOrder
    );
  });
}

/** 顶部搜索框输入元素（兼容 data-testid 落在 input 本身或外层容器两种渲染） */
async function searchInput(win: Locator): Promise<Locator> {
  const trigger = win.getByTestId('flow-center-search');
  const tag = await trigger.evaluate((el) => el.tagName.toLowerCase());
  return tag === 'input' ? trigger : trigger.locator('input').first();
}

/** 断言表格某一列（从 1 开始）当前页行文本顺序 */
async function expectColumnOrder(table: Locator, columnIndex: number, expected: string[]): Promise<void> {
  await expect
    .poll(async () => {
      const texts = await table.locator(`.el-table__body tbody tr td:nth-child(${columnIndex})`).allTextContents();
      return texts.map((text) => text.trim());
    })
    .toEqual(expected);
}

test.describe('工作台五页签列排序（Seam B）', () => {
  test('五页签默认最新在前；点击列头升序/降序/取消回默认；搜索、计数与行操作回归', async ({ page, request }) => {
    test.setTimeout(300_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const actor = (await apiPost(request, token, '/api/users', {
      username: 'wb_sort_actor',
      name: '排序经办人',
      password: 'wb_sort_actor-pass',
      roleIds: [],
    })) as { id: number };
    const alpha = await createFormWithFlow(request, token, {
      formName: 'Alpha单',
      tableName: 'e2e_wb_sort_alpha',
      flowName: 'Alpha审批',
      nodeName: 'Alpha节点',
      approverId: actor.id,
      ccUserId: actor.id,
      sort: 252,
    });
    const beta = await createFormWithFlow(request, token, {
      formName: 'Beta单',
      tableName: 'e2e_wb_sort_beta',
      flowName: 'Beta审批',
      nodeName: 'Beta节点',
      approverId: actor.id,
      ccUserId: actor.id,
      sort: 253,
    });
    const submitAlpha = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${alpha.menuId}:submit`,
    );
    const submitBeta = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${beta.menuId}:submit`,
    );
    const actorRole = (await apiPost(request, token, '/api/roles', {
      name: 'wb-sort-actor-role',
      menuIds: [flowCenterMenuId, alpha.menuId, beta.menuId],
      buttonIds: [submitAlpha.id, submitBeta.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${actor.id}`, { roleIds: [actorRole.id] });
    const actorToken = await loginToken(request, 'wb_sort_actor', 'wb_sort_actor-pass');

    // 提交 6 条（创建顺序 r1..r6），随后同意 r1/r2/r3（生成已办与抄送），r4/r5/r6 留在待办
    const submitted = [
      { ...(await submitRecordApi(request, actorToken, alpha.formId, alpha.menuId, 'Charlie')), formId: alpha.formId },
      { ...(await submitRecordApi(request, actorToken, beta.formId, beta.menuId, 'Alpha')), formId: beta.formId },
      { ...(await submitRecordApi(request, actorToken, alpha.formId, alpha.menuId, 'Bravo')), formId: alpha.formId },
      { ...(await submitRecordApi(request, actorToken, beta.formId, beta.menuId, 'Delta')), formId: beta.formId },
      { ...(await submitRecordApi(request, actorToken, alpha.formId, alpha.menuId, 'Echo')), formId: alpha.formId },
      { ...(await submitRecordApi(request, actorToken, beta.formId, beta.menuId, 'Foxtrot')), formId: beta.formId },
    ];
    for (const index of [0, 1, 2]) {
      await approveTodoOfRecord(request, actorToken, submitted[index].formId, submitted[index].recordId, '同意');
    }
    // 草稿 3 条（同一表单内创建顺序 Alpha → Bravo → Charlie）
    await createDraftApi(request, actorToken, alpha.formId, alpha.menuId, 'Alpha草稿');
    await createDraftApi(request, actorToken, alpha.formId, alpha.menuId, 'Bravo草稿');
    await createDraftApi(request, actorToken, alpha.formId, alpha.menuId, 'Charlie草稿');

    await loginAs(page, 'wb_sort_actor', 'wb_sort_actor-pass');
    const win = await openWorkbench(page);

    // ---------- 1. 我的待办：默认最新在前（Foxtrot r6 → Echo r5 → Delta r4） ----------
    const todoTable = win.getByTestId('flow-todo-table');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（3）');
    await expectColumnOrder(todoTable, 2, ['Beta单 / Foxtrot', 'Alpha单 / Echo', 'Beta单 / Delta']);
    // 可排序列显示排序箭头；操作列无箭头
    for (const title of ['流程名称', '业务记录', '当前节点', '发起人', '发起时间']) {
      await expect(headerCell(todoTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    await expect(headerCell(todoTable, '操作').locator('.caret-wrapper')).toHaveCount(0);

    // 点击「流程名称」：升序 → 降序 → 取消回默认
    const todoFlowAsc = waitForListRequest(page, 'todo', { sortField: 'flowName', sortOrder: 'asc' });
    await headerCell(todoTable, '流程名称').click();
    await todoFlowAsc;
    await expectColumnOrder(todoTable, 2, ['Alpha单 / Echo', 'Beta单 / Delta', 'Beta单 / Foxtrot']);
    await expect(headerCell(todoTable, '流程名称')).toHaveAttribute('aria-sort', 'ascending');

    const todoFlowDesc = waitForListRequest(page, 'todo', { sortField: 'flowName', sortOrder: 'desc' });
    await headerCell(todoTable, '流程名称').click();
    await todoFlowDesc;
    await expectColumnOrder(todoTable, 2, ['Beta单 / Foxtrot', 'Beta单 / Delta', 'Alpha单 / Echo']);
    await expect(headerCell(todoTable, '流程名称')).toHaveAttribute('aria-sort', 'descending');

    const todoFlowReset = waitForListRequest(page, 'todo', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(todoTable, '流程名称').click();
    await todoFlowReset;
    await expectColumnOrder(todoTable, 2, ['Beta单 / Foxtrot', 'Alpha单 / Echo', 'Beta单 / Delta']);
    await expect(headerCell(todoTable, '流程名称')).not.toHaveAttribute('aria-sort', /ascending|descending/);

    // 点击「当前节点」：升序 → 降序 → 取消回默认
    const todoNodeAsc = waitForListRequest(page, 'todo', { sortField: 'nodeName', sortOrder: 'asc' });
    await headerCell(todoTable, '当前节点').click();
    await todoNodeAsc;
    await expectColumnOrder(todoTable, 2, ['Alpha单 / Echo', 'Beta单 / Delta', 'Beta单 / Foxtrot']);
    const todoNodeDesc = waitForListRequest(page, 'todo', { sortField: 'nodeName', sortOrder: 'desc' });
    await headerCell(todoTable, '当前节点').click();
    await todoNodeDesc;
    await expectColumnOrder(todoTable, 2, ['Beta单 / Foxtrot', 'Beta单 / Delta', 'Alpha单 / Echo']);
    const todoNodeReset = waitForListRequest(page, 'todo', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(todoTable, '当前节点').click();
    await todoNodeReset;
    await expectColumnOrder(todoTable, 2, ['Beta单 / Foxtrot', 'Alpha单 / Echo', 'Beta单 / Delta']);

    // 排序与搜索叠加：按流程名称升序后搜索「Beta」，命中 Beta审批 2 条且保持排序；重置后恢复 3 条且排序保持不变
    const todoFlowAsc2 = waitForListRequest(page, 'todo', { sortField: 'flowName', sortOrder: 'asc' });
    await headerCell(todoTable, '流程名称').click();
    await todoFlowAsc2;
    await expectColumnOrder(todoTable, 2, ['Alpha单 / Echo', 'Beta单 / Delta', 'Beta单 / Foxtrot']);
    const searchField = await searchInput(win);
    const todoSearch = waitForListRequest(page, 'todo', { sortField: 'flowName', sortOrder: 'asc' });
    await searchField.fill('Beta');
    await searchField.press('Enter');
    await todoSearch;
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（2）');
    await expectColumnOrder(todoTable, 2, ['Beta单 / Delta', 'Beta单 / Foxtrot']);
    const todoReset = waitForListRequest(page, 'todo', { sortField: 'flowName', sortOrder: 'asc' });
    await win.getByTestId('flow-center-reset-btn').click();
    await todoReset;
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（3）');
    await expectColumnOrder(todoTable, 2, ['Alpha单 / Echo', 'Beta单 / Delta', 'Beta单 / Foxtrot']);
    // 恢复默认排序：再点两次（降序 → 取消）
    const todoFlowDesc2 = waitForListRequest(page, 'todo', { sortField: 'flowName', sortOrder: 'desc' });
    await headerCell(todoTable, '流程名称').click();
    await todoFlowDesc2;
    const todoFlowReset2 = waitForListRequest(page, 'todo', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(todoTable, '流程名称').click();
    await todoFlowReset2;
    await expectColumnOrder(todoTable, 2, ['Beta单 / Foxtrot', 'Alpha单 / Echo', 'Beta单 / Delta']);

    // 行操作回归：待办「处理」仍打开记录只读详情子标签
    await todoTable
      .locator('.el-table__body tbody tr')
      .filter({ hasText: 'Foxtrot' })
      .getByTestId('flow-todo-handle-btn')
      .click();
    const detailPane = win.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane).toBeVisible();
    await expect(detailPane.getByTestId('runtime-form-name')).toHaveText('Beta单');
    await win.getByTestId('window-tab-root').click();

    // ---------- 2. 我的已办：默认最新在前（Bravo r3 → Alpha r2 → Charlie r1） ----------
    await win.getByTestId('flow-tab-done').click();
    const doneTable = win.getByTestId('flow-done-table');
    await expect(win.getByTestId('flow-tab-done')).toContainText('我的已办（3）');
    await expectColumnOrder(doneTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);
    for (const title of ['流程名称', '业务记录', '审批节点', '处理结果', '审批备注', '处理时间']) {
      await expect(headerCell(doneTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    const doneFlowAsc = waitForListRequest(page, 'done', { sortField: 'flowName', sortOrder: 'asc' });
    await headerCell(doneTable, '流程名称').click();
    await doneFlowAsc;
    await expectColumnOrder(doneTable, 2, ['Alpha单 / Charlie', 'Alpha单 / Bravo', 'Beta单 / Alpha']);
    const doneFlowDesc = waitForListRequest(page, 'done', { sortField: 'flowName', sortOrder: 'desc' });
    await headerCell(doneTable, '流程名称').click();
    await doneFlowDesc;
    await expectColumnOrder(doneTable, 2, ['Beta单 / Alpha', 'Alpha单 / Bravo', 'Alpha单 / Charlie']);
    const doneFlowReset = waitForListRequest(page, 'done', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(doneTable, '流程名称').click();
    await doneFlowReset;
    await expectColumnOrder(doneTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);
    // 处理时间升序/降序/取消回默认
    const doneTimeAsc = waitForListRequest(page, 'done', { sortField: 'completedAt', sortOrder: 'asc' });
    await headerCell(doneTable, '处理时间').click();
    await doneTimeAsc;
    await expectColumnOrder(doneTable, 2, ['Alpha单 / Charlie', 'Beta单 / Alpha', 'Alpha单 / Bravo']);
    const doneTimeDesc = waitForListRequest(page, 'done', { sortField: 'completedAt', sortOrder: 'desc' });
    await headerCell(doneTable, '处理时间').click();
    await doneTimeDesc;
    await expectColumnOrder(doneTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);
    const doneTimeReset = waitForListRequest(page, 'done', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(doneTable, '处理时间').click();
    await doneTimeReset;
    await expectColumnOrder(doneTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);

    // ---------- 3. 我发起的：默认最新在前（r6 Foxtrot → ... → r1 Charlie） ----------
    await win.getByTestId('flow-tab-started').click();
    const startedTable = win.getByTestId('flow-started-table');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（6）');
    await expectColumnOrder(startedTable, 2, [
      'Beta单 / Foxtrot',
      'Alpha单 / Echo',
      'Beta单 / Delta',
      'Alpha单 / Bravo',
      'Beta单 / Alpha',
      'Alpha单 / Charlie',
    ]);
    for (const title of ['流程名称', '业务记录', '状态', '当前节点', '发起时间', '完成时间']) {
      await expect(headerCell(startedTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    const startedFlowAsc = waitForListRequest(page, 'started', { sortField: 'flowName', sortOrder: 'asc' });
    await headerCell(startedTable, '流程名称').click();
    await startedFlowAsc;
    await expectColumnOrder(startedTable, 2, [
      'Alpha单 / Charlie',
      'Alpha单 / Bravo',
      'Alpha单 / Echo',
      'Beta单 / Alpha',
      'Beta单 / Delta',
      'Beta单 / Foxtrot',
    ]);
    const startedFlowDesc = waitForListRequest(page, 'started', { sortField: 'flowName', sortOrder: 'desc' });
    await headerCell(startedTable, '流程名称').click();
    await startedFlowDesc;
    await expectColumnOrder(startedTable, 2, [
      'Beta单 / Foxtrot',
      'Beta单 / Delta',
      'Beta单 / Alpha',
      'Alpha单 / Echo',
      'Alpha单 / Bravo',
      'Alpha单 / Charlie',
    ]);
    const startedFlowReset = waitForListRequest(page, 'started', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(startedTable, '流程名称').click();
    await startedFlowReset;
    await expectColumnOrder(startedTable, 2, [
      'Beta单 / Foxtrot',
      'Alpha单 / Echo',
      'Beta单 / Delta',
      'Alpha单 / Bravo',
      'Beta单 / Alpha',
      'Alpha单 / Charlie',
    ]);
    // 状态列（approved < rejected < running）：升序已通过在前、审批中在后；降序反之
    const startedStatusAsc = waitForListRequest(page, 'started', { sortField: 'status', sortOrder: 'asc' });
    await headerCell(startedTable, '状态').click();
    await startedStatusAsc;
    await expectColumnOrder(startedTable, 2, [
      'Alpha单 / Charlie',
      'Beta单 / Alpha',
      'Alpha单 / Bravo',
      'Beta单 / Delta',
      'Alpha单 / Echo',
      'Beta单 / Foxtrot',
    ]);
    await expect(startedTable.getByTestId('flow-started-status').first()).toHaveText('已通过');
    await expect(startedTable.getByTestId('flow-started-status').nth(3)).toHaveText('审批中');
    const startedStatusDesc = waitForListRequest(page, 'started', { sortField: 'status', sortOrder: 'desc' });
    await headerCell(startedTable, '状态').click();
    await startedStatusDesc;
    await expectColumnOrder(startedTable, 2, [
      'Beta单 / Foxtrot',
      'Alpha单 / Echo',
      'Beta单 / Delta',
      'Alpha单 / Bravo',
      'Beta单 / Alpha',
      'Alpha单 / Charlie',
    ]);
    const startedStatusReset = waitForListRequest(page, 'started', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(startedTable, '状态').click();
    await startedStatusReset;

    // ---------- 4. 抄送我的：默认最新在前；默认列「抄送时间」展示降序指示并两态切换 ----------
    await win.getByTestId('flow-tab-cc').click();
    const ccTable = win.getByTestId('flow-cc-table');
    await expect(win.getByTestId('flow-tab-cc')).toContainText('抄送我的（3）');
    await expectColumnOrder(ccTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);
    await expect(headerCell(ccTable, '抄送时间')).toHaveAttribute('aria-sort', 'descending');
    for (const title of ['流程名称', '业务记录', '抄送节点', '发起人', '抄送时间']) {
      await expect(headerCell(ccTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    const ccTimeAsc = waitForListRequest(page, 'cc', { sortField: 'createdAt', sortOrder: 'asc' });
    await headerCell(ccTable, '抄送时间').click();
    await ccTimeAsc;
    await expectColumnOrder(ccTable, 2, ['Alpha单 / Charlie', 'Beta单 / Alpha', 'Alpha单 / Bravo']);
    await expect(headerCell(ccTable, '抄送时间')).toHaveAttribute('aria-sort', 'ascending');
    const ccTimeDesc = waitForListRequest(page, 'cc', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(ccTable, '抄送时间').click();
    await ccTimeDesc;
    await expectColumnOrder(ccTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);
    await expect(headerCell(ccTable, '抄送时间')).toHaveAttribute('aria-sort', 'descending');
    // 点击「流程名称」：升序 → 降序 → 取消后恢复默认「抄送时间」降序指示
    const ccFlowAsc = waitForListRequest(page, 'cc', { sortField: 'flowName', sortOrder: 'asc' });
    await headerCell(ccTable, '流程名称').click();
    await ccFlowAsc;
    await expectColumnOrder(ccTable, 2, ['Alpha单 / Charlie', 'Alpha单 / Bravo', 'Beta单 / Alpha']);
    const ccFlowDesc = waitForListRequest(page, 'cc', { sortField: 'flowName', sortOrder: 'desc' });
    await headerCell(ccTable, '流程名称').click();
    await ccFlowDesc;
    await expectColumnOrder(ccTable, 2, ['Beta单 / Alpha', 'Alpha单 / Bravo', 'Alpha单 / Charlie']);
    const ccFlowReset = waitForListRequest(page, 'cc', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(ccTable, '流程名称').click();
    await ccFlowReset;
    await expectColumnOrder(ccTable, 2, ['Alpha单 / Bravo', 'Beta单 / Alpha', 'Alpha单 / Charlie']);
    await expect(headerCell(ccTable, '抄送时间')).toHaveAttribute('aria-sort', 'descending');
    await expect(headerCell(ccTable, '流程名称')).not.toHaveAttribute('aria-sort', /ascending|descending/);

    // ---------- 5. 草稿：默认最新在前；默认列「创建时间」展示降序指示 ----------
    await win.getByTestId('flow-tab-drafts').click();
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（3）');
    await expectColumnOrder(draftsTable, 1, ['Charlie草稿', 'Bravo草稿', 'Alpha草稿']);
    await expect(headerCell(draftsTable, '创建时间')).toHaveAttribute('aria-sort', 'descending');
    for (const title of ['标题', '表单名', '创建时间', '更新时间']) {
      await expect(headerCell(draftsTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    const draftsTitleAsc = waitForListRequest(page, 'drafts', { sortField: 'recordTitle', sortOrder: 'asc' });
    await headerCell(draftsTable, '标题').click();
    await draftsTitleAsc;
    await expectColumnOrder(draftsTable, 1, ['Alpha草稿', 'Bravo草稿', 'Charlie草稿']);
    const draftsTitleDesc = waitForListRequest(page, 'drafts', { sortField: 'recordTitle', sortOrder: 'desc' });
    await headerCell(draftsTable, '标题').click();
    await draftsTitleDesc;
    await expectColumnOrder(draftsTable, 1, ['Charlie草稿', 'Bravo草稿', 'Alpha草稿']);
    const draftsTitleReset = waitForListRequest(page, 'drafts', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(draftsTable, '标题').click();
    await draftsTitleReset;
    await expectColumnOrder(draftsTable, 1, ['Charlie草稿', 'Bravo草稿', 'Alpha草稿']);
    await expect(headerCell(draftsTable, '创建时间')).toHaveAttribute('aria-sort', 'descending');
    await expect(headerCell(draftsTable, '标题')).not.toHaveAttribute('aria-sort', /ascending|descending/);
  });
});
