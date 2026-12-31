import { expect, test, type Locator, type Page, type Request, type Response } from '@playwright/test';
import { adminSession, apiGet, apiPost, cleanupTestData, loginAsAdmin, openWindowByIcon } from '../helpers';

/**
 * 用户管理 / 组织成员 / 角色管理 / 弹窗选择器列排序（ADR-0026，Seam B）：
 * - 默认 createdAt 倒序（最新在前）；单列点击升序 → 降序 → 取消回默认；排序不持久化；
 * - 标量列显示排序箭头并可服务端排序，派生展示列（部门/角色/在线/统计列）不显示排序箭头；
 * - 原有搜索、分页、勾选与选择器确认行为保持正常。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
});

function elHeader(table: Locator, label: string): Locator {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return table.locator('.el-table__header th').filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
}

function deptNodes(win: Locator): Locator {
  return win.locator('[data-testid="org-tree"] .dept-node');
}

/** 等待匹配的 GET 请求/响应并校验排序参数（URL 查询串子集） */
function waitApi(
  page: Page,
  pathPrefix: string,
  params: Record<string, string>,
): Promise<{ request: Request; response: Response }> {
  return page
    .waitForResponse((response) => {
      if (!response.url().includes(pathPrefix)) {
        return false;
      }
      const url = new URL(response.url());
      return Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);
    })
    .then(async (response) => ({ request: response.request(), response }));
}

async function createUser(
  request: Parameters<typeof apiPost>[0],
  token: string,
  payload: { username: string; name: string; deptId?: number },
): Promise<{ id: number }> {
  return (await apiPost(request, token, '/api/users', {
    password: 'sort-pass-123',
    ...payload,
  })) as { id: number };
}

test.describe('用户 / 组织成员 / 角色 / 选择器列排序（Seam B）', () => {
  test('用户管理列表与组织部门成员表：默认最新在前、姓名升/降/取消回默认、派生列无箭头，搜索与重置回归', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootDept = tree.find((dept) => dept.name === '总部')!;
    const sortDept = (await apiPost(request, token, '/api/depts', {
      name: '排序测试部',
      parentId: rootDept.id,
    })) as { id: number };
    // 创建顺序：Bravo → Alpha → Charlie（最新在前应为 Charlie、Alpha、Bravo；姓名升序为 Alpha、Bravo、Charlie）
    await createUser(request, token, { username: 'sort-bravo', name: 'Bravo Sort', deptId: sortDept.id });
    await createUser(request, token, { username: 'sort-alpha', name: 'Alpha Sort', deptId: sortDept.id });
    await createUser(request, token, { username: 'sort-charlie', name: 'Charlie Sort', deptId: sortDept.id });

    await loginAsAdmin(page);
    const firstLoad = waitApi(page, '/api/users?', { sortField: 'createdAt', sortOrder: 'desc' });
    const win = await openWindowByIcon(page, 'user-manage');
    await firstLoad;
    const table = win.getByTestId('user-table');
    const rows = table.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText('Charlie Sort');
    await expect(rows.nth(1)).toContainText('Alpha Sort');
    await expect(rows.nth(2)).toContainText('Bravo Sort');
    await expect(rows.nth(3)).toContainText('超级管理员');

    // 标量列显示排序箭头；派生展示列（部门/角色/是否在线）不显示
    for (const label of ['姓名', '账号', '手机', '身份证号', '状态']) {
      await expect(elHeader(table, label).locator('.caret-wrapper'), label).toHaveCount(1);
    }
    for (const label of ['部门', '角色', '是否在线']) {
      await expect(elHeader(table, label).locator('.caret-wrapper'), label).toHaveCount(0);
    }

    // 搜索过滤到测试用户（排除中文名管理员，避免依赖库排序规则）后验证列头三态切换
    const searchSortResp = waitApi(page, '/api/users?', { keyword: 'Sort', sortField: 'createdAt', sortOrder: 'desc' });
    await win.getByTestId('user-search-input').fill('Sort');
    await win.getByTestId('user-search-btn').click();
    await searchSortResp;
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Charlie Sort');
    await expect(rows.nth(1)).toContainText('Alpha Sort');
    await expect(rows.nth(2)).toContainText('Bravo Sort');

    // 姓名升序：Alpha → Bravo → Charlie
    const ascResp = waitApi(page, '/api/users?', { keyword: 'Sort', sortField: 'name', sortOrder: 'asc' });
    await elHeader(table, '姓名').click();
    await ascResp;
    await expect(rows.nth(0)).toContainText('Alpha Sort');
    await expect(rows.nth(1)).toContainText('Bravo Sort');
    await expect(rows.nth(2)).toContainText('Charlie Sort');
    await expect(elHeader(table, '姓名')).toHaveAttribute('aria-sort', 'ascending');

    // 再次点击切换降序
    const descResp = waitApi(page, '/api/users?', { keyword: 'Sort', sortField: 'name', sortOrder: 'desc' });
    await elHeader(table, '姓名').click();
    await descResp;
    await expect(rows.nth(0)).toContainText('Charlie Sort');
    await expect(rows.nth(1)).toContainText('Bravo Sort');
    await expect(rows.nth(2)).toContainText('Alpha Sort');
    await expect(elHeader(table, '姓名')).toHaveAttribute('aria-sort', 'descending');

    // 第三次点击取消排序并回到默认 createdAt 倒序（最新在前）
    const resetResp = waitApi(page, '/api/users?', { keyword: 'Sort', sortField: 'createdAt', sortOrder: 'desc' });
    await elHeader(table, '姓名').click();
    await resetResp;
    await expect(rows.nth(0)).toContainText('Charlie Sort');
    await expect(rows.nth(1)).toContainText('Alpha Sort');
    await expect(rows.nth(2)).toContainText('Bravo Sort');

    // 搜索/重置回归：搜索保持排序参数与过滤结果，重置恢复全部
    const searchResp = waitApi(page, '/api/users?', { keyword: 'Alpha Sort', sortField: 'createdAt' });
    await win.getByTestId('user-search-input').fill('Alpha Sort');
    await win.getByTestId('user-search-btn').click();
    await searchResp;
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Alpha Sort');
    const resetSearchResp = waitApi(page, '/api/users?', { sortField: 'createdAt', sortOrder: 'desc' });
    await win.getByTestId('user-reset-btn').click();
    await resetSearchResp;
    await expect(rows).toHaveCount(4);
    await win.getByTestId('window-close').click();
    await expect(win).toHaveCount(0);

    // 组织架构部门成员表（复用 UserTable dept 模式）：默认最新在前，列头排序按部门分支服务端生效
    const orgWin = await openWindowByIcon(page, 'org-manage');
    await expect(orgWin.getByTestId('org-manage-page')).toBeVisible();
    const sortDeptNode = deptNodes(orgWin).filter({ hasText: '排序测试部' });
    await expect(sortDeptNode).toContainText('用户：3');
    const deptLoad = waitApi(page, '/api/users?', {
      deptId: String(sortDept.id),
      sortField: 'createdAt',
      sortOrder: 'desc',
    });
    await sortDeptNode.getByTestId('org-node-user').click();
    await deptLoad;
    const dialog = page.getByTestId('org-users-dialog');
    await expect(dialog).toBeVisible();
    const memberTable = dialog.getByTestId('org-users-table');
    const memberRows = memberTable.locator('.el-table__body tbody tr');
    await expect(memberRows).toHaveCount(3);
    await expect(memberRows.nth(0)).toContainText('Charlie Sort');
    await expect(memberRows.nth(1)).toContainText('Alpha Sort');
    await expect(memberRows.nth(2)).toContainText('Bravo Sort');
    await expect(elHeader(memberTable, '姓名').locator('.caret-wrapper')).toHaveCount(1);
    await expect(elHeader(memberTable, '部门').locator('.caret-wrapper')).toHaveCount(0);

    const memberAsc = waitApi(page, '/api/users?', {
      deptId: String(sortDept.id),
      sortField: 'name',
      sortOrder: 'asc',
    });
    await elHeader(memberTable, '姓名').click();
    await memberAsc;
    await expect(memberRows.nth(0)).toContainText('Alpha Sort');
    await expect(memberRows.nth(1)).toContainText('Bravo Sort');
    await expect(memberRows.nth(2)).toContainText('Charlie Sort');
  });

  test('角色管理列表与选角色弹窗（RoleTable/RoleTablePickerDialog）：默认最新在前、列头三态切换、统计列无箭头，勾选与搜索回归', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    // 创建顺序：bravo → alpha → charlie（默认最新在前为 charlie、alpha、bravo）
    await apiPost(request, token, '/api/roles', { name: 'role-bravo', remark: '备注 b' });
    await apiPost(request, token, '/api/roles', { name: 'role-alpha', remark: null });
    await apiPost(request, token, '/api/roles', { name: 'role-charlie', remark: '备注 a' });

    await loginAsAdmin(page);
    const firstLoad = waitApi(page, '/api/roles?', { sortField: 'createdAt', sortOrder: 'desc' });
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await firstLoad;
    const table = roleWin.getByTestId('role-table');
    const rows = table.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('role-charlie');
    await expect(rows.nth(1)).toContainText('role-alpha');
    await expect(rows.nth(2)).toContainText('role-bravo');

    // 角色名称/备注可排；菜单权限/按钮权限/引用用户为派生统计列不显示排序箭头
    await expect(elHeader(table, '角色名称').locator('.caret-wrapper')).toHaveCount(1);
    await expect(elHeader(table, '备注').locator('.caret-wrapper')).toHaveCount(1);
    for (const label of ['菜单权限', '按钮权限', '引用用户']) {
      await expect(elHeader(table, label).locator('.caret-wrapper'), label).toHaveCount(0);
    }

    const ascResp = waitApi(page, '/api/roles?', { sortField: 'name', sortOrder: 'asc' });
    await elHeader(table, '角色名称').click();
    await ascResp;
    await expect(rows.nth(0)).toContainText('role-alpha');
    await expect(rows.nth(1)).toContainText('role-bravo');
    await expect(rows.nth(2)).toContainText('role-charlie');

    const descResp = waitApi(page, '/api/roles?', { sortField: 'name', sortOrder: 'desc' });
    await elHeader(table, '角色名称').click();
    await descResp;
    await expect(rows.nth(0)).toContainText('role-charlie');
    await expect(rows.nth(1)).toContainText('role-bravo');
    await expect(rows.nth(2)).toContainText('role-alpha');

    const resetResp = waitApi(page, '/api/roles?', { sortField: 'createdAt', sortOrder: 'desc' });
    await elHeader(table, '角色名称').click();
    await resetResp;
    await expect(rows.nth(0)).toContainText('role-charlie');
    await expect(rows.nth(1)).toContainText('role-alpha');
    await expect(rows.nth(2)).toContainText('role-bravo');

    // 搜索/重置回归
    const searchResp = waitApi(page, '/api/roles?', { keyword: 'alpha', sortField: 'createdAt' });
    await roleWin.getByTestId('role-search-input').fill('alpha');
    await roleWin.getByTestId('role-search-btn').click();
    await searchResp;
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('role-alpha');
    const resetSearchResp = waitApi(page, '/api/roles?', { sortField: 'createdAt', sortOrder: 'desc' });
    await roleWin.getByTestId('role-reset-btn').click();
    await resetSearchResp;
    await expect(rows).toHaveCount(3);
    await roleWin.getByTestId('window-close').click();
    await expect(roleWin).toHaveCount(0);

    // 选角色弹窗内嵌 RoleTable（pick 模式）：默认最新在前，列头排序可用，勾选回填不回归
    const userWin = await openWindowByIcon(page, 'user-manage');
    await userWin.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    const pickerLoad = waitApi(page, '/api/roles?', { sortField: 'createdAt', sortOrder: 'desc' });
    await page.getByTestId('user-form-roles').click();
    await pickerLoad;
    const dialog = page.getByTestId('user-role-picker-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('user-role-picker-batch-delete-btn')).toHaveCount(0);
    const pickerTable = dialog.getByTestId('user-role-picker-table');
    const pickerRows = pickerTable.locator('.el-table__body tbody tr');
    await expect(pickerRows).toHaveCount(3);
    await expect(pickerRows.nth(0)).toContainText('role-charlie');
    await expect(pickerRows.nth(1)).toContainText('role-alpha');
    await expect(pickerRows.nth(2)).toContainText('role-bravo');

    const pickerAsc = waitApi(page, '/api/roles?', { sortField: 'name', sortOrder: 'asc' });
    await elHeader(pickerTable, '角色名称').click();
    await pickerAsc;
    await expect(pickerRows.nth(0)).toContainText('role-alpha');
    await expect(pickerRows.nth(1)).toContainText('role-bravo');
    await expect(pickerRows.nth(2)).toContainText('role-charlie');

    // 排序后勾选仍可用，确定回填所选角色
    const alphaRow = pickerRows.filter({ hasText: 'role-alpha' });
    await alphaRow.locator('.el-table-column--selection .el-checkbox').click();
    await expect(dialog).toContainText('已选 1 个角色');
    await page.getByTestId('user-role-picker-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('user-form-roles')).toContainText('role-alpha');
  });

  test('远程选人弹窗（UserPickerDialog 原生表格）：默认最新在前、姓名三态切换、部门/角色无排序按钮，搜索与选中回归且重开恢复默认', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    // 创建顺序：Bravo → Alpha → Charlie（默认最新在前为 Charlie、Alpha、Bravo；姓名升序为 Alpha、Bravo、Charlie）
    await createUser(request, token, { username: 'pick-sort-bravo', name: 'Bravo Pick' });
    await createUser(request, token, { username: 'pick-sort-alpha', name: 'Alpha Pick' });
    await createUser(request, token, { username: 'pick-sort-charlie', name: 'Charlie Pick' });

    await loginAsAdmin(page);
    const orgWin = await openWindowByIcon(page, 'org-manage');
    await expect(orgWin.getByTestId('org-manage-page')).toBeVisible();
    await deptNodes(orgWin).filter({ hasText: '总部' }).first().getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();

    const openResp = waitApi(page, '/api/users/search?', { sortField: 'createdAt', sortOrder: 'desc' });
    await page.getByTestId('org-form-leader').click();
    await openResp;
    const dialog = page.getByTestId('org-leader-picker-dialog');
    await expect(dialog).toBeVisible();
    const searchInput = dialog.getByTestId('org-leader-picker-search');
    const filteredResp = waitApi(page, '/api/users/search?', {
      keyword: 'Pick',
      sortField: 'createdAt',
      sortOrder: 'desc',
    });
    await searchInput.fill('Pick');
    await filteredResp;
    const pickerRows = dialog.locator('tr.picker-option');
    await expect(pickerRows).toHaveCount(3);
    await expect(pickerRows.nth(0)).toContainText('Charlie Pick');
    await expect(pickerRows.nth(1)).toContainText('Alpha Pick');
    await expect(pickerRows.nth(2)).toContainText('Bravo Pick');

    // 只有姓名/账号/状态三列表头可排序（部门/角色为派生展示列无排序按钮）；默认 createdAt 不在表格中，无活跃表头指示
    await expect(dialog.locator('th button.picker-sort-btn')).toHaveCount(3);
    await expect(dialog.locator('th[aria-sort]')).toHaveCount(0);

    // 姓名升序 → 降序 → 取消回默认
    const ascResp = waitApi(page, '/api/users/search?', {
      keyword: 'Pick',
      sortField: 'name',
      sortOrder: 'asc',
    });
    await dialog.getByTestId('org-leader-picker-sort-name').click();
    await ascResp;
    await expect(pickerRows.nth(0)).toContainText('Alpha Pick');
    await expect(pickerRows.nth(1)).toContainText('Bravo Pick');
    await expect(pickerRows.nth(2)).toContainText('Charlie Pick');
    await expect(dialog.locator('th[aria-sort="ascending"]')).toContainText('姓名');

    const descResp = waitApi(page, '/api/users/search?', {
      keyword: 'Pick',
      sortField: 'name',
      sortOrder: 'desc',
    });
    await dialog.getByTestId('org-leader-picker-sort-name').click();
    await descResp;
    await expect(pickerRows.nth(0)).toContainText('Charlie Pick');
    await expect(pickerRows.nth(1)).toContainText('Bravo Pick');
    await expect(pickerRows.nth(2)).toContainText('Alpha Pick');
    await expect(dialog.locator('th[aria-sort="descending"]')).toContainText('姓名');

    const resetResp = waitApi(page, '/api/users/search?', {
      keyword: 'Pick',
      sortField: 'createdAt',
      sortOrder: 'desc',
    });
    await dialog.getByTestId('org-leader-picker-sort-name').click();
    await resetResp;
    await expect(pickerRows.nth(0)).toContainText('Charlie Pick');
    await expect(pickerRows.nth(1)).toContainText('Alpha Pick');
    await expect(pickerRows.nth(2)).toContainText('Bravo Pick');
    await expect(dialog.locator('th[aria-sort]')).toHaveCount(0);
    await expect(searchInput).toHaveValue('Pick');

    // 排序后选中仍生效并回填到触发器
    await pickerRows.filter({ hasText: 'Alpha Pick' }).click();
    await expect(dialog.getByTestId('org-leader-picker-selected-count')).toHaveText('1');
    await page.getByTestId('org-leader-picker-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('org-form-leader')).toContainText('Alpha Pick');

    // 重新打开弹窗：排序与关键字恢复默认（最新在前）
    const reopenResp = waitApi(page, '/api/users/search?', { sortField: 'createdAt', sortOrder: 'desc' });
    await page.getByTestId('org-form-leader').click();
    await reopenResp;
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('org-leader-picker-search')).toHaveValue('');
    await expect(dialog.locator('tr.picker-option').first()).toContainText('Charlie Pick');
    await page.getByTestId('org-leader-picker-cancel').click();
    await expect(dialog).toBeHidden();
  });
});
