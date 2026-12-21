import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  loginAs,
  loginAsAdmin,
  pickFrom,
  windowFor,
} from '../helpers';

/** 流程用例后清理测试数据：用户 → 角色 → 菜单 → 视图 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

test.describe('流程设计器、提交审批与流程中心（Seam B 冒烟）', () => {
  test('画布设计流程并绑定审批人 → 提交审批 → 审批人待办同意 → 记录已通过', async ({ page, browser, request }) => {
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
    })) as { id: number; name: string };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '请假申请',
      icon: '📝',
      sort: 200,
      contentType: 'form',
      target: form.id,
    })) as { id: number; name: string };
    const buttons = await apiGetList<{ id: number; code: string }>(request, token, `/api/buttons?menuId=${menu.id}`);
    const submitButton = buttons.find((button) => button.code === `menu:${menu.id}:submit`)!;
    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
    const flowCenterMenuId = menus.find((item) => item.code === 'flow-center')!.id;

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

    // ---------- 1. admin 在流程设计器中用 LogicFlow 画布设计流程 ----------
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

    // 流程名称 + 绑定表单
    await designWin.getByTestId('flow-name-input').fill('请假审批');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '请假单');

    // 点击调色板添加开始 / 审批 / 结束节点
    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    // 审批节点配置审批人（指定成员）：新建的审批节点处于选中状态
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人一' }).first().click();
    await page.keyboard.press('Escape');
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 连线：开始 → 审批，审批 → 结束
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('开始').click();
    await nodeNamed('审批').click();
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('结束').click();

    // 保存：后端校验通过，子标签自动关闭回到根标签列表，表格出现新流程
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(designWin.getByTestId('window-titlebar')).toContainText('流程设计');
    await expect(designWin.getByTestId('flow-table')).toBeVisible();
    await expect(designWin.getByTestId('flow-table')).toContainText('请假审批');
    await expect(designWin.getByTestId('flow-table')).toContainText('请假单');

    // 后端已落库：节点/连线/审批人配置正确
    interface SavedFlow {
      id: number;
      name: string;
      formId: number;
      definition: {
        nodes: Array<{ type: string; name: string; approver?: { type: string; userIds: number[] } }>;
        edges: Array<{ sourceNodeId: string; targetNodeId: string }>;
      };
    }
    const savedFlows = await apiGetList<SavedFlow>(request, token, '/api/flows');
    expect(savedFlows).toHaveLength(1);
    const savedFlow = savedFlows[0];
    expect(savedFlow).toMatchObject({ name: '请假审批', formId: form.id });
    expect(savedFlow.definition.nodes.map((node) => node.type).sort()).toEqual(['approval', 'end', 'start']);
    expect(savedFlow.definition.edges).toHaveLength(2);
    const approvalNode = savedFlow.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.approver).toEqual({ type: 'user', userIds: [approver.id] });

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

      // ---------- 3. 审批人：流程中心「我的待办」查看详情并同意 ----------
      approverContext = await browser.newContext();
      const approverPage = await approverContext.newPage();
      await loginAs(approverPage, 'flow_approver', 'flow_approver-pass');
      await approverPage.getByTestId('desktop-icon-flow-center').dblclick();
      const centerWin = windowFor(approverPage, 'flow-center');
      await expect(centerWin.getByTestId('flow-center-view')).toBeVisible();
      await centerWin.getByTestId('window-maximize').click();

      const todoTable = centerWin.getByTestId('flow-todo-table');
      await expect(todoTable).toContainText('请假审批');
      await expect(todoTable).toContainText('请假单 / 年假申请');
      await expect(todoTable).toContainText('审批');
      await expect(todoTable).toContainText('申请人');
      await todoTable.getByTestId('flow-todo-handle-btn').click();

      const drawer = approverPage.getByTestId('flow-detail');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('flow-detail-flow-name')).toHaveText('请假审批');
      await expect(drawer.getByTestId('flow-detail-status')).toHaveText('审批中');
      await expect(drawer.getByTestId('flow-detail-initiator')).toHaveText('申请人');
      // 业务数据只读展示
      await expect(drawer.locator('[data-field="reason"]')).toHaveText('年假申请');
      await expect(drawer.locator('[data-field="days"]')).toHaveText('3');
      // 进度：开始已完成、当前审批中、结束未开始
      const progressItems = drawer.getByTestId('flow-progress-item');
      await expect(progressItems).toHaveCount(3);
      await expect(progressItems.nth(0)).toHaveAttribute('data-status', 'done');
      await expect(progressItems.nth(1)).toHaveAttribute('data-status', 'current');
      await expect(progressItems.nth(2)).toHaveAttribute('data-status', 'pending');
      // 尚无审批历史
      await expect(drawer.getByTestId('flow-detail-history')).toContainText('暂无审批记录');
      // 填写审批意见并同意
      await drawer.getByTestId('flow-approve-comment').fill('同意请假');
      await drawer.getByTestId('flow-approve-submit').click();
      await expect(drawer).toBeHidden();

      // 待办清空
      await expect(centerWin.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
      await expect(centerWin.getByTestId('flow-todo-table')).toContainText('暂无待办任务');

      // 我的已办：出现刚处理的任务；详情可见审批历史与进度全部完成
      await centerWin.getByTestId('flow-tab-done').click();
      const doneTable = centerWin.getByTestId('flow-done-table');
      await expect(doneTable).toContainText('请假审批');
      await expect(doneTable).toContainText('请假单 / 年假申请');
      await expect(doneTable).toContainText('同意请假');
      await doneTable.getByTestId('flow-done-view-btn').click();
      await expect(drawer).toBeVisible();
      const doneProgress = drawer.getByTestId('flow-progress-item');
      await expect(doneProgress).toHaveCount(3);
      for (let index = 0; index < 3; index += 1) {
        await expect(doneProgress.nth(index)).toHaveAttribute('data-status', 'done');
      }
      const history = drawer.getByTestId('flow-detail-history');
      await expect(history).toContainText('审批');
      await expect(history).toContainText('审批人一');
      await expect(history).toContainText('同意请假');
      await expect(drawer.getByTestId('flow-approve-panel')).toHaveCount(0);
      await approverPage.keyboard.press('Escape');
      await expect(drawer).toBeHidden();

      // 后端记录状态已回写为 approved
      const approvedPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
        list: RecordItem[];
      };
      expect(approvedPage.list[0]).toMatchObject({
        flowStatus: 'approved',
        flowInstanceId: pendingPage.list[0].flowInstanceId,
      });

      // ---------- 4. 申请人：流程中心「我发起的」显示已通过 ----------
      await applicantPage.getByTestId('desktop-icon-flow-center').dblclick();
      const applicantCenter = windowFor(applicantPage, 'flow-center');
      await expect(applicantCenter.getByTestId('flow-center-view')).toBeVisible();
      await applicantCenter.getByTestId('flow-tab-started').click();
      const startedTable = applicantCenter.getByTestId('flow-started-table');
      await expect(startedTable).toContainText('请假审批');
      await expect(startedTable).toContainText('请假单 / 年假申请');
      await expect(startedTable.getByTestId('flow-started-status')).toHaveText('已通过');
      await startedTable.getByTestId('flow-started-view-btn').click();
      const applicantDrawer = applicantPage.getByTestId('flow-detail');
      await expect(applicantDrawer).toBeVisible();
      await expect(applicantDrawer.getByTestId('flow-detail-status')).toHaveText('已通过');
      await expect(applicantDrawer.locator('[data-field="reason"]')).toHaveText('年假申请');
      await expect(applicantDrawer.locator('[data-field="days"]')).toHaveText('3');
      await expect(applicantDrawer.getByTestId('flow-detail-history')).toContainText('同意请假');
      const finalProgress = applicantDrawer.getByTestId('flow-progress-item');
      for (let index = 0; index < 3; index += 1) {
        await expect(finalProgress.nth(index)).toHaveAttribute('data-status', 'done');
      }
    } finally {
      await applicantContext.close();
      await approverContext?.close();
    }
  });

  test('设计器配置条件分支与或签 → 条件路由 → 或签同意后其余待办取消，详情展示任务状态', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(180_000);

    // ---------- 夹具：表单 + 表单菜单（submit 按钮）+ 两位审批人（流程中心权限）+ 申请人 ----------
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '请假单',
      tableName: 'e2e_flow_condition',
      fields: [
        { name: 'reason', label: '请假事由', type: 'input', required: true },
        { name: 'days', label: '天数', type: 'number' },
      ],
    })) as { id: number; name: string };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '请假申请',
      icon: '📝',
      sort: 200,
      contentType: 'form',
      target: form.id,
    })) as { id: number; name: string };
    const buttons = await apiGetList<{ id: number; code: string }>(request, token, `/api/buttons?menuId=${menu.id}`);
    const submitButton = buttons.find((button) => button.code === `menu:${menu.id}:submit`)!;
    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
    const flowCenterMenuId = menus.find((item) => item.code === 'flow-center')!.id;
    const centerRole = (await apiPost(request, token, '/api/roles', {
      name: 'flow-condition-approver-role',
      menuIds: [flowCenterMenuId],
      buttonIds: [],
    })) as { id: number };
    const approver1 = (await apiPost(request, token, '/api/users', {
      username: 'cond_approver1',
      name: '审批人一',
      password: 'cond_approver1-pass',
      roleIds: [centerRole.id],
    })) as { id: number };
    const approver2 = (await apiPost(request, token, '/api/users', {
      username: 'cond_approver2',
      name: '审批人二',
      password: 'cond_approver2-pass',
      roleIds: [centerRole.id],
    })) as { id: number };
    const applicantRole = (await apiPost(request, token, '/api/roles', {
      name: 'flow-condition-applicant-role',
      menuIds: [menu.id, flowCenterMenuId],
      buttonIds: [submitButton.id],
    })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'cond_applicant',
      name: '申请人',
      password: 'cond_applicant-pass',
      roleIds: [applicantRole.id],
    });

    // ---------- 1. admin 在流程设计器：开始 → 条件分支 →（天数 > 3）审批（或签：审批人一、审批人二）→ 结束；条件分支 → 默认分支 结束 ----------
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-flow-design').dblclick();
    const designWin = windowFor(page, 'flow-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('条件分支审批');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '请假单');

    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-condition').click();
    await expect(nodeNamed('条件分支')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();

    // 审批节点配置：指定成员（审批人一、审批人二）+ 或签
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人一' }).first().click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人二' }).first().click();
    // 点击面板标题让多选框失焦并收起下拉框：多选框聚焦时标签换行（高 48px）、失焦后单行（高 24px），
    // 直接点击下方单选会因失焦引起的布局上移而落空，先失焦再等布局稳定后点击或签
    await designWin.locator('.config-panel .config-title').click();
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
    await designWin.getByTestId('flow-multimode-or').click();
    await expect(designWin.getByTestId('flow-multimode-or')).toHaveClass(/is-active/);
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 连线：开始 → 条件分支
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('开始').click();
    await nodeNamed('条件分支').click();

    // 连线：条件分支 → 审批（新连线自动选中 → 配置条件 天数 大于 3）
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('条件分支').click();
    await nodeNamed('审批').click();
    await expect(designWin.getByTestId('flow-edge-branch-mode')).toBeVisible();
    await designWin.getByTestId('flow-edge-branch-condition').click();
    await expect(designWin.getByTestId('flow-rule-row')).toHaveCount(1);
    await pickFrom(page, designWin.getByTestId('flow-rule-field'), '天数');
    await pickFrom(page, designWin.getByTestId('flow-rule-operator'), /^大于$/);
    const ruleValue = designWin.getByTestId('flow-rule-value');
    await ruleValue.fill('3');
    await ruleValue.press('Tab');

    // 连线：审批 → 结束
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('结束').click();

    // 保存校验：条件分支缺少默认分支 → 后端校验错误展示在表单顶部
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toContainText('必须有一个默认分支');

    // 连线：条件分支 → 结束，设为默认分支 → 保存成功
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('条件分支').click();
    await nodeNamed('结束').click();
    await expect(designWin.getByTestId('flow-edge-branch-mode')).toBeVisible();
    await designWin.getByTestId('flow-edge-branch-default').click();
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('条件分支审批');

    // 后端已落库：条件分支节点、结构化条件（值已规范化为数字）、默认分支、或签与审批人配置正确
    interface SavedFlow {
      id: number;
      definition: {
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
          condition?: { logic: string; rules: Array<{ field: string; operator: string; value: unknown }> };
        }>;
      };
    }
    const savedFlows = await apiGetList<SavedFlow>(request, token, '/api/flows');
    const savedFlow = savedFlows.find((flow) => flow.name === '条件分支审批')!;
    expect(savedFlow.definition.nodes.map((node) => node.type).sort()).toEqual([
      'approval',
      'condition',
      'end',
      'start',
    ]);
    const approvalNode = savedFlow.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.multiMode).toBe('or');
    expect(approvalNode.approver).toEqual({ type: 'user', userIds: [approver1.id, approver2.id] });
    const condNode = savedFlow.definition.nodes.find((node) => node.type === 'condition')!;
    const condOutgoing = savedFlow.definition.edges.filter((edge) => edge.sourceNodeId === condNode.id);
    expect(condOutgoing).toHaveLength(2);
    const conditionalEdge = condOutgoing.find((edge) => edge.condition)!;
    expect(conditionalEdge.condition).toEqual({
      logic: 'and',
      rules: [{ field: 'days', operator: 'gt', value: 3 }],
    });
    const defaultEdge = condOutgoing.find((edge) => !edge.condition)!;
    expect(defaultEdge.targetNodeId).toBe(savedFlow.definition.nodes.find((node) => node.type === 'end')!.id);

    // ---------- 2. 申请人：提交 5 天请假 → 命中条件分支（days > 3）进入或签审批 ----------
    const applicantContext = await browser.newContext();
    const applicantPage = await applicantContext.newPage();
    let approverContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    let approver2Context: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    try {
      await loginAs(applicantPage, 'cond_applicant', 'cond_applicant-pass');
      await applicantPage.locator(`[data-testid="desktop-icon-menu-${menu.id}"]`).dblclick();
      const formWin = windowFor(applicantPage, `menu-${menu.id}`);
      await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
      await formWin.getByTestId('runtime-field-reason').fill('年假申请');
      const daysItem = formWin.locator('.el-form-item').filter({ hasText: '天数' }).first();
      await daysItem.locator('input').fill('5');
      await daysItem.locator('input').press('Tab');
      await formWin.getByTestId('runtime-submit').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
      await formWin.getByTestId('runtime-submit-approval').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
      await expect(formWin.getByTestId('runtime-flow-status')).toContainText('审批中');

      // ---------- 3. 审批人一：详情展示条件分支进度与或签任务（两位待处理）；同意后节点通过 ----------
      approverContext = await browser.newContext();
      const approverPage = await approverContext.newPage();
      await loginAs(approverPage, 'cond_approver1', 'cond_approver1-pass');
      await approverPage.getByTestId('desktop-icon-flow-center').dblclick();
      const centerWin = windowFor(approverPage, 'flow-center');
      await expect(centerWin.getByTestId('flow-center-view')).toBeVisible();
      await centerWin.getByTestId('window-maximize').click();
      const todoTable = centerWin.getByTestId('flow-todo-table');
      await expect(todoTable).toContainText('条件分支审批');
      await todoTable.getByTestId('flow-todo-handle-btn').click();
      const drawer = approverPage.getByTestId('flow-detail');
      await expect(drawer).toBeVisible();
      // 进度：开始（已完成）→ 条件分支（已完成）→ 审批（审批中 · 或签）→ 结束（未开始）
      const progressItems = drawer.getByTestId('flow-progress-item');
      await expect(progressItems).toHaveCount(4);
      await expect(progressItems.nth(0)).toHaveAttribute('data-status', 'done');
      await expect(progressItems.nth(1)).toHaveAttribute('data-node-type', 'condition');
      await expect(progressItems.nth(1)).toHaveAttribute('data-status', 'done');
      await expect(progressItems.nth(2)).toHaveAttribute('data-node-type', 'approval');
      await expect(progressItems.nth(2)).toHaveAttribute('data-status', 'current');
      await expect(progressItems.nth(2)).toContainText('或签');
      await expect(progressItems.nth(3)).toHaveAttribute('data-status', 'pending');
      // 任务处理状态：两位审批人均待处理
      const taskTable = drawer.getByTestId('flow-detail-tasks');
      await expect(taskTable).toContainText('审批人一');
      await expect(taskTable).toContainText('审批人二');
      await expect(taskTable.locator('[data-testid="flow-task-status"]')).toHaveCount(2);
      await expect(taskTable.locator('[data-testid="flow-task-status"][data-task-status="pending"]')).toHaveCount(2);
      // 同意（或签）→ 节点通过（审批 → 结束），流程实例通过
      await drawer.getByTestId('flow-approve-comment').fill('或签同意');
      await drawer.getByTestId('flow-approve-submit').click();
      await expect(drawer).toBeHidden();
      await expect(centerWin.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      // ---------- 4. 审批人二：或签已由审批人一处理 → 待办与已办均为空（被取消的任务不计入已办） ----------
      approver2Context = await browser.newContext();
      const approver2Page = await approver2Context.newPage();
      await loginAs(approver2Page, 'cond_approver2', 'cond_approver2-pass');
      await approver2Page.getByTestId('desktop-icon-flow-center').dblclick();
      const center2Win = windowFor(approver2Page, 'flow-center');
      await expect(center2Win.getByTestId('flow-center-view')).toBeVisible();
      await expect(center2Win.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
      await center2Win.getByTestId('flow-tab-done').click();
      await expect(center2Win.getByTestId('flow-tab-done')).toContainText('我的已办（0）');

      // ---------- 5. 申请人「我发起的」：已通过；详情展示任务处理状态（已同意 / 已取消） ----------
      await applicantPage.getByTestId('desktop-icon-flow-center').dblclick();
      const applicantCenter = windowFor(applicantPage, 'flow-center');
      await expect(applicantCenter.getByTestId('flow-center-view')).toBeVisible();
      await applicantCenter.getByTestId('flow-tab-started').click();
      const startedTable = applicantCenter.getByTestId('flow-started-table');
      await expect(startedTable).toContainText('条件分支审批');
      await expect(startedTable.getByTestId('flow-started-status')).toHaveText('已通过');
      await startedTable.getByTestId('flow-started-view-btn').click();
      const applicantDrawer = applicantPage.getByTestId('flow-detail');
      await expect(applicantDrawer).toBeVisible();
      await expect(applicantDrawer.getByTestId('flow-detail-status')).toHaveText('已通过');
      const finalProgress = applicantDrawer.getByTestId('flow-progress-item');
      await expect(finalProgress).toHaveCount(4);
      for (let index = 0; index < 4; index += 1) {
        await expect(finalProgress.nth(index)).toHaveAttribute('data-status', 'done');
      }
      const finalTasks = applicantDrawer.getByTestId('flow-detail-tasks');
      await expect(finalTasks.locator('[data-testid="flow-task-status"][data-task-status="approved"]')).toHaveCount(1);
      await expect(finalTasks.locator('[data-testid="flow-task-status"][data-task-status="cancelled"]')).toHaveCount(1);
      await expect(finalTasks).toContainText('已同意');
      await expect(finalTasks).toContainText('已取消');
      await expect(applicantDrawer.getByTestId('flow-detail-history')).toContainText('或签同意');
    } finally {
      await applicantContext.close();
      await approverContext?.close();
      await approver2Context?.close();
    }

    // ---------- 6. 默认分支：days=1 不命中条件 → 走默认分支直接到结束，实例直接通过 ----------
    const shortRecord = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      reason: '事假',
      days: 1,
    })) as { id: number };
    const submittedShort = (await apiPost(request, token, '/api/flows/submit', {
      formId: form.id,
      recordId: shortRecord.id,
    })) as { instance: { id: number; status: string; currentNodeId: string | null } };
    expect(submittedShort.instance.status).toBe('approved');
    expect(submittedShort.instance.currentNodeId).toBeNull();
    const shortDetail = (await apiGet(request, token, `/api/flow-center/instances/${submittedShort.instance.id}`)) as {
      progress: Array<{ nodeType: string; status: string }>;
    };
    expect(shortDetail.progress.map((item) => item.nodeType)).toEqual(['start', 'condition', 'end']);
    expect(shortDetail.progress.every((item) => item.status === 'done')).toBe(true);
  });

  test('设计器画退回线 → 审批人驳回退回开始节点 → 发起人修改并重新提交 → 发起人撤回（Seam B 冒烟）', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(180_000);

    // ---------- 夹具：表单 + 表单菜单（submit 按钮）+ 审批人 / 申请人（角色授权） ----------
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '报销单',
      tableName: 'e2e_flow_return',
      fields: [
        { name: 'reason', label: '报销事由', type: 'input', required: true },
        { name: 'days', label: '天数', type: 'number' },
      ],
    })) as { id: number; name: string };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '报销申请',
      icon: '🧾',
      sort: 201,
      contentType: 'form',
      target: form.id,
    })) as { id: number; name: string };
    const buttons = await apiGetList<{ id: number; code: string }>(request, token, `/api/buttons?menuId=${menu.id}`);
    const submitButton = buttons.find((button) => button.code === `menu:${menu.id}:submit`)!;
    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
    const flowCenterMenuId = menus.find((item) => item.code === 'flow-center')!.id;

    const approver = (await apiPost(request, token, '/api/users', {
      username: 'return_approver',
      name: '审批人一',
      password: 'return_approver-pass',
      roleIds: [],
    })) as { id: number };
    const approverRole = (await apiPost(request, token, '/api/roles', {
      name: 'return-approver-role',
      menuIds: [flowCenterMenuId],
      buttonIds: [],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${approver.id}`, { roleIds: [approverRole.id] });

    const applicant = (await apiPost(request, token, '/api/users', {
      username: 'return_applicant',
      name: '申请人',
      password: 'return_applicant-pass',
      roleIds: [],
    })) as { id: number };
    const applicantRole = (await apiPost(request, token, '/api/roles', {
      name: 'return-applicant-role',
      menuIds: [menu.id, flowCenterMenuId],
      buttonIds: [submitButton.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${applicant.id}`, { roleIds: [applicantRole.id] });

    // ---------- 1. admin 在流程设计器中画审批流程与退回线（审批 → 开始） ----------
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-flow-design').dblclick();
    const designWin = windowFor(page, 'flow-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();

    await designWin.getByTestId('flow-name-input').fill('驳回撤回审批');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '报销单');
    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人一' }).first().click();
    await page.keyboard.press('Escape');
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 正向连线：开始 → 审批，审批 → 结束
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('开始').click();
    await nodeNamed('审批').click();
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('结束').click();

    // 退回线：审批 → 开始（合法），新建后退回线配置提示可见
    await designWin.getByTestId('flow-palette-return-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('开始').click();
    await expect(designWin.getByTestId('flow-return-edge-tip')).toBeVisible();

    // 非法退回线目标（指向结束节点）被设计器拦截并提示
    await designWin.getByTestId('flow-palette-return-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('结束').click();
    await expect(designWin.getByTestId('flow-designer-hint')).toContainText('更早');

    // 保存流程
    await designWin.getByTestId('flow-palette-return-edge').click();
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('驳回撤回审批');

    interface SavedFlow {
      id: number;
      name: string;
      definition: {
        nodes: Array<{ id: string; type: string; name: string }>;
        edges: Array<{ id: string; sourceNodeId: string; targetNodeId: string; type?: string }>;
      };
    }
    const savedFlows = await apiGetList<SavedFlow>(request, token, '/api/flows');
    const savedFlow = savedFlows.find((flow) => flow.name === '驳回撤回审批')!;
    const approvalNode = savedFlow.definition.nodes.find((node) => node.type === 'approval')!;
    const startNode = savedFlow.definition.nodes.find((node) => node.type === 'start')!;
    const returnEdges = savedFlow.definition.edges.filter((edge) => edge.type === 'return');
    expect(returnEdges).toHaveLength(1);
    expect(returnEdges[0]).toMatchObject({ sourceNodeId: approvalNode.id, targetNodeId: startNode.id });
    expect(savedFlow.definition.edges.filter((edge) => edge.type !== 'return')).toHaveLength(2);

    // ---------- 2. 申请人：填写并保存记录 → 提交审批 ----------
    interface RecordItem {
      id: number;
      flowStatus: string;
      flowInstanceId: number | null;
      reason: string;
    }
    const applicantContext = await browser.newContext();
    const applicantPage = await applicantContext.newPage();
    let approverContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    try {
      await loginAs(applicantPage, 'return_applicant', 'return_applicant-pass');
      await applicantPage.locator(`[data-testid="desktop-icon-menu-${menu.id}"]`).dblclick();
      const formWin = windowFor(applicantPage, `menu-${menu.id}`);
      await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
      await formWin.getByTestId('runtime-field-reason').fill('出差报销');
      await formWin.getByTestId('runtime-submit').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
      await formWin.getByTestId('runtime-submit-approval').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
      await expect(formWin.getByTestId('runtime-flow-status')).toContainText('审批中');

      // ---------- 3. 审批人：待办详情驳回（退回线目标默认「开始」），实例与记录变为 rejected ----------
      approverContext = await browser.newContext();
      const approverPage = await approverContext.newPage();
      await loginAs(approverPage, 'return_approver', 'return_approver-pass');
      await approverPage.getByTestId('desktop-icon-flow-center').dblclick();
      const approverCenter = windowFor(approverPage, 'flow-center');
      await expect(approverCenter.getByTestId('flow-center-view')).toBeVisible();
      await approverCenter.getByTestId('window-maximize').click();
      const todoTable = approverCenter.getByTestId('flow-todo-table');
      await expect(todoTable).toContainText('驳回撤回审批');
      await todoTable.getByTestId('flow-todo-handle-btn').click();
      const approverDrawer = approverPage.getByTestId('flow-detail');
      await expect(approverDrawer).toBeVisible();
      await expect(approverDrawer.getByTestId('flow-approve-panel')).toBeVisible();
      // 退回按钮组：退回线指向开始节点（未配置按钮时为默认「驳回」按钮）
      const rejectButton = approverDrawer.getByTestId('flow-reject-submit');
      await expect(rejectButton).toBeVisible();
      await expect(rejectButton).toContainText('驳回');
      await expect(rejectButton).toContainText('开始');
      await expect(approverDrawer.getByTestId('flow-transfer-user-select')).toBeVisible();
      await approverDrawer.getByTestId('flow-approve-comment').fill('请补充明细');
      await rejectButton.click();
      await expect(approverDrawer).toBeHidden();
      await expect(approverCenter.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');

      const rejectedPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as { list: RecordItem[] };
      expect(rejectedPage.list[0].flowStatus).toBe('rejected');

      // ---------- 4. 申请人：我发起的显示已驳回；详情历史展示驳回目标；重新提交打开表单编辑并再次提交 ----------
      await applicantPage.getByTestId('desktop-icon-flow-center').dblclick();
      const centerWin = windowFor(applicantPage, 'flow-center');
      await expect(centerWin.getByTestId('flow-center-view')).toBeVisible();
      await centerWin.getByTestId('flow-tab-started').click();
      const startedTable = centerWin.getByTestId('flow-started-table');
      await expect(startedTable).toContainText('驳回撤回审批');
      await expect(startedTable.getByTestId('flow-started-status')).toHaveText('已驳回');
      await startedTable.getByTestId('flow-started-view-btn').click();
      const drawer = applicantPage.getByTestId('flow-detail');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('flow-detail-status')).toHaveText('已驳回');
      const history = drawer.getByTestId('flow-detail-history');
      await expect(history).toContainText('驳回 → 开始');
      await expect(history).toContainText('请补充明细');
      await applicantPage.keyboard.press('Escape');
      await expect(drawer).toBeHidden();

      // 重新提交：打开表单窗口到该记录（已驳回可编辑），修改后保存并重新提交审批
      await startedTable.getByTestId('flow-started-resubmit-btn').click();
      await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
      await expect(formWin.getByTestId('runtime-flow-status')).toContainText('已驳回');
      await expect(formWin.getByTestId('runtime-resubmit-tip')).toBeVisible();
      await expect(formWin.getByTestId('runtime-field-reason')).toBeEnabled();
      await formWin.getByTestId('runtime-field-reason').fill('出差报销（补充明细）');
      await formWin.getByTestId('runtime-submit').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
      await formWin.getByTestId('runtime-submit-approval').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
      await expect(formWin.getByTestId('runtime-flow-status')).toContainText('审批中');
      const resubmittedPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
        list: RecordItem[];
      };
      expect(resubmittedPage.list[0]).toMatchObject({ flowStatus: 'pending', reason: '出差报销（补充明细）' });
      // 关闭表单窗口，回到流程中心刷新后撤回审批中的新实例
      await formWin.getByTestId('window-close').click();
      await expect(formWin).toBeHidden();
      await centerWin.getByTestId('window-refresh').click();
      await expect(centerWin.getByTestId('flow-center-view')).toBeVisible();
      await centerWin.getByTestId('flow-tab-started').click();
      const refreshedStarted = centerWin.getByTestId('flow-started-table');
      const runningRow = refreshedStarted.locator('.el-table__row').filter({ hasText: '审批中' });
      await expect(runningRow).toHaveCount(1);
      await runningRow.getByTestId('flow-started-withdraw-btn').click();
      await expect(refreshedStarted.locator('.el-table__row').filter({ hasText: '审批中' })).toHaveCount(0);
      const withdrawnRow = refreshedStarted.locator('.el-table__row').filter({ hasText: '已撤回' });
      await expect(withdrawnRow).toHaveCount(1);
      const withdrawnPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as { list: RecordItem[] };
      expect(withdrawnPage.list[0].flowStatus).toBe('withdrawn');

      // ---------- 5. 已撤回记录可再次打开编辑：修改后保存，状态保持 withdrawn ----------
      await withdrawnRow.getByTestId('flow-started-resubmit-btn').click();
      await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
      await expect(formWin.getByTestId('runtime-flow-status')).toContainText('已撤回');
      await expect(formWin.getByTestId('runtime-resubmit-tip')).toBeVisible();
      await formWin.getByTestId('runtime-field-reason').fill('撤回后修改');
      await formWin.getByTestId('runtime-submit').click();
      await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
      const editedPage = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as { list: RecordItem[] };
      expect(editedPage.list[0]).toMatchObject({ flowStatus: 'withdrawn', reason: '撤回后修改' });
    } finally {
      await applicantContext.close();
      await approverContext?.close();
    }
  });

  test('设计器添加抄送节点 → 审批通过后抄送人在「抄送我的」只读查看详情（Seam B 冒烟）', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(180_000);

    // ---------- 夹具：表单 + 审批人 / 抄送人 / 无关用户（均授予流程中心权限） ----------
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '抄送单',
      tableName: 'e2e_flow_cc',
      fields: [
        { name: 'reason', label: '事由', type: 'input', required: true },
        { name: 'days', label: '天数', type: 'number' },
      ],
    })) as { id: number; name: string };
    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
    const flowCenterMenuId = menus.find((item) => item.code === 'flow-center')!.id;
    const centerRole = (await apiPost(request, token, '/api/roles', {
      name: 'flow-cc-center-role',
      menuIds: [flowCenterMenuId],
      buttonIds: [],
    })) as { id: number };
    const createCenterUser = async (username: string, name: string): Promise<{ id: number }> =>
      (await apiPost(request, token, '/api/users', {
        username,
        name,
        password: `${username}-pass`,
        roleIds: [centerRole.id],
      })) as { id: number };
    await createCenterUser('flow_cc_approver', '抄送审批人');
    const ccUser = await createCenterUser('flow_cc_user', '抄送接收人');
    await createCenterUser('flow_cc_outsider', '无关用户');

    // ---------- 1. admin 在流程设计器中添加抄送节点并配置抄送人（指定成员） ----------
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-flow-design').dblclick();
    const designWin = windowFor(page, 'flow-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('抄送审批');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '抄送单');

    const canvas = designWin.getByTestId('flow-canvas');
    const nodeNamed = (name: string): Locator => canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
    await designWin.getByTestId('flow-palette-start').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodeNamed('审批')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '抄送审批人' }).first().click();
    await page.keyboard.press('Escape');
    // 抄送节点：新建后自动选中，右侧配置抄送人（指定成员）
    await designWin.getByTestId('flow-palette-cc').click();
    await expect(nodeNamed('抄送')).toBeVisible();
    await designWin.getByTestId('flow-cc-user-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '抄送接收人' }).first().click();
    await page.keyboard.press('Escape');
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('结束')).toBeVisible();

    // 连线：开始 → 审批 → 抄送 → 结束
    const edgePairs: Array<[string, string]> = [
      ['开始', '审批'],
      ['审批', '抄送'],
      ['抄送', '结束'],
    ];
    for (const [from, to] of edgePairs) {
      await designWin.getByTestId('flow-palette-edge').click();
      await nodeNamed(from).click();
      await nodeNamed(to).click();
    }
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('抄送审批');

    interface SavedCcFlow {
      id: number;
      name: string;
      definition: {
        nodes: Array<{ id: string; type: string; name: string; recipients?: { type: string; userIds: number[] } }>;
      };
    }
    const savedFlows = await apiGetList<SavedCcFlow>(request, token, '/api/flows');
    const savedFlow = savedFlows.find((flow) => flow.name === '抄送审批')!;
    expect(savedFlow.definition.nodes.map((node) => node.type).sort()).toEqual(['approval', 'cc', 'end', 'start']);
    const savedCcNode = savedFlow.definition.nodes.find((node) => node.type === 'cc')!;
    expect(savedCcNode.recipients).toEqual({ type: 'user', userIds: [ccUser.id] });

    // ---------- 2. 提交并审批通过（admin 绕过提交按钮权限；审批人同意后到达抄送节点） ----------
    const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      reason: '抄送测试',
      days: 2,
    })) as { id: number };
    const savedApprovalNode = savedFlow.definition.nodes.find((node) => node.type === 'approval')!;
    const submitted = (await apiPost(request, token, '/api/flows/submit', {
      formId: form.id,
      recordId: record.id,
    })) as { instance: { id: number; currentNodeId: string } };
    expect(submitted.instance.currentNodeId).toBe(savedApprovalNode.id);
    const approverLogin = await request.post('/api/auth/login', {
      data: { username: 'flow_cc_approver', password: 'flow_cc_approver-pass' },
    });
    const approverToken = (await approverLogin.json()).data.token as string;
    const todo = (await apiGet(request, approverToken, '/api/flow-center/todo')) as {
      list: Array<{ taskId: number; instanceId: number }>;
    };
    const ccTask = todo.list.find((item) => item.instanceId === submitted.instance.id)!;
    await apiPost(request, approverToken, `/api/flow-center/tasks/${ccTask.taskId}/approve`, { comment: '同意' });

    // ---------- 3. 抄送人：流程中心「抄送我的」可见记录并只读查看详情 ----------
    const ccContext = await browser.newContext();
    const ccPage = await ccContext.newPage();
    try {
      await loginAs(ccPage, 'flow_cc_user', 'flow_cc_user-pass');
      await ccPage.getByTestId('desktop-icon-flow-center').dblclick();
      const ccCenter = windowFor(ccPage, 'flow-center');
      await expect(ccCenter.getByTestId('flow-center-view')).toBeVisible();
      await ccCenter.getByTestId('window-maximize').click();
      // 抄送不产生待办
      await expect(ccCenter.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
      await expect(ccCenter.getByTestId('flow-tab-cc')).toContainText('抄送我的（1）');
      await ccCenter.getByTestId('flow-tab-cc').click();
      const ccTable = ccCenter.getByTestId('flow-cc-table');
      await expect(ccTable).toContainText('抄送审批');
      await expect(ccTable).toContainText('抄送单 / 抄送测试');
      await expect(ccTable).toContainText('抄送');
      await expect(ccTable).toContainText('超级管理员');
      await ccTable.getByTestId('flow-cc-view-btn').click();

      const drawer = ccPage.getByTestId('flow-detail');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('flow-detail-flow-name')).toHaveText('抄送审批');
      await expect(drawer.getByTestId('flow-detail-status')).toHaveText('已通过');
      await expect(drawer.locator('[data-field="reason"]')).toHaveText('抄送测试');
      await expect(drawer.locator('[data-field="days"]')).toHaveText('2');
      const progress = drawer.getByTestId('flow-progress-item');
      await expect(progress).toHaveCount(4);
      for (let index = 0; index < 4; index += 1) {
        await expect(progress.nth(index)).toHaveAttribute('data-status', 'done');
      }
      await expect(progress.nth(2)).toHaveAttribute('data-node-type', 'cc');
      await expect(drawer.getByTestId('flow-detail-history')).toContainText('同意');
      // 只读：抄送人无审批处理面板
      await expect(drawer.getByTestId('flow-approve-panel')).toHaveCount(0);
      await ccPage.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
    } finally {
      await ccContext.close();
    }

    // ---------- 4. 非抄送人：抄送我的为空，且无权查看该流程详情 ----------
    const outsiderLogin = await request.post('/api/auth/login', {
      data: { username: 'flow_cc_outsider', password: 'flow_cc_outsider-pass' },
    });
    const outsiderToken = (await outsiderLogin.json()).data.token as string;
    const outsiderCc = (await apiGet(request, outsiderToken, '/api/flow-center/cc')) as { list: unknown[] };
    expect(outsiderCc.list).toHaveLength(0);
    const outsiderDetail = await request.get(`/api/flow-center/instances/${submitted.instance.id}`, {
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsiderDetail.status()).toBe(403);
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
    const nodeNamed = (name: string): Locator => canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await designWin.getByTestId('flow-palette-end').click();
    await expect(nodeNamed('开始')).toBeVisible();
    await expect(nodeNamed('审批')).toBeVisible();
    await expect(nodeNamed('结束')).toBeVisible();
    // 审批节点指定审批人（内置超管），满足后端保存校验
    await nodeNamed('审批').click();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await designWin.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '超级管理员' }).first().click();
    await page.keyboard.press('Escape');
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('开始').click();
    await nodeNamed('审批').click();
    await designWin.getByTestId('flow-palette-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('结束').click();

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
