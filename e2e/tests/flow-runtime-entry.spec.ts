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
  initiator: TestUser;
  cc: TestUser;
  outsider: TestUser;
}

/**
 * 夹具：表单（title 必填）+ 单审批节点 v3 流程（审批人 user；节点开启审批备注可选；
 * 出线「同意」→结束、「退回修改」→开始；开始出线抄送 cc）+ 表单菜单（默认 submit 按钮）+
 * 视图（默认按钮）+ 视图菜单；用户 approver / initiator（含表单菜单 submit 与视图菜单 edit 权限）/
 * cc（抄送人）/ outsider（无关人员）。
 */
async function seedScenario(
  request: APIRequestContext,
  token: string,
  options: { prefix: string; tableName: string; sort: number; commentEnabled?: boolean },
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
          approver: { type: 'user', userIds: [approver.id] },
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
  await grantRole(
    initiator.id,
    `${options.prefix}_initiator_role`,
    [viewMenu.id, formMenu.id, flowCenterMenuId],
    [submitButton.id, viewEditButton.id],
  );
  await grantRole(cc.id, `${options.prefix}_cc_role`, [viewMenu.id], []);
  await grantRole(outsider.id, `${options.prefix}_outsider_role`, [viewMenu.id], []);
  for (const user of [approver, initiator, cc, outsider]) {
    user.token = await loginToken(request, user.username, user.password);
  }

  return {
    formId: form.id,
    formMenuId: formMenu.id,
    flowId: flow.id,
    viewId: view.id,
    viewMenuId: viewMenu.id,
    approver,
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
  const row = viewWin
    .getByTestId('view-runtime-table')
    .locator('.el-table__body tbody tr')
    .filter({ hasText: title });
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
      viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr').filter({ hasText: '审批中也改标题' }),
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
});
