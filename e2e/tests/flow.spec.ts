import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  buttonDefinitionByCode,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  closeWindowChildTabs,
  connectFlowNodes,
  fillControl,
  fillEdgeButtonName,
  flowNode,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openFlowDesignWindow,
  openTodoDetail,
  pickFrom,
  pickRemoteUserSelect,
  windowFor,
} from '../helpers';

/** 流程用例后清理测试数据：用户 → 角色 → 菜单 → 视图 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

/** 以 admin 打开流程设计窗口、最大化并进入新建流程设计器 */
async function openCreateDesigner(page: Page): Promise<Locator> {
  await loginAsAdmin(page);
  const designWin = await openFlowDesignWindow(page);
  await designWin.getByTestId('window-maximize').click();
  await designWin.getByTestId('flow-create-btn').click();
  await expect(designWin.getByTestId('flow-designer')).toBeVisible();
  return designWin;
}

/** 打开工作台窗口并最大化（等待待办表格或工作台视图出现） */
async function openWorkbench(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-flow-center').dblclick();
  const center = windowFor(page, 'flow-center');
  await expect(center.getByTestId('flow-center-view')).toBeVisible();
  await center.getByTestId('window-maximize').click();
  return center;
}

/** 经 API 创建业务记录并提交审批（admin 绕过提交按钮权限） */
async function submitRecord(
  request: APIRequestContext,
  token: string,
  formId: number,
  data: Record<string, unknown>,
): Promise<{ recordId: number; instanceId: number }> {
  const record = (await apiPost(request, token, `/api/forms/${formId}/records`, data)) as { id: number };
  const submitted = (await apiPost(request, token, '/api/flows/submit', {
    formId,
    recordId: record.id,
  })) as { instance: { id: number } };
  return { recordId: record.id, instanceId: submitted.instance.id };
}

interface SavedFlowBody {
  id: number;
  name: string;
  formId: number | null;
  legacy: boolean;
  definition: {
    version: number;
    nodes: Array<{
      id: string;
      type: string;
      name: string;
      multiMode?: string;
      approver?: { type: string; userIds?: number[] };
    }>;
    edges: Array<{
      id: string;
      sourceNodeId: string;
      targetNodeId: string;
      type?: string;
      button?: { name: string; icon?: string | null; commentEnabled?: boolean } | null;
      cc?: { type: string; userIds?: number[]; roleIds?: number[] } | null;
    }>;
  };
}

test.describe('流程设计器与运行时审批按钮（v3 DSL，Seam B）', () => {
  test('画布设计流程（开始→审批→结束，出线配置审批按钮）→ 提交审批 → 审批人待办同意 → 记录已通过', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(180_000);

    // ---------- 夹具：表单 + 表单菜单（submit 按钮）+ 审批人 / 申请人（角色授权） ----------
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '请假单',
      tableName: 'e2e_flow_leave',
      fields: [
        { name: 'reason', label: '请假事由', type: 'input', required: true },
        { name: 'days', label: '天数', type: 'number' },
      ],
      layout: [
        { type: 'field', name: 'reason' },
        { type: 'field', name: 'days' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number; name: string };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '请假申请',
      icon: '📝',
      sort: 200,
      contentType: 'form',
      target: form.id,
    })) as { id: number; name: string };
    const submitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${menu.id}:submit`,
    );
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');

    const approver = (await apiPost(request, token, '/api/users', {
      username: 'flow_approver',
      name: '审批人一',
      password: 'flow_approver-pass',
      roleIds: [],
    })) as { id: number };
    const approverRole = (await apiPost(request, token, '/api/roles', {
      name: 'flow-approver-role',
      menuIds: [flowCenterMenuId],
      buttonIds: [],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${approver.id}`, { roleIds: [approverRole.id] });

    const applicant = (await apiPost(request, token, '/api/users', {
      username: 'flow_applicant',
      name: '申请人',
      password: 'flow_applicant-pass',
      roleIds: [],
    })) as { id: number };
    const applicantRole = (await apiPost(request, token, '/api/roles', {
      name: 'flow-applicant-role',
      menuIds: [menu.id, flowCenterMenuId],
      buttonIds: [submitButton.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${applicant.id}`, { roleIds: [applicantRole.id] });

    // ---------- 1. admin 在流程设计器中用 LogicFlow 画布设计流程（仅开始/审批/结束，审批出线=审批按钮） ----------
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-flow-design').dblclick();
    const designWin = windowFor(page, 'flow-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('window-tab')).toHaveCount(1);
    await expect(designWin.getByTestId('window-tab')).toHaveAttribute('data-tab-kind', 'flow-designer');
    await expect(designWin.getByTestId('window-tab')).toContainText('新建流程');
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();

    // 调色板仅提供 开始/审批/结束 三类节点（无「连线」模式按钮、无抄送/条件分支/退回线）
    await expect(designWin.getByTestId('flow-palette-start')).toBeVisible();
    await expect(designWin.getByTestId('flow-palette-approval')).toBeVisible();
    await expect(designWin.getByTestId('flow-palette-end')).toBeVisible();
    await expect(designWin.getByTestId('flow-palette-edge')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-palette-cc')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-palette-condition')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-palette-return-edge')).toHaveCount(0);

    // 流程名称 + 绑定表单
    await designWin.getByTestId('flow-name-input').fill('请假审批');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '请假单');

    // 点击调色板添加开始 / 审批 / 结束节点
    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => flowNode(canvas, name);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    // 审批节点配置审批人（指定成员）：新建的审批节点处于选中状态
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['审批人一'], { multiple: true });
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 连线：开始 → 审批；审批 → 结束（审批出线即审批按钮：线上显示按钮名称）
    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '结束');
    await expect(designWin.getByTestId('flow-edge-button-name')).toBeVisible();
    await fillEdgeButtonName(designWin, '同意');
    await expect(canvas.locator('.lf-edge .lf-element-text', { hasText: '同意' })).toBeVisible();
    // 审批出线开启「启用审批备注」（本用例验证备注随审批动作落库）
    const edgeCommentSwitch = designWin.getByTestId('flow-edge-comment-enabled-switch');
    await expect(edgeCommentSwitch.locator('input')).toHaveAttribute('aria-checked', 'false');
    await edgeCommentSwitch.click();
    await expect(edgeCommentSwitch.locator('input')).toHaveAttribute('aria-checked', 'true');

    // 保存：后端校验通过，子标签自动关闭回到根标签列表，表格出现新流程
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(designWin.getByTestId('window-titlebar')).toContainText('流程设计');
    await expect(designWin.getByTestId('flow-table')).toBeVisible();
    await expect(designWin.getByTestId('flow-table')).toContainText('请假审批');
    await expect(designWin.getByTestId('flow-table')).toContainText('请假单');

    // 后端已落库：v3 定义（节点仅 start/approval/end，审批出线带审批按钮配置）
    const savedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    expect(savedFlows).toHaveLength(1);
    const savedFlow = savedFlows[0];
    expect(savedFlow).toMatchObject({ name: '请假审批', formId: form.id, legacy: false });
    expect(savedFlow.definition.version).toBe(3);
    expect(savedFlow.definition.nodes.map((node) => node.type).sort()).toEqual(['approval', 'end', 'start']);
    expect(savedFlow.definition.edges).toHaveLength(2);
    const approvalNode = savedFlow.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.approver).toEqual({ type: 'user', userIds: [approver.id] });
    const approveOutEdge = savedFlow.definition.edges.find((edge) => edge.sourceNodeId === approvalNode.id)!;
    expect(approveOutEdge.button).toEqual({ name: '同意', icon: null, commentEnabled: true });
    expect(approveOutEdge.cc).toBeUndefined();
    expect(approveOutEdge.type).toBeUndefined();

    // ---------- 2. 申请人：填写并保存记录 → 提交审批（记录变为审批中且只读） ----------
    const applicantContext = await browser.newContext();
    const applicantPage = await applicantContext.newPage();
    let approverContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    try {
      await loginAs(applicantPage, 'flow_applicant', 'flow_applicant-pass');
      await applicantPage.locator(`[data-testid="desktop-icon-menu-${menu.id}"]`).dblclick();
      const formWin = windowFor(applicantPage, `menu-${menu.id}`);
      await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
      await formWin.getByTestId('runtime-field-reason').fill('年假申请');
      const daysItem = formWin.locator('.el-form-item').filter({ hasText: '天数' }).first();
      await daysItem.locator('input').fill('3');
      await daysItem.locator('input').press('Tab');
      await formWin.getByTestId('runtime-submit').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
      await expect(formWin.getByTestId('runtime-submit-approval')).toBeVisible();
      await expect(formWin.getByTestId('runtime-flow-select')).toHaveCount(0); // 单流程无需选择

      await formWin.getByTestId('runtime-submit-approval').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
      await expect(formWin.getByTestId('runtime-flow-status')).toContainText('审批中');
      await expect(formWin.getByTestId('runtime-flow-instance-id')).toContainText('流程实例 ID');
      await expect(formWin.getByTestId('runtime-readonly-tip')).toBeVisible();
      await expect(formWin.getByTestId('runtime-field-reason')).toBeDisabled();
      await expect(formWin.getByTestId('runtime-submit')).toHaveCount(0);
      await expect(formWin.getByTestId('runtime-submit-approval')).toHaveCount(0);

      interface RecordItem {
        id: number;
        flowStatus: string;
        flowInstanceId: number | null;
        reason: string;
      }
      const pendingPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as { list: RecordItem[] };
      expect(pendingPage.list).toHaveLength(1);
      expect(pendingPage.list[0]).toMatchObject({ reason: '年假申请', flowStatus: 'pending' });
      expect(pendingPage.list[0].flowInstanceId).toBeGreaterThan(0);

      // ---------- 3. 审批人：工作台「我的待办」查看详情并点击审批按钮「同意」（沿出线到结束节点=通过） ----------
      approverContext = await browser.newContext();
      const approverPage = await approverContext.newPage();
      await loginAs(approverPage, 'flow_approver', 'flow_approver-pass');
      const centerWin = await openWorkbench(approverPage);

      const todoTable = centerWin.getByTestId('flow-todo-table');
      await expect(todoTable).toContainText('请假审批');
      await expect(todoTable).toContainText('请假单 / 年假申请');
      await expect(todoTable).toContainText('审批');
      await expect(todoTable).toContainText('申请人');
      // 与视图「查看」一致的记录只读详情子标签：只读表单 + 流程状态 + 当前用户流程按钮区
      const detail = await openTodoDetail(centerWin);
      await expect(detail.getByTestId('runtime-view-readonly-tip')).toContainText(
        '查看模式：仅可查看记录内容，不可修改',
      );
      await expect(detail.getByTestId('runtime-form-name')).toHaveText('请假单');
      await expect(detail.getByTestId('runtime-flow-status')).toHaveText('审批中（只读）');
      // 表单字段按表单布局只读展示
      await expect(detail.getByTestId('runtime-field-reason')).toBeDisabled();
      await expect(detail.getByTestId('runtime-field-reason')).toHaveValue('年假申请');
      await expect(detail.getByTestId('runtime-field-days').locator('input')).toBeDisabled();
      await expect(detail.getByTestId('runtime-field-days').locator('input')).toHaveValue('3');
      // 审批记录组件（表单内唯一审批信息展示）动作前为审批中
      await expect(detail.getByTestId('approval-record-status')).toHaveText('审批中');
      // 审批按钮组 = 当前节点出线快照（单出线「同意」→ 结束节点）
      const approveButton = detail.getByTestId('runtime-flow-action-btn');
      await expect(approveButton).toHaveCount(1);
      await expect(approveButton).toBeVisible();
      await expect(approveButton).toContainText('同意');
      await expect(approveButton).toHaveAttribute('data-target-node-type', 'end');
      await expect(approveButton).toHaveAttribute(
        'data-target-node-id',
        savedFlow.definition.nodes.find((node) => node.type === 'end')!.id,
      );
      // 当前待办审批人可转交（操作区含转交选人与按钮）
      await expect(detail.getByTestId('runtime-transfer-user-select')).toBeVisible();
      await expect(detail.getByTestId('runtime-transfer-submit')).toBeVisible();
      // 节点已开启审批备注：点击「同意」先弹备注输入框，填写后「确认」
      await approveButton.click();
      const commentDialog = approverPage.getByTestId('flow-comment-dialog');
      await expect(commentDialog).toBeVisible();
      await commentDialog.getByTestId('flow-comment-input').fill('同意请假');
      await approverPage.getByTestId('flow-comment-confirm').click();
      // 处理成功：只读详情子标签不关闭、原地刷新（按钮区消失、审批记录组件同步刷新为已通过）
      await expect(detail.getByTestId('runtime-save-success')).toContainText('审批已通过');
      await expect(detail.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(detail.getByTestId('approval-record-status')).toHaveText('已通过');
      await expect(
        detail.locator('[data-testid="approval-record-step"][data-status="done"]').filter({ hasText: '审批' }),
      ).toContainText('同意请假');

      // 待办清空（经标签上下文通知工作台刷新）
      await expect(centerWin.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
      await expect(centerWin.getByTestId('flow-todo-table')).toContainText('暂无待办任务');
      // 切回根标签后继续验证已办
      await centerWin.getByTestId('window-tab-root').click();

      // 我的已办：出现刚处理的任务；「查看详情」打开记录只读详情（已通过、无流程按钮）
      await centerWin.getByTestId('flow-tab-done').click();
      const doneTable = centerWin.getByTestId('flow-done-table');
      await expect(doneTable).toContainText('请假审批');
      await expect(doneTable).toContainText('请假单 / 年假申请');
      await expect(doneTable).toContainText('同意请假');
      await doneTable.getByTestId('flow-done-view-btn').click();
      await expect(detail).toBeVisible();
      await expect(detail.getByTestId('runtime-mode')).toHaveText('查看记录');
      await expect(detail.getByTestId('runtime-flow-status')).toHaveText('已通过');
      await expect(detail.getByTestId('runtime-field-reason')).toBeDisabled();
      await expect(detail.getByTestId('runtime-field-reason')).toHaveValue('年假申请');
      await expect(detail.getByTestId('runtime-field-days').locator('input')).toHaveValue('3');
      await expect(detail.getByTestId('runtime-flow-actions')).toHaveCount(0);

      // 后端记录状态已回写为 approved
      const approvedPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
        list: RecordItem[];
      };
      expect(approvedPage.list[0]).toMatchObject({
        flowStatus: 'approved',
        flowInstanceId: pendingPage.list[0].flowInstanceId,
      });

      // ---------- 4. 申请人：工作台「我发起的」显示已通过 ----------
      await applicantPage.getByTestId('desktop-icon-flow-center').dblclick();
      const applicantCenter = windowFor(applicantPage, 'flow-center');
      await expect(applicantCenter.getByTestId('flow-center-view')).toBeVisible();
      await applicantCenter.getByTestId('flow-tab-started').click();
      const startedTable = applicantCenter.getByTestId('flow-started-table');
      await expect(startedTable).toContainText('请假审批');
      await expect(startedTable).toContainText('请假单 / 年假申请');
      await expect(startedTable.getByTestId('flow-started-status')).toHaveText('已通过');
      await startedTable.getByTestId('flow-started-view-btn').click();
      const applicantDetail = applicantCenter.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
      await expect(applicantDetail).toBeVisible();
      await expect(applicantDetail.getByTestId('runtime-mode')).toHaveText('查看记录');
      await expect(applicantDetail.getByTestId('runtime-flow-status')).toHaveText('已通过');
      await expect(applicantDetail.getByTestId('runtime-field-reason')).toBeDisabled();
      await expect(applicantDetail.getByTestId('runtime-field-reason')).toHaveValue('年假申请');
      await expect(applicantDetail.getByTestId('runtime-field-days').locator('input')).toHaveValue('3');
      // 发起人查看已通过记录：无流程按钮（审批已结束、非待办审批人）
      await expect(applicantDetail.getByTestId('runtime-flow-actions')).toHaveCount(0);
    } finally {
      await applicantContext.close();
      await approverContext?.close();
    }
  });

  test('设计器保存校验：缺失出线 / 按钮名称必填 / 自环拦截 / 不可达节点 / 按钮重名均在保存时命中并提示', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/forms', {
      name: '校验表单',
      tableName: 'e2e_flow_validate',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });

    const designWin = await openCreateDesigner(page);
    await designWin.getByTestId('flow-name-input').fill('校验流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '校验表单');
    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => flowNode(canvas, name);
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], { multiple: true });
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await expect(nodeNamed('审批')).toBeVisible();
    await expect(nodeNamed('结束')).toBeVisible();

    // 1. 缺失出线：开始节点必须有且仅有一条出线
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toContainText('开始节点必须有且仅有一条出线');

    // 2. 审批节点至少需要一条出线
    await connectFlowNodes(designWin, '开始', '审批');
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toContainText('审批节点「审批」至少需要一条出线');

    // 3. 审批出线必须配置审批按钮名称
    await connectFlowNodes(designWin, '审批', '结束');
    await expect(designWin.getByTestId('flow-edge-button-name')).toBeVisible();
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toContainText('必须配置审批按钮名称');
    await fillEdgeButtonName(designWin, '同意');
    await expect(canvas.locator('.lf-edge .lf-element-text', { hasText: '同意' })).toBeVisible();

    // 4. 自环拦截：从审批节点锚点拖回自身，提示不能连接节点自身且不新增连线
    const approvalNodeLoc = nodeNamed('审批');
    await approvalNodeLoc.click();
    const selfAnchor = approvalNodeLoc.locator('.lf-anchor .lf-node-anchor').first();
    await expect(selfAnchor).toBeVisible();
    const selfAnchorBox = (await selfAnchor.boundingBox())!;
    const selfNodeBox = (await approvalNodeLoc.boundingBox())!;
    await page.mouse.move(selfAnchorBox.x + selfAnchorBox.width / 2, selfAnchorBox.y + selfAnchorBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(selfAnchorBox.x + selfAnchorBox.width / 2 + 12, selfAnchorBox.y + selfAnchorBox.height / 2, {
      steps: 3,
    });
    // 落点略向下偏移使最近目标锚点不同于首个源锚点（源锚点与目标锚点同 id 时 LogicFlow 跳过规则计算）
    await page.mouse.move(selfNodeBox.x + selfNodeBox.width / 2, selfNodeBox.y + selfNodeBox.height / 2 + 12, {
      steps: 10,
    });
    await page.waitForTimeout(30);
    await page.mouse.up();
    await expect(designWin.getByTestId('flow-designer-hint')).toContainText('不能连接节点自身');
    await expect(canvas.locator('.lf-edge')).toHaveCount(2);

    // 5. 不可达结束/不可达节点：新增审批2 并连到结束，但开始节点无法到达审批2
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批2')).toBeVisible();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], { multiple: true });
    await connectFlowNodes(designWin, '审批2', '结束');
    await fillEdgeButtonName(designWin, '同意2');
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toContainText('存在从开始节点不可达的节点：审批2');

    // 6. 按钮重名：审批 → 审批2 的出线再填「同意」（与 审批 → 结束 的按钮重名）
    await connectFlowNodes(designWin, '审批', '审批2');
    await fillEdgeButtonName(designWin, '同意');
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toContainText(
      '审批节点「审批」的出线按钮名称重复：同意',
    );

    // 改名后通过校验并保存生效（线上同步显示新按钮名称）
    await fillEdgeButtonName(designWin, '转审批2');
    await expect(canvas.locator('.lf-edge .lf-element-text', { hasText: '转审批2' })).toBeVisible();
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('校验流程');

    const savedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '校验流程')!;
    expect(saved.definition.version).toBe(3);
    const approvalNode = saved.definition.nodes.find((node) => node.type === 'approval' && node.name === '审批')!;
    const outButtons = saved.definition.edges
      .filter((edge) => edge.sourceNodeId === approvalNode.id)
      .map((edge) => edge.button?.name)
      .sort();
    expect(outButtons).toEqual(['同意', '转审批2']);
  });

  test('v3 运行时：多出线审批按钮按目标节点语义流转（通过/回退/退回发起人）、连线抄送生成抄送记录', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(240_000);

    // ---------- 夹具：表单 + 审批人一/二 + 抄送接收人（均授予工作台权限） ----------
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '报销单',
      tableName: 'e2e_flow_v3_runtime',
      fields: [
        { name: 'reason', label: '报销事由', type: 'input', required: true },
        { name: 'days', label: '天数', type: 'number' },
      ],
    })) as { id: number; name: string };
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const centerRole = (await apiPost(request, token, '/api/roles', {
      name: 'v3-center-role',
      menuIds: [flowCenterMenuId],
      buttonIds: [],
    })) as { id: number };
    const approver1 = (await apiPost(request, token, '/api/users', {
      username: 'v3_approver1',
      name: '审批人一',
      password: 'v3_approver1-pass',
      roleIds: [centerRole.id],
    })) as { id: number };
    const approver2 = (await apiPost(request, token, '/api/users', {
      username: 'v3_approver2',
      name: '审批人二',
      password: 'v3_approver2-pass',
      roleIds: [centerRole.id],
    })) as { id: number };
    const ccUser = (await apiPost(request, token, '/api/users', {
      username: 'v3_cc_user',
      name: '抄送接收人',
      password: 'v3_cc_user-pass',
      roleIds: [centerRole.id],
    })) as { id: number };

    // ---------- 1. admin 在设计器中绘制：开始 → 部门审批（审批人一）→ 总监审批（审批人二）→ 结束 ----------
    const designWin = await openCreateDesigner(page);
    await designWin.getByTestId('flow-name-input').fill('多分支报销审批');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '报销单');
    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => flowNode(canvas, name);

    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    // 审批节点一：改名「部门审批」并指定审批人一
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    await fillControl(designWin.getByTestId('flow-node-name-input'), '部门审批');
    await expect(nodeNamed('部门审批')).toBeVisible();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['审批人一'], { multiple: true });
    // 审批节点二：新增后自动选中（默认名「审批」），改名「总监审批」并指定审批人二
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-type="approval"]')).toHaveCount(2);
    await fillControl(designWin.getByTestId('flow-node-name-input'), '总监审批');
    await expect(nodeNamed('总监审批')).toBeVisible();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['审批人二'], { multiple: true });
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 开始 → 部门审批（开始节点出线无按钮配置）
    await connectFlowNodes(designWin, '开始', '部门审批');
    await expect(designWin.getByTestId('flow-edge-button-name')).toHaveCount(0);

    // 部门审批 → 总监审批：按钮「转总监审批」，抄送成员「抄送接收人」
    await connectFlowNodes(designWin, '部门审批', '总监审批');
    await fillEdgeButtonName(designWin, '转总监审批');
    await expect(designWin.getByTestId('flow-edge-cc-type')).toBeVisible();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-edge-cc-user-select'), ['抄送接收人'], {
      multiple: true,
    });

    // 部门审批 → 结束：按钮「直接归档」
    await connectFlowNodes(designWin, '部门审批', '结束');
    await fillEdgeButtonName(designWin, '直接归档');

    // 部门审批 → 开始：按钮「退回修改」（指向开始节点=退回发起人）
    await connectFlowNodes(designWin, '部门审批', '开始');
    await fillEdgeButtonName(designWin, '退回修改');

    // 总监审批 → 结束：按钮「同意」
    await connectFlowNodes(designWin, '总监审批', '结束');
    await fillEdgeButtonName(designWin, '同意');

    // 总监审批 → 部门审批：按钮「退回重审」（指向更早审批节点=回到该节点重新审批）
    await connectFlowNodes(designWin, '总监审批', '部门审批');
    await fillEdgeButtonName(designWin, '退回重审');

    // 画布线上显示全部按钮名称
    for (const label of ['转总监审批', '直接归档', '退回修改', '同意', '退回重审']) {
      await expect(canvas.locator('.lf-edge .lf-element-text', { hasText: label })).toBeVisible();
    }

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('多分支报销审批');

    const savedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '多分支报销审批')!;
    expect(saved.definition.version).toBe(3);
    const nodeByName = new Map(saved.definition.nodes.map((node) => [node.name, node]));
    const startNode = nodeByName.get('开始')!;
    const deptNode = nodeByName.get('部门审批')!;
    const gmNode = nodeByName.get('总监审批')!;
    const endNode = nodeByName.get('结束')!;
    expect(deptNode.approver).toEqual({ type: 'user', userIds: [approver1.id] });
    expect(gmNode.approver).toEqual({ type: 'user', userIds: [approver2.id] });
    const deptOut = saved.definition.edges.filter((edge) => edge.sourceNodeId === deptNode.id);
    expect(deptOut).toHaveLength(3);
    const toGm = deptOut.find((edge) => edge.targetNodeId === gmNode.id)!;
    expect(toGm.button).toEqual({ name: '转总监审批', icon: null, commentEnabled: false });
    expect(toGm.cc).toEqual({ type: 'user', userIds: [ccUser.id] });
    const toEnd = deptOut.find((edge) => edge.targetNodeId === endNode.id)!;
    expect(toEnd.button).toEqual({ name: '直接归档', icon: null, commentEnabled: false });
    expect(toEnd.cc).toBeUndefined();
    const toStart = deptOut.find((edge) => edge.targetNodeId === startNode.id)!;
    expect(toStart.button).toEqual({ name: '退回修改', icon: null, commentEnabled: false });
    expect(toStart.cc).toBeUndefined();
    const gmOut = saved.definition.edges.filter((edge) => edge.sourceNodeId === gmNode.id);
    expect(gmOut.find((edge) => edge.targetNodeId === endNode.id)?.button).toEqual({
      name: '同意',
      icon: null,
      commentEnabled: false,
    });
    expect(gmOut.find((edge) => edge.targetNodeId === deptNode.id)?.button).toEqual({
      name: '退回重审',
      icon: null,
      commentEnabled: false,
    });
    // 连线统一为普通单向箭头：不含旧版 type/condition 字段
    for (const edge of saved.definition.edges) {
      expect(edge.type).toBeUndefined();
    }

    // ---------- 2. 记录 A：提交 → 审批人一「转总监审批」（沿边抄送）→ 审批人二「退回重审」→ 审批人一「直接归档」通过 ----------
    const recordA = await submitRecord(request, token, form.id, { reason: '年假三天', days: 3 });
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const ctxCc = await browser.newContext();
    const page1 = await ctx1.newPage();
    const page2 = await ctx2.newPage();
    const pageCc = await ctxCc.newPage();
    try {
      await loginAs(page1, 'v3_approver1', 'v3_approver1-pass');
      const center1 = await openWorkbench(page1);
      const todo1 = center1.getByTestId('flow-todo-table');
      await expect(todo1).toContainText('多分支报销审批');
      await expect(todo1).toContainText('报销单 / 年假三天');
      const detail1 = await openTodoDetail(center1);
      const actionBtns1 = detail1.getByTestId('runtime-flow-action-btn');
      await expect(actionBtns1).toHaveCount(3);
      const toGmBtn = actionBtns1.filter({ hasText: '转总监审批' });
      await expect(toGmBtn).toContainText('→ 总监审批');
      await expect(toGmBtn).toHaveAttribute('data-target-node-type', 'approval');
      const archiveBtn = actionBtns1.filter({ hasText: '直接归档' });
      await expect(archiveBtn).toContainText('→ 结束');
      await expect(archiveBtn).toHaveAttribute('data-target-node-type', 'end');
      const backStartBtn = actionBtns1.filter({ hasText: '退回修改' });
      await expect(backStartBtn).toContainText('→ 开始');
      await expect(backStartBtn).toHaveAttribute('data-target-node-type', 'start');
      await expect(backStartBtn).toHaveClass(/el-button--danger/);

      await toGmBtn.click();
      await expect(detail1.getByTestId('runtime-save-success')).toContainText('审批已提交');
      // 出线审批按钮消失；下一节点尚无处理记录，按能力字段出现「撤回审批」（#107）
      await expect(detail1.getByTestId('runtime-flow-action-btn')).toHaveCount(0);
      await expect(detail1.getByTestId('runtime-flow-withdraw-approve-btn')).toHaveCount(1);
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // 沿边抄送：抄送接收人收到抄送记录（节点名称取连线起点节点「部门审批」）
      interface CcBody {
        list: Array<{ instanceId: number; flowName: string; recordTitle: string; nodeName: string }>;
      }
      const ccToken = await loginToken(request, 'v3_cc_user', 'v3_cc_user-pass');
      const ccList = (await apiGet(request, ccToken, '/api/flow-center/cc')) as CcBody;
      expect(ccList.list).toHaveLength(1);
      expect(ccList.list[0]).toMatchObject({
        instanceId: recordA.instanceId,
        flowName: '多分支报销审批',
        recordTitle: '年假三天',
        nodeName: '部门审批',
      });

      // 审批人二：两个出线按钮（同意→结束；退回重审→部门审批），点击「退回重审」回到更早审批节点
      await loginAs(page2, 'v3_approver2', 'v3_approver2-pass');
      const center2 = await openWorkbench(page2);
      await expect(center2.getByTestId('flow-todo-table')).toContainText('报销单 / 年假三天');
      const detail2 = await openTodoDetail(center2);
      const actionBtns2 = detail2.getByTestId('runtime-flow-action-btn');
      await expect(actionBtns2).toHaveCount(2);
      await expect(actionBtns2.filter({ hasText: '退回重审' })).toContainText('→ 部门审批');
      await expect(actionBtns2.filter({ hasText: '同意' })).toHaveAttribute('data-target-node-type', 'end');
      await actionBtns2.filter({ hasText: '退回重审' }).click();
      await expect(detail2.getByTestId('runtime-save-success')).toContainText('审批已提交');
      await expect(detail2.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(center2.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // 审批人一重新收到待办：关闭旧详情子标签并刷新工作台根标签列表（窗口刷新不再清空子标签），点击「直接归档」沿出线到结束节点
      await closeWindowChildTabs(center1);
      await center1.getByTestId('window-refresh').click();
      await expect(center1.getByTestId('flow-center-view')).toBeVisible();
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
      const againDetail1 = await openTodoDetail(center1);
      await againDetail1.getByTestId('runtime-flow-action-btn').filter({ hasText: '直接归档' }).click();
      await expect(againDetail1.getByTestId('runtime-save-success')).toContainText('审批已通过');
      await expect(againDetail1.getByTestId('runtime-flow-actions')).toHaveCount(0);
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      interface DetailBody {
        instance: { status: string };
        progress: Array<{ nodeId: string; nodeName: string; nodeType: string; status: string }>;
        history: Array<{
          action: string;
          buttonLabel: string | null;
          targetNodeId: string | null;
          targetNodeName: string | null;
        }>;
        actionButtons: unknown[];
        rejectButtons: unknown[];
        rejectTargets: unknown[];
      }
      const detailA = (await apiGet(request, token, `/api/flow-center/instances/${recordA.instanceId}`)) as DetailBody;
      expect(detailA.instance.status).toBe('approved');
      expect(detailA.history.map((item) => item.buttonLabel)).toEqual(['转总监审批', '退回重审', '直接归档']);
      expect(detailA.history[0]).toMatchObject({ action: 'approve' });
      expect(detailA.history[1]).toMatchObject({
        action: 'reject',
        targetNodeId: deptNode.id,
        targetNodeName: '部门审批',
      });
      expect(detailA.history[2]).toMatchObject({ action: 'approve' });
      expect(detailA.actionButtons).toEqual([]);
      expect(detailA.rejectButtons).toEqual([]);
      expect(detailA.rejectTargets).toEqual([]);
      // 活动路径进度（回到更早节点后路径回退截断）：开始 → 部门审批 → 结束，全部已完成
      expect(detailA.progress.map((item) => item.nodeName)).toEqual(['开始', '部门审批', '结束']);
      expect(detailA.progress.every((item) => item.status === 'done')).toBe(true);

      // 抄送人：工作台「抄送我的」可见记录并只读查看详情（无审批处理面板）
      await loginAs(pageCc, 'v3_cc_user', 'v3_cc_user-pass');
      const ccCenter = await openWorkbench(pageCc);
      await expect(ccCenter.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
      await expect(ccCenter.getByTestId('flow-tab-cc')).toContainText('抄送我的（1）');
      await ccCenter.getByTestId('flow-tab-cc').click();
      const ccTable = ccCenter.getByTestId('flow-cc-table');
      await expect(ccTable).toContainText('多分支报销审批');
      await expect(ccTable).toContainText('报销单 / 年假三天');
      await expect(ccTable).toContainText('部门审批');
      await ccTable.getByTestId('flow-cc-view-btn').click();
      const ccDetail = ccCenter.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
      await expect(ccDetail).toBeVisible();
      await expect(ccDetail.getByTestId('runtime-mode')).toHaveText('查看记录');
      await expect(ccDetail.getByTestId('runtime-flow-status')).toHaveText('已通过');
      await expect(ccDetail.getByTestId('runtime-field-reason')).toBeDisabled();
      // 抄送人只读查看：无任何流程按钮
      await expect(ccDetail.getByTestId('runtime-flow-actions')).toHaveCount(0);

      // ---------- 3. 记录 B：审批人一点击「退回修改」→ 指向开始节点，实例与记录 rejected ----------
      const recordB = await submitRecord(request, token, form.id, { reason: '病假一天', days: 1 });
      await closeWindowChildTabs(center1);
      await center1.getByTestId('window-refresh').click();
      await expect(center1.getByTestId('flow-center-view')).toBeVisible();
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
      const detailPaneB = await openTodoDetail(center1);
      const startTargetBtn = detailPaneB.getByTestId('runtime-flow-action-btn').filter({ hasText: '退回修改' });
      await expect(startTargetBtn).toHaveAttribute('data-target-node-type', 'start');
      await expect(startTargetBtn).toHaveAttribute('data-target-node-id', startNode.id);
      await startTargetBtn.click();
      await expect(detailPaneB.getByTestId('runtime-save-success')).toContainText('已退回发起人');
      await expect(detailPaneB.getByTestId('runtime-flow-actions')).toHaveCount(0);

      const detailB = (await apiGet(request, token, `/api/flow-center/instances/${recordB.instanceId}`)) as DetailBody;
      expect(detailB.instance.status).toBe('rejected');
      expect(detailB.history).toHaveLength(1);
      expect(detailB.history[0]).toMatchObject({
        action: 'reject',
        buttonLabel: '退回修改',
        targetNodeId: startNode.id,
        targetNodeName: '开始',
      });
    } finally {
      await ctx1.close();
      await ctx2.close();
      await ctxCc.close();
    }
  });

  test('旧流程定义：列表标记需重新设计，打开设计器给出重设计提示且不载入旧定义', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token, adminId } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '旧版流程表单',
      tableName: 'e2e_flow_legacy_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '旧版流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    })) as { id: number };

    // 模拟服务端返回的旧定义条目（旧定义由服务端按 legacy/legacyMessage 标记；含退回线等旧 DSL 特征）
    const legacyDefinition = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: [adminId] },
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', type: 'return' },
      ],
    };
    const legacyPattern = /\/api\/flows\?/;
    await page.route(legacyPattern, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const list = body?.data?.list;
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item.id === flow.id) {
            item.definition = legacyDefinition;
            item.legacy = true;
            item.legacyMessage =
              '流程定义已升级：不再支持抄送节点、条件分支节点与退回线，请按新模型重新设计流程（节点仅保留开始/审批/结束，连线即审批按钮）';
          }
        }
      }
      await route.fulfill({ response, json: body });
    });

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    const table = designWin.getByTestId('flow-table');
    const row = table.locator('.el-table__row').filter({ hasText: '旧版流程' });
    await expect(row.getByTestId('flow-legacy-tag')).toContainText('需重新设计');

    // 编辑旧定义：设计器顶部提示按新模型重新设计，画布不载入旧节点/连线
    await row.getByTestId('flow-edit-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    const legacyAlert = designWin.getByTestId('flow-legacy-alert');
    await expect(legacyAlert).toBeVisible();
    await expect(legacyAlert).toContainText('重新设计');
    const canvas = designWin.getByTestId('flow-canvas');
    await expect(canvas.locator('[data-testid="flow-node"]')).toHaveCount(0);
    await expect(canvas.locator('.lf-edge')).toHaveCount(0);
    await page.unroute(legacyPattern);
  });

  test('流程设计器关闭路径（返回列表 / 窗口关闭 / 保存后返回）不报错且窗口正常关闭', async ({ page, request }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      // 忽略预览服务器对浏览器自动请求 /favicon.ico 的 404 资源提示（非脚本错误）
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        consoleErrors.push(message.text());
      }
    });

    // 夹具：绑定表单
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/forms', {
      name: '流程关闭表单',
      tableName: 'e2e_flow_close_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-flow-design').dblclick();
    let designWin = windowFor(page, 'flow-design');
    await expect(designWin).toBeVisible();
    await expect(designWin.getByTestId('flow-table')).toBeVisible();

    // 1. 返回列表：设计器卸载无报错
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(designWin.getByTestId('flow-canvas')).toBeVisible();
    await designWin.getByTestId('flow-cancel-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toBeVisible();

    // 2. 窗口关闭按钮：卸载无报错、窗口正常关闭
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 3. 保存后返回：设计器卸载无报错，列表出现新流程；随后关闭窗口
    await page.getByTestId('desktop-icon-flow-design').dblclick();
    designWin = windowFor(page, 'flow-design');
    await expect(designWin.getByTestId('flow-table')).toBeVisible();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('关闭路径流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '流程关闭表单');

    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => flowNode(canvas, name);
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await expect(nodeNamed('审批')).toBeVisible();
    await expect(nodeNamed('结束')).toBeVisible();
    // 审批节点指定审批人（内置超管），满足后端保存校验
    await nodeNamed('审批').click();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], { multiple: true });
    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '结束');
    await fillEdgeButtonName(designWin, '同意');

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-designer')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('关闭路径流程');

    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 全流程无页面异常与 console 错误（含 LogicFlow destroy 抛出的 clearThemeMode TypeError）
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
