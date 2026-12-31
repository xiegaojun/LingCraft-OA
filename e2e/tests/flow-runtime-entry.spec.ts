import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiPost,
  apiPut,
  buttonDefinitionByCode,
  cleanupTestData,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openWindowByIcon,
  windowFor,
} from '../helpers';

/**
 * v5-E1（#87）：表单运行时宽度自适应 + 视图入口语义（编辑纯保存 / 详情按身份显示流程按钮）。
 * - 宽窗/窄窗下 .runtime-form 随窗口内容区自适应且无横向溢出；
 * - openEdit（编辑入口）= 纯保存：无任何流程按钮，审批中仍可编辑（由视图编辑按钮权限控制）；
 * - openView（查看/双击行只读详情）= 按当前用户身份显示流程按钮：
 *   当前待办审批人 → 当前节点出线审批按钮（开启审批备注先弹备注框，可留空跳过）；
 *   发起人审批中 → 撤回，已驳回/已撤回 → 重新提交；其他人员（含抄送人）→ 无流程按钮；
 * - 只读详情不可编辑、不可保存。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

async function resizeWindowBy(page: Page, menuCode: string, dir: string, dx: number, dy: number): Promise<void> {
  const handle = windowFor(page, menuCode).locator(`[data-resize="${dir}"]`);
  const box = await handle.boundingBox();
  if (!box) {
    throw new Error(`resize handle ${dir} of ${menuCode} has no bounding box`);
  }
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

interface ApiRequestOptions {
  token: string;
  menuId?: number;
  data?: unknown;
}

/** 直接发 API 请求（可携带 X-Menu-Id，模拟普通用户入口上下文），返回响应 data */
async function requestData<T>(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  options: ApiRequestOptions,
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${options.token}` };
  if (options.menuId !== undefined) {
    headers['X-Menu-Id'] = String(options.menuId);
  }
  const res = await request.fetch(url, {
    method,
    headers,
    ...(options.data === undefined ? {} : { data: options.data }),
  });
  const body = (await res.json()) as { code: number; message: string; data: T };
  expect(res.ok(), `${method} ${url}: ${body?.message ?? ''}`).toBeTruthy();
  return body.data;
}

interface TestUser {
  id: number;
  username: string;
  name: string;
  password: string;
  token?: string;
}

interface Scenario {
  formId: number;
  formMenuId: number;
  flowId: number;
  viewId: number;
  viewMenuId: number;
  approver: TestUser;
  /** 会签场景（counterSign）的第二位审批人 */
  approver2?: TestUser;
  initiator: TestUser;
  cc: TestUser;
  outsider: TestUser;
}

/**
 * 夹具：表单（title 必填）+ 单审批节点 v3 流程（审批人 user；节点开启审批备注可选；counterSign 时两位审批人会签；
 * 出线「同意」→结束、「退回修改」→开始；开始出线抄送 cc）+ 表单菜单（默认 submit 按钮）+
 * 视图（默认按钮）+ 视图菜单；用户 approver / approver2（仅会签）/ initiator（含表单菜单 submit 与视图菜单 edit 权限）/
 * cc（抄送人）/ outsider（无关人员）。
 */
async function seedScenario(
  request: APIRequestContext,
  token: string,
  options: { prefix: string; tableName: string; sort: number; commentEnabled?: boolean; counterSign?: boolean },
): Promise<Scenario> {
  const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
  const createRawUser = async (username: string, name: string): Promise<TestUser> => {
    const password = `${username}-pass`;
    const user = (await apiPost(request, token, '/api/users', {
      username,
      name,
      password,
      roleIds: [],
    })) as { id: number };
    return { id: user.id, username, name, password };
  };
  const approver = await createRawUser(`${options.prefix}_approver`, '审批人');
  const approver2 = options.counterSign ? await createRawUser(`${options.prefix}_approver2`, '会签审批人') : undefined;
  const initiator = await createRawUser(`${options.prefix}_initiator`, '发起人');
  const cc = await createRawUser(`${options.prefix}_cc`, '抄送人');
  const outsider = await createRawUser(`${options.prefix}_outsider`, '无关人员');

  const form = (await apiPost(request, token, '/api/forms', {
    name: `${options.prefix}表单`,
    tableName: options.tableName,
    fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
  })) as { id: number };
  const formMenu = (await apiPost(request, token, '/api/menus', {
    name: `${options.prefix}表单菜单`,
    icon: '📝',
    sort: options.sort,
    contentType: 'form',
    target: String(form.id),
  })) as { id: number };
  const flow = (await apiPost(request, token, '/api/flows', {
    name: `${options.prefix}审批流程`,
    formId: form.id,
    definition: {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: approver2 ? [approver.id, approver2.id] : [approver.id] },
          ...(approver2 ? { multiMode: 'and' } : {}),
          ...(options.commentEnabled ? { commentEnabled: true } : {}),
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1', cc: { type: 'user', userIds: [cc.id] } },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回修改' } },
      ],
    },
  })) as { id: number };
  const view = (await apiPost(request, token, '/api/views', {
    name: `${options.prefix}视图`,
    formId: form.id,
    columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
    searchItems: [],
    pageSize: 20,
  })) as { id: number };
  const viewMenu = (await apiPost(request, token, '/api/menus', {
    name: `${options.prefix}视图菜单`,
    icon: '📋',
    sort: options.sort + 1,
    contentType: 'view',
    target: String(view.id),
  })) as { id: number };
  const submitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
    request,
    token,
    `menu:${formMenu.id}:submit`,
  );
  const viewEditButton = await buttonDefinitionByCode<{ id: number; code: string }>(
    request,
    token,
    `menu:${viewMenu.id}:edit`,
  );

  const grantRole = async (userId: number, roleName: string, menuIds: number[], buttonIds: number[]): Promise<void> => {
    const role = (await apiPost(request, token, '/api/roles', { name: roleName, menuIds, buttonIds })) as {
      id: number;
    };
    await apiPut(request, token, `/api/users/${userId}`, { roleIds: [role.id] });
  };
  await grantRole(approver.id, `${options.prefix}_approver_role`, [viewMenu.id, flowCenterMenuId], []);
  if (approver2) {
    await grantRole(approver2.id, `${options.prefix}_approver2_role`, [viewMenu.id, flowCenterMenuId], []);
  }
  await grantRole(
    initiator.id,
    `${options.prefix}_initiator_role`,
    [viewMenu.id, formMenu.id, flowCenterMenuId],
    [submitButton.id, viewEditButton.id],
  );
  await grantRole(cc.id, `${options.prefix}_cc_role`, [viewMenu.id], []);
  await grantRole(outsider.id, `${options.prefix}_outsider_role`, [viewMenu.id], []);
  for (const user of [approver, approver2, initiator, cc, outsider]) {
    if (!user) continue;
    user.token = await loginToken(request, user.username, user.password);
  }

  return {
    formId: form.id,
    formMenuId: formMenu.id,
    flowId: flow.id,
    viewId: view.id,
    viewMenuId: viewMenu.id,
    approver,
    approver2,
    initiator,
    cc,
    outsider,
  };
}

/** 以发起人身份创建记录并提交审批（走表单菜单入口上下文） */
async function submitNewRecord(
  request: APIRequestContext,
  scenario: Scenario,
  title: string,
): Promise<{ recordId: number; instanceId: number }> {
  const token = scenario.initiator.token as string;
  const record = await requestData<{ id: number }>(request, 'POST', `/api/forms/${scenario.formId}/records`, {
    token,
    menuId: scenario.formMenuId,
    data: { title },
  });
  const submitted = await requestData<{ instance: { id: number } }>(request, 'POST', '/api/flows/submit', {
    token,
    menuId: scenario.formMenuId,
    data: { formId: scenario.formId, recordId: record.id, flowId: scenario.flowId },
  });
  return { recordId: record.id, instanceId: submitted.instance.id };
}

/** 打开视图窗口并定位目标记录行 */
async function openViewRow(page: Page, viewMenuId: number, title: string): Promise<{ viewWin: Locator; row: Locator }> {
  await page.locator(`.desktop-icon[data-menu-id="${viewMenuId}"]`).dblclick();
  const viewWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenuId}"]`);
  await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
  const row = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr').filter({ hasText: title });
  await expect(row).toHaveCount(1);
  return { viewWin, row };
}

test.describe('表单运行时宽度自适应（#87 F2，Seam B）', () => {
  test('宽窗填满内容区、窄窗随内容区收缩且无横向溢出', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '宽度自适应测试单',
      tableName: 'e2e_t87_width',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '宽度自适应菜单',
      icon: '📝',
      sort: 301,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    const view = runtimeWin.getByTestId('form-runtime-view');

    const measure = async (): Promise<{
      viewWidth: number;
      formWidth: number;
      viewScrollWidth: number;
      viewClientWidth: number;
      windowScrollWidth: number;
      windowClientWidth: number;
    }> =>
      view.evaluate((el) => {
        const parent = el as HTMLElement;
        const form = parent.querySelector('[data-testid="form-runtime-form"]') as HTMLElement;
        const body = parent.closest('.app-window-body') as HTMLElement;
        return {
          viewWidth: parent.getBoundingClientRect().width,
          formWidth: form.getBoundingClientRect().width,
          viewScrollWidth: parent.scrollWidth,
          viewClientWidth: parent.clientWidth,
          windowScrollWidth: body.scrollWidth,
          windowClientWidth: body.clientWidth,
        };
      });

    // 宽窗（最大化）：去 760px 上限，表单随内容区自适应
    await runtimeWin.getByTestId('window-maximize').click();
    await expect.poll(async () => (await measure()).viewWidth).toBeGreaterThan(1200);
    const wide = await measure();
    expect(wide.formWidth).toBeGreaterThan(1100);
    expect(wide.formWidth).toBeLessThanOrEqual(wide.viewWidth);
    expect(wide.windowScrollWidth).toBeLessThanOrEqual(wide.windowClientWidth + 1);

    // 窄窗：还原后拖窄窗口，表单跟随收缩且无横向溢出
    await runtimeWin.getByTestId('window-maximize').click();
    await resizeWindowBy(page, `menu-${menu.id}`, 'e', -520, 0);
    await expect.poll(async () => (await measure()).viewWidth).toBeLessThan(700);
    const narrow = await measure();
    expect(narrow.formWidth).toBeGreaterThan(0);
    expect(narrow.formWidth).toBeLessThanOrEqual(narrow.viewWidth);
    expect(narrow.viewScrollWidth).toBeLessThanOrEqual(narrow.viewClientWidth + 1);
    expect(narrow.windowScrollWidth).toBeLessThanOrEqual(narrow.windowClientWidth + 1);
  });
});

test.describe('视图入口语义（#87 F3，Seam B）', () => {
  test('编辑入口=纯保存：审批中记录可编辑且无任何流程按钮；只读详情不可编辑不可保存', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, {
      prefix: 't87edit',
      tableName: 'e2e_t87_edit',
      sort: 302,
    });
    const { recordId } = await submitNewRecord(request, scenario, '待编辑审批单');

    await loginAs(page, scenario.initiator.username, scenario.initiator.password);
    const { viewWin, row } = await openViewRow(page, scenario.viewMenuId, '待编辑审批单');

    // 编辑入口（openEdit）：纯保存，无任何流程按钮；审批中记录仍可编辑（由视图编辑按钮权限控制）
    await row.getByTestId('view-row-edit-btn').click();
    const editPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(editPane.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(editPane.getByTestId('runtime-submit-approval')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-flow-action-btn')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-readonly-tip')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-field-title')).toBeEnabled();
    await editPane.getByTestId('runtime-field-title').fill('审批中也改标题');
    await editPane.getByTestId('runtime-submit').click();

    // 保存成功后子标签关闭回列表并刷新；记录仍为审批中
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(
      viewWin
        .getByTestId('view-runtime-table')
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '审批中也改标题' }),
    ).toHaveCount(1);
    interface RecordBody {
      title: string;
      flowStatus: string;
    }
    const saved = await requestData<RecordBody>(request, 'GET', `/api/forms/${scenario.formId}/records/${recordId}`, {
      token,
    });
    expect(saved).toMatchObject({ title: '审批中也改标题', flowStatus: 'pending' });

    // 双击行进入只读详情：不可编辑、不可保存
    await viewWin
      .getByTestId('view-runtime-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '审批中也改标题' })
      .getByTestId('view-cell-title')
      .dblclick();
    const detailPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(detailPane.getByTestId('runtime-field-title')).toHaveValue('审批中也改标题');
    await expect(detailPane.getByTestId('runtime-submit')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-reset-button')).toHaveCount(0);
  });

  test('详情（待办审批人）：显示当前节点出线审批按钮；开启审批备注先弹备注框（可跳过/可填写/关闭取消）', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, {
      prefix: 't87appr',
      tableName: 'e2e_t87_approve',
      sort: 304,
      commentEnabled: true,
    });
    const skipRecord = await submitNewRecord(request, scenario, '备注跳过单');
    const commentRecord = await submitNewRecord(request, scenario, '备注填写单');

    await loginAs(page, scenario.approver.username, scenario.approver.password);
    const { viewWin, row } = await openViewRow(page, scenario.viewMenuId, '备注跳过单');
    await row.getByTestId('view-cell-title').dblclick();
    const detailPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-field-title')).toBeDisabled();

    // 当前待办审批人：按当前节点出线生成审批按钮（不受按钮权限控制），无发起人撤回/重新提交按钮
    const flowActions = detailPane.getByTestId('runtime-flow-actions');
    await expect(flowActions).toBeVisible();
    const actionButtons = flowActions.getByTestId('runtime-flow-action-btn');
    await expect(actionButtons).toHaveCount(2);
    await expect(actionButtons.filter({ hasText: '同意' })).toHaveCount(1);
    await expect(actionButtons.filter({ hasText: '退回修改' })).toHaveCount(1);
    await expect(detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
    await expect(page.getByTestId('flow-comment-dialog')).toHaveCount(0);

    // 开启审批备注：点击审批按钮先弹备注框（0/500 计数），弹窗打开时动作尚未执行
    await actionButtons.filter({ hasText: '同意' }).click();
    const dialog = page.getByTestId('flow-comment-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('部门审批');
    await expect(dialog).toContainText('同意');
    await expect(dialog).toContainText(/0\s*\/\s*500/);
    interface DetailBody {
      instance: { id: number; status: string };
      history: Array<{ action: string; comment: string | null; buttonLabel?: string | null }>;
    }
    const beforeSkip = await requestData<DetailBody>(
      request,
      'GET',
      `/api/flow-center/instances/${skipRecord.instanceId}`,
      { token },
    );
    expect(beforeSkip.instance.status).toBe('running');
    expect(beforeSkip.history).toHaveLength(0);

    // 留空「跳过」：动作照常执行，不写入审批备注
    await page.getByTestId('flow-comment-skip').click();
    await expect(dialog).toBeHidden();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    const afterSkip = await requestData<DetailBody>(
      request,
      'GET',
      `/api/flow-center/instances/${skipRecord.instanceId}`,
      { token },
    );
    expect(afterSkip.instance.status).toBe('approved');
    expect(afterSkip.history[0]).toMatchObject({ action: 'approve', comment: null });
    await expect(flowActions).toHaveCount(0);

    // 回到列表，双击另一条记录进入详情；触发「退回修改」后关闭弹窗（ESC）= 取消不执行
    await viewWin.getByTestId('window-tab-root').click();
    const commentRow = viewWin
      .getByTestId('view-runtime-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '备注填写单' });
    await commentRow.getByTestId('view-cell-title').dblclick();
    const secondPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    const secondActions = secondPane.getByTestId('runtime-flow-actions');
    await expect(secondActions.getByTestId('runtime-flow-action-btn')).toHaveCount(2);
    await secondActions.getByTestId('runtime-flow-action-btn').filter({ hasText: '退回修改' }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('退回修改');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const afterCancel = await requestData<DetailBody>(
      request,
      'GET',
      `/api/flow-center/instances/${commentRecord.instanceId}`,
      { token },
    );
    expect(afterCancel.instance.status).toBe('running');
    expect(afterCancel.history).toHaveLength(0);

    // 再次点击并填写审批备注确认：沿出线流转到开始节点（退回发起人置已驳回），备注落库
    await secondActions.getByTestId('runtime-flow-action-btn').filter({ hasText: '退回修改' }).click();
    await expect(dialog).toBeVisible();
    const commentInput = dialog.getByTestId('flow-comment-input');
    await commentInput.fill('材料不全，请补充');
    await expect(dialog).toContainText(/8\s*\/\s*500/);
    await page.getByTestId('flow-comment-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(secondPane.getByTestId('runtime-save-success')).toContainText('已退回发起人');
    const afterComment = await requestData<DetailBody>(
      request,
      'GET',
      `/api/flow-center/instances/${commentRecord.instanceId}`,
      { token },
    );
    expect(afterComment.instance.status).toBe('rejected');
    expect(afterComment.history[0]).toMatchObject({ comment: '材料不全，请补充' });
    await expect(secondActions).toHaveCount(0);
  });

  test('详情按身份按钮矩阵：发起人审批中撤回/已驳回重新提交、审批人出线审批按钮、抄送人/无关人纯只读无流程按钮', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, {
      prefix: 't87matrix',
      tableName: 'e2e_t87_matrix',
      sort: 306,
    });
    const { recordId, instanceId } = await submitNewRecord(request, scenario, '身份矩阵单');

    interface DetailBody {
      instance: { id: number; status: string };
      history: Array<{ action: string }>;
    }
    interface RecordBody {
      title: string;
      flowStatus: string;
      flowInstanceId: number | null;
    }
    const detailOf = async (id: number): Promise<DetailBody> =>
      requestData<DetailBody>(request, 'GET', `/api/flow-center/instances/${id}`, { token });

    const openDetail = async (page: Page, user: TestUser): Promise<{ viewWin: Locator; detailPane: Locator }> => {
      await loginAs(page, user.username, user.password);
      const { viewWin, row } = await openViewRow(page, scenario.viewMenuId, '身份矩阵单');
      await row.getByTestId('view-cell-title').dblclick();
      const detailPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
      await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
      await expect(detailPane.getByTestId('runtime-field-title')).toBeDisabled();
      await expect(detailPane.getByTestId('runtime-submit')).toHaveCount(0);
      await expect(detailPane.getByTestId('runtime-reset-button')).toHaveCount(0);
      return { viewWin, detailPane };
    };

    const reopenDetail = async (viewWin: Locator): Promise<Locator> => {
      await viewWin.getByTestId('window-refresh').click();
      const row = viewWin
        .getByTestId('view-runtime-table')
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '身份矩阵单' });
      await expect(row).toHaveCount(1);
      await row.getByTestId('view-cell-title').dblclick();
      const pane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
      await expect(pane.getByTestId('runtime-mode')).toHaveText('查看记录');
      return pane;
    };

    const outsiderContext = await browser.newContext();
    const ccContext = await browser.newContext();
    const initiatorContext = await browser.newContext();
    const approverContext = await browser.newContext();
    try {
      // 无关人员：纯只读，无任何流程按钮
      const outsiderPage = await outsiderContext.newPage();
      const outsider = await openDetail(outsiderPage, scenario.outsider);
      await expect(outsider.detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(outsider.detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
      await expect(outsider.detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);

      // 抄送人（开始节点出线抄送）：同样无任何流程按钮
      const ccPage = await ccContext.newPage();
      const ccDetail = await openDetail(ccPage, scenario.cc);
      await expect(ccDetail.detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(ccDetail.detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
      await expect(ccDetail.detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);

      // 发起人：审批中只显示「撤回」
      const initiatorPage = await initiatorContext.newPage();
      const initiator = await openDetail(initiatorPage, scenario.initiator);
      await expect(initiator.detailPane.getByTestId('runtime-flow-withdraw-btn')).toBeVisible();
      await expect(initiator.detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
      await expect(initiator.detailPane.getByTestId('runtime-flow-action-btn')).toHaveCount(0);

      // 撤回：实例与记录变为已撤回，发起人详情按钮切换为「重新提交」
      await initiator.detailPane.getByTestId('runtime-flow-withdraw-btn').click();
      await expect(initiator.detailPane.getByTestId('runtime-save-success')).toContainText('流程已撤回');
      await expect(initiator.detailPane.getByTestId('runtime-flow-resubmit-btn')).toBeVisible();
      await expect(initiator.detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
      const withdrawnDetail = await detailOf(instanceId);
      expect(withdrawnDetail.instance.status).toBe('withdrawn');
      const withdrawnRecord = await requestData<RecordBody>(
        request,
        'GET',
        `/api/forms/${scenario.formId}/records/${recordId}`,
        { token },
      );
      expect(withdrawnRecord.flowStatus).toBe('withdrawn');

      // 重新提交：创建新的审批中流程实例，按钮切回「撤回」
      await initiator.detailPane.getByTestId('runtime-flow-resubmit-btn').click();
      await expect(initiator.detailPane.getByTestId('runtime-save-success')).toContainText('已重新提交审批');
      await expect(initiator.detailPane.getByTestId('runtime-flow-withdraw-btn')).toBeVisible();
      await expect(initiator.detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
      const resubmittedRecord = await requestData<RecordBody>(
        request,
        'GET',
        `/api/forms/${scenario.formId}/records/${recordId}`,
        { token },
      );
      expect(resubmittedRecord.flowStatus).toBe('pending');
      expect(resubmittedRecord.flowInstanceId).toBeGreaterThan(instanceId);
      const resubmittedDetail = await detailOf(resubmittedRecord.flowInstanceId as number);
      expect(resubmittedDetail.instance.status).toBe('running');
      expect(resubmittedDetail.history).toHaveLength(0);

      // 待办审批人：显示当前节点出线审批按钮；节点未开启审批备注时点击直接执行不弹窗
      const approverPage = await approverContext.newPage();
      const approver = await openDetail(approverPage, scenario.approver);
      const actions = approver.detailPane.getByTestId('runtime-flow-actions');
      await expect(actions.getByTestId('runtime-flow-action-btn')).toHaveCount(2);
      await expect(approver.detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
      await expect(approver.detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);

      // 审批人点击「退回修改」→ 退回发起人（已驳回），审批按钮消失
      await actions.getByTestId('runtime-flow-action-btn').filter({ hasText: '退回修改' }).click();
      await expect(approverPage.getByTestId('flow-comment-dialog')).toHaveCount(0);
      await expect(approver.detailPane.getByTestId('runtime-save-success')).toContainText('已退回发起人');
      await expect(actions).toHaveCount(0);
      const rejectedDetail = await detailOf(resubmittedRecord.flowInstanceId as number);
      expect(rejectedDetail.instance.status).toBe('rejected');

      // 发起人：已驳回 → 显示「重新提交」，点击后重新进入审批中（新实例）
      const rejectedPane = await reopenDetail(initiator.viewWin);
      await expect(rejectedPane.getByTestId('runtime-flow-resubmit-btn')).toBeVisible();
      await expect(rejectedPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
      await expect(rejectedPane.getByTestId('runtime-flow-action-btn')).toHaveCount(0);
      await rejectedPane.getByTestId('runtime-flow-resubmit-btn').click();
      await expect(rejectedPane.getByTestId('runtime-save-success')).toContainText('已重新提交审批');
      await expect(rejectedPane.getByTestId('runtime-flow-withdraw-btn')).toBeVisible();
      await expect(rejectedPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
      const secondResubmitted = await requestData<RecordBody>(
        request,
        'GET',
        `/api/forms/${scenario.formId}/records/${recordId}`,
        { token },
      );
      expect(secondResubmitted.flowStatus).toBe('pending');
      const secondInstanceId = secondResubmitted.flowInstanceId as number;
      expect(secondInstanceId).toBeGreaterThan(resubmittedRecord.flowInstanceId as number);
      expect((await detailOf(secondInstanceId)).instance.status).toBe('running');

      // 审批人再次打开详情点击「同意」→ 审批通过（结束节点），审批按钮消失
      const refreshedApproverPane = await reopenDetail(approver.viewWin);
      const refreshedActions = refreshedApproverPane.getByTestId('runtime-flow-actions');
      await expect(refreshedActions.getByTestId('runtime-flow-action-btn')).toHaveCount(2);
      await refreshedActions.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
      await expect(approverPage.getByTestId('flow-comment-dialog')).toHaveCount(0);
      await expect(refreshedApproverPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
      await expect(refreshedActions).toHaveCount(0);
      const approvedDetail = await detailOf(secondInstanceId);
      expect(approvedDetail.instance.status).toBe('approved');
      const approvedRecord = await requestData<RecordBody>(
        request,
        'GET',
        `/api/forms/${scenario.formId}/records/${recordId}`,
        { token },
      );
      expect(approvedRecord.flowStatus).toBe('approved');

      // 已通过后发起人详情无任何流程按钮
      const refreshedDetail = await reopenDetail(initiator.viewWin);
      await expect(refreshedDetail.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(refreshedDetail.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
      await expect(refreshedDetail.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
    } finally {
      await outsiderContext.close();
      await ccContext.close();
      await initiatorContext.close();
      await approverContext.close();
    }
  });
});

test.describe('发起人撤回截止条件与动作能力（#105，Seam B）', () => {
  test('第一审批节点无人处理：详情与「我发起的」都显示「撤回」，列表撤回成功后转为已撤回并可重新提交', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, {
      prefix: 't105list',
      tableName: 'e2e_t105_list',
      sort: 308,
    });
    const { recordId, instanceId } = await submitNewRecord(request, scenario, '列表撤回单');

    interface DetailWithCapabilities {
      instance: { status: string };
      capabilities: {
        withdrawInstance: boolean;
        withdrawApproveTaskIds: number[];
        transferRevokeTaskIds?: number[];
        transferReturnTaskIds?: number[];
      };
    }
    const detailOf = async (): Promise<DetailWithCapabilities> =>
      requestData<DetailWithCapabilities>(request, 'GET', `/api/flow-center/instances/${instanceId}`, {
        token: scenario.initiator.token as string,
      });
    expect((await detailOf()).capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    await loginAs(page, scenario.initiator.username, scenario.initiator.password);
    const center = await openWindowByIcon(page, 'flow-center');
    await center.getByTestId('window-maximize').click();
    await expect(center.getByTestId('flow-center-view')).toBeVisible();
    await center.getByTestId('flow-tab-started').click();
    const row = center
      .getByTestId('flow-started-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '列表撤回单' });
    await expect(row).toHaveCount(1);

    // 「我发起的」列表：第一审批节点无人处理 → 显示「撤回」
    await expect(row.getByTestId('flow-started-withdraw-btn')).toBeVisible();

    // 记录只读详情页（列表「查看详情」入口）：同样按能力字段显示「撤回」
    await row.getByTestId('flow-started-view-btn').click();
    let detailPane = center.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-flow-withdraw-btn')).toBeVisible();
    await center.getByTestId('window-tab-root').click();

    // 列表撤回：实例与记录变为已撤回，行内按钮切换为「重新提交」
    await row.getByTestId('flow-started-withdraw-btn').click();
    await expect(row.getByTestId('flow-started-status')).toHaveText('已撤回');
    await expect(row.getByTestId('flow-started-withdraw-btn')).toHaveCount(0);
    await expect(row.getByTestId('flow-started-resubmit-btn')).toBeVisible();

    // 能力字段与记录状态：已撤回后不可撤回
    const withdrawnDetail = await detailOf();
    expect(withdrawnDetail.instance.status).toBe('withdrawn');
    expect(withdrawnDetail.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const record = await requestData<{ flowStatus: string }>(
      request,
      'GET',
      `/api/forms/${scenario.formId}/records/${recordId}`,
      { token: scenario.initiator.token as string },
    );
    expect(record.flowStatus).toBe('withdrawn');

    // 刷新工作台后重新打开记录只读详情页：无「撤回」，显示「重新提交」（可修改后重新提交）
    await center.getByTestId('window-refresh').click();
    await expect(center.getByTestId('flow-center-view')).toBeVisible();
    await center.getByTestId('flow-tab-started').click();
    const refreshedRow = center
      .getByTestId('flow-started-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '列表撤回单' });
    await expect(refreshedRow).toHaveCount(1);
    await expect(refreshedRow.getByTestId('flow-started-status')).toHaveText('已撤回');
    await expect(refreshedRow.getByTestId('flow-started-withdraw-btn')).toHaveCount(0);
    await refreshedRow.getByTestId('flow-started-view-btn').click();
    detailPane = center.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-resubmit-btn')).toBeVisible();
  });

  test('第一审批节点会签部分同意后：详情与「我发起的」都不再显示「撤回」，直接调用撤回接口被服务端拒绝', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, {
      prefix: 't105and',
      tableName: 'e2e_t105_and',
      sort: 310,
      counterSign: true,
    });
    expect(scenario.approver2).toBeTruthy();
    const { recordId, instanceId } = await submitNewRecord(request, scenario, '会签撤回单');

    interface DetailWithCapabilities {
      instance: { status: string; currentNodeId: string | null };
      capabilities: {
        withdrawInstance: boolean;
        withdrawApproveTaskIds: number[];
        transferRevokeTaskIds?: number[];
        transferReturnTaskIds?: number[];
      };
    }
    const detailOf = async (): Promise<DetailWithCapabilities> =>
      requestData<DetailWithCapabilities>(request, 'GET', `/api/flow-center/instances/${instanceId}`, {
        token: scenario.initiator.token as string,
      });
    const initial = await detailOf();
    expect(initial.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(initial.capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    // 处理前：我发起的列表与记录只读详情页均显示「撤回」
    await loginAs(page, scenario.initiator.username, scenario.initiator.password);
    const center = await openWindowByIcon(page, 'flow-center');
    await center.getByTestId('window-maximize').click();
    await expect(center.getByTestId('flow-center-view')).toBeVisible();
    await center.getByTestId('flow-tab-started').click();
    await expect(
      center
        .getByTestId('flow-started-table')
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '会签撤回单' })
        .getByTestId('flow-started-withdraw-btn'),
    ).toBeVisible();
    await center
      .getByTestId('flow-started-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '会签撤回单' })
      .getByTestId('flow-started-view-btn')
      .click();
    let detailPane = center.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-flow-withdraw-btn')).toBeVisible();
    await center.getByTestId('window-tab-root').click();

    // 会签审批人之一同意：节点尚未结束（实例仍 running 停在第一节点），但已有人处理
    const todo = await requestData<{ list: Array<{ taskId: number; recordId: number }> }>(
      request,
      'GET',
      '/api/flow-center/todo',
      { token: scenario.approver.token as string },
    );
    const task = todo.list.find((item) => item.recordId === recordId);
    expect(task).toBeTruthy();
    await requestData(request, 'POST', `/api/flow-center/tasks/${task!.taskId}/approve`, {
      token: scenario.approver.token as string,
      data: { comment: null, edgeId: 'e2' },
    });
    const partial = await detailOf();
    expect(partial.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(partial.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const started = await requestData<{
      list: Array<{ id: number; capabilities: { withdrawInstance: boolean; withdrawApproveTaskIds: number[] } }>;
    }>(request, 'GET', '/api/flow-center/started', { token: scenario.initiator.token as string });
    expect(started.list.find((item) => item.id === instanceId)?.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
    });

    // 刷新工作台：我发起的列表不再显示「撤回」，记录只读详情页无任何流程动作按钮
    await center.getByTestId('window-refresh').click();
    await expect(center.getByTestId('flow-center-view')).toBeVisible();
    await center.getByTestId('flow-tab-started').click();
    const row = center
      .getByTestId('flow-started-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '会签撤回单' });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('flow-started-status')).toHaveText('审批中');
    await expect(row.getByTestId('flow-started-withdraw-btn')).toHaveCount(0);
    await row.getByTestId('flow-started-view-btn').click();
    detailPane = center.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-flow-withdraw-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-resubmit-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);

    // 绕过界面直接调用撤回接口：服务端拒绝并给出明确错误，实例保持审批中
    const denied = await request.fetch(`/api/flow-center/instances/${instanceId}/withdraw`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${scenario.initiator.token as string}` },
      data: { comment: null },
    });
    expect(denied.status()).toBe(400);
    const deniedBody = (await denied.json()) as { message: string };
    expect(deniedBody.message).toContain('已有处理记录');
    expect((await detailOf()).instance.status).toBe('running');
  });
});

test.describe('审批人撤回审批（#107，Seam B）', () => {
  test('通过后下一节点无人处理：本人可见「撤回审批」，撤回后回到原节点、审批记录刷新并恢复同事待办；下一节点有人处理后入口消失', async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(300_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const createRawUser = async (username: string, name: string): Promise<TestUser> => {
      const password = `${username}-pass`;
      const user = (await apiPost(request, token, '/api/users', { username, name, password, roleIds: [] })) as {
        id: number;
      };
      return { id: user.id, username, name, password };
    };
    const approver = await createRawUser('t107_approver', '审批人甲');
    const approver2 = await createRawUser('t107_approver2', '审批人乙');
    const approver3 = await createRawUser('t107_approver3', '总监丙');
    const initiator = await createRawUser('t107_initiator', '发起人');

    // 表单（含审批记录组件）+ 两审批节点流程：部门审批（甲、乙或签）→ 总监审批（丙）→ 结束
    const form = (await apiPost(request, token, '/api/forms', {
      name: '撤回审批测试单',
      tableName: 'e2e_t107_withdraw_approve',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number };
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '撤回审批表单菜单',
      icon: '📝',
      sort: 312,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '撤回审批测试流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [approver.id, approver2.id] },
            multiMode: 'or',
          },
          {
            id: 'approve_2',
            type: 'approval',
            name: '总监审批',
            x: 540,
            y: 160,
            approver: { type: 'user', userIds: [approver3.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
          { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: '撤回审批测试视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
      searchItems: [],
      pageSize: 20,
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '撤回审批测试视图菜单',
      icon: '📋',
      sort: 313,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };
    const submitButton = await buttonDefinitionByCode<{ id: number }>(request, token, `menu:${formMenu.id}:submit`);
    const grantRole = async (
      userId: number,
      roleName: string,
      menuIds: number[],
      buttonIds: number[],
    ): Promise<void> => {
      const role = (await apiPost(request, token, '/api/roles', { name: roleName, menuIds, buttonIds })) as {
        id: number;
      };
      await apiPut(request, token, `/api/users/${userId}`, { roleIds: [role.id] });
    };
    await grantRole(approver.id, 't107_approver_role', [viewMenu.id, flowCenterMenuId], []);
    await grantRole(approver2.id, 't107_approver2_role', [viewMenu.id, flowCenterMenuId], []);
    await grantRole(approver3.id, 't107_approver3_role', [viewMenu.id, flowCenterMenuId], []);
    await grantRole(
      initiator.id,
      't107_initiator_role',
      [viewMenu.id, formMenu.id, flowCenterMenuId],
      [submitButton.id],
    );
    for (const user of [approver, approver2, approver3, initiator]) {
      user.token = await loginToken(request, user.username, user.password);
    }
    const initiatorToken = initiator.token as string;
    const createdRecord = await requestData<{ id: number }>(request, 'POST', `/api/forms/${form.id}/records`, {
      token: initiatorToken,
      menuId: formMenu.id,
      data: { title: '撤回审批单' },
    });
    const submitted = await requestData<{ instance: { id: number } }>(request, 'POST', '/api/flows/submit', {
      token: initiatorToken,
      menuId: formMenu.id,
      data: { formId: form.id, recordId: createdRecord.id, flowId: flow.id },
    });
    const instanceId = submitted.instance.id;

    interface CapabilityDetail {
      instance: { status: string; currentNodeId: string | null };
      capabilities: {
        withdrawInstance: boolean;
        withdrawApproveTaskIds: number[];
        transferRevokeTaskIds?: number[];
        transferReturnTaskIds?: number[];
      };
    }
    const detailOf = async (userToken: string): Promise<CapabilityDetail> =>
      requestData<CapabilityDetail>(request, 'GET', `/api/flow-center/instances/${instanceId}`, { token: userToken });
    const todoTaskOf = async (userToken: string): Promise<number> => {
      const data = await requestData<{ list: Array<{ taskId: number; recordId: number }> }>(
        request,
        'GET',
        '/api/flow-center/todo',
        { token: userToken },
      );
      const task = data.list.find((item) => item.recordId === createdRecord.id);
      expect(task, '待办任务').toBeTruthy();
      return task!.taskId;
    };
    const openDetailAs = async (
      targetPage: Page,
      user: TestUser,
    ): Promise<{ viewWin: Locator; detailPane: Locator }> => {
      await loginAs(targetPage, user.username, user.password);
      await targetPage.locator(`.desktop-icon[data-menu-id="${viewMenu.id}"]`).dblclick();
      const viewWin = targetPage.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
      await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
      const row = viewWin
        .getByTestId('view-runtime-table')
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '撤回审批单' });
      await expect(row).toHaveCount(1);
      await row.getByTestId('view-cell-title').dblclick();
      const detailPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
      await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
      return { viewWin, detailPane };
    };
    const refreshDetail = async (viewWin: Locator): Promise<Locator> => {
      await viewWin.getByTestId('window-refresh').click();
      const row = viewWin
        .getByTestId('view-runtime-table')
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '撤回审批单' });
      await expect(row).toHaveCount(1);
      await row.getByTestId('view-cell-title').dblclick();
      const pane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
      await expect(pane.getByTestId('runtime-mode')).toHaveText('查看记录');
      return pane;
    };

    // 审批人甲通过「同意」→ 流转到总监审批（下一节点尚无人处理）
    const approverDetail = await openDetailAs(page, approver);
    const actions = approverDetail.detailPane.getByTestId('runtime-flow-actions');
    await expect(actions.getByTestId('runtime-flow-action-btn')).toHaveCount(1);
    await expect(actions.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
    await actions.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(approverDetail.detailPane.getByTestId('runtime-save-success')).toContainText('审批已提交');

    // 通过后：本人出现「撤回审批」；审批记录原地刷新（部门审批已同意、同事未处理、当前停在总监审批）
    const withdrawBtn = approverDetail.detailPane.getByTestId('runtime-flow-withdraw-approve-btn');
    await expect(withdrawBtn).toBeVisible();
    await expect(withdrawBtn).toContainText('撤回审批');
    const approvalRecord = approverDetail.detailPane.getByTestId('approval-record');
    await expect(approvalRecord.locator('[data-testid="approval-record-step"][data-status="current"]')).toHaveAttribute(
      'data-node-name',
      '总监审批',
    );
    await expect(approvalRecord.getByTestId('approval-record-step-action').filter({ hasText: '同意' })).toHaveCount(1);
    const approverCapability = await detailOf(approver.token as string);
    expect(approverCapability.capabilities.withdrawApproveTaskIds).toHaveLength(1);
    const approverTaskId = approverCapability.capabilities.withdrawApproveTaskIds[0];

    // 同节点其他审批人（乙）：看不到「撤回审批」，也无审批按钮（或签被自动取消）
    const approver2Context = await browser.newContext();
    const approver2Page = await approver2Context.newPage();
    try {
      const approver2Detail = await openDetailAs(approver2Page, approver2);
      await expect(approver2Detail.detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(approver2Detail.detailPane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
      expect((await detailOf(approver2.token as string)).capabilities).toEqual({
        withdrawInstance: false,
        withdrawApproveTaskIds: [],
        transferRevokeTaskIds: [],
        transferReturnTaskIds: [],
      });

      // 甲点击「撤回审批」：回到部门审批第 2 轮，审批记录刷新出撤回审批记录，本人恢复审批按钮
      await withdrawBtn.click();
      await expect(approverDetail.detailPane.getByTestId('runtime-save-success')).toContainText('已撤回审批');
      await expect(approverDetail.detailPane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
      await expect(approverDetail.detailPane.getByTestId('runtime-flow-action-btn')).toHaveCount(1);
      const currentStep = approvalRecord.locator('[data-testid="approval-record-step"][data-status="current"]');
      await expect(currentStep).toHaveAttribute('data-node-name', '部门审批');
      await expect(currentStep).toContainText('第 2 轮');
      await expect(currentStep).toContainText('待审批人名单 · 共 2 人');
      await expect(
        approvalRecord.getByTestId('approval-record-step-action').filter({ hasText: '撤回审批' }),
      ).toHaveCount(1);
      const afterWithdraw = await detailOf(approver.token as string);
      expect(afterWithdraw.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
      expect(afterWithdraw.capabilities.withdrawApproveTaskIds).toEqual([]);

      // 或签被取消的同事恢复待办：乙刷新详情后可见审批按钮
      const approver2Pane = await refreshDetail(approver2Detail.viewWin);
      await expect(approver2Pane.getByTestId('runtime-flow-action-btn')).toHaveCount(1);
      await expect(approver2Pane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
      const restoredTaskId = await todoTaskOf(approver2.token as string);
      expect(restoredTaskId).not.toBe(approverTaskId);

      // 乙通过 → 流转到总监审批，乙成为动作本人可见「撤回审批」；甲不可见
      await approver2Pane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
      await expect(approver2Pane.getByTestId('runtime-save-success')).toContainText('审批已提交');
      await expect(approver2Pane.getByTestId('runtime-flow-withdraw-approve-btn')).toBeVisible();
      const approverPane = await refreshDetail(approverDetail.viewWin);
      await expect(approverPane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);

      // 下一节点（总监审批）处理同意 → 实例通过：乙的「撤回审批」按钮消失
      const directorTaskId = await todoTaskOf(approver3.token as string);
      await requestData(request, 'POST', `/api/flow-center/tasks/${directorTaskId}/approve`, {
        token: approver3.token as string,
        data: { comment: null, edgeId: 'e3' },
      });
      const approver2Final = await refreshDetail(approver2Detail.viewWin);
      await expect(approver2Final.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
      await expect(approver2Final.getByTestId('runtime-flow-actions')).toHaveCount(0);
      const finalDetail = await detailOf(approver2.token as string);
      expect(finalDetail.instance.status).toBe('approved');
      expect(finalDetail.capabilities.withdrawApproveTaskIds).toEqual([]);
    } finally {
      await approver2Context.close();
    }
  });
});
