import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  apiPut,
  cleanupTestData,
  createApprovalFlowFixture,
  createUserWithPermissions,
  loginAs,
  loginToken,
  menuIdByCode,
  waitDesktopReady,
  windowFor,
} from '../helpers';

/** 待办浮窗用例后清理：用户 → 角色 → 流程 → 表单/菜单（覆盖流程、审批元数据与测试菜单清理） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, users: true, roles: true, flows: true, forms: true });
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

  test('点击浮窗条目打开记录只读详情页，同意后浮窗数量与列表即时刷新', async ({ page, request }) => {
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

    // 审批人仅有工作台菜单权限（无该表单菜单）：打开工作台窗口并在其中开「查看：请假单」子标签（与视图「查看」一致）
    const workbench = windowFor(page, 'flow-center');
    await expect(workbench).toBeVisible();
    const detailPane = workbench.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane).toBeVisible();
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-form-name')).toHaveText('请假单');
    await expect(detailPane.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(detailPane.getByTestId('runtime-field-title')).toHaveValue('年假申请');
    await expect(detailPane.getByTestId('runtime-flow-status')).toHaveText('审批中（只读）');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toBeVisible();

    // 节点未开启审批备注（缺省关）：点击「同意」直接执行 → 详情页原地刷新，浮窗数量/列表即时刷新
    await expect(page.getByTestId('flow-comment-dialog')).toHaveCount(0);
    await detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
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

  test('有该表单菜单权限时：点击浮窗条目直接打开表单窗口的根标签只读详情（与视图「查看」一致）', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const approver = await createUserWithPermissions(request, token, {
      username: 'todo_approver_menu',
      name: '表单菜单审批人',
      password: 'todo-approver-menu-pass',
      roleName: 'todo-approver-menu-role',
      menuIds: [flowCenterMenuId],
    });
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '菜单请假单',
      tableName: 'e2e_todo_widget_form_menu',
      flowName: '菜单请假审批',
      nodeName: '主管审批',
      approverIds: [approver.id],
    });
    // 补授指向该表单的表单菜单：浮窗点击条目走「有表单菜单权限」分支（打开表单菜单窗口根标签只读详情）
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '菜单请假单',
      icon: '📝',
      sort: 961,
      contentType: 'form',
      target: String(fixture.formId),
    })) as { id: number };
    await apiPut(request, token, `/api/roles/${approver.roleId}`, { menuIds: [flowCenterMenuId, formMenu.id] });
    const approverToken = await loginToken(request, approver.username, approver.password);
    await fixture.submit('菜单年假申请');

    await loginAs(page, approver.username, approver.password);
    await waitDesktopReady(page);
    const widget = page.getByTestId('todo-widget');
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('1');
    await widget.getByTestId('todo-widget-item').first().click();

    // 有表单菜单权限：打开该表单菜单窗口的根标签只读详情（不打开工作台窗口）
    const formWin = page.locator(`[data-testid="window"][data-menu-id="${formMenu.id}"]`);
    await expect(formWin).toBeVisible();
    const detailPane = formWin.getByTestId('form-runtime-view');
    await expect(detailPane).toBeVisible();
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detailPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-form-name')).toHaveText('菜单请假单');
    await expect(detailPane.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(detailPane.getByTestId('runtime-field-title')).toHaveValue('菜单年假申请');
    await expect(detailPane.getByTestId('runtime-flow-status')).toHaveText('审批中（只读）');
    await expect(detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' })).toBeVisible();
    // 当前待办审批人可转交
    await expect(detailPane.getByTestId('runtime-transfer-user-select')).toBeVisible();
    await expect(detailPane.getByTestId('runtime-transfer-submit')).toBeVisible();
    await expect(windowFor(page, 'flow-center')).toHaveCount(0);

    await detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(widget.getByTestId('todo-widget-badge')).toHaveText('0');
    await expect(widget.getByTestId('todo-widget-empty')).toHaveText('暂无待办');

    const todos = (await apiGet(request, approverToken, '/api/flow-center/todo')) as { total: number };
    expect(todos.total).toBe(0);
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
