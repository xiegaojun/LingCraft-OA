import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  connectFlowNodes,
  fillControl,
  flowNode,
  loginAs,
  loginAsAdmin,
  openFlowDesignWindow,
  pickFrom,
  windowFor,
} from '../helpers';

/** 流程按钮用例后清理测试数据：用户 → 角色 → 菜单 → 视图 → 流程 → 软删表单 → 自定义按钮 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    menus: true,
    views: true,
    flows: true,
    forms: true,
    buttons: true,
  });
});

interface ButtonBody {
  id: number;
  name: string;
  code: string;
  icon: string;
  category: string;
}

async function createFlowButton(
  request: APIRequestContext,
  token: string,
  payload: { name: string; code: string; icon?: string },
): Promise<ButtonBody> {
  return (await apiPost(request, token, '/api/buttons', {
    name: payload.name,
    code: payload.code,
    icon: payload.icon ?? 'FolderChecked',
    category: 'flow',
    position: 'flowAction',
    visible: true,
    type: 'custom',
    sort: 500,
  })) as ButtonBody;
}

async function createFormAndMenu(
  request: APIRequestContext,
  token: string,
  options: { formName: string; tableName: string; menuName: string },
): Promise<{ form: { id: number; name: string }; menu: { id: number } }> {
  const form = (await apiPost(request, token, '/api/forms', {
    name: options.formName,
    tableName: options.tableName,
    fields: [{ name: 'reason', label: '请假事由', type: 'input', required: true }],
  })) as { id: number; name: string };
  const menu = (await apiPost(request, token, '/api/menus', {
    name: options.menuName,
    icon: '📝',
    sort: 200,
    contentType: 'form',
    target: form.id,
  })) as { id: number };
  return { form, menu };
}

async function createApprover(
  request: APIRequestContext,
  token: string,
  flowCenterMenuId: number | null,
  username: string,
  name: string,
): Promise<{ id: number }> {
  const user = (await apiPost(request, token, '/api/users', {
    username,
    name,
    password: `${username}-pass`,
    roleIds: [],
  })) as { id: number };
  if (flowCenterMenuId === null) {
    return user;
  }
  const role = (await apiPost(request, token, '/api/roles', {
    name: `${username}-role`,
    menuIds: [flowCenterMenuId],
    buttonIds: [],
  })) as { id: number };
  await apiPut(request, token, `/api/users/${user.id}`, { roleIds: [role.id] });
  return user;
}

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

/** 打开审批人流程中心：最大化窗口并等待待办表格出现 */
async function openFlowCenter(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-flow-center').dblclick();
  const center = windowFor(page, 'flow-center');
  await expect(center.getByTestId('flow-center-view')).toBeVisible();
  await center.getByTestId('window-maximize').click();
  await expect(center.getByTestId('flow-todo-table')).toBeVisible();
  return center;
}

/** 在流程中心待办列表中点击「处理」打开详情抽屉 */
async function openTodoDrawer(center: Locator): Promise<Locator> {
  const todoTable = center.getByTestId('flow-todo-table');
  await expect(todoTable.getByTestId('flow-todo-handle-btn').first()).toBeVisible();
  await todoTable.getByTestId('flow-todo-handle-btn').first().click();
  const drawer = center.page().getByTestId('flow-detail');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('flow-approve-panel')).toBeVisible();
  return drawer;
}

test.describe('流程按钮化：设计器按钮配置、列表筛选/自动最大化与待办按钮组（Seam B）', () => {
  test('流程列表名称/数据源筛选与重置；新建/编辑自动最大化；设计器配置出线按钮（改名/图标）与退回按钮并保存', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const flowButtons = (await apiGet(request, token, '/api/buttons/catalog')) as { buttons: ButtonBody[] };
    const approveButton = flowButtons.buttons.find((button) => button.code === 'action:approve')!;
    const rejectButton = flowButtons.buttons.find((button) => button.code === 'action:reject')!;
    const archiveButton = await createFlowButton(request, token, {
      name: '直接归档',
      code: 'flow:archive:e2e',
      icon: 'FolderChecked',
    });
    const formA = await createFormAndMenu(request, token, {
      formName: '按钮分支表单',
      tableName: 'e2e_flow_btn_a',
      menuName: '按钮分支申请',
    });
    const formB = (await apiPost(request, token, '/api/forms', {
      name: '其他表单',
      tableName: 'e2e_flow_btn_b',
      fields: [{ name: 'reason', label: '事由', type: 'input' }],
    })) as { id: number };
    const approver1 = await createApprover(request, token, null, 'btn_approver1', '审批人一');
    const approver2 = await createApprover(request, token, null, 'btn_approver2', '审批人二');
    const singleDefinition = (userId: number) => ({
      version: 1,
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
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
      ],
    });
    await apiPost(request, token, '/api/flows', {
      name: '列表筛选流程A',
      formId: formA.form.id,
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
    await pickFrom(page, designWin.getByTestId('flow-filter-source'), '按钮分支表单');
    await expect(table).toContainText('列表筛选流程A');
    await expect(table).not.toContainText('列表筛选流程B');
    await designWin.getByTestId('flow-reset-btn').click();
    await expect(table).toContainText('列表筛选流程B');

    // 编辑：点击「编辑」进入设计器窗口自动最大化；返回列表后还原
    const rowA = table.locator('.el-table__row').filter({ hasText: '列表筛选流程A' });
    await rowA.getByTestId('flow-edit-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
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
    await formSelect.locator('input').fill('按钮分支');
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: '按钮分支表单' })).toHaveCount(1);
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: '其他表单' })).toHaveCount(0);
    await page.locator('.el-select-dropdown__item:visible', { hasText: '按钮分支表单' }).first().click();

    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => flowNode(canvas, name);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人一' }).first().click();
    await page.keyboard.press('Escape');
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批2')).toBeVisible();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人二' }).first().click();
    await page.keyboard.press('Escape');
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 普通出线：开始 → 审批；审批 → 审批2（绑定同意按钮并改名为「转总监审批」）
    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '审批2');
    const buttonSelect = designWin.getByTestId('flow-edge-button-select');
    await expect(buttonSelect).toBeVisible();
    await pickFrom(page, buttonSelect, /同意/);
    await fillControl(designWin.getByTestId('flow-edge-button-label'), '转总监审批');
    // 审批 → 结束（绑定自定义「直接归档」按钮，并自定义图标 Star）
    await connectFlowNodes(designWin, '审批', '结束');
    await expect(designWin.getByTestId('flow-edge-button-select')).toBeVisible();
    await pickFrom(page, designWin.getByTestId('flow-edge-button-select'), /直接归档/);
    await designWin.getByTestId('flow-edge-button-custom-icon').click();
    await designWin.getByTestId('flow-edge-button-icon-element-trigger').click();
    await page.getByTestId('element-icon-option-Star').click();
    // 审批2 → 结束（单出线保持默认「同意」按钮）
    await connectFlowNodes(designWin, '审批2', '结束');

    // 退回线：审批2 → 审批（绑定驳回按钮并改名「退回部门」）；审批2 → 开始（绑定驳回按钮，保持目录名称）
    await connectFlowNodes(designWin, '审批2', '审批', 'return');
    await expect(designWin.getByTestId('flow-return-edge-tip')).toBeVisible();
    await pickFrom(page, designWin.getByTestId('flow-edge-button-select'), /驳回/);
    await fillControl(designWin.getByTestId('flow-edge-button-label'), '退回部门');
    await connectFlowNodes(designWin, '审批2', '开始', 'return');
    await expect(designWin.getByTestId('flow-edge-button-select')).toBeVisible();
    await pickFrom(page, designWin.getByTestId('flow-edge-button-select'), /驳回/);

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('按钮分支审批');

    interface SavedFlow {
      id: number;
      name: string;
      definition: {
        nodes: Array<{ id: string; type: string; name: string }>;
        edges: Array<{
          id: string;
          sourceNodeId: string;
          targetNodeId: string;
          type?: string;
          button?: { buttonId: number | null; label: string | null; icon: string | null; visible: boolean };
        }>;
      };
    }
    const savedFlows = await apiGetList<SavedFlow>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '按钮分支审批')!;
    const nodeByName = new Map(saved.definition.nodes.map((node) => [node.name, node]));
    const approve1 = nodeByName.get('审批')!;
    const approve2 = nodeByName.get('审批2')!;
    const endNode = nodeByName.get('结束')!;
    const startNode = nodeByName.get('开始')!;
    const outEdges = saved.definition.edges.filter((edge) => edge.sourceNodeId === approve1.id && edge.type !== 'return');
    expect(outEdges).toHaveLength(2);
    expect(outEdges.find((edge) => edge.targetNodeId === approve2.id)?.button).toEqual({
      buttonId: approveButton.id,
      label: '转总监审批',
      icon: null,
      visible: true,
    });
    expect(outEdges.find((edge) => edge.targetNodeId === endNode.id)?.button).toEqual({
      buttonId: archiveButton.id,
      label: null,
      icon: 'Star',
      visible: true,
    });
    const approve2Out = saved.definition.edges.find(
      (edge) => edge.sourceNodeId === approve2.id && edge.type !== 'return',
    )!;
    expect(approve2Out.targetNodeId).toBe(endNode.id);
    expect(approve2Out.button).toBeUndefined();
    const returnEdges = saved.definition.edges.filter((edge) => edge.type === 'return');
    expect(returnEdges).toHaveLength(2);
    expect(returnEdges.find((edge) => edge.targetNodeId === approve1.id)?.button).toEqual({
      buttonId: rejectButton.id,
      label: '退回部门',
      icon: null,
      visible: true,
    });
    expect(returnEdges.find((edge) => edge.targetNodeId === startNode.id)?.button).toEqual({
      buttonId: rejectButton.id,
      label: null,
      icon: null,
      visible: true,
    });
  });

  test('待办按钮组：多出线审批按钮沿对应出线流转；多条退回线各自退回对应目标并记录历史', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const flowButtons = (await apiGet(request, token, '/api/buttons/catalog')) as { buttons: ButtonBody[] };
    const approveButton = flowButtons.buttons.find((button) => button.code === 'action:approve')!;
    const rejectButton = flowButtons.buttons.find((button) => button.code === 'action:reject')!;
    const archiveButton = await createFlowButton(request, token, {
      name: '直接归档',
      code: 'flow:archive:branch',
      icon: 'FolderChecked',
    });
    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
    const flowCenterMenuId = menus.find((item) => item.code === 'flow-center')!.id;
    const form = (await apiPost(request, token, '/api/forms', {
      name: '按钮分支单',
      tableName: 'e2e_flow_btn_runtime',
      fields: [{ name: 'reason', label: '请假事由', type: 'input', required: true }],
    })) as { id: number };
    const approver1 = await createApprover(request, token, flowCenterMenuId, 'branch_approver1', '分支审批人一');
    const approver2 = await createApprover(request, token, flowCenterMenuId, 'branch_approver2', '分支审批人二');
    await apiPost(request, token, '/api/flows', {
      name: '按钮分支审批',
      formId: form.id,
      definition: {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 280,
            y: 160,
            approver: { type: 'user', userIds: [approver1.id] },
          },
          {
            id: 'approve_2',
            type: 'approval',
            name: '总监审批',
            x: 520,
            y: 160,
            approver: { type: 'user', userIds: [approver2.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          {
            id: 'e_to_gm',
            sourceNodeId: 'approve_1',
            targetNodeId: 'approve_2',
            button: { buttonId: approveButton.id, label: '转总监审批' },
          },
          {
            id: 'e_archive',
            sourceNodeId: 'approve_1',
            targetNodeId: 'end',
            button: { buttonId: archiveButton.id },
          },
          { id: 'e_end', sourceNodeId: 'approve_2', targetNodeId: 'end' },
          {
            id: 'r_back',
            sourceNodeId: 'approve_2',
            targetNodeId: 'approve_1',
            type: 'return',
            button: { buttonId: rejectButton.id, label: '退回修改' },
          },
          {
            id: 'r_start',
            sourceNodeId: 'approve_2',
            targetNodeId: 'start',
            type: 'return',
            button: { buttonId: rejectButton.id },
          },
        ],
      },
    });
    const recordA = await submitRecord(request, token, form.id, { reason: '年假三天' });

    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const page1 = await ctx1.newPage();
    const page2 = await ctx2.newPage();
    try {
      // ---------- 审批人一：待办显示两个审批按钮 + 默认「驳回」按钮；点击「转总监审批」流转 ----------
      await loginAs(page1, 'branch_approver1', 'branch_approver1-pass');
      const center1 = await openFlowCenter(page1);
      const drawer1 = await openTodoDrawer(center1);
      const actionBtns = drawer1.getByTestId('flow-action-btn');
      await expect(actionBtns).toHaveCount(2);
      await expect(actionBtns.nth(0)).toContainText('转总监审批');
      await expect(actionBtns.nth(1)).toContainText('直接归档');
      // 部门审批节点无退回线：默认「驳回」按钮（无目标后缀）
      const defaultReject = drawer1.getByTestId('flow-reject-submit');
      await expect(defaultReject).toBeVisible();
      await expect(defaultReject).toContainText('驳回');
      await drawer1.getByTestId('flow-approve-comment').fill('请总监审批');
      await actionBtns.filter({ hasText: '转总监审批' }).click();
      await expect(drawer1).toBeHidden();
      await expect(center1.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // ---------- 审批人二：退回按钮组两个按钮（自定义「退回修改」与默认「驳回 → 开始」） ----------
      await loginAs(page2, 'branch_approver2', 'branch_approver2-pass');
      const center2 = await openFlowCenter(page2);
      const drawer2 = await openTodoDrawer(center2);
      await expect(drawer2.getByTestId('flow-approve-submit')).toContainText('同意');
      const rejectBtns2 = drawer2.getByTestId('flow-reject-btn');
      await expect(rejectBtns2).toHaveCount(2);
      await expect(rejectBtns2.filter({ hasText: '退回修改' })).toContainText('部门审批');
      await expect(rejectBtns2.filter({ hasText: '驳回' })).toContainText('开始');
      await drawer2.getByTestId('flow-approve-comment').fill('补充证明材料');
      await rejectBtns2.filter({ hasText: '退回修改' }).click();
      await expect(drawer2).toBeHidden();
      await expect(center2.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // ---------- 审批人一：重新收到待办，再次点击「转总监审批」 ----------
      await center1.getByTestId('window-refresh').click();
      await expect(center1.getByTestId('flow-center-view')).toBeVisible();
      const againDrawer1 = await openTodoDrawer(center1);
      await againDrawer1.getByTestId('flow-action-btn').filter({ hasText: '转总监审批' }).click();
      await expect(againDrawer1).toBeHidden();

      // ---------- 审批人二：点击默认「驳回 → 开始」退回开始节点，实例 rejected ----------
      await center2.getByTestId('window-refresh').click();
      await expect(center2.getByTestId('flow-center-view')).toBeVisible();
      const againDrawer2 = await openTodoDrawer(center2);
      const startReject = againDrawer2.locator('[data-testid="flow-reject-btn"][data-target-node-id="start"]');
      await expect(startReject).toContainText('驳回');
      await againDrawer2.getByTestId('flow-approve-comment').fill('重新填写');
      await startReject.click();
      await expect(againDrawer2).toBeHidden();

      interface DetailBody {
        instance: { status: string };
        history: Array<{ action: string; buttonLabel: string | null; targetNodeId: string | null }>;
      }
      const detailA = (await apiGet(request, token, `/api/flow-center/instances/${recordA.instanceId}`)) as DetailBody;
      expect(detailA.instance.status).toBe('rejected');
      expect(detailA.history.map((item) => item.buttonLabel)).toEqual([
        '转总监审批',
        '退回修改',
        '转总监审批',
        '驳回',
      ]);
      expect(detailA.history[1]).toMatchObject({ action: 'reject', targetNodeId: 'approve_1' });
      expect(detailA.history[3]).toMatchObject({ action: 'reject', targetNodeId: 'start' });

      // ---------- 另一条记录：审批人一点击「直接归档」直接通过 ----------
      const recordB = await submitRecord(request, token, form.id, { reason: '病假一天' });
      await center1.getByTestId('window-refresh').click();
      await expect(center1.getByTestId('flow-center-view')).toBeVisible();
      const drawerB = await openTodoDrawer(center1);
      await drawerB.getByTestId('flow-action-btn').filter({ hasText: '直接归档' }).click();
      await expect(drawerB).toBeHidden();
      const detailB = (await apiGet(request, token, `/api/flow-center/instances/${recordB.instanceId}`)) as DetailBody;
      expect(detailB.instance.status).toBe('approved');
      expect(detailB.history.map((item) => item.buttonLabel)).toEqual(['直接归档']);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });
});
