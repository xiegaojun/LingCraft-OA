import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  connectFlowNodes,
  fillEdgeButtonName,
  flowNode,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openFlowDesignWindow,
  pickFrom,
  windowFor,
} from '../helpers';

/** 流程按钮用例后清理测试数据：用户 → 角色 → 菜单 → 视图 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

/** 多选下拉：点开后点选可见选项（多选不自动收起），再按 Esc 收起下拉（el-select-v2 过滤词非空需两次 Esc） */
async function pickMultiOption(page: Page, trigger: Locator, optionText: string | RegExp): Promise<void> {
  await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
  await trigger.click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
  for (let attempt = 0; attempt < 3 && (await page.locator('.el-select-dropdown:visible').count()) > 0; attempt += 1) {
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
}

async function createUser(
  request: APIRequestContext,
  token: string,
  username: string,
  name: string,
  roleIds: number[] = [],
): Promise<{ id: number }> {
  return (await apiPost(request, token, '/api/users', {
    username,
    name,
    password: `${username}-pass`,
    roleIds,
  })) as { id: number };
}

/** 打开审批人工作台：最大化窗口并等待待办表格出现 */
async function openFlowCenter(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-flow-center').dblclick();
  const center = windowFor(page, 'flow-center');
  await expect(center.getByTestId('flow-center-view')).toBeVisible();
  await center.getByTestId('window-maximize').click();
  await expect(center.getByTestId('flow-todo-table')).toBeVisible();
  return center;
}

/** 在流程中心待办列表点击「处理」打开流程详情抽屉（可审批） */
async function openTodoDrawer(center: Locator): Promise<Locator> {
  const todoTable = center.getByTestId('flow-todo-table');
  await expect(todoTable.getByTestId('flow-todo-handle-btn').first()).toBeVisible();
  await todoTable.getByTestId('flow-todo-handle-btn').first().click();
  const drawer = center.page().getByTestId('flow-detail');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('flow-approve-panel')).toBeVisible();
  return drawer;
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
  definition: {
    version: number;
    nodes: Array<{ id: string; type: string; name: string }>;
    edges: Array<{
      id: string;
      sourceNodeId: string;
      targetNodeId: string;
      type?: string;
      button?: { name: string; icon?: string | null } | null;
      cc?: { type: string; userIds?: number[]; roleIds?: number[] } | null;
    }>;
  };
}

test.describe('流程按钮 v3：设计器出线按钮/抄送配置与待办按钮组流转（Seam B）', () => {
  test('流程列表名称/数据源筛选与重置；新建/编辑自动最大化；设计器编辑出线按钮（名称/图标）与抄送并保存生效', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const approver1 = await createUser(request, token, 'btn_design_approver1', '审批人一');
    await createUser(request, token, 'btn_design_approver2', '审批人二');
    const ccUser = await createUser(request, token, 'btn_design_cc', '抄送接收人');
    const ccRole = (await apiPost(request, token, '/api/roles', {
      name: '抄送角色',
      menuIds: [],
      buttonIds: [],
    })) as { id: number };
    const formA = (await apiPost(request, token, '/api/forms', {
      name: '分支表单',
      tableName: 'e2e_flow_btn_a',
      fields: [{ name: 'reason', label: '事由', type: 'input', required: true }],
    })) as { id: number };
    const formB = (await apiPost(request, token, '/api/forms', {
      name: '其他表单',
      tableName: 'e2e_flow_btn_b',
      fields: [{ name: 'reason', label: '事由', type: 'input' }],
    })) as { id: number };
    const singleDefinition = (userId: number) => ({
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '审批',
          x: 280,
          y: 160,
          approver: { type: 'user', userIds: [userId] },
        },
        { id: 'end', type: 'end', name: '结束', x: 520, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
      ],
    });
    await apiPost(request, token, '/api/flows', {
      name: '列表筛选流程A',
      formId: formA.id,
      definition: singleDefinition(approver1.id),
    });
    await apiPost(request, token, '/api/flows', {
      name: '列表筛选流程B',
      formId: formB.id,
      definition: singleDefinition(approver1.id),
    });

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await expect(designWin).toHaveAttribute('data-maximized', 'false');

    // 列表：名称搜索 / 数据源筛选 / 重置
    const table = designWin.getByTestId('flow-table');
    await expect(table).toContainText('列表筛选流程A');
    await expect(table).toContainText('列表筛选流程B');
    await designWin.getByTestId('flow-search-input').fill('流程A');
    await designWin.getByTestId('flow-search-btn').click();
    await expect(table).toContainText('列表筛选流程A');
    await expect(table).not.toContainText('列表筛选流程B');
    await designWin.getByTestId('flow-reset-btn').click();
    await expect(table).toContainText('列表筛选流程B');
    await pickFrom(page, designWin.getByTestId('flow-filter-source'), '分支表单');
    await expect(table).toContainText('列表筛选流程A');
    await expect(table).not.toContainText('列表筛选流程B');
    await designWin.getByTestId('flow-reset-btn').click();
    await expect(table).toContainText('列表筛选流程B');

    // 编辑：点击「编辑」进入设计器自动最大化；载入 v3 定义（线上显示按钮名称）；返回列表后还原
    const rowA = table.locator('.el-table__row').filter({ hasText: '列表筛选流程A' });
    await rowA.getByTestId('flow-edit-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
    const editCanvas = designWin.getByTestId('flow-canvas');
    await expect(flowNode(editCanvas, '开始')).toBeVisible();
    await expect(flowNode(editCanvas, '审批')).toBeVisible();
    await expect(flowNode(editCanvas, '结束')).toBeVisible();
    await expect(editCanvas.locator('.lf-edge .lf-element-text', { hasText: '同意' })).toBeVisible();
    await designWin.getByTestId('flow-cancel-btn').click();
    await expect(designWin.getByTestId('flow-table')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin).toHaveAttribute('data-maximized', 'false');

    // 新建：点击「新增流程」进入设计器窗口同样自动最大化
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
    await designWin.getByTestId('flow-name-input').fill('按钮分支审批');

    // 设计器数据源表单选择可搜索（filterable）：输入关键字过滤出目标表单
    const formSelect = designWin.getByTestId('flow-form-select');
    await formSelect.click();
    await formSelect.locator('input').fill('分支');
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: '分支表单' })).toHaveCount(1);
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: '其他表单' })).toHaveCount(0);
    await page.locator('.el-select-dropdown__item:visible', { hasText: '分支表单' }).first().click();

    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => flowNode(canvas, name);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    await pickMultiOption(page, designWin.getByTestId('flow-approver-select'), '审批人一');
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批2')).toBeVisible();
    await pickMultiOption(page, designWin.getByTestId('flow-approver-select'), '审批人二');
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 出线 1：开始 → 审批（开始节点出线无按钮配置）
    await connectFlowNodes(designWin, '开始', '审批');
    await expect(designWin.getByTestId('flow-edge-button-name')).toHaveCount(0);

    // 出线 2：审批 → 审批2（按钮「转总监审批」+ 图标 Star + 抄送成员「抄送接收人」）
    await connectFlowNodes(designWin, '审批', '审批2');
    await fillEdgeButtonName(designWin, '转总监审批');
    await designWin.getByTestId('flow-edge-button-icon-element-trigger').click();
    await expect(page.getByTestId('flow-edge-button-icon-element-panel')).toBeVisible();
    await page.getByTestId('element-icon-option-Star').click();
    await expect(designWin.getByTestId('flow-edge-button-icon-element-trigger')).toContainText('Star');
    await pickMultiOption(page, designWin.getByTestId('flow-edge-cc-user-select'), '抄送接收人');

    // 出线 3：审批 → 结束（按钮「直接归档」）
    await connectFlowNodes(designWin, '审批', '结束');
    await fillEdgeButtonName(designWin, '直接归档');

    // 出线 4：审批2 → 结束（按钮「同意」）
    await connectFlowNodes(designWin, '审批2', '结束');
    await fillEdgeButtonName(designWin, '同意');

    // 出线 5：审批2 → 审批（按钮「退回部门」+ 抄送角色「抄送角色」）
    await connectFlowNodes(designWin, '审批2', '审批');
    await fillEdgeButtonName(designWin, '退回部门');
    await pickFrom(page, designWin.getByTestId('flow-edge-cc-type'), '指定角色');
    await pickMultiOption(page, designWin.getByTestId('flow-edge-cc-role-select'), '抄送角色');

    // 出线 6：审批2 → 开始（按钮「退回发起人」；指向开始节点=退回发起人）
    await connectFlowNodes(designWin, '审批2', '开始');
    await fillEdgeButtonName(designWin, '退回发起人');

    // 画布线上显示各审批按钮名称
    for (const label of ['转总监审批', '直接归档', '同意', '退回部门', '退回发起人']) {
      await expect(canvas.locator('.lf-edge .lf-element-text', { hasText: label })).toBeVisible();
    }

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('按钮分支审批');

    const savedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '按钮分支审批')!;
    expect(saved.definition.version).toBe(3);
    const nodeByName = new Map(saved.definition.nodes.map((node) => [node.name, node]));
    const startNode = nodeByName.get('开始')!;
    const approve1 = nodeByName.get('审批')!;
    const approve2 = nodeByName.get('审批2')!;
    const endNode = nodeByName.get('结束')!;
    const outEdgesOf = (nodeId: string) => saved.definition.edges.filter((edge) => edge.sourceNodeId === nodeId);
    const approve1Out = outEdgesOf(approve1.id);
    expect(approve1Out).toHaveLength(2);
    const toApprove2 = approve1Out.find((edge) => edge.targetNodeId === approve2.id)!;
    expect(toApprove2.button).toEqual({ name: '转总监审批', icon: 'Star' });
    expect(toApprove2.cc).toEqual({ type: 'user', userIds: [ccUser.id] });
    const toEnd = approve1Out.find((edge) => edge.targetNodeId === endNode.id)!;
    expect(toEnd.button).toEqual({ name: '直接归档', icon: null });
    expect(toEnd.cc).toBeUndefined();
    const approve2Out = outEdgesOf(approve2.id);
    expect(approve2Out).toHaveLength(3);
    expect(approve2Out.find((edge) => edge.targetNodeId === endNode.id)?.button).toEqual({
      name: '同意',
      icon: null,
    });
    const backDept = approve2Out.find((edge) => edge.targetNodeId === approve1.id)!;
    expect(backDept.button).toEqual({ name: '退回部门', icon: null });
    expect(backDept.cc).toEqual({ type: 'role', roleIds: [ccRole.id] });
    const backStart = approve2Out.find((edge) => edge.targetNodeId === startNode.id)!;
    expect(backStart.button).toEqual({ name: '退回发起人', icon: null });
    expect(backStart.cc).toBeUndefined();
    // 开始节点出线无按钮配置（审批按钮仅由审批节点出线定义）
    const startOut = saved.definition.edges.find((edge) => edge.sourceNodeId === startNode.id)!;
    expect(startOut.button).toBeUndefined();
    for (const edge of saved.definition.edges) {
      expect(edge.type).toBeUndefined();
    }
  });

  test('待办按钮组（v3）：多出线审批按钮沿对应出线流转（通过/回退/退回发起人），历史记录按钮名称与目标', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const centerRole = (await apiPost(request, token, '/api/roles', {
      name: 'branch-center-role',
      menuIds: [flowCenterMenuId],
      buttonIds: [],
    })) as { id: number };
    const form = (await apiPost(request, token, '/api/forms', {
      name: '按钮分支单',
      tableName: 'e2e_flow_btn_runtime',
      fields: [{ name: 'reason', label: '请假事由', type: 'input', required: true }],
    })) as { id: number };
    const approver1 = await createUser(request, token, 'branch_approver1', '分支审批人一', [centerRole.id]);
    const approver2 = await createUser(request, token, 'branch_approver2', '分支审批人二', [centerRole.id]);
    const ccUser = await createUser(request, token, 'branch_cc_user', '分支抄送人', [centerRole.id]);
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '按钮分支审批',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
          {
            id: 'dept',
            type: 'approval',
            name: '部门审批',
            x: 280,
            y: 160,
            approver: { type: 'user', userIds: [approver1.id] },
          },
          {
            id: 'gm',
            type: 'approval',
            name: '总监审批',
            x: 520,
            y: 160,
            approver: { type: 'user', userIds: [approver2.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'dept' },
          {
            id: 'e_to_gm',
            sourceNodeId: 'dept',
            targetNodeId: 'gm',
            button: { name: '转总监审批' },
            cc: { type: 'user', userIds: [ccUser.id] },
          },
          {
            id: 'e_archive',
            sourceNodeId: 'dept',
            targetNodeId: 'end',
            button: { name: '直接归档' },
          },
          {
            id: 'e_to_start',
            sourceNodeId: 'dept',
            targetNodeId: 'start',
            button: { name: '驳回重填' },
          },
          { id: 'e_end', sourceNodeId: 'gm', targetNodeId: 'end', button: { name: '同意' } },
          {
            id: 'r_back',
            sourceNodeId: 'gm',
            targetNodeId: 'dept',
            button: { name: '退回修改' },
          },
        ],
      },
    })) as { id: number };
    expect(flow.id).toBeGreaterThan(0);
    const recordA = await submitRecord(request, token, form.id, { reason: '年假三天' });

    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const page1 = await ctx1.newPage();
    const page2 = await ctx2.newPage();
    try {
      // ---------- 审批人一：待办显示三个审批按钮（指向审批节点/结束/开始），点击「转总监审批」流转 ----------
      await loginAs(page1, 'branch_approver1', 'branch_approver1-pass');
      const center1 = await openFlowCenter(page1);
      const drawer1 = await openTodoDrawer(center1);
      const actionBtns = drawer1.getByTestId('flow-action-btn');
      await expect(actionBtns).toHaveCount(3);
      await expect(actionBtns.filter({ hasText: '转总监审批' })).toContainText('→ 总监审批');
      await expect(actionBtns.filter({ hasText: '直接归档' })).toContainText('→ 结束');
      await expect(actionBtns.filter({ hasText: '驳回重填' })).toContainText('→ 开始');
      await expect(actionBtns.filter({ hasText: '驳回重填' })).toHaveAttribute('data-target-node-type', 'start');
      await expect(drawer1.getByTestId('flow-reject-buttons')).toHaveCount(0);
      await drawer1.getByTestId('flow-approve-comment').fill('请总监审批');
      await actionBtns.filter({ hasText: '转总监审批' }).click();
      await expect(drawer1).toBeHidden();
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // 沿边抄送生成抄送记录（节点名称取连线起点节点）
      interface CcBody {
        list: Array<{ instanceId: number; flowName: string; recordTitle: string; nodeName: string }>;
      }
      const ccToken = await loginToken(request, 'branch_cc_user', 'branch_cc_user-pass');
      const ccList = (await apiGet(request, ccToken, '/api/flow-center/cc')) as CcBody;
      expect(ccList.list).toHaveLength(1);
      expect(ccList.list[0]).toMatchObject({
        instanceId: recordA.instanceId,
        flowName: '按钮分支审批',
        recordTitle: '年假三天',
        nodeName: '部门审批',
      });

      // ---------- 审批人二：两个按钮（同意→结束；退回修改→部门审批），点击「退回修改」回到部门审批 ----------
      await loginAs(page2, 'branch_approver2', 'branch_approver2-pass');
      const center2 = await openFlowCenter(page2);
      const drawer2 = await openTodoDrawer(center2);
      const actionBtns2 = drawer2.getByTestId('flow-action-btn');
      await expect(actionBtns2).toHaveCount(2);
      await expect(actionBtns2.filter({ hasText: '退回修改' })).toContainText('→ 部门审批');
      await expect(actionBtns2.filter({ hasText: '驳回重填' })).toHaveCount(0);
      await drawer2.getByTestId('flow-approve-comment').fill('补充证明材料');
      await actionBtns2.filter({ hasText: '退回修改' }).click();
      await expect(drawer2).toBeHidden();
      await expect(center2.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // ---------- 审批人一：重新收到待办，再次点击「直接归档」直通结束节点 ----------
      await center1.getByTestId('window-refresh').click();
      await expect(center1.getByTestId('flow-center-view')).toBeVisible();
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
      const againDrawer1 = await openTodoDrawer(center1);
      await againDrawer1.getByTestId('flow-action-btn').filter({ hasText: '直接归档' }).click();
      await expect(againDrawer1).toBeHidden();
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      interface DetailBody {
        instance: { status: string };
        history: Array<{
          action: string;
          buttonLabel: string | null;
          targetNodeId: string | null;
          targetNodeName: string | null;
        }>;
        actionButtons: unknown[];
        rejectButtons: unknown[];
      }
      const detailA = (await apiGet(request, token, `/api/flow-center/instances/${recordA.instanceId}`)) as DetailBody;
      expect(detailA.instance.status).toBe('approved');
      expect(detailA.history.map((item) => item.buttonLabel)).toEqual(['转总监审批', '退回修改', '直接归档']);
      expect(detailA.history[0].action).toBe('approve');
      expect(detailA.history[1]).toMatchObject({
        action: 'reject',
        targetNodeId: 'dept',
        targetNodeName: '部门审批',
      });
      expect(detailA.history[2].action).toBe('approve');
      expect(detailA.actionButtons).toEqual([]);
      expect(detailA.rejectButtons).toEqual([]);

      // ---------- 另一条记录：审批人一点击「驳回重填」指向开始节点，实例 rejected ----------
      const recordB = await submitRecord(request, token, form.id, { reason: '病假一天' });
      await center1.getByTestId('window-refresh').click();
      await expect(center1.getByTestId('flow-center-view')).toBeVisible();
      const drawerB = await openTodoDrawer(center1);
      const startTargetBtn = drawerB.locator('[data-testid="flow-action-btn"][data-target-node-id="start"]');
      await expect(startTargetBtn).toContainText('驳回重填');
      await drawerB.getByTestId('flow-approve-comment').fill('重新填写');
      await startTargetBtn.click();
      await expect(drawerB).toBeHidden();
      const detailB = (await apiGet(request, token, `/api/flow-center/instances/${recordB.instanceId}`)) as DetailBody;
      expect(detailB.instance.status).toBe('rejected');
      expect(detailB.history).toHaveLength(1);
      expect(detailB.history[0]).toMatchObject({
        action: 'reject',
        buttonLabel: '驳回重填',
        targetNodeId: 'start',
        targetNodeName: '开始',
      });
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });
});
