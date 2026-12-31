import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  createUserWithPermissions,
  loginAs,
  loginToken,
  menuIdByCode,
} from '../helpers';

/**
 * v7 票 #118：会签节点尚未全部同意时，已同意的本人可在记录只读详情页「撤回审批」。
 * 覆盖：能力字段驱动按钮显隐、撤回不弹审批备注、同轮回到待处理（不新增轮次）、会签进度减 1、
 * 他人结果不变、可重新同意、详情与审批记录原地刷新；全部同意流转后沿用既有撤回规则。
 */
interface TodoItem {
  taskId: number;
  recordId: number;
}

interface CapabilityDetail {
  instance: { status: string; currentNodeId: string | null };
  tasks: Array<{ id: number; nodeId: string; round: number; assigneeId: number; status: string }>;
  history: Array<{ action: string; operatorId: number; round: number; comment: string | null }>;
  rounds: Array<{ nodeId: string; round: number; endedAt: string | null }>;
  capabilities: {
    withdrawInstance: boolean;
    withdrawApproveTaskIds: number[];
    transferRevokeTaskIds?: number[];
    transferReturnTaskIds?: number[];
  };
}

test.describe('会签进行中撤回审批（#118，Seam B）', () => {
  test('会签部分同意时本人可见「撤回审批」，撤回后同轮回到待处理、进度减 1、他人结果不变并可重新同意；全部同意流转后沿用原规则', async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');

    // 表单（含审批记录组件）+ 视图（只读详情页入口）
    const form = (await apiPost(request, token, '/api/forms', {
      name: '会签撤回测试单',
      tableName: 'e2e_t118_countersign_withdraw',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: '会签撤回测试视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
      searchItems: [],
      pageSize: 20,
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '会签撤回测试视图菜单',
      icon: '📋',
      sort: 314,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    // 会签审批人（甲、乙、丁）与下一节点总监（丙）：均授予视图菜单与工作台（流程详情接口）权限
    const createEntryUser = async (
      username: string,
      name: string,
    ): Promise<{ id: number; username: string; name: string; password: string; token: string }> => {
      const password = `${username}-pass`;
      const created = await createUserWithPermissions(request, token, {
        username,
        name,
        password,
        roleName: `${username}-role`,
        menuIds: [viewMenu.id, flowCenterMenuId],
        buttonIds: [],
      });
      return {
        id: created.id,
        username,
        name,
        password,
        token: await loginToken(request, username, password),
      };
    };
    const approver = await createEntryUser('t118_approver', '会签甲');
    const approver2 = await createEntryUser('t118_approver2', '会签乙');
    const approver3 = await createEntryUser('t118_approver3', '会签丁');
    const director = await createEntryUser('t118_director', '总监丙');

    // 两审批节点流程：部门审批（甲、乙、丁会签）→ 总监审批（丙）→ 结束
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '会签撤回测试流程',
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
            approver: { type: 'user', userIds: [approver.id, approver2.id, approver3.id] },
            multiMode: 'and',
          },
          {
            id: 'approve_2',
            type: 'approval',
            name: '总监审批',
            x: 540,
            y: 160,
            approver: { type: 'user', userIds: [director.id] },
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

    // 由 admin 创建记录并提交审批（超管无需入口菜单）
    const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '会签撤回单',
    })) as { id: number };
    const submitted = (await apiPost(request, token, '/api/flows/submit', {
      formId: form.id,
      recordId: record.id,
      flowId: flow.id,
    })) as { instance: { id: number } };
    const instanceId = submitted.instance.id;

    const todoTaskOf = async (userToken: string): Promise<TodoItem> => {
      const list = await apiGetList<TodoItem>(request, userToken, '/api/flow-center/todo');
      const task = list.find((item) => item.recordId === record.id);
      expect(task, '待办任务应存在').toBeTruthy();
      return task!;
    };
    const detailOf = async (userToken: string): Promise<CapabilityDetail> =>
      (await apiGet(request, userToken, `/api/flow-center/instances/${instanceId}`)) as CapabilityDetail;

    // 乙先在会签节点同意（节点尚未结束）：进度 1 / 3，甲、丁待处理
    const approver2Task = await todoTaskOf(approver2.token);
    await apiPost(request, approver2.token, `/api/flow-center/tasks/${approver2Task.taskId}/approve`, {
      comment: null,
      edgeId: 'e2',
    });
    const approverTask = await todoTaskOf(approver.token);
    const approver3Task = await todoTaskOf(approver3.token);

    // 甲打开视图只读详情：会签进行中、本人待处理，无「撤回审批」按钮
    await loginAs(page, approver.username, approver.password);
    await page.locator(`.desktop-icon[data-menu-id="${viewMenu.id}"]`).dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
    const row = viewWin
      .getByTestId('view-runtime-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '会签撤回单' });
    await expect(row).toHaveCount(1);
    await row.getByTestId('view-cell-title').dblclick();
    const detailPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    const approvalRecord = detailPane.getByTestId('approval-record');
    const currentStep = approvalRecord.locator('[data-testid="approval-record-step"][data-status="current"]');
    await expect(currentStep).toHaveAttribute('data-node-name', '部门审批');
    await expect(currentStep.getByTestId('approval-record-countersign')).toContainText('1 / 3');
    await expect(currentStep).toContainText('待审批人名单 · 共 2 人');
    const actions = detailPane.getByTestId('runtime-flow-actions');
    await expect(actions.getByTestId('runtime-flow-action-btn')).toHaveCount(1);
    await expect(detailPane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);

    // 甲通过「同意」→ 会签仍未结束（进度 2 / 3），原地刷新后本人可见「撤回审批」
    await actions.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已提交');
    const withdrawBtn = detailPane.getByTestId('runtime-flow-withdraw-approve-btn');
    await expect(withdrawBtn).toBeVisible();
    await expect(withdrawBtn).toContainText('撤回审批');
    await expect(currentStep).toHaveAttribute('data-node-name', '部门审批');
    await expect(currentStep.getByTestId('approval-record-countersign')).toContainText('2 / 3');
    await expect(currentStep).toContainText('待审批人名单 · 共 1 人');
    await expect(currentStep).not.toContainText('第 2 轮');
    const approvedDetail = await detailOf(approver.token);
    expect(approvedDetail.capabilities.withdrawApproveTaskIds).toEqual([approverTask.taskId]);

    // 甲点击「撤回审批」（不弹审批备注）：同轮回到待处理，进度 2 / 3 → 1 / 3，乙的已同意结果不变
    await withdrawBtn.click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('已撤回审批');
    await expect(detailPane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
    await expect(actions.getByTestId('runtime-flow-action-btn')).toHaveCount(1);
    await expect(currentStep).toHaveAttribute('data-node-name', '部门审批');
    await expect(currentStep).not.toContainText('第 2 轮');
    await expect(currentStep.getByTestId('approval-record-countersign')).toContainText('1 / 3');
    await expect(currentStep).toContainText('待审批人名单 · 共 2 人');

    const afterWithdraw = await detailOf(approver.token);
    expect(afterWithdraw.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(afterWithdraw.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    // 不新增轮次 / 待办：仍为同 3 条第 1 轮任务，本人原任务回到待处理，乙保持已同意、丁待处理
    expect(
      afterWithdraw.tasks
        .filter((item) => item.nodeId === 'approve_1')
        .map((item) => [item.id, item.round, item.assigneeId, item.status]),
    ).toEqual([
      [approverTask.taskId, 1, approver.id, 'pending'],
      [approver2Task.taskId, 1, approver2.id, 'approved'],
      [approver3Task.taskId, 1, approver3.id, 'pending'],
    ]);
    expect(afterWithdraw.rounds.filter((item) => item.nodeId === 'approve_1').map((item) => item.round)).toEqual([1]);
    // 原同意历史保留并追加撤回审批（归属原节点原轮次、操作人本人、无审批备注）
    expect(afterWithdraw.history.map((item) => [item.action, item.operatorId, item.round])).toEqual([
      ['approve', approver2.id, 1],
      ['approve', approver.id, 1],
      ['withdraw_approve', approver.id, 1],
    ]);
    expect(afterWithdraw.history[2].comment).toBeNull();
    // 他人结果不变
    const otherDetail = await detailOf(approver2.token);
    expect(
      otherDetail.tasks.filter((item) => item.nodeId === 'approve_1').map((item) => [item.assigneeId, item.status]),
    ).toEqual([
      [approver.id, 'pending'],
      [approver2.id, 'approved'],
      [approver3.id, 'pending'],
    ]);

    // 本人可重新同意：再次点击「同意」→ 进度回到 2 / 3，可再次撤回
    await actions.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已提交');
    await expect(detailPane.getByTestId('runtime-flow-withdraw-approve-btn')).toBeVisible();
    await expect(currentStep.getByTestId('approval-record-countersign')).toContainText('2 / 3');

    // 丁同意完成会签 → 流转到总监审批（下一节点尚无人处理）：甲仍可见「撤回审批」（沿用 #107 原规则）
    await apiPost(request, approver3.token, `/api/flow-center/tasks/${approver3Task.taskId}/approve`, {
      comment: null,
      edgeId: 'e2',
    });
    const movedDetail = await detailOf(approver.token);
    expect(movedDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    expect(movedDetail.capabilities.withdrawApproveTaskIds).toEqual([approverTask.taskId]);
    // 窗口刷新仅重新挂载当前详情标签
    await viewWin.getByTestId('window-refresh').click();
    const refreshedPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(refreshedPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(refreshedPane.getByTestId('runtime-flow-withdraw-approve-btn')).toBeVisible();
    const refreshedStep = refreshedPane
      .getByTestId('approval-record')
      .locator('[data-testid="approval-record-step"][data-status="current"]');
    await expect(refreshedStep).toHaveAttribute('data-node-name', '总监审批');

    // 总监同意 → 实例已通过：刷新详情后「撤回审批」消失
    const directorTask = await todoTaskOf(director.token);
    await apiPost(request, director.token, `/api/flow-center/tasks/${directorTask.taskId}/approve`, {
      comment: null,
      edgeId: 'e3',
    });
    const finalDetail = await detailOf(approver.token);
    expect(finalDetail.instance.status).toBe('approved');
    expect(finalDetail.capabilities.withdrawApproveTaskIds).toEqual([]);
    await viewWin.getByTestId('window-refresh').click();
    const finalPane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(finalPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(finalPane.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(0);
    await expect(finalPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
  });
});
