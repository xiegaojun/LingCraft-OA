import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickPaletteItem,
  loginAsAdmin,
  loginToken,
  windowFor,
} from '../helpers';

/** 审批记录组件（#90）：纵向步骤条四态渲染、多分支标注与设计器画布 miniature 预览 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, menus: true, flows: true, forms: true });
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
