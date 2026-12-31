import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  closeWindowChildTabs,
  createFlowCenterUser,
  errorNotificationOf,
  fillControl,
  loginAs,
  openTodoDetail,
  openWindowByIcon,
  pickRemoteUserSelect,
  type FlowCenterUser,
} from '../helpers';

/**
 * #108 转交撤回 / 退回转交人（Seam B）：
 * - 转交后未处理前：转交人只读详情页显示「撤回转交」、被转交人显示「退回转交人」，点击均弹审批备注弹窗（可跳过）；
 * - 成功后被转交人任务置为未处理（cancelled），转交人获得同节点同轮新待办，审批历史展示动作、操作人与备注；
 * - 被转交人处理后两入口消失，服务端拒绝。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, flows: true, forms: true });
});

interface DetailBody {
  instance: { status: string; currentNodeId: string | null };
  capabilities: {
    withdrawInstance: boolean;
    transferRevokeTaskIds?: number[];
    transferReturnTaskIds?: number[];
  };
  tasks: Array<{ id: number; nodeId: string; assigneeId: number; status: string; round: number }>;
  history: Array<{ action: string; operatorId: number; comment: string | null; targetUserId: number | null }>;
}

interface TodoBody {
  taskId: number;
  instanceId: number;
  formId: number;
  recordId: number;
  nodeId: string;
}

interface Scenario {
  formId: number;
  flowId: number;
  instanceId: number;
  recordId: number;
  approver: FlowCenterUser;
  transferee: FlowCenterUser;
}

/** 夹具：含审批记录组件的表单 + 单审批节点 v3 流程（审批人 approver）+ 记录并提交审批（当前停在部门审批） */
async function seedScenario(
  request: APIRequestContext,
  token: string,
  options: { prefix: string; tableName: string },
): Promise<Scenario> {
  const approver = await createFlowCenterUser(request, token, `${options.prefix}_approver`, '审批人甲');
  const transferee = await createFlowCenterUser(request, token, `${options.prefix}_transferee`, '审批人乙');
  const form = (await apiPost(request, token, '/api/forms', {
    name: `${options.prefix}转交撤回表单`,
    tableName: options.tableName,
    fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    layout: [
      { type: 'field', name: 'title' },
      { type: 'approvalRecord', title: '审批记录' },
    ],
  })) as { id: number };
  const flow = (await apiPost(request, token, '/api/flows', {
    name: `${options.prefix}转交撤回流程`,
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
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回发起人' } },
      ],
    },
  })) as { id: number };
  const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
    title: `${options.prefix}转交撤回单`,
  })) as { id: number };
  const submitted = (await apiPost(request, token, '/api/flows/submit', {
    formId: form.id,
    recordId: record.id,
    flowId: flow.id,
  })) as { instance: { id: number } };
  return {
    formId: form.id,
    flowId: flow.id,
    instanceId: submitted.instance.id,
    recordId: record.id,
    approver,
    transferee,
  };
}

async function openWorkbenchTodoDetail(page: Page): Promise<{ center: Locator; detailPane: Locator }> {
  const center = await openWindowByIcon(page, 'flow-center');
  await center.getByTestId('window-maximize').click();
  await expect(center.getByTestId('flow-todo-table')).toBeVisible();
  const detailPane = await openTodoDetail(center);
  return { center, detailPane };
}

test.describe('转交撤回 / 退回转交人（#108，Seam B）', () => {
  test('转交人撤回转交：按钮仅转交人可见，弹审批备注可填写，任务收回并可继续同意，历史展示动作与备注', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, { prefix: 't108revoke', tableName: 'e2e_t108_revoke' });
    const { approver, transferee, instanceId } = scenario;
    const detailOf = async (userToken: string): Promise<DetailBody> =>
      (await apiGet(request, userToken, `/api/flow-center/instances/${instanceId}`)) as DetailBody;
    const todoOf = async (userToken: string): Promise<TodoBody[]> =>
      (await apiGetList<TodoBody>(request, userToken, '/api/flow-center/todo')).filter(
        (item) => item.instanceId === instanceId,
      );

    // 初始：审批人甲有待办，无撤回转交 / 退回转交人能力
    expect((await detailOf(approver.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    await loginAs(page, approver.username, approver.password);
    const { detailPane } = await openWorkbenchTodoDetail(page);
    await expect(detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' })).toBeVisible();
    await expect(detailPane.getByTestId('runtime-transfer-revoke-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-transfer-return-btn')).toHaveCount(0);

    // 审批人甲在只读详情页把待办转交给审批人乙（未开启审批备注：直接执行）
    await pickRemoteUserSelect(page, detailPane.getByTestId('runtime-transfer-user-select'), ['审批人乙']);
    await detailPane.getByTestId('runtime-transfer-submit').click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已转交');

    // 转交后：转交人（甲）看到「撤回转交」，被转交人（乙）能力为可退回；甲不再有待办审批按钮
    await expect(detailPane.getByTestId('runtime-transfer-revoke-btn')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-transfer-revoke-btn')).toContainText('撤回转交');
    await expect(detailPane.getByTestId('runtime-transfer-return-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-action-btn')).toHaveCount(0);
    const taskForTransferee = (await todoOf(transferee.token))[0].taskId;
    expect((await detailOf(approver.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [taskForTransferee],
      transferReturnTaskIds: [],
    });
    expect((await detailOf(transferee.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [taskForTransferee],
    });

    // 点击「撤回转交」：弹出审批备注弹窗（可跳过），填写备注后确认 → 任务收回
    await detailPane.getByTestId('runtime-transfer-revoke-btn').click();
    const dialog = page.getByTestId('flow-comment-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('审批备注');
    await expect(dialog).toContainText('撤回转交');
    await fillControl(dialog.getByTestId('flow-comment-input'), '先收回自己处理');
    await page.getByTestId('flow-comment-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('已撤回转交');
    await expect(detailPane.getByTestId('runtime-transfer-revoke-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' })).toBeVisible();

    // 任务归属与历史：被转交人任务 cancelled、转交人同节点同轮新待办、历史记 transfer_revoke + 备注
    expect(await todoOf(transferee.token)).toHaveLength(0);
    expect(await todoOf(approver.token)).toHaveLength(1);
    const afterRevoke = await detailOf(approver.token);
    expect(afterRevoke.capabilities).toMatchObject({ transferRevokeTaskIds: [], transferReturnTaskIds: [] });
    expect(afterRevoke.tasks.find((item) => item.id === taskForTransferee)).toMatchObject({
      status: 'cancelled',
      assigneeId: transferee.id,
      round: 1,
    });
    const regained = afterRevoke.tasks.find(
      (item) => item.assigneeId === approver.id && item.status === 'pending' && item.nodeId === 'approve_1',
    );
    expect(regained, '转交人收回的同节点同轮新待办').toBeTruthy();
    expect(regained!.round).toBe(1);
    expect(afterRevoke.history.map((item) => item.action)).toEqual(['transfer', 'transfer_revoke']);
    expect(afterRevoke.history[1]).toMatchObject({
      action: 'transfer_revoke',
      operatorId: approver.id,
      comment: '先收回自己处理',
      targetUserId: transferee.id,
    });

    // 转交人处理收回的待办：点击「同意」→ 流程通过，审批记录按轮次卡展示转交 / 撤回转交（含备注）/ 同意
    await detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    const roundCard = detailPane.locator('[data-testid="approval-record-step"][data-kind="round"]');
    await expect(roundCard).toHaveCount(1);
    await expect(roundCard).toContainText('部门审批');
    await expect(roundCard).toContainText('未处理');
    await expect(roundCard).toContainText('已同意');
    await expect(roundCard.getByTestId('approval-record-step-action').filter({ hasText: '撤回转交' })).toHaveCount(1);
    await expect(roundCard.getByTestId('approval-record-step-comment')).toContainText('先收回自己处理');
    await expect(
      roundCard.getByTestId('approval-record-reject-target').filter({ hasText: '撤回对 审批人乙 的转交' }),
    ).toHaveCount(1);
    const finalDetail = await detailOf(approver.token);
    expect(finalDetail.instance.status).toBe('approved');
    expect(finalDetail.capabilities).toMatchObject({ transferRevokeTaskIds: [], transferReturnTaskIds: [] });
  });

  test('被转交人退回转交人：按钮仅被转交人可见，弹窗可取消可跳过，处理后两入口消失且服务端拒绝', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, { prefix: 't108return', tableName: 'e2e_t108_return' });
    const { approver, transferee, instanceId } = scenario;
    const detailOf = async (userToken: string): Promise<DetailBody> =>
      (await apiGet(request, userToken, `/api/flow-center/instances/${instanceId}`)) as DetailBody;
    const todoOf = async (userToken: string): Promise<TodoBody[]> =>
      (await apiGetList<TodoBody>(request, userToken, '/api/flow-center/todo')).filter(
        (item) => item.instanceId === instanceId,
      );

    // 审批人甲转交给审批人乙（API）
    const [initialTask] = await todoOf(approver.token);
    await apiPost(request, approver.token, `/api/flow-center/tasks/${initialTask.taskId}/transfer`, {
      targetUserId: transferee.id,
    });
    const taskForTransferee = (await todoOf(transferee.token))[0].taskId;

    // 被转交人（乙）打开待办只读详情：看到「退回转交人」与审批按钮，看不到「撤回转交」
    await loginAs(page, transferee.username, transferee.password);
    const { center, detailPane } = await openWorkbenchTodoDetail(page);
    await expect(detailPane.getByTestId('runtime-transfer-return-btn')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-transfer-return-btn')).toContainText('退回转交人');
    await expect(detailPane.getByTestId('runtime-transfer-revoke-btn')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' })).toBeVisible();

    // 弹窗取消（ESC）：不执行退回，待办仍在
    await detailPane.getByTestId('runtime-transfer-return-btn').click();
    const dialog = page.getByTestId('flow-comment-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('退回转交人');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(detailPane.getByTestId('runtime-transfer-return-btn')).toBeVisible();
    expect((await detailOf(transferee.token)).history.map((item) => item.action)).toEqual(['transfer']);
    expect(await todoOf(transferee.token)).toHaveLength(1);

    // 再次点击并「跳过」备注：退回成功，任务回到直接转交人甲；被转交人操作区消失
    await detailPane.getByTestId('runtime-transfer-return-btn').click();
    await expect(dialog).toBeVisible();
    await page.getByTestId('flow-comment-skip').click();
    await expect(dialog).toBeHidden();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('已退回转交人');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    expect(await todoOf(transferee.token)).toHaveLength(0);
    expect(await todoOf(approver.token)).toHaveLength(1);
    const afterReturn = await detailOf(transferee.token);
    expect(afterReturn.tasks.find((item) => item.id === taskForTransferee)).toMatchObject({
      status: 'cancelled',
      assigneeId: transferee.id,
      round: 1,
    });
    expect(afterReturn.history.at(-1)).toMatchObject({
      action: 'transfer_return',
      operatorId: transferee.id,
      comment: null,
      targetUserId: approver.id,
    });
    expect(afterReturn.capabilities).toMatchObject({ transferRevokeTaskIds: [], transferReturnTaskIds: [] });

    // 审批人甲再次转交给乙（API）：乙刷新工作台后直接「同意」→ 被转交人处理后两入口消失
    const [regainedTask] = await todoOf(approver.token);
    await apiPost(request, approver.token, `/api/flow-center/tasks/${regainedTask.taskId}/transfer`, {
      targetUserId: transferee.id,
    });
    const taskForTransferee2 = (await todoOf(transferee.token))[0].taskId;
    await closeWindowChildTabs(center);
    await center.getByTestId('window-refresh').click();
    await expect(center.getByTestId('flow-center-view')).toBeVisible();
    const detailPane2 = await openTodoDetail(center);
    await expect(detailPane2.getByTestId('runtime-transfer-return-btn')).toBeVisible();
    await detailPane2.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(detailPane2.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detailPane2.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(detailPane2.getByTestId('runtime-transfer-return-btn')).toHaveCount(0);
    await expect(detailPane2.getByTestId('runtime-transfer-revoke-btn')).toHaveCount(0);

    // 审批记录轮次卡展示转交 / 退回转交人 / 同意，被退回的旧任务显示「未处理」，跳过备注不产生备注块
    const roundCard = detailPane2.locator('[data-testid="approval-record-step"][data-kind="round"]');
    await expect(roundCard).toHaveCount(1);
    await expect(roundCard).toContainText('部门审批');
    await expect(roundCard).toContainText('未处理');
    await expect(roundCard.getByTestId('approval-record-step-action').filter({ hasText: '退回转交人' })).toHaveCount(1);
    await expect(roundCard.getByTestId('approval-record-step-comment')).toHaveCount(0);
    await expect(
      roundCard.getByTestId('approval-record-reject-target').filter({ hasText: '退回给：审批人甲' }),
    ).toHaveCount(1);

    // 处理后能力清空，绕过界面直接调用撤回转交 / 退回转交人均被服务端拒绝
    expect((await detailOf(approver.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await detailOf(transferee.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const revokeRes = await request.post(`/api/flow-center/tasks/${taskForTransferee2}/transfer-revoke`, {
      headers: { Authorization: `Bearer ${approver.token}` },
      data: { comment: null },
    });
    expect(revokeRes.status()).toBe(400);
    const returnRes = await request.post(`/api/flow-center/tasks/${taskForTransferee2}/transfer-return`, {
      headers: { Authorization: `Bearer ${transferee.token}` },
      data: { comment: null },
    });
    expect(returnRes.status()).toBe(400);
  });

  test('待办转交给自己：只读详情页以 Notification 报错且顶部不再出现错误条（#120）', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const scenario = await seedScenario(request, token, { prefix: 't120self', tableName: 'e2e_t120_self' });
    const { approver, instanceId } = scenario;
    const todoOf = async (userToken: string): Promise<TodoBody[]> =>
      (await apiGetList<TodoBody>(request, userToken, '/api/flow-center/todo')).filter(
        (item) => item.instanceId === instanceId,
      );

    await loginAs(page, approver.username, approver.password);
    const { detailPane } = await openWorkbenchTodoDetail(page);
    await expect(detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' })).toBeVisible();

    // 把自己选为转交接收人：服务端拒绝，错误以右上角 Notification 弹出，表单顶部不渲染 error 型错误条
    await pickRemoteUserSelect(page, detailPane.getByTestId('runtime-transfer-user-select'), ['审批人甲']);
    await detailPane.getByTestId('runtime-transfer-submit').click();
    const notification = errorNotificationOf(page, '不能转交给自己');
    await expect(notification).toBeVisible();
    await expect(notification.locator('.el-notification__title')).toHaveText('操作失败');
    await expect(detailPane.getByTestId('runtime-form-error')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-action-error')).toHaveCount(0);
    await expect(detailPane.locator('.el-alert--error')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-save-success')).toHaveCount(0);
    await expect(detailPane.getByTestId('runtime-flow-actions')).toBeVisible();
    expect(await todoOf(approver.token)).toHaveLength(1);
  });
});
