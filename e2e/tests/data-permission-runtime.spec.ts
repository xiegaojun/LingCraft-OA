import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  apiPut,
  cleanupTestData,
  fillControl,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openWindowByIcon,
  waitDesktopReady,
} from '../helpers';

/**
 * 业务数据权限运行时回归（票 #136，Seam B，真实 Chrome + 后端）：
 * - 受限用户打开视图/表单运行时只见本人记录、总数正确，界面不存在任何数据权限提示横幅/标识；
 * - 同一用户解除受限或对照非受限用户可见全部记录；关联字段正常带出；
 * - 看板统计保持全局口径；工作台待办仍显示他人发起的任务，可打开记录只读详情与审批记录并完成审批；
 * - 仅开启角色或仅开启部门开关（经 UI 配置）即可使对应成员在运行时受限。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    menus: true,
    views: true,
    dashboards: true,
    flows: true,
    forms: true,
    depts: true,
  });
});

const DATA_PERMISSION_HINT = /已开启数据权限|仅显示本人|仅本人数据|仅查看本人新建/;

/** 业务界面不得出现任何数据权限提示横幅/标识（提示文案与专门 testid 均不得存在） */
async function expectNoDataPermissionHint(scope: Locator): Promise<void> {
  await expect(scope.locator('[data-testid*="data-permission"]')).toHaveCount(0);
  await expect(scope.getByText(DATA_PERMISSION_HINT)).toHaveCount(0);
  await expect(scope.getByText('数据权限')).toHaveCount(0);
}

interface RecordBody {
  id: number;
  [field: string]: unknown;
}

/** 以指定用户令牌经 API 新建业务记录（X-Menu-Id 为表单入口菜单） */
async function createRecordAs(
  request: APIRequestContext,
  token: string,
  formId: number,
  menuId: number,
  data: Record<string, unknown>,
): Promise<RecordBody> {
  const res = await request.post(`/api/forms/${formId}/records`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Menu-Id': String(menuId) },
    data,
  });
  expect(res.ok(), `POST /api/forms/${formId}/records`).toBeTruthy();
  return (await res.json()).data as RecordBody;
}

/** 双击桌面菜单图标打开窗口并最大化（等待窗口可见） */
async function openMenuWindow(page: Page, menuId: number): Promise<Locator> {
  const icon = page.locator(`.desktop-icon[data-menu-id="${menuId}"]`);
  await expect(icon).toBeVisible();
  await icon.dispatchEvent('dblclick');
  const win = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
  await expect(win).toBeVisible();
  await win.getByTestId('window-maximize').click();
  return win;
}

async function openViewWindow(page: Page, menuId: number, viewName: string): Promise<Locator> {
  const win = await openMenuWindow(page, menuId);
  await expect(win.getByTestId('view-runtime-name')).toHaveText(viewName);
  await expect(win.getByTestId('view-runtime-table')).toBeVisible();
  return win;
}

async function logout(page: Page): Promise<void> {
  await page.getByTestId('logout').click();
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
}

test.describe('数据权限运行时：视图列表/关联字段/看板/工作台待办（Seam B）', () => {
  test('受限用户视图运行时只见本人记录且无任何提示，关联字段正常带出；非受限与解除受限后可见全部', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);

    // ---------- 夹具：客户 + 订单表单（关联客户）、单表/组合视图与菜单、受限/非受限用户 ----------
    const customerForm = (await apiPost(request, token, '/api/forms', {
      name: 'DP 运行时客户',
      tableName: 'e2e_dp_rt_customer',
      fields: [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }],
    })) as { id: number };
    const c1 = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: '客户甲DP',
    })) as { id: number };
    const c2 = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: '客户乙DP',
    })) as { id: number };
    const orderForm = (await apiPost(request, token, '/api/forms', {
      name: 'DP 运行时订单',
      tableName: 'e2e_dp_rt_order',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'customer', label: '客户', type: 'relation', targetFormId: customerForm.id },
      ],
    })) as { id: number };
    const orderMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 运行时订单入口',
      icon: '📝',
      sort: 262,
      contentType: 'form',
      target: orderForm.id,
    })) as { id: number };
    const singleView = (await apiPost(request, token, '/api/views', {
      name: 'DP 运行时单表视图',
      formId: orderForm.id,
      pageSize: 20,
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
      ],
      searchItems: [{ field: 'title', operator: 'contains', control: 'input' }],
    })) as { id: number };
    const singleMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 运行时单表菜单',
      icon: '📋',
      sort: 263,
      contentType: 'view',
      target: String(singleView.id),
    })) as { id: number };
    const joinView = (await apiPost(request, token, '/api/views', {
      name: 'DP 运行时组合视图',
      sourceType: 'join',
      formId: orderForm.id,
      pageSize: 20,
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
        { field: 'customer.customer_name', title: '客户名称' },
      ],
    })) as { id: number };
    const joinMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 运行时组合菜单',
      icon: '📋',
      sort: 264,
      contentType: 'view',
      target: String(joinView.id),
    })) as { id: number };

    const restrictedRole = (await apiPost(request, token, '/api/roles', {
      name: 'DP 运行时受限角色',
      menuIds: [orderMenu.id, singleMenu.id, joinMenu.id],
      buttonIds: [],
    })) as { id: number };
    const restrictedUser = (await apiPost(request, token, '/api/users', {
      username: 'dp_rt_viewer',
      name: 'DP 视图受限用户',
      password: 'dp_rt_viewer-pass',
      roleIds: [restrictedRole.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${restrictedUser.id}`, { dataPermission: true });

    const normalRole = (await apiPost(request, token, '/api/roles', {
      name: 'DP 运行时普通角色',
      menuIds: [orderMenu.id, singleMenu.id, joinMenu.id],
      buttonIds: [],
    })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'dp_rt_normal',
      name: 'DP 视图普通用户',
      password: 'dp_rt_normal-pass',
      roleIds: [normalRole.id],
    });

    // 记录：管理员 2 条（关联管理员的客户），受限用户 2 条（关联管理员的客户），普通用户 1 条
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: '管理员订单一',
      amount: 400,
      customer: c1.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: '管理员订单二',
      amount: 500,
    });
    const restrictedToken = await loginToken(request, 'dp_rt_viewer', 'dp_rt_viewer-pass');
    await createRecordAs(request, restrictedToken, orderForm.id, orderMenu.id, {
      title: '本人订单一',
      amount: 100,
      customer: c1.id,
    });
    await createRecordAs(request, restrictedToken, orderForm.id, orderMenu.id, {
      title: '本人订单二',
      amount: 300,
      customer: c2.id,
    });
    const normalToken = await loginToken(request, 'dp_rt_normal', 'dp_rt_normal-pass');
    await createRecordAs(request, normalToken, orderForm.id, orderMenu.id, {
      title: '普通用户订单',
      amount: 200,
    });

    // ---------- 1. 受限用户登录：单表视图仅见本人 2 条，总数正确，无任何提示 ----------
    await loginAs(page, 'dp_rt_viewer', 'dp_rt_viewer-pass');
    await waitDesktopReady(page);
    const singleWin = await openViewWindow(page, singleMenu.id, 'DP 运行时单表视图');
    const singleRows = singleWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(singleRows).toHaveCount(2);
    await expect(singleWin.getByTestId('view-pagination')).toContainText('共 2 条');
    await expect(singleRows.filter({ hasText: '本人订单一' })).toHaveCount(1);
    await expect(singleRows.filter({ hasText: '本人订单二' })).toHaveCount(1);
    await expect(singleRows.filter({ hasText: '管理员订单一' })).toHaveCount(0);
    await expectNoDataPermissionHint(singleWin);

    // 筛选基于本人数据：搜索「管理员」无结果；重置恢复 2 条
    await fillControl(singleWin.getByTestId('view-search-input-title'), '管理员');
    await singleWin.getByTestId('view-search-btn').click();
    await expect(singleRows).toHaveCount(0);
    await expect(singleWin.getByTestId('view-runtime-table')).toContainText('暂无数据');
    await expect(singleWin.getByTestId('view-pagination')).toContainText('共 0 条');
    await singleWin.getByTestId('view-search-reset').click();
    await expect(singleRows).toHaveCount(2);
    await expect(singleWin.getByTestId('view-pagination')).toContainText('共 2 条');
    await singleWin.getByTestId('window-close').click();
    await expect(singleWin).toHaveCount(0);

    // ---------- 2. 组合视图：仅主表本人 2 条，被关联表（管理员创建）字段正常带出 ----------
    const joinWin = await openViewWindow(page, joinMenu.id, 'DP 运行时组合视图');
    const joinRows = joinWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(joinRows).toHaveCount(2);
    await expect(joinWin.getByTestId('view-pagination')).toContainText('共 2 条');
    const rowOwn1 = joinRows.filter({ hasText: '本人订单一' });
    const rowOwn2 = joinRows.filter({ hasText: '本人订单二' });
    await expect(rowOwn1).toHaveCount(1);
    await expect(rowOwn1.getByTestId('view-cell-customer.customer_name')).toHaveText('客户甲DP');
    await expect(rowOwn2).toHaveCount(1);
    await expect(rowOwn2.getByTestId('view-cell-customer.customer_name')).toHaveText('客户乙DP');
    await expect(joinRows.filter({ hasText: '管理员订单一' })).toHaveCount(0);
    await expectNoDataPermissionHint(joinWin);
    await joinWin.getByTestId('window-close').click();
    await expect(joinWin).toHaveCount(0);

    // ---------- 3. 非受限对照用户登录：同一视图可见全部 5 条 ----------
    await logout(page);
    await loginAs(page, 'dp_rt_normal', 'dp_rt_normal-pass');
    await waitDesktopReady(page);
    const normalWin = await openViewWindow(page, singleMenu.id, 'DP 运行时单表视图');
    const normalRows = normalWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(normalRows).toHaveCount(5);
    await expect(normalWin.getByTestId('view-pagination')).toContainText('共 5 条');
    await expect(normalRows.filter({ hasText: '管理员订单一' })).toHaveCount(1);
    await expect(normalRows.filter({ hasText: '本人订单一' })).toHaveCount(1);
    await logout(page);

    // ---------- 4. 同一受限用户解除限制后可见全部 5 条 ----------
    await apiPut(request, token, `/api/users/${restrictedUser.id}`, { dataPermission: false });
    await loginAs(page, 'dp_rt_viewer', 'dp_rt_viewer-pass');
    await waitDesktopReady(page);
    const unlockedWin = await openViewWindow(page, singleMenu.id, 'DP 运行时单表视图');
    const unlockedRows = unlockedWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(unlockedRows).toHaveCount(5);
    await expect(unlockedWin.getByTestId('view-pagination')).toContainText('共 5 条');
    await expect(unlockedRows.filter({ hasText: '管理员订单一' })).toHaveCount(1);
    await expectNoDataPermissionHint(unlockedWin);
  });

  test('受限用户看板仍为全局统计；工作台待办可见他人发起任务，可打开只读详情与审批记录并完成审批', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');

    // ---------- 夹具：审批表单（含审批记录组件）+ 流程（审批人=受限用户）+ 统计表单与看板 ----------
    const approvalForm = (await apiPost(request, token, '/api/forms', {
      name: 'DP 审批单',
      tableName: 'e2e_dp_rt_approval',
      fields: [{ name: 'reason', label: '事由', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'reason' },
        { type: 'approvalRecord', title: '审批记录' },
      ],
    })) as { id: number };
    const approvalMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 审批单入口',
      icon: '📝',
      sort: 265,
      contentType: 'form',
      target: approvalForm.id,
    })) as { id: number };
    const statsForm = (await apiPost(request, token, '/api/forms', {
      name: 'DP 统计单',
      tableName: 'e2e_dp_rt_stats',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
      ],
    })) as { id: number };
    const statsMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 统计单入口',
      icon: '📝',
      sort: 266,
      contentType: 'form',
      target: statsForm.id,
    })) as { id: number };
    const dashboard = (await apiPost(request, token, '/api/dashboards', {
      name: 'DP 运行时看板',
      charts: [
        {
          id: 'dp-count',
          type: 'metric',
          title: '记录总数',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId: statsForm.id,
          dimension: null,
          metric: { agg: 'count' },
        },
      ],
    })) as { id: number };
    const dashboardMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 运行时看板菜单',
      icon: '📊',
      sort: 267,
      contentType: 'dashboard',
      target: String(dashboard.id),
    })) as { id: number };

    const approverRole = (await apiPost(request, token, '/api/roles', {
      name: 'DP 运行时审批角色',
      menuIds: [flowCenterMenuId, approvalMenu.id, statsMenu.id, dashboardMenu.id],
      buttonIds: [],
    })) as { id: number };
    const approver = (await apiPost(request, token, '/api/users', {
      username: 'dp_rt_approver',
      name: 'DP 受限审批人',
      password: 'dp_rt_approver-pass',
      roleIds: [approverRole.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${approver.id}`, { dataPermission: true });
    const approverToken = await loginToken(request, 'dp_rt_approver', 'dp_rt_approver-pass');

    // 统计记录：管理员 2 条 + 受限用户本人 1 条 → 看板全局总数应为 3
    await apiPost(request, token, `/api/forms/${statsForm.id}/records`, { title: '管理员统计一', amount: 10 });
    await apiPost(request, token, `/api/forms/${statsForm.id}/records`, { title: '管理员统计二', amount: 20 });
    await createRecordAs(request, approverToken, statsForm.id, statsMenu.id, { title: '本人统计一', amount: 30 });

    // 流程：管理员发起，审批人为受限用户（记录创建人为管理员，非审批人本人）
    await apiPost(request, token, '/api/flows', {
      name: 'DP 运行时审批流程',
      formId: approvalForm.id,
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
        ],
      },
    });
    const approvalRecord = (await apiPost(request, token, `/api/forms/${approvalForm.id}/records`, {
      reason: '管理员发起的审批',
    })) as { id: number };
    await apiPost(request, token, '/api/flows/submit', {
      formId: approvalForm.id,
      recordId: approvalRecord.id,
    });

    // ---------- 1. 受限用户登录：打开看板运行时，指标卡仍为全局统计（3）且无提示 ----------
    await loginAs(page, 'dp_rt_approver', 'dp_rt_approver-pass');
    await waitDesktopReady(page);
    const dashWin = await openMenuWindow(page, dashboardMenu.id);
    await expect(dashWin.getByTestId('dashboard-runtime')).toBeVisible();
    const metricCard = dashWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="metric"]');
    await expect(metricCard.getByTestId('dashboard-metric-value')).toHaveText('3');
    await expectNoDataPermissionHint(dashWin);
    await dashWin.getByTestId('window-close').click();
    await expect(dashWin).toHaveCount(0);

    // ---------- 2. 工作台「我的待办」显示管理员发起的任务，可打开只读详情与审批记录并完成审批 ----------
    const workbenchWin = await openWindowByIcon(page, 'flow-center');
    await workbenchWin.getByTestId('window-maximize').click();
    await expect(workbenchWin.getByTestId('flow-center-view')).toBeVisible();
    await expect(workbenchWin.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
    const todoTable = workbenchWin.getByTestId('flow-todo-table');
    const todoRow = todoTable.locator('.el-table__body tbody tr').filter({ hasText: '管理员发起的审批' });
    await expect(todoRow).toHaveCount(1);
    await expect(todoTable).toContainText('DP 审批单 / 管理员发起的审批');
    await expectNoDataPermissionHint(workbenchWin);

    await todoRow.getByTestId('flow-todo-handle-btn').click();
    const detail = workbenchWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(detail.getByTestId('runtime-form-name')).toHaveText('DP 审批单');
    await expect(detail.getByTestId('runtime-field-reason')).toBeDisabled();
    await expect(detail.getByTestId('runtime-field-reason')).toHaveValue('管理员发起的审批');
    // 审批记录组件可读（只读查看他人在流程中参与的记录）
    await expect(detail.getByTestId('approval-record-status')).toHaveText('审批中');
    await expectNoDataPermissionHint(detail);

    // 审批动作可正常完成：同意后只读详情原地刷新，待办清空并进入已办
    const approveButton = detail.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' });
    await expect(approveButton).toBeVisible();
    await approveButton.click();
    await expect(detail.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detail.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(detail.getByTestId('approval-record-status')).toHaveText('已通过');
    await expect(workbenchWin.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
    await expect(todoTable).toContainText('暂无待办任务');
    await expect(workbenchWin.getByTestId('flow-tab-done')).toContainText('我的已办（1）');

    // 后端流程状态已回写为通过
    const finalRecord = (await apiGet(
      request,
      token,
      `/api/forms/${approvalForm.id}/records/${approvalRecord.id}`,
    )) as {
      flowStatus: string;
    };
    expect(finalRecord.flowStatus).toBe('approved');
  });
});

test.describe('数据权限三处开关联动：仅开启角色或仅开启部门即可使成员运行时受限（Seam B）', () => {
  test('经界面开启角色开关与部门开关后，对应成员登录视图运行时只见本人记录', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);

    // ---------- 夹具：联动表单 + 单表视图菜单；角色成员与部门成员各一名 ----------
    const form = (await apiPost(request, token, '/api/forms', {
      name: 'DP 联动单',
      tableName: 'e2e_dp_link_order',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
      ],
    })) as { id: number };
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 联动单入口',
      icon: '📝',
      sort: 268,
      contentType: 'form',
      target: form.id,
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: 'DP 联动视图',
      formId: form.id,
      pageSize: 20,
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
      ],
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: 'DP 联动视图菜单',
      icon: '📋',
      sort: 269,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    // 角色联动：仅角色开关（用户自身开关与部门开关均关闭）
    const role = (await apiPost(request, token, '/api/roles', {
      name: 'DP 角色联动角色',
      menuIds: [formMenu.id, viewMenu.id],
      buttonIds: [],
    })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'dp_link_role',
      name: 'DP 角色联动用户',
      password: 'dp_link_pass',
      roleIds: [role.id],
    });
    // 部门联动：仅部门开关（用户自身开关与角色开关均关闭）
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootDept = tree.find((dept) => dept.name === '总部')!;
    const dept = (await apiPost(request, token, '/api/depts', {
      name: 'DP 联动部门',
      parentId: rootDept.id,
    })) as { id: number };
    const deptRole = (await apiPost(request, token, '/api/roles', {
      name: 'DP 部门联动角色',
      menuIds: [formMenu.id, viewMenu.id],
      buttonIds: [],
    })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'dp_link_dept',
      name: 'DP 部门联动用户',
      password: 'dp_link_pass',
      roleIds: [deptRole.id],
      deptIds: [dept.id],
      primaryDeptId: dept.id,
    });

    // 记录：管理员 2 条 + 角色成员 1 条 + 部门成员 1 条
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '管理员联动一', amount: 10 });
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '管理员联动二', amount: 20 });
    const roleToken = await loginToken(request, 'dp_link_role', 'dp_link_pass');
    await createRecordAs(request, roleToken, form.id, formMenu.id, { title: '角色成员本人', amount: 30 });
    const deptToken = await loginToken(request, 'dp_link_dept', 'dp_link_pass');
    await createRecordAs(request, deptToken, form.id, formMenu.id, { title: '部门成员本人', amount: 40 });

    // 开关开启前：两名成员均不受限（视图可见全部 4 条）
    const roleBefore = (await apiGet(request, roleToken, `/api/views/${view.id}/data?pageSize=100`)) as {
      total: number;
    };
    expect(roleBefore.total).toBe(4);
    const deptBefore = (await apiGet(request, deptToken, `/api/views/${view.id}/data?pageSize=100`)) as {
      total: number;
    };
    expect(deptBefore.total).toBe(4);

    // ---------- 1. admin 经界面仅开启角色开关 ----------
    await loginAsAdmin(page);
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    const roleRow = roleWin
      .getByTestId('role-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: 'DP 角色联动角色' });
    await expect(roleRow).toHaveCount(1);
    await roleRow.getByTestId('role-edit-btn').click();
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    const roleSwitch = roleWin.getByTestId('role-dp-switch');
    await expect(roleSwitch).not.toHaveClass(/is-checked/);
    await roleSwitch.click();
    await expect(roleSwitch).toHaveClass(/is-checked/);
    const roleSave = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        /\/api\/roles\/\d+$/.test(new URL(response.url()).pathname) &&
        response.status() === 200,
    );
    await roleWin.getByTestId('role-form-submit').click();
    await roleSave;
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    await roleWin.getByTestId('window-close').click();
    await expect(roleWin).toHaveCount(0);

    // ---------- 2. admin 经界面仅开启部门开关 ----------
    const orgWin = await openWindowByIcon(page, 'org-manage');
    await expect(orgWin.getByTestId('org-manage-page')).toBeVisible();
    const deptNode = orgWin.locator('[data-testid="org-tree"] .dept-node').filter({ hasText: 'DP 联动部门' });
    await expect(deptNode).toHaveCount(1);
    await deptNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    const deptSwitch = page.getByTestId('dept-dp-switch');
    await expect(deptSwitch).not.toHaveClass(/is-checked/);
    await deptSwitch.click();
    await expect(deptSwitch).toHaveClass(/is-checked/);
    const deptSave = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        /\/api\/depts\/\d+$/.test(new URL(response.url()).pathname) &&
        response.status() === 200,
    );
    await page.getByTestId('org-form-submit').click();
    await deptSave;
    await expect(page.getByTestId('org-form')).toBeHidden();
    await orgWin.getByTestId('window-close').click();
    await expect(orgWin).toHaveCount(0);
    await logout(page);

    // ---------- 3. 仅角色开关开启：角色成员运行时只见本人 1 条，无提示 ----------
    await loginAs(page, 'dp_link_role', 'dp_link_pass');
    await waitDesktopReady(page);
    const roleViewWin = await openViewWindow(page, viewMenu.id, 'DP 联动视图');
    const roleRows = roleViewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(roleRows).toHaveCount(1);
    await expect(roleRows.first()).toContainText('角色成员本人');
    await expect(roleViewWin.getByTestId('view-pagination')).toContainText('共 1 条');
    await expect(roleRows.filter({ hasText: '管理员联动一' })).toHaveCount(0);
    await expect(roleRows.filter({ hasText: '部门成员本人' })).toHaveCount(0);
    await expectNoDataPermissionHint(roleViewWin);
    await logout(page);

    // ---------- 4. 仅部门开关开启：部门成员运行时只见本人 1 条，无提示 ----------
    await loginAs(page, 'dp_link_dept', 'dp_link_pass');
    await waitDesktopReady(page);
    const deptViewWin = await openViewWindow(page, viewMenu.id, 'DP 联动视图');
    const deptRows = deptViewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(deptRows).toHaveCount(1);
    await expect(deptRows.first()).toContainText('部门成员本人');
    await expect(deptViewWin.getByTestId('view-pagination')).toContainText('共 1 条');
    await expect(deptRows.filter({ hasText: '管理员联动一' })).toHaveCount(0);
    await expect(deptRows.filter({ hasText: '角色成员本人' })).toHaveCount(0);
    await expectNoDataPermissionHint(deptViewWin);
  });
});
