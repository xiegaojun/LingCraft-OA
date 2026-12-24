import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminToken,
  apiPost,
  cleanupTestData,
  loginAsAdmin,
  openWindowByIcon,
  pickSelectOption,
  windowFor,
} from '../helpers';

const SIMPLE_FIELDS = [{ name: 'title', label: '标题', type: 'input', required: true }];

async function closeWindow(page: Page, menuCode: string): Promise<void> {
  await windowFor(page, menuCode).getByTestId('window-close').click();
  await expect(windowFor(page, menuCode)).toHaveCount(0);
}

function tableRows(win: Locator, tableTestId: string): Locator {
  return win.getByTestId(tableTestId).locator('.el-table__body tbody tr');
}

/** 列表增强用例后清理测试数据：用户 → 角色 → 按钮 → 菜单 → 视图 → 流程 → 表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    buttons: true,
    menus: true,
    views: true,
    flows: true,
    forms: true,
  });
});

test.describe('管理列表通用增强（Seam B 冒烟）', () => {
  test('角色管理：被引用角色禁用勾选并提示；搜索/重置；勾选批量删除后刷新并清空勾选', async ({ page, request }) => {
    const token = await adminToken(request);
    const freeRole = (await apiPost(request, token, '/api/roles', { name: '批量可删角色' })) as { id: number };
    expect(freeRole.id).toBeGreaterThan(0);
    const inUseRole = (await apiPost(request, token, '/api/roles', { name: '被引用角色' })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'role-holder',
      name: '占位用户',
      password: 'holder-pass-1',
      roleIds: [inUseRole.id],
    });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'role-manage');
    await expect(win.getByTestId('role-manage-page')).toBeVisible();
    const rows = tableRows(win, 'role-table');
    await expect(rows).toHaveCount(2);

    // 被引用角色：禁用勾选并提示原因；已选 0 项时批量删除禁用
    const inUseRow = rows.filter({ hasText: '被引用角色' });
    await expect(inUseRow.locator('.el-checkbox').first()).toHaveClass(/is-disabled/);
    await expect(inUseRow.getByTestId('role-user-count')).toHaveAttribute(
      'title',
      '角色已分配给用户，不可删除，不可勾选批量删除',
    );
    await expect(win.getByTestId('role-selected-count')).toHaveText('已选 0 项');
    await expect(win.getByTestId('role-batch-delete-btn')).toBeDisabled();
    await expect(win.getByTestId('role-pagination')).toBeVisible();

    // 搜索与重置
    await win.getByTestId('role-search-input').fill('可删');
    await win.getByTestId('role-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('批量可删角色');
    await win.getByTestId('role-reset-btn').click();
    await expect(rows).toHaveCount(2);

    // 勾选可删角色并批量删除：成功刷新列表并清空勾选
    const freeRow = rows.filter({ hasText: '批量可删角色' });
    await expect(freeRow.locator('.el-checkbox').first()).not.toHaveClass(/is-disabled/);
    await freeRow.locator('.el-checkbox').first().click();
    await expect(win.getByTestId('role-selected-count')).toHaveText('已选 1 项');
    await win.getByTestId('role-batch-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('被引用角色');
    await expect(win.getByTestId('role-selected-count')).toHaveText('已选 0 项');
    await expect(rows.filter({ hasText: '批量可删角色' })).toHaveCount(0);
    await expect(rows.filter({ hasText: '被引用角色' })).toHaveCount(1);

    await closeWindow(page, 'role-manage');
  });

  test('视图设计：数据源筛选与名称搜索/重置组合；勾选批量删除', async ({ page, request }) => {
    const token = await adminToken(request);
    const formA = (await apiPost(request, token, '/api/forms', { name: 'E2E视图表单A', fields: SIMPLE_FIELDS })) as {
      id: number;
    };
    const formB = (await apiPost(request, token, '/api/forms', { name: 'E2E视图表单B', fields: SIMPLE_FIELDS })) as {
      id: number;
    };
    await apiPost(request, token, '/api/views', { name: 'E2E视图甲', formId: formA.id });
    await apiPost(request, token, '/api/views', { name: 'E2E视图乙', formId: formB.id });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'view-design');
    await expect(win.getByTestId('view-manage-page')).toBeVisible();
    const rows = tableRows(win, 'view-table');
    await expect(rows).toHaveCount(2);

    // 按数据源（目标表单）筛选：只显示绑定该表单的视图
    await pickSelectOption(page, 'view-filter-source', 'E2E视图表单B');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E视图乙');

    // 数据源筛选与名称搜索组合（筛选保持为表单 B）
    await win.getByTestId('view-search-input').fill('甲');
    await win.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(0);

    // 重置：清空关键字与数据源筛选并回第 1 页
    await win.getByTestId('view-reset-btn').click();
    await expect(rows).toHaveCount(2);
    await expect(win.getByTestId('view-search-input')).toHaveValue('');
    await expect(win.getByTestId('view-filter-source')).toContainText('全部数据源');

    // 勾选批量删除：成功刷新列表并清空勾选
    const rowA = rows.filter({ hasText: 'E2E视图甲' });
    await rowA.locator('.el-checkbox').first().click();
    await expect(win.getByTestId('view-selected-count')).toHaveText('已选 1 项');
    await win.getByTestId('view-batch-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E视图乙');
    await expect(win.getByTestId('view-selected-count')).toHaveText('已选 0 项');

    await closeWindow(page, 'view-design');
  });

  test('流程设计：数据源筛选与名称搜索/重置组合', async ({ page, request }) => {
    const token = await adminToken(request);
    const formA = (await apiPost(request, token, '/api/forms', { name: 'E2E流程表单A', fields: SIMPLE_FIELDS })) as {
      id: number;
    };
    const formB = (await apiPost(request, token, '/api/forms', { name: 'E2E流程表单B', fields: SIMPLE_FIELDS })) as {
      id: number;
    };
    const approver = (await apiPost(request, token, '/api/users', {
      username: 'flow-e2e-approver',
      name: '流程审批人',
      password: 'approver-pass-1',
    })) as { id: number };
    const definition = {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始' },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          approver: { type: 'user', userIds: [approver.id] },
        },
        { id: 'end', type: 'end', name: '结束' },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
      ],
    };
    await apiPost(request, token, '/api/flows', { name: 'E2E流程甲', formId: formA.id, definition });
    await apiPost(request, token, '/api/flows', { name: 'E2E流程乙', formId: formB.id, definition });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'flow-design');
    await expect(win.getByTestId('flow-manage-page')).toBeVisible();
    const rows = tableRows(win, 'flow-table');
    await expect(rows).toHaveCount(2);

    // 按数据源（绑定表单）筛选
    await pickSelectOption(page, 'flow-filter-source', 'E2E流程表单B');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E流程乙');

    // 数据源筛选 + 名称搜索组合
    await win.getByTestId('flow-search-input').fill('乙');
    await win.getByTestId('flow-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E流程乙');

    // 重置：清空关键字与数据源筛选
    await win.getByTestId('flow-reset-btn').click();
    await expect(rows).toHaveCount(2);
    await expect(win.getByTestId('flow-search-input')).toHaveValue('');
    await expect(win.getByTestId('flow-filter-source')).toContainText('全部数据源');

    await closeWindow(page, 'flow-design');
  });
});
