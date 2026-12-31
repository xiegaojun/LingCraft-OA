import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  closeWindowChildTabs,
  connectFlowNodes,
  createFlowCenterUser,
  errorNotificationOf,
  fillEdgeButtonName,
  fillControl,
  flowNode,
  loginAs,
  loginAsAdmin,
  loginToken,
  openFlowDesignWindow,
  openTodoDetail,
  pickFrom,
  pickRemoteUserSelect,
  waitDesktopReady,
  windowFor,
} from '../helpers';

/** 审批备注用例后清理：用户 → 角色 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, flows: true, forms: true });
});

interface SavedFlowBody {
  id: number;
  name: string;
  formId: number | null;
  definition: {
    version: number;
    nodes: Array<{ id: string; type: string; name: string; commentEnabled?: boolean }>;
    edges: Array<{ id: string; button?: { name: string; commentEnabled?: boolean } }>;
  };
}

interface DetailBody {
  instance: { status: string; currentNodeName: string | null };
  commentEnabled: boolean;
  history: Array<{ action: string; comment: string | null; targetUserId?: number | null }>;
  tasks: Array<{ status: string; comment: string | null }>;
}

/** 经 API 创建单审批节点流程（可指定审批出线按钮的备注开关；带一条指向开始节点的退回出线与一条转交用待办） */
async function createFlow(
  request: APIRequestContext,
  token: string,
  options: { formId: number; name: string; approverId: number; commentEnabled?: boolean },
): Promise<{ id: number }> {
  return (await apiPost(request, token, '/api/flows', {
    name: options.name,
    formId: options.formId,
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
          button: {
            name: '同意',
            ...(options.commentEnabled !== undefined ? { commentEnabled: options.commentEnabled } : {}),
          },
        },
        {
          id: 'e3',
          sourceNodeId: 'approve_1',
          targetNodeId: 'start',
          button: {
            name: '退回发起人',
            ...(options.commentEnabled !== undefined ? { commentEnabled: options.commentEnabled } : {}),
          },
        },
      ],
    },
  })) as { id: number };
}

/** 经 API 创建记录并提交审批（admin 绕过提交按钮权限） */
async function submitRecord(
  request: APIRequestContext,
  token: string,
  formId: number,
  title: string,
  flowId: number,
): Promise<{ recordId: number; instanceId: number }> {
  const record = (await apiPost(request, token, `/api/forms/${formId}/records`, { title })) as { id: number };
  const submitted = (await apiPost(request, token, '/api/flows/submit', {
    formId,
    recordId: record.id,
    flowId,
  })) as { instance: { id: number } };
  return { recordId: record.id, instanceId: submitted.instance.id };
}

/** 打开工作台窗口并最大化 */
async function openWorkbench(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-flow-center').dblclick();
  const center = windowFor(page, 'flow-center');
  await expect(center.getByTestId('flow-center-view')).toBeVisible();
  await center.getByTestId('window-maximize').click();
  await expect(center.getByTestId('flow-todo-table')).toBeVisible();
  return center;
}

test.describe('审批备注：审批出线开关 + 审批按钮弹窗输入（Seam B）', () => {
  test('设计器：审批出线「启用审批备注」开关默认关，开启后保存进 DSL 并在再次编辑时回显', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterUser(request, token, 'cmt_design_approver', '备注审批人');
    const form = (await apiPost(request, token, '/api/forms', {
      name: '备注设计表单',
      tableName: 'e2e_flow_comment_design',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('备注开关流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '备注设计表单');

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['备注审批人'], {
      multiple: true,
    });
    await designWin.getByTestId('flow-palette-end').click();

    // 审批节点不再有备注开关（已移至审批出线）
    await flowNode(canvas, '审批').click();
    await expect(designWin.getByTestId('flow-comment-enabled-switch')).toHaveCount(0);

    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '结束');
    await fillEdgeButtonName(designWin, '同意');

    // 新建审批出线：审批备注开关默认关
    const switchControl = designWin.getByTestId('flow-edge-comment-enabled-switch');
    await expect(switchControl).toBeVisible();
    await expect(switchControl.locator('input')).toHaveAttribute('aria-checked', 'false');
    await switchControl.click();
    await expect(switchControl.locator('input')).toHaveAttribute('aria-checked', 'true');

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('备注开关流程');

    // 保存后 DSL 落库 edge.button.commentEnabled = true；节点不再保留该字段
    const savedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '备注开关流程')!;
    expect(saved.formId).toBe(form.id);
    const approvalNode = saved.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.commentEnabled).toBeUndefined();
    expect(saved.definition.edges.find((edge) => edge.button?.name === '同意')?.button?.commentEnabled).toBe(true);

    // 再次编辑：选中审批出线开关回显为开启，关闭后保存回落为关
    await designWin
      .getByTestId('flow-table')
      .locator('.el-table__row')
      .filter({ hasText: '备注开关流程' })
      .getByTestId('flow-edit-btn')
      .click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await canvas.locator('.lf-edge').filter({ hasText: '同意' }).locator('.lf-element-text').click({ force: true });
    const editSwitch = designWin.getByTestId('flow-edge-comment-enabled-switch');
    await expect(editSwitch.locator('input')).toHaveAttribute('aria-checked', 'true');
    await editSwitch.click();
    await expect(editSwitch.locator('input')).toHaveAttribute('aria-checked', 'false');
    const updatedResp = page.waitForResponse(
      (resp) =>
        /^\/api\/flows\/\d+$/.test(new URL(resp.url()).pathname) &&
        resp.request().method() === 'PUT' &&
        resp.status() < 400,
    );
    await designWin.getByTestId('flow-save-btn').click();
    await updatedResp;
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);

    const updatedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const updated = updatedFlows.find((flow) => flow.name === '备注开关流程')!;
    expect(updated.definition.edges.find((edge) => edge.button?.name === '同意')?.button?.commentEnabled).toBe(false);
    expect(approver.id).toBeGreaterThan(0);
  });

  test('开关关闭：点击审批按钮直接执行不弹窗；开关开启：先弹备注输入框（0/500 计数），留空跳过可提交、填写确认备注进历史、关闭弹窗不执行', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterUser(request, token, 'cmt_runtime_approver', '备注运行时审批人');
    const transferTarget = await createFlowCenterUser(request, token, 'cmt_transfer_target', '转交接收人');
    const form = (await apiPost(request, token, '/api/forms', {
      name: '备注运行时表单',
      tableName: 'e2e_flow_comment_runtime',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    // 缺省（未传 commentEnabled）= 关
    const offFlow = await createFlow(request, token, {
      formId: form.id,
      name: '备注关闭流程',
      approverId: approver.id,
    });
    const onFlow = await createFlow(request, token, {
      formId: form.id,
      name: '备注开启流程',
      approverId: approver.id,
      commentEnabled: true,
    });

    await loginAs(page, approver.username, approver.password);
    const center = await openWorkbench(page);

    // ---------- 1. 开关关闭：点击审批按钮直接执行（不弹窗、无内联输入框） ----------
    const offRecord = await submitRecord(request, token, form.id, '关闭备注', offFlow.id);
    const offDetailBefore = (await apiGet(
      request,
      token,
      `/api/flow-center/instances/${offRecord.instanceId}`,
    )) as DetailBody;
    expect(offDetailBefore.commentEnabled).toBe(false);

    await center.getByTestId('window-refresh').click();
    const offDetailPane = await openTodoDetail(center);
    await expect(page.getByTestId('flow-comment-dialog')).toHaveCount(0);
    await offDetailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    // 只读详情页原地刷新：成功提示出现、流程按钮区消失（无备注直接执行）
    await expect(offDetailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(offDetailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    const offDetail = (await apiGet(
      request,
      token,
      `/api/flow-center/instances/${offRecord.instanceId}`,
    )) as DetailBody;
    expect(offDetail.instance.status).toBe('approved');
    expect(offDetail.history[0].comment).toBeNull();

    // ---------- 2. 开关开启：点击审批按钮先弹备注输入框（0/500 计数），填写后确认 → 备注进历史 ----------
    const onRecord = await submitRecord(request, token, form.id, '开启备注', onFlow.id);
    const onDetailBefore = (await apiGet(
      request,
      token,
      `/api/flow-center/instances/${onRecord.instanceId}`,
    )) as DetailBody;
    expect(onDetailBefore.commentEnabled).toBe(true);

    await closeWindowChildTabs(center);
    await center.getByTestId('window-refresh').click();
    const onDetailPane = await openTodoDetail(center);
    await onDetailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();

    const dialog = page.getByTestId('flow-comment-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('审批备注');
    await expect(dialog).toContainText(/0\s*\/\s*500/);
    // 弹窗打开时审批动作尚未执行
    expect(
      ((await apiGet(request, token, `/api/flow-center/instances/${onRecord.instanceId}`)) as DetailBody).instance
        .status,
    ).toBe('running');

    await fillControl(dialog.getByTestId('flow-comment-input'), '同意，材料齐全');
    await expect(dialog).toContainText(/7\s*\/\s*500/);
    await page.getByTestId('flow-comment-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(onDetailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(onDetailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);

    const onDetail = (await apiGet(request, token, `/api/flow-center/instances/${onRecord.instanceId}`)) as DetailBody;
    expect(onDetail.instance.status).toBe('approved');
    expect(onDetail.history[0]).toMatchObject({ action: 'approve', comment: '同意，材料齐全' });
    expect(onDetail.tasks[0]).toMatchObject({ status: 'approved', comment: '同意，材料齐全' });

    // ---------- 3. 开关开启 + 留空「跳过」：动作照常执行，不写入备注 ----------
    const skipRecord = await submitRecord(request, token, form.id, '跳过备注', onFlow.id);
    await closeWindowChildTabs(center);
    await center.getByTestId('window-refresh').click();
    const skipDetailPane = await openTodoDetail(center);
    await skipDetailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(dialog).toBeVisible();
    await page.getByTestId('flow-comment-skip').click();
    await expect(dialog).toBeHidden();
    await expect(skipDetailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(skipDetailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    const skipDetail = (await apiGet(
      request,
      token,
      `/api/flow-center/instances/${skipRecord.instanceId}`,
    )) as DetailBody;
    expect(skipDetail.instance.status).toBe('approved');
    expect(skipDetail.history[0].comment).toBeNull();

    // ---------- 4. 开关开启 + 关闭弹窗（ESC）：不执行审批动作，待办仍在 ----------
    const cancelRecord = await submitRecord(request, token, form.id, '关闭弹窗', onFlow.id);
    await closeWindowChildTabs(center);
    await center.getByTestId('window-refresh').click();
    const cancelDetailPane = await openTodoDetail(center);
    await cancelDetailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '退回发起人' }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(cancelDetailPane).toBeVisible();
    await expect(cancelDetailPane.getByTestId('runtime-flow-actions')).toBeVisible();
    const cancelDetail = (await apiGet(
      request,
      token,
      `/api/flow-center/instances/${cancelRecord.instanceId}`,
    )) as DetailBody;
    expect(cancelDetail.instance.status).toBe('running');
    expect(cancelDetail.history).toHaveLength(0);

    // ---------- 5. 开关开启 + 转交（只读详情页操作区）：未选接收人先提示错误；选人后同样先弹备注输入框，备注随转交落库 ----------
    await cancelDetailPane.getByTestId('runtime-transfer-submit').click();
    await expect(errorNotificationOf(page, '请选择转交目标用户')).toBeVisible();
    await expect(cancelDetailPane.getByTestId('runtime-flow-action-error')).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await pickRemoteUserSelect(page, cancelDetailPane.getByTestId('runtime-transfer-user-select'), ['转交接收人']);
    await cancelDetailPane.getByTestId('runtime-transfer-submit').click();
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('flow-comment-input'), '请协助处理');
    await page.getByTestId('flow-comment-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(cancelDetailPane.getByTestId('runtime-save-success')).toContainText('审批已转交');
    // 转交后原审批人不再有待办审批按钮，但可「撤回转交」（#108）
    await expect(cancelDetailPane.getByTestId('runtime-flow-action-btn')).toHaveCount(0);
    await expect(cancelDetailPane.getByTestId('runtime-transfer-revoke-btn')).toBeVisible();
    const transferDetail = (await apiGet(
      request,
      token,
      `/api/flow-center/instances/${cancelRecord.instanceId}`,
    )) as DetailBody;
    expect(transferDetail.history[0]).toMatchObject({
      action: 'transfer',
      comment: '请协助处理',
      targetUserId: transferTarget.id,
    });
  });

  test('开关关闭：只读详情页转交直接执行不弹窗（未选接收人先提示错误）；接收人获得待办、历史记转交且无备注', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterUser(request, token, 'cmt_off_transfer_approver', '关闭备注审批人');
    const transferTarget = await createFlowCenterUser(request, token, 'cmt_off_transfer_target', '关闭备注接收人');
    const form = (await apiPost(request, token, '/api/forms', {
      name: '无备注转交表单',
      tableName: 'e2e_flow_comment_transfer_off',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const flow = await createFlow(request, token, {
      formId: form.id,
      name: '无备注转交流程',
      approverId: approver.id,
    });
    const record = await submitRecord(request, token, form.id, '无备注转交', flow.id);

    const approverToken = await loginToken(request, approver.username, approver.password);
    const targetToken = await loginToken(request, transferTarget.username, transferTarget.password);
    await loginAs(page, approver.username, approver.password);
    const center = await openWorkbench(page);
    const detailPane = await openTodoDetail(center);
    await expect(page.getByTestId('flow-comment-dialog')).toHaveCount(0);

    // 未选接收人：提示错误，不弹窗、不转交
    await detailPane.getByTestId('runtime-transfer-submit').click();
    await expect(errorNotificationOf(page, '请选择转交目标用户')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-flow-action-error')).toHaveCount(0);
    await expect(page.getByTestId('flow-comment-dialog')).toHaveCount(0);

    // 选人后转交（开关关闭）：直接执行，不弹备注框
    await pickRemoteUserSelect(page, detailPane.getByTestId('runtime-transfer-user-select'), ['关闭备注接收人']);
    await detailPane.getByTestId('runtime-transfer-submit').click();
    await expect(page.getByTestId('flow-comment-dialog')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已转交');
    // 转交后原审批人不再有待办审批按钮，但可「撤回转交」（#108）
    await expect(detailPane.getByTestId('runtime-flow-action-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-transfer-revoke-btn')).toBeVisible();

    const detail = (await apiGet(request, token, `/api/flow-center/instances/${record.instanceId}`)) as DetailBody;
    expect(detail.instance.status).toBe('running');
    expect(detail.commentEnabled).toBe(false);
    expect(detail.history[0]).toMatchObject({
      action: 'transfer',
      comment: null,
      targetUserId: transferTarget.id,
    });

    // 待办归属切换：原审批人待办消失、接收人获得同节点待办
    const approverTodo = await apiGetList<{ formId: number; recordId: number }>(
      request,
      approverToken,
      '/api/flow-center/todo',
    );
    expect(approverTodo.filter((item) => item.formId === form.id && item.recordId === record.recordId)).toHaveLength(0);
    const targetTodo = await apiGetList<{ formId: number; recordId: number }>(
      request,
      targetToken,
      '/api/flow-center/todo',
    );
    expect(targetTodo.filter((item) => item.formId === form.id && item.recordId === record.recordId)).toHaveLength(1);
  });

  test('桌面待办浮窗：点击条目打开记录只读详情页，开启审批备注时先弹备注输入框、确认后备注落库', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterUser(request, token, 'cmt_widget_approver', '浮窗审批人');
    const form = (await apiPost(request, token, '/api/forms', {
      name: '备注浮窗表单',
      tableName: 'e2e_flow_comment_widget',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const flow = await createFlow(request, token, {
      formId: form.id,
      name: '备注浮窗流程',
      approverId: approver.id,
      commentEnabled: true,
    });
    const record = await submitRecord(request, token, form.id, '浮窗备注', flow.id);

    await loginAs(page, approver.username, approver.password);
    await waitDesktopReady(page);
    const widget = page.getByTestId('todo-widget');
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    await widget.getByTestId('todo-widget-item').first().click();

    // 审批人仅有工作台菜单权限（无该表单菜单）：打开工作台窗口并在其中开「查看：备注浮窗表单」子标签
    const workbench = windowFor(page, 'flow-center');
    await expect(workbench).toBeVisible();
    const detailPane = workbench.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane).toBeVisible();
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();

    await detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    const dialog = page.getByTestId('flow-comment-dialog');
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('flow-comment-input'), '浮窗同意');
    await page.getByTestId('flow-comment-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('0');

    const detail = (await apiGet(request, token, `/api/flow-center/instances/${record.instanceId}`)) as DetailBody;
    expect(detail.instance.status).toBe('approved');
    expect(detail.history[0]).toMatchObject({ action: 'approve', comment: '浮窗同意' });
  });
});
