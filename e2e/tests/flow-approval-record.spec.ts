import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickPaletteItem,
  createFlowCenterUser,
  loginAsAdmin,
  loginToken,
  windowFor,
} from '../helpers';

/** 审批记录组件（#90）：纵向步骤条四态渲染、多分支标注与设计器画布 miniature 预览 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, flows: true, forms: true });
});

interface TodoBody {
  list: Array<{ taskId: number; formId: number; recordId: number; nodeName?: string }>;
}

test.describe('审批记录组件：纵向步骤条（Seam B）', () => {
  test('运行时四态：空态 → 已完成 / 当前 / 未来步骤条，多分支标注「按审批结果流转」', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token, adminId } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 夹具：角色审批人 + 表单（含审批记录组件）+ 三审批节点流程（首节点多分支、次节点会签） ----------
    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus?pageSize=100');
    const centerMenu = menus.find((item) => item.code === 'flow-center');
    expect(centerMenu, '内置菜单 flow-center').toBeTruthy();

    const role = (await apiPost(request, token, '/api/roles', {
      name: '财务复核岗',
      menuIds: [centerMenu!.id],
    })) as { id: number };
    const finance1 = (await apiPost(request, token, '/api/users', {
      username: 'finance1',
      name: '周敏',
      password: 'finance1-pass',
      roleIds: [role.id],
    })) as { id: number };
    const finance2 = (await apiPost(request, token, '/api/users', {
      username: 'finance2',
      name: '孙倩',
      password: 'finance2-pass',
      roleIds: [role.id],
    })) as { id: number };
    expect([finance1.id, finance2.id].every((id) => id > 0)).toBe(true);

    const form = (await apiPost(request, token, '/api/forms', {
      name: '步骤条测试单',
      tableName: 'e2e_t90_record',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number };

    const flow = (await apiPost(request, token, '/api/flows', {
      name: '步骤条测试流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门负责人审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
            multiMode: 'or',
          },
          {
            id: 'approve_2',
            type: 'approval',
            name: '财务复核',
            x: 540,
            y: 160,
            approver: { type: 'role', roleIds: [role.id] },
            multiMode: 'and',
          },
          {
            id: 'approve_3',
            type: 'approval',
            name: '安全总监加签',
            x: 760,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 980, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
          { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回补正' } },
          { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'approve_3', button: { name: '同意' } },
          { id: 'e5', sourceNodeId: 'approve_3', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    })) as { id: number };
    expect(flow.id).toBeGreaterThan(0);

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '步骤条测试',
      icon: '📝',
      sort: 290,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    // ---------- 1. 空态：未发起审批 ----------
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(runtimeWin.getByTestId('approval-record-empty')).toBeVisible();

    // 审批记录宽度自适应：占满表单内容行，且随窗口缩放同步变化
    const readApprovalWidth = () =>
      runtimeWin.evaluate(() => {
        const el = document.querySelector('[data-testid="approval-record"]');
        const parent = el?.parentElement;
        return el && parent
          ? {
              self: Math.round(el.getBoundingClientRect().width),
              parent: Math.round(parent.getBoundingClientRect().width),
            }
          : null;
      });
    const narrowWidth = await readApprovalWidth();
    expect(narrowWidth).toBeTruthy();
    expect(narrowWidth!.self).toBeGreaterThanOrEqual(narrowWidth!.parent - 2);
    await runtimeWin.getByTestId('window-maximize').click();
    const wideWidth = await readApprovalWidth();
    expect(wideWidth!.self).toBeGreaterThan(narrowWidth!.self);
    expect(wideWidth!.self).toBeGreaterThanOrEqual(wideWidth!.parent - 2);

    await runtimeWin.getByTestId('runtime-field-title').fill('步骤条单据');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    await expect(runtimeWin.getByTestId('approval-record-empty')).toContainText('暂无审批记录');

    // ---------- 2. 提交审批：发起人提交步 + 当前节点（多分支标注）+ 未来节点预解析名单 ----------
    await runtimeWin.getByTestId('runtime-submit-approval').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
    await expect(runtimeWin.getByTestId('approval-record-status')).toHaveText('审批中');

    const steps = runtimeWin.getByTestId('approval-record-step');
    await expect(steps).toHaveCount(5);
    const submitStep = runtimeWin.locator('[data-testid="approval-record-step"][data-kind="submit"]');
    await expect(submitStep).toHaveCount(1);
    await expect(submitStep).toContainText('提交');

    const currentStep = runtimeWin.locator('[data-testid="approval-record-step"][data-status="current"]');
    await expect(currentStep).toHaveAttribute('data-node-name', '部门负责人审批');
    await expect(currentStep.getByTestId('approval-record-branch-hint')).toContainText('按审批结果流转');

    const futureSteps = runtimeWin.locator('[data-testid="approval-record-step"][data-status="future"]');
    const futureFinance = futureSteps.filter({ hasText: '财务复核' });
    await expect(futureFinance).toHaveCount(1);
    await expect(futureFinance.getByTestId('approval-record-resolve-source')).toContainText('财务复核岗');
    await expect(futureFinance.getByTestId('approval-record-approver')).toHaveCount(2);
    await expect(futureFinance).toContainText('周敏');
    await expect(futureFinance).toContainText('孙倩');

    // 主路径只预览到结束节点
    await expect(futureSteps.filter({ hasText: '结束' })).toHaveCount(1);

    // ---------- 3. 首节点同意后：已完成步（动作=按钮名 + 审批备注）+ 会签当前节点（x/y 进度）+ 未来节点 ----------
    const adminTodo = (await apiGet(request, token, '/api/flow-center/todo')) as TodoBody;
    const firstTask = adminTodo.list.find((item) => item.formId === form.id && item.recordId === recordId);
    expect(firstTask, '首节点待办').toBeTruthy();
    // 首节点为多分支（同意 / 退回补正），须指定所点按钮对应的出线
    await apiPost(request, token, `/api/flow-center/tasks/${firstTask!.taskId}/approve`, {
      edgeId: 'e2',
      comment: '同意上报',
    });

    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    const doneStep = restoredWin
      .locator('[data-testid="approval-record-step"][data-status="done"]')
      .filter({ hasText: '部门负责人审批' });
    await expect(doneStep).toHaveCount(1);
    await expect(doneStep.getByTestId('approval-record-step-action')).toHaveText('同意');
    await expect(doneStep.getByTestId('approval-record-step-comment')).toContainText('同意上报');

    const countersign = restoredWin.getByTestId('approval-record-countersign');
    await expect(countersign).toContainText('0 / 2');
    await expect(restoredWin.getByTestId('approval-record-current-approver')).toHaveCount(2);

    const futureStep = restoredWin
      .locator('[data-testid="approval-record-step"][data-status="future"]')
      .filter({ hasText: '安全总监加签' });
    await expect(futureStep).toHaveCount(1);

    // ---------- 4. 会签第一人同意：进度 1 / 2，当前节点仍停留在财务复核 ----------
    const financeToken = await loginToken(request, 'finance1', 'finance1-pass');
    const financeTodo = (await apiGet(request, financeToken, '/api/flow-center/todo')) as TodoBody;
    const financeTask = financeTodo.list.find((item) => item.formId === form.id && item.recordId === recordId);
    expect(financeTask, '会签待办').toBeTruthy();
    await apiPost(request, financeToken, `/api/flow-center/tasks/${financeTask!.taskId}/approve`, {
      comment: '会签第一签',
    });

    await page.goto(`/desktop?recordId=${recordId}`);
    const countersignWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(countersignWin.getByTestId('approval-record-countersign')).toContainText('1 / 2');
    await expect(countersignWin.getByTestId('approval-record-status')).toHaveText('审批中');

    // 会签进行中：当前节点卡立即显示本轮已同意人的动作与审批备注，同时保留人员 chips / 进度 / 待审批名单
    const liveCurrent = countersignWin.locator('[data-testid="approval-record-step"][data-status="current"]');
    await expect(liveCurrent).toHaveAttribute('data-node-name', '财务复核');
    await expect(liveCurrent.getByTestId('approval-record-current-approver')).toHaveCount(2);
    await expect(liveCurrent).toContainText('待审批人名单 · 共 1 人');
    await expect(liveCurrent).toContainText('当前待孙倩签署');
    await expect(liveCurrent.getByTestId('approval-record-step-action').filter({ hasText: '同意' })).toHaveCount(1);
    await expect(liveCurrent.getByTestId('approval-record-step-comment')).toContainText('会签第一签');
    await expect(liveCurrent).toContainText('周敏');
    // 当前轮尚未结束：不额外生成同名已结束轮次卡，未来节点预览保持
    await expect(
      countersignWin.locator('[data-testid="approval-record-step"][data-kind="round"][data-node-name="财务复核"]'),
    ).toHaveCount(0);
    await expect(
      countersignWin
        .locator('[data-testid="approval-record-step"][data-status="future"]')
        .filter({ hasText: '安全总监加签' }),
    ).toHaveCount(1);
  });

  test('多次退回后按轮次卡渲染：当前节点仅统计本轮（共 2 人）、未处理文案、会签进度按本轮', async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const { token, adminId } = await adminSession(request);
    await loginAsAdmin(page);

    const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus?pageSize=100');
    const centerMenu = menus.find((item) => item.code === 'flow-center');
    expect(centerMenu, '内置菜单 flow-center').toBeTruthy();
    const role = (await apiPost(request, token, '/api/roles', {
      name: '轮次审批岗',
      menuIds: [centerMenu!.id],
    })) as { id: number };
    const createApprover = async (username: string, name: string): Promise<{ id: number; token: string }> => {
      const user = (await apiPost(request, token, '/api/users', {
        username,
        name,
        password: `${username}-pass`,
        roleIds: [role.id],
      })) as { id: number };
      return { id: user.id, token: await loginToken(request, username, `${username}-pass`) };
    };
    const u2 = await createApprover('round_u2', '刘礼桢');
    const u3 = await createApprover('round_u3', '钱磊');
    const u4 = await createApprover('round_u4', '戴岳');
    const u5 = await createApprover('round_u5', '杜洋洋');

    const form = (await apiPost(request, token, '/api/forms', {
      name: '轮次测试单',
      tableName: 'e2e_t106_round',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number };
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '轮次测试流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '审批1',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
            multiMode: 'or',
          },
          {
            id: 'approve_2',
            type: 'approval',
            name: '审批2',
            x: 540,
            y: 160,
            approver: { type: 'user', userIds: [u2.id, u3.id] },
            multiMode: 'or',
          },
          {
            id: 'approve_3',
            type: 'approval',
            name: '审批3',
            x: 760,
            y: 160,
            approver: { type: 'user', userIds: [u4.id, u5.id] },
            multiMode: 'and',
          },
          { id: 'end', type: 'end', name: '结束', x: 980, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
          { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'approve_1', button: { name: '退回' } },
          { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'approve_3', button: { name: '同意' } },
          { id: 'e5', sourceNodeId: 'approve_3', targetNodeId: 'approve_2', button: { name: '退回' } },
          { id: 'e6', sourceNodeId: 'approve_3', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    })) as { id: number };
    expect(flow.id).toBeGreaterThan(0);
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '轮次测试',
      icon: '📝',
      sort: 291,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    // 打开运行时创建记录并提交审批：当前停在审批1 第 1 轮
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('runtime-field-title').fill('轮次单据');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    await runtimeWin.getByTestId('runtime-submit-approval').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('已提交审批');

    interface DetailTask {
      id: number;
      nodeId: string;
      assigneeId: number;
      status: string;
      round: number;
    }
    interface DetailBody {
      tasks: DetailTask[];
      instance: { status: string; currentNodeId: string | null };
    }
    const readDetail = async (): Promise<DetailBody> => {
      const data = (await apiGet(request, token, `/api/flows/records/${form.id}/${recordId}/detail`)) as {
        detail: DetailBody | null;
      };
      expect(data.detail, '流程详情').toBeTruthy();
      return data.detail!;
    };
    const act = async (
      userToken: string,
      userId: number,
      nodeId: string,
      action: 'approve' | 'reject',
      edgeId: string,
      comment?: string,
    ): Promise<void> => {
      const detail = await readDetail();
      const task = detail.tasks.find(
        (item) => item.nodeId === nodeId && item.assigneeId === userId && item.status === 'pending',
      );
      expect(task, `节点 ${nodeId} 待办（用户 ${userId}）`).toBeTruthy();
      await apiPost(request, userToken, `/api/flow-center/tasks/${task!.id}/${action}`, {
        ...(comment ? { comment } : {}),
        edgeId,
      });
    };

    // 审批1 同意 → 审批2 第 1 轮 u2 退回 → 审批1 第 2 轮同意 → 审批2 第 2 轮 u3 同意（u2 自动取消）
    await act(token, adminId, 'approve_1', 'approve', 'e2', '同意上报');
    await act(u2.token, u2.id, 'approve_2', 'reject', 'e3', '请补充材料');
    await act(token, adminId, 'approve_1', 'approve', 'e2');
    await act(u3.token, u3.id, 'approve_2', 'approve', 'e4');
    // 审批3 第 1 轮（会签）u4 同意、u5 退回 → 当前回到审批2 第 3 轮
    await act(u4.token, u4.id, 'approve_3', 'approve', 'e6');
    await act(u5.token, u5.id, 'approve_3', 'reject', 'e5', '需重新复核');

    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(restoredWin.getByTestId('approval-record-status')).toHaveText('审批中');

    // 当前节点只统计本轮：2 人（历史两轮任务不再混入显示 6 人）
    const currentStep = restoredWin.locator('[data-testid="approval-record-step"][data-status="current"]');
    await expect(currentStep).toHaveAttribute('data-node-name', '审批2');
    await expect(currentStep).toContainText('第 3 轮');
    await expect(currentStep).toContainText('待审批人名单 · 共 2 人');
    await expect(currentStep).toContainText('当前待刘礼桢、钱磊签署');
    await expect(currentStep.getByTestId('approval-record-current-approver')).toHaveCount(2);
    await expect(currentStep).not.toContainText('共 6 人');

    // 已结束轮次卡：同节点同轮归同一张卡；自动取消显示「未处理」；退回保留按钮与目标节点说明
    const roundSteps = restoredWin.locator('[data-testid="approval-record-step"][data-kind="round"]');
    const roundOf = (nodeName: string, roundLabel: string) =>
      restoredWin
        .locator(`[data-testid="approval-record-step"][data-kind="round"][data-node-name="${nodeName}"]`)
        .filter({ hasText: roundLabel });
    const approve2Round1 = roundOf('审批2', '第 1 轮');
    await expect(approve2Round1).toHaveCount(1);
    await expect(approve2Round1.getByTestId('approval-record-round-member')).toHaveCount(2);
    await expect(approve2Round1).toContainText('已驳回');
    await expect(approve2Round1).toContainText('未处理');
    await expect(approve2Round1).not.toContainText('已取消');
    await expect(approve2Round1.getByTestId('approval-record-reject-target')).toContainText(
      '出线按钮「退回」→ 目标节点：审批1',
    );
    const approve2Round2 = roundOf('审批2', '第 2 轮');
    await expect(approve2Round2).toHaveCount(1);
    await expect(approve2Round2).toContainText('已同意');
    await expect(approve2Round2).toContainText('未处理');
    await expect(approve2Round2.getByTestId('approval-record-reject-target')).toHaveCount(0);

    // 审批3 只到达过一次：不显示「第 N 轮」；会签 + 流程回退 + 退回目标保留
    const approve3Round = restoredWin.locator(
      '[data-testid="approval-record-step"][data-kind="round"][data-node-name="审批3"]',
    );
    await expect(approve3Round).toHaveCount(1);
    await expect(approve3Round).not.toContainText('第 1 轮');
    await expect(approve3Round).toContainText('会签');
    await expect(approve3Round).toContainText('流程回退');
    await expect(approve3Round.getByTestId('approval-record-reject-target')).toContainText(
      '出线按钮「退回」→ 目标节点：审批2',
    );
    // 审批1 到达两次：第 1 轮 / 第 2 轮
    await expect(
      restoredWin.locator('[data-testid="approval-record-step"][data-kind="round"][data-node-name="审批1"]'),
    ).toHaveCount(2);
    await expect(roundOf('审批1', '第 1 轮')).toHaveCount(1);
    await expect(roundOf('审批1', '第 2 轮')).toHaveCount(1);
    await expect(roundSteps).toHaveCount(5);

    // 审批2 第 3 轮同意 → 审批3 第 2 轮：会签进度只按本轮（0 / 2，而非跨轮累加的 1 / 4）
    await act(u2.token, u2.id, 'approve_2', 'approve', 'e4');
    await page.goto(`/desktop?recordId=${recordId}`);
    const secondWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    const secondCurrent = secondWin.locator('[data-testid="approval-record-step"][data-status="current"]');
    await expect(secondCurrent).toHaveAttribute('data-node-name', '审批3');
    await expect(secondCurrent).toContainText('第 2 轮');
    await expect(secondCurrent).toContainText('待审批人名单 · 共 2 人');
    await expect(secondCurrent.getByTestId('approval-record-countersign')).toContainText('0 / 2');
    await expect(secondCurrent.getByTestId('approval-record-countersign')).not.toContainText('1 / 4');
    await expect(secondCurrent.getByTestId('approval-record-current-approver')).toHaveCount(2);
  });

  test('会签进行中：当前节点卡即时显示会签审批备注与转交 / 撤回转交 / 退回转交人目标', async ({ page, request }) => {
    test.setTimeout(300_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    const signerA = await createFlowCenterUser(request, token, 'live_signer_a', '周敏');
    const signerB = await createFlowCenterUser(request, token, 'live_signer_b', '孙倩');
    const delegate = await createFlowCenterUser(request, token, 'live_delegate', '吴用');

    const form = (await apiPost(request, token, '/api/forms', {
      name: '会签即时记录单',
      tableName: 'e2e_t119_live',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number };
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '会签即时记录流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '会签审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [signerA.id, signerB.id] },
            multiMode: 'and',
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意', commentEnabled: true } },
        ],
      },
    })) as { id: number };
    expect(flow.id).toBeGreaterThan(0);
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '会签即时记录',
      icon: '📝',
      sort: 292,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };
    const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '会签即时记录单',
    })) as { id: number };
    const submitted = await apiPost(request, token, '/api/flows/submit', {
      formId: form.id,
      recordId: record.id,
      flowId: flow.id,
    });
    expect((submitted as { instance?: { status?: string } }).instance?.status, '提交审批').toBe('running');

    // 打开表单菜单窗口后，以记录只读页刷新观察审批记录组件
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    const openRecord = async (): Promise<Locator> => {
      await page.goto(`/desktop?recordId=${record.id}`);
      const win = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
      await expect(win.getByTestId('approval-record-status')).toHaveText('审批中');
      return win;
    };
    const currentOf = (win: Locator) => win.locator('[data-testid="approval-record-step"][data-status="current"]');
    interface TodoBody {
      list: Array<{ taskId: number; formId: number; recordId: number }>;
    }
    const pendingTask = async (userToken: string): Promise<number> => {
      const body = (await apiGet(request, userToken, '/api/flow-center/todo')) as TodoBody;
      const item = body.list.find((todo) => todo.formId === form.id && todo.recordId === record.id);
      expect(item, '待办任务').toBeTruthy();
      return item!.taskId;
    };

    // 初始：会签审批进行中，当前节点卡仅有名单 / 进度 / 人员 chips，无动作记录
    const initialWin = await openRecord();
    const initialCurrent = currentOf(initialWin);
    await expect(initialCurrent).toHaveAttribute('data-node-name', '会签审批');
    await expect(initialWin.getByTestId('approval-record-countersign')).toContainText('0 / 2');
    await expect(initialCurrent.getByTestId('approval-record-current-approver')).toHaveCount(2);
    await expect(initialCurrent).toContainText('待审批人名单 · 共 2 人');
    await expect(initialCurrent.getByTestId('approval-record-step-action')).toHaveCount(0);
    await expect(initialWin.locator('[data-testid="approval-record-step"][data-kind="round"]')).toHaveCount(0);

    // 1) 会签第一人同意并填写审批备注：当前节点卡立即显示备注（进度 1 / 2、chips 与待审批名单保留）
    await apiPost(request, signerA.token, `/api/flow-center/tasks/${await pendingTask(signerA.token)}/approve`, {
      comment: '会签第一签备注',
    });
    const afterApprove = await openRecord();
    const approveCurrent = currentOf(afterApprove);
    await expect(afterApprove.getByTestId('approval-record-countersign')).toContainText('1 / 2');
    await expect(approveCurrent.getByTestId('approval-record-current-approver')).toHaveCount(2);
    await expect(approveCurrent).toContainText('待审批人名单 · 共 1 人');
    await expect(approveCurrent).toContainText('当前待孙倩签署');
    await expect(approveCurrent.getByTestId('approval-record-step-action').filter({ hasText: '同意' })).toHaveCount(1);
    await expect(
      approveCurrent.getByTestId('approval-record-step-comment').filter({ hasText: '会签第一签备注' }),
    ).toHaveCount(1);
    await expect(approveCurrent).toContainText('周敏');

    // 2) 孙倩转交给吴用（带备注）：当前节点卡立即显示转交动作、备注与目标用户
    await apiPost(request, signerB.token, `/api/flow-center/tasks/${await pendingTask(signerB.token)}/transfer`, {
      targetUserId: delegate.id,
      comment: '请吴用代签',
    });
    const afterTransfer = await openRecord();
    const transferCurrent = currentOf(afterTransfer);
    await expect(afterTransfer.getByTestId('approval-record-countersign')).toBeVisible();
    await expect(
      transferCurrent.getByTestId('approval-record-current-approver').filter({ hasText: '孙倩' }),
    ).toHaveCount(1);
    await expect(transferCurrent).toContainText('待审批人名单 · 共 1 人');
    await expect(transferCurrent).toContainText('当前待吴用签署');
    await expect(transferCurrent.getByTestId('approval-record-step-action').filter({ hasText: '转交' })).toHaveCount(1);
    await expect(
      transferCurrent.getByTestId('approval-record-step-comment').filter({ hasText: '请吴用代签' }),
    ).toHaveCount(1);
    await expect(
      transferCurrent.getByTestId('approval-record-reject-target').filter({ hasText: '转交给：吴用' }),
    ).toHaveCount(1);

    // 3) 孙倩撤回转交（带备注）：当前节点卡立即显示撤回对象「吴用」并恢复孙倩为待处理
    await apiPost(
      request,
      signerB.token,
      `/api/flow-center/tasks/${await pendingTask(delegate.token)}/transfer-revoke`,
      {
        comment: '先收回自己处理',
      },
    );
    const afterRevoke = await openRecord();
    const revokeCurrent = currentOf(afterRevoke);
    await expect(revokeCurrent.getByTestId('approval-record-step-action').filter({ hasText: '撤回转交' })).toHaveCount(
      1,
    );
    await expect(
      revokeCurrent.getByTestId('approval-record-step-comment').filter({ hasText: '先收回自己处理' }),
    ).toHaveCount(1);
    await expect(
      revokeCurrent.getByTestId('approval-record-reject-target').filter({ hasText: '撤回对 吴用 的转交' }),
    ).toHaveCount(1);
    await expect(revokeCurrent).toContainText('当前待孙倩签署');
    await expect(
      revokeCurrent
        .getByTestId('approval-record-current-approver')
        .filter({ hasText: '孙倩' })
        .filter({ hasText: '待处理' }),
    ).toHaveCount(1);

    // 4) 孙倩再次转交给吴用，吴用退回转交人（带备注）：当前节点卡立即显示退回目标「孙倩」
    await apiPost(request, signerB.token, `/api/flow-center/tasks/${await pendingTask(signerB.token)}/transfer`, {
      targetUserId: delegate.id,
    });
    await apiPost(
      request,
      delegate.token,
      `/api/flow-center/tasks/${await pendingTask(delegate.token)}/transfer-return`,
      {
        comment: '我不便代签',
      },
    );
    const afterReturn = await openRecord();
    const returnCurrent = currentOf(afterReturn);
    await expect(
      returnCurrent.getByTestId('approval-record-step-action').filter({ hasText: '退回转交人' }),
    ).toHaveCount(1);
    await expect(
      returnCurrent.getByTestId('approval-record-step-comment').filter({ hasText: '我不便代签' }),
    ).toHaveCount(1);
    await expect(
      returnCurrent.getByTestId('approval-record-reject-target').filter({ hasText: '退回给：孙倩' }),
    ).toHaveCount(1);
    await expect(afterReturn.getByTestId('approval-record-countersign')).toBeVisible();
    await expect(returnCurrent).toContainText('待审批人名单 · 共 1 人');
    await expect(returnCurrent).toContainText('当前待孙倩签署');
    // 当前轮尚未结束：不生成已结束轮次卡
    await expect(afterReturn.locator('[data-testid="approval-record-step"][data-kind="round"]')).toHaveCount(0);
  });

  test('设计器画布：审批记录组件渲染 miniature 步骤条预览（禁用态，替换一行文字占位）', async ({ page }) => {
    test.setTimeout(120_000);
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('步骤条占位单');
    await designer.getByTestId('designer-table-name').fill('e2e_t90_placeholder');

    await clickPaletteItem(designer, '审批记录');

    const preview = designer.getByTestId('designer-approval-record-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('aria-disabled', 'true');
    await expect(preview.getByTestId('designer-approval-record-step')).toHaveCount(4);
    await expect(preview).toContainText('发起申请');
    await expect(preview).toContainText('或签');
    // 不再渲染旧的一行文字占位
    await expect(designer.locator('.lc-fc-placeholder[data-lc-type="lcApprovalRecord"]')).toHaveCount(0);
  });
});
