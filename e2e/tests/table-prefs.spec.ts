import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  openWindowByIcon,
  pickPageSize,
  resizeTableColumn,
  tableColumnWidth,
} from '../helpers';

/**
 * 表格本地偏好（票 #75，Seam B 定向）：列宽拖拽持久化 + 本地列宽覆盖设计器配置、pageSize 每表独立记忆与恢复、
 * 存储键按「用户 + 表身份」隔离（视图用 viewId）。内嵌子表单/表格表单（vxe）不在范围内。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

/** 打开自定义视图菜单窗口并最大化，等待列表就绪 */
async function openViewWindow(page: Page, menuId: number) {
  const icon = page.locator(`.desktop-icon[data-menu-id="${menuId}"]`);
  await expect(icon).toBeVisible();
  await icon.dblclick();
  const win = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
  await expect(win.getByTestId('view-runtime-view')).toBeVisible();
  await win.getByTestId('window-maximize').click();
  const table = win.getByTestId('view-runtime-table');
  await expect(table.locator('.el-table__body tbody tr').first()).toBeVisible();
  return win;
}

/** 夹具：12 条记录的表单 + 列宽配置视图（金额列设计器宽 120、pageSize 10）+ 视图菜单。tag 保证 tableName 唯一（软删后表名仍保留） */
async function seedViewFixture(request: APIRequestContext, tag: string) {
  const { token, adminId } = await adminSession(request);
  const form = (await apiPost(request, token, '/api/forms', {
    name: `表格偏好表单${tag}`,
    tableName: `e2e_table_prefs_${tag}`,
    fields: [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'amount', label: '金额', type: 'number' },
      { name: 'status', label: '状态', type: 'input' },
    ],
  })) as { id: number };
  for (let index = 1; index <= 12; index += 1) {
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: `偏好记录${index}`,
      amount: index * 10,
      status: index % 2 === 0 ? '完成' : '进行中',
    });
  }
  const view = (await apiPost(request, token, '/api/views', {
    name: '表格偏好视图',
    formId: form.id,
    selectionMode: 'multi',
    pageSize: 10,
    // 末列「状态」无设计器宽度（默认不可拖拽末列）；金额列设设计器宽 120 用于验证本地覆盖
    columns: [
      { field: 'title', title: '标题' },
      { field: 'amount', title: '金额', width: 120 },
      { field: 'status', title: '状态' },
    ],
  })) as { id: number };
  const menu = (await apiPost(request, token, '/api/menus', {
    name: '表格偏好台账',
    icon: '📐',
    sort: 95,
    contentType: 'view',
    target: view.id,
  })) as { id: number };
  return { token, adminId, formId: form.id, viewId: view.id, menuId: menu.id };
}

test.describe('表格列宽与 pageSize 本地化（Seam B 定向）', () => {
  test('视图运行时：拖拽列宽持久化并覆盖设计器列宽，pageSize 记忆并在刷新后恢复', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token, viewId, menuId } = await seedViewFixture(request, 'a');

    await loginAsAdmin(page);
    const win = await openViewWindow(page, menuId);
    const table = win.getByTestId('view-runtime-table');
    const pagination = win.getByTestId('view-pagination');
    const rows = table.locator('.el-table__body tbody tr');

    // 初始：金额列按设计器宽 120，pageSize 10 → 12 条记录首页 10 行
    const designerWidth = await tableColumnWidth(table, '金额');
    expect(designerWidth).toBeGreaterThan(100);
    expect(designerWidth).toBeLessThan(150);
    await expect(rows).toHaveCount(10);

    // 拖拽金额列 +80 → 本地列宽覆盖设计器配置
    await resizeTableColumn(page, table, '金额', 80);
    const draggedWidth = await tableColumnWidth(table, '金额');
    expect(draggedWidth).toBeGreaterThan(designerWidth + 50);

    // 改 pageSize 为 20 → 首页 12 行
    await pickPageSize(page, pagination, 20);
    await expect(rows).toHaveCount(12);

    // 关闭窗口后刷新页面，重新打开：列宽与 pageSize 从本地恢复（覆盖设计器 120 / 默认 10）
    await win.getByTestId('window-close').click();
    await page.reload();
    const win2 = await openViewWindow(page, menuId);
    const table2 = win2.getByTestId('view-runtime-table');
    const rows2 = table2.locator('.el-table__body tbody tr');
    const restoredWidth = await tableColumnWidth(table2, '金额');
    expect(Math.abs(restoredWidth - draggedWidth)).toBeLessThan(10);
    expect(restoredWidth).toBeGreaterThan(150); // 明显覆盖设计器 120
    await expect(rows2).toHaveCount(12); // pageSize 20 恢复
    await expect(win2.getByTestId('view-pagination').locator('.el-pagination__sizes')).toContainText('20');

    // 设计器配置未被改写（本地覆盖，不回写服务端）：金额列宽仍 120、视图 pageSize 仍 10
    interface ViewBody {
      pageSize: number;
      columns: Array<{ field: string; width: number | null }>;
    }
    const savedView = (await apiGet(request, token, `/api/views/${viewId}`)) as ViewBody;
    expect(savedView.pageSize).toBe(10);
    expect(savedView.columns.find((column) => column.field === 'amount')?.width).toBe(120);
  });

  test('跨用户隔离：同一视图各用户独立记忆列宽与 pageSize，互不污染', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { menuId } = await seedViewFixture(request, 'b');
    const { token } = await adminSession(request);
    const userB = await createUserWithPermissions(request, token, {
      username: 'prefs_user_b',
      name: '偏好用户乙',
      password: '123456',
      roleName: '偏好乙角色',
      menuIds: [menuId],
    });

    // admin：拖拽金额列 +80、pageSize 20
    await loginAsAdmin(page);
    const adminWin = await openViewWindow(page, menuId);
    const adminTable = adminWin.getByTestId('view-runtime-table');
    await resizeTableColumn(page, adminTable, '金额', 80);
    const adminWidth = await tableColumnWidth(adminTable, '金额');
    expect(adminWidth).toBeGreaterThan(150);
    await pickPageSize(page, adminWin.getByTestId('view-pagination'), 20);
    await expect(adminTable.locator('.el-table__body tbody tr')).toHaveCount(12);
    await adminWin.getByTestId('window-close').click();

    // 用户乙登录：无本地偏好 → 金额列回退设计器 120、pageSize 回退默认 10（首页 10 行）
    await page.getByTestId('logout').click();
    // 登出接口未完成时 goto('/') 会因 token 仍在被重定向回 /desktop，等待登出落地
    await page.waitForURL(/\/login(\?.*)?$/, { timeout: 30_000 });
    await loginAs(page, userB.username, userB.password);
    const bWin = await openViewWindow(page, menuId);
    const bTable = bWin.getByTestId('view-runtime-table');
    const bWidth = await tableColumnWidth(bTable, '金额');
    expect(bWidth).toBeGreaterThan(100);
    expect(bWidth).toBeLessThan(150); // 乙未拖拽，回退设计器 120，不受 admin 200 影响
    await expect(bTable.locator('.el-table__body tbody tr')).toHaveCount(10); // 乙默认 pageSize 10

    // 乙改 pageSize 50 并刷新恢复（乙自己的记忆）
    await pickPageSize(page, bWin.getByTestId('view-pagination'), 50);
    await expect(bTable.locator('.el-table__body tbody tr')).toHaveCount(12);
    await bWin.getByTestId('window-close').click();
    await page.reload();
    const bWin2 = await openViewWindow(page, menuId);
    await expect(bWin2.getByTestId('view-pagination').locator('.el-pagination__sizes')).toContainText('50');
    await bWin2.getByTestId('window-close').click();

    // admin 重新登录：自己的 pageSize 20 与列宽 200 未被乙污染
    await page.getByTestId('logout').click();
    // 登出接口未完成时 goto('/') 会因 token 仍在被重定向回 /desktop，等待登出落地
    await page.waitForURL(/\/login(\?.*)?$/, { timeout: 30_000 });
    await loginAsAdmin(page);
    const adminWin2 = await openViewWindow(page, menuId);
    const adminTable2 = adminWin2.getByTestId('view-runtime-table');
    await expect(adminWin2.getByTestId('view-pagination').locator('.el-pagination__sizes')).toContainText('20');
    await expect(adminTable2.locator('.el-table__body tbody tr')).toHaveCount(12);
    const adminWidth2 = await tableColumnWidth(adminTable2, '金额');
    expect(Math.abs(adminWidth2 - adminWidth)).toBeLessThan(10);
    expect(adminWidth2).toBeGreaterThan(150);
  });

  test('内置用户管理列表：列宽拖拽与 pageSize 持久化恢复，且与其它内置列表各自独立', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    // 12 个额外用户，确保总数 > 10（pageSize 10 首页 10 行，20 首页展示全部）
    for (let index = 1; index <= 12; index += 1) {
      await apiPost(request, token, '/api/users', {
        username: `prefs_list_u${index}`,
        name: `列表用户${index}`,
        password: '123456',
        roleIds: [],
      });
    }
    const total = (await apiGetList<{ id: number }>(request, token, '/api/users')).length;
    expect(total).toBeGreaterThan(10);
    const expectedRows = Math.min(total, 20);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'user-manage');
    await win.getByTestId('window-maximize').click();
    const table = win.getByTestId('user-table');
    const rows = table.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(10); // 默认 pageSize 10

    // 拖拽姓名列 +60 → 本地列宽覆盖默认 min-width
    const beforeWidth = await tableColumnWidth(table, '姓名');
    await resizeTableColumn(page, table, '姓名', 60);
    const draggedWidth = await tableColumnWidth(table, '姓名');
    expect(draggedWidth).toBeGreaterThan(beforeWidth + 40);

    // pageSize 20 → 首页展示全部（≤20）
    await pickPageSize(page, win.getByTestId('user-pagination'), 20);
    await expect(rows).toHaveCount(expectedRows);

    // 刷新后重新打开：列宽与 pageSize 从本地恢复
    await win.getByTestId('window-close').click();
    await page.reload();
    const win2 = await openWindowByIcon(page, 'user-manage');
    await win2.getByTestId('window-maximize').click();
    const table2 = win2.getByTestId('user-table');
    await expect(table2.locator('.el-table__body tbody tr')).toHaveCount(expectedRows);
    const restoredWidth = await tableColumnWidth(table2, '姓名');
    expect(Math.abs(restoredWidth - draggedWidth)).toBeLessThan(10);

    // 每表独立记忆：角色管理列表 pageSize 仍为默认 10，未受用户管理 20 影响
    await win2.getByTestId('window-close').click();
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-pagination').locator('.el-pagination__sizes')).toContainText('10');
  });
});
