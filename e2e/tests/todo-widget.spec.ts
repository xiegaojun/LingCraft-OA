import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPut,
  cleanupTestData,
  createApprovalFlowFixture,
  createUserWithPermissions,
  loginAs,
  loginToken,
  menuIdByCode,
} from '../helpers';

/** 待办浮窗用例后清理：用户 → 角色 → 流程 → 软删表单（覆盖流程与审批元数据清理） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, flows: true, forms: true });
});

interface ApproverFixture {
  id: number;
  username: string;
  password: string;
  token: string;
}

/** 创建拥有工作台（flow-center）菜单权限的审批人并取其登录令牌 */
async function createFlowCenterApprover(
  request: APIRequestContext,
  adminToken: string,
  suffix: string,
): Promise<ApproverFixture> {
  const flowCenterMenuId = await menuIdByCode(request, adminToken, 'flow-center');
  const user = await createUserWithPermissions(request, adminToken, {
    username: `todo_approver_${suffix}`,
    name: `待办审批人${suffix}`,
    password: `todo-approver-${suffix}-pass`,
    roleName: `todo-approver-role-${suffix}`,
    menuIds: [flowCenterMenuId],
  });
  const token = await loginToken(request, user.username, user.password);
  return { id: user.id, username: user.username, password: user.password, token };
}

/** 等待桌面加载完成（加载遮罩消失） */
async function waitDesktopReady(page: import('@playwright/test').Page): Promise<void> {
  await expect(page).toHaveURL(/\/desktop$/);
  await expect(page.getByTestId('desktop')).toBeVisible();
  await expect(page.getByTestId('desktop-loading')).toHaveCount(0);
}

test.describe('桌面待办浮窗（Seam B）', () => {
  test('有工作台权限的用户桌面显示待办浮窗与数量、可展开完整列表；无权限用户不显示', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const adminUser = (await apiGet(request, token, '/api/auth/me')) as { name: string };
    const approver = await createFlowCenterApprover(request, token, 'a');
    const outsider = await createUserWithPermissions(request, token, {
      username: 'todo_outsider',
      name: '无权限用户',
      password: 'todo-outsider-pass',
      roleName: 'todo-outsider-role',
      menuIds: [],
    });

    const flow = await createApprovalFlowFixture(request, token, {
      formName: '待办单',
      tableName: 'e2e_todo_widget_list',
      flowName: '待办浮窗审批',
      nodeName: '主管审批',
      approverIds: [approver.id],
    });
    for (const title of ['待办一', '待办二', '待办三', '待办四']) {
      await flow.submit(title);
    }

    // 有权限用户：浮窗显示、数量徽标、前 3 条摘要（标题/流程名/节点/发起人/时间）
    await loginAs(page, approver.username, approver.password);
    await waitDesktopReady(page);
    const widget = page.getByTestId('todo-widget');
    await expect(widget).toBeVisible();
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('4');
    await expect(widget.getByTestId('todo-widget-item')).toHaveCount(3);

    // 浮窗不遮挡桌面图标：所有图标与浮窗包围盒无交叠（桌面为浮窗预留右侧空间）
    const widgetBox = await widget.boundingBox();
    expect(widgetBox).not.toBeNull();
    const iconBoxes = await page.locator('.desktop-icon').evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }),
    );
    expect(iconBoxes.length).toBeGreaterThan(0);
    for (const box of iconBoxes) {
      const overlaps =
        box.x < widgetBox!.x + widgetBox!.width &&
        box.x + box.width > widgetBox!.x &&
        box.y < widgetBox!.y + widgetBox!.height &&
        box.y + box.height > widgetBox!.y;
      expect(overlaps).toBe(false);
    }

    const firstItem = widget.getByTestId('todo-widget-item').first();
    await expect(firstItem).toContainText('待办');
    await expect(firstItem).toContainText('待办浮窗审批');
    await expect(firstItem).toContainText('主管审批');
    await expect(firstItem).toContainText(adminUser.name);
    await expect(firstItem).toContainText(/\d{4}-\d{2}-\d{2}/);

    // 展开完整列表 / 收起
    const toggle = widget.getByTestId('todo-widget-toggle');
    await expect(toggle).toHaveText('展开全部（4）');
    await toggle.click();
    await expect(widget.getByTestId('todo-widget-item')).toHaveCount(4);
    for (const title of ['待办一', '待办二', '待办三', '待办四']) {
      await expect(widget).toContainText(title);
    }
    await expect(toggle).toHaveText('收起');
    await toggle.click();
    await expect(widget.getByTestId('todo-widget-item')).toHaveCount(3);

    // 无工作台权限用户：不显示待办浮窗
    const outsiderContext = await browser.newContext();
    const outsiderPage = await outsiderContext.newPage();
    try {
      await loginAs(outsiderPage, outsider.username, 'todo-outsider-pass');
      await waitDesktopReady(outsiderPage);
      await expect(outsiderPage.getByTestId('todo-widget')).toHaveCount(0);
      void outsider;
    } finally {
      await outsiderContext.close();
    }
  });

  test('设置关闭待办浮窗开关后浮窗隐藏，重新开启后恢复', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterApprover(request, token, 'b');
    const flow = await createApprovalFlowFixture(request, token, {
      formName: '开关单',
      tableName: 'e2e_todo_widget_setting',
      flowName: '开关审批',
      approverIds: [approver.id],
    });
    await flow.submit('开关待办');

    await loginAs(page, approver.username, approver.password);
    await waitDesktopReady(page);
    await expect(page.getByTestId('todo-widget')).toBeVisible();
    await expect(page.getByTestId('todo-widget-badge')).toHaveText('1');

    // 关闭开关（服务端偏好）→ 刷新桌面后浮窗隐藏
    await apiPut(request, approver.token, '/api/settings', { todoWidgetEnabled: false });
    await page.reload();
    await waitDesktopReady(page);
    await expect(page.getByTestId('todo-widget')).toHaveCount(0);

    // 重新开启 → 刷新桌面后浮窗恢复
    await apiPut(request, approver.token, '/api/settings', { todoWidgetEnabled: true });
    await page.reload();
    await waitDesktopReady(page);
    await expect(page.getByTestId('todo-widget')).toBeVisible();
    await expect(page.getByTestId('todo-widget-badge')).toHaveText('1');
  });

  test('点击浮窗条目打开流程详情抽屉，同意后浮窗数量与列表即时刷新', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterApprover(request, token, 'c');
    const flow = await createApprovalFlowFixture(request, token, {
      formName: '请假单',
      tableName: 'e2e_todo_widget_detail',
      flowName: '请假审批',
      nodeName: '主管审批',
      approverIds: [approver.id],
    });
    await flow.submit('年假申请');

    await loginAs(page, approver.username, approver.password);
    await waitDesktopReady(page);
    const widget = page.getByTestId('todo-widget');
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    const item = widget.getByTestId('todo-widget-item').first();
    await expect(item).toContainText('年假申请');
    await item.click();

    // 与工作台一致的流程详情抽屉：基本信息、进度、业务数据（只读）、审批历史与审批处理面板
    const drawer = page.getByTestId('flow-detail');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('flow-detail-flow-name')).toHaveText('请假审批');
    await expect(drawer.getByTestId('flow-detail-status')).toHaveText('审批中');
    await expect(drawer.locator('[data-field="title"]')).toHaveText('年假申请');
    const progressItems = drawer.getByTestId('flow-progress-item');
    await expect(progressItems).toHaveCount(3);
    await expect(progressItems.nth(0)).toHaveAttribute('data-status', 'done');
    await expect(progressItems.nth(1)).toHaveAttribute('data-status', 'current');
    await expect(progressItems.nth(2)).toHaveAttribute('data-status', 'pending');
    await expect(drawer.getByTestId('flow-detail-history')).toContainText('暂无审批记录');
    await expect(drawer.getByTestId('flow-approve-panel')).toBeVisible();

    // 填写审批意见并同意 → 抽屉关闭，浮窗数量/列表即时刷新
    await drawer.getByTestId('flow-approve-comment').fill('同意请假');
    await drawer.getByTestId('flow-approve-submit').click();
    await expect(drawer).toBeHidden();
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('0');
    await expect(widget.getByTestId('todo-widget-empty')).toHaveText('暂无待办');
    await expect(widget.getByTestId('todo-widget-item')).toHaveCount(0);

    const todos = (await apiGet(request, approver.token, '/api/flow-center/todo')) as {
      list: unknown[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(todos.list).toHaveLength(0);
    expect(todos).toMatchObject({ total: 0, page: 1, pageSize: 10 });
  });

  test('60s 轮询刷新待办；请求失败保留上次数据并提示重试', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const approver = await createFlowCenterApprover(request, token, 'd');
    const flow = await createApprovalFlowFixture(request, token, {
      formName: '轮询单',
      tableName: 'e2e_todo_widget_poll',
      flowName: '轮询审批',
      approverIds: [approver.id],
    });
    await flow.submit('轮询待办一');

    // 首次加载失败：提示错误与重试，无残留数据
    const todoPattern = '**/api/flow-center/todo*';
    const failTodo = (route: import('@playwright/test').Route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ code: 500, message: '待办服务暂不可用', data: null }),
      });
    await page.clock.install();
    await page.route(todoPattern, failTodo);
    await loginAs(page, approver.username, approver.password);
    await waitDesktopReady(page);
    const widget = page.getByTestId('todo-widget');
    await expect(widget).toBeVisible();
    await expect(widget.getByTestId('todo-widget-error')).toContainText('待办服务暂不可用');
    await expect(widget.getByTestId('todo-widget-item')).toHaveCount(0);

    // 恢复后点击重试：加载成功
    await page.unroute(todoPattern);
    await widget.getByTestId('todo-widget-retry').click();
    await expect(widget.getByTestId('todo-widget-error')).toHaveCount(0);
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    await expect(widget.getByTestId('todo-widget-item')).toContainText('轮询待办一');

    // 新增待办后不立即变化；60s 轮询后出现在浮窗
    await flow.submit('轮询待办二');
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    await page.clock.fastForward(60_000);
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('2');
    await expect(widget.getByTestId('todo-widget-list')).toContainText('轮询待办二');

    // 再次请求失败：保留上次数据并显示可重试提示
    await page.route(todoPattern, failTodo);
    await widget.getByTestId('todo-widget-refresh').click();
    await expect(widget.getByTestId('todo-widget-error')).toContainText('待办服务暂不可用');
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('2');
    await expect(widget.getByTestId('todo-widget-list')).toContainText('轮询待办二');

    // 重试成功：错误提示消失
    await page.unroute(todoPattern);
    await widget.getByTestId('todo-widget-retry').click();
    await expect(widget.getByTestId('todo-widget-error')).toHaveCount(0);
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('2');
  });

  test('退出登录并切换用户后不残留上一位用户的待办', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const approverA = await createFlowCenterApprover(request, token, 'e');
    const approverB = await createFlowCenterApprover(request, token, 'f');
    const flowA = await createApprovalFlowFixture(request, token, {
      formName: '甲单',
      tableName: 'e2e_todo_widget_user_a',
      flowName: '甲用户审批',
      approverIds: [approverA.id],
    });
    const flowB = await createApprovalFlowFixture(request, token, {
      formName: '乙单',
      tableName: 'e2e_todo_widget_user_b',
      flowName: '乙用户审批',
      approverIds: [approverB.id],
    });
    await flowA.submit('甲用户待办');
    await flowB.submit('乙用户待办');

    // 用户 A：浮窗显示自己的待办
    await loginAs(page, approverA.username, approverA.password);
    await waitDesktopReady(page);
    const widget = page.getByTestId('todo-widget');
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    await expect(widget.getByTestId('todo-widget-list')).toContainText('甲用户待办');
    await expect(widget).not.toContainText('乙用户待办');

    // 退出登录 → 同一浏览器登录用户 B：只显示 B 的待办，不残留 A 的数据
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await loginAs(page, approverB.username, approverB.password);
    await waitDesktopReady(page);
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    await expect(widget.getByTestId('todo-widget-list')).toContainText('乙用户待办');
    await expect(widget).not.toContainText('甲用户待办');
  });
});
