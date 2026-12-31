import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  buttonDefinitionByCode,
  apiGetList,
  apiPost,
  cleanupTestData,
  fillControl,
  loginAs,
  loginAsAdmin,
  orderFields,
  pickFrom,
  pickSelectOption,
  windowFor,
} from '../helpers';

/**
 * 视图用例后清理测试数据：删除非内置用户（解除角色引用）→ 删除角色 → 删除非内置菜单（级联按钮）→ 删除视图 → 删除流程 → 软删全部表单。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

const CUSTOMER_FIELDS = [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }];

test.describe('视图设计器与单表单视图运行时（Seam B 冒烟）', () => {
  test('视图设计（列/搜索项/分页）→ 视图菜单 → 运行时列表搜索分页与列格式化 → 新增/编辑/删除行操作', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    // ---------- 夹具：客户表单 + 订单表单（11 条记录） ----------
    const { token } = await adminSession(request);
    const customerForm = (await apiPost(request, token, '/api/forms', {
      name: '客户',
      tableName: 'e2e_view_customer',
      fields: CUSTOMER_FIELDS,
    })) as { id: number };
    const customerRecord = (await apiPost(request, token, `/api/forms/${customerForm.id}/records`, {
      customer_name: '客户甲E2E',
    })) as { id: number };
    const orderForm = (await apiPost(request, token, '/api/forms', {
      name: '订单',
      tableName: 'e2e_view_order',
      fields: orderFields(customerForm.id, true),
    })) as { id: number; name: string };
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'E2E 订单甲',
      amount: 100,
      status: 'todo',
      done: false,
      due_date: '2026-01-15',
      customer: customerRecord.id,
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'E2E 订单乙',
      amount: 200,
      status: 'done',
      done: true,
      due_date: '2026-02-20',
    });
    await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
      title: 'E2E 订单丙',
      amount: 300,
      status: 'todo',
      done: true,
      due_date: '2026-03-25',
    });
    for (let index = 1; index <= 8; index += 1) {
      await apiPost(request, token, `/api/forms/${orderForm.id}/records`, {
        title: `E2E 填充单${index}`,
        amount: index,
        status: 'done',
        done: true,
        due_date: '2026-04-01',
      });
    }

    await loginAsAdmin(page);

    // ---------- 1. 视图设计：新建视图，配置列/顺序/宽度/格式化/搜索项/分页大小 ----------
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const designWin = windowFor(page, 'view-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('view-manage-page')).toBeVisible();
    await designWin.getByTestId('view-create-btn').click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();

    await designer.getByTestId('view-designer-name').fill('E2E 订单视图');
    await pickSelectOption(page, 'view-designer-form', '订单');

    // 默认列：表单未隐藏字段按顺序生成（标题/金额/状态/是否完成/截止日期/客户）
    const columnTable = designer.getByTestId('designer-column-table');
    const columnRows = columnTable.locator('.el-table__body tbody tr');
    await expect(columnRows).toHaveCount(6);

    // 自定义列标题
    await fillControl(columnRows.nth(0).getByTestId('column-title'), '订单标题');
    // 调整顺序：把「状态」列上移一位 → 标题 / 状态 / 金额 / 是否完成 / 截止日期 / 客户
    await columnRows.nth(2).getByTestId('column-move-up').click();
    // 状态 → 选项文本
    await pickFrom(page, columnRows.nth(1).getByTestId('column-format'), '选项文本');
    // 金额 → 宽度 120
    await fillControl(columnRows.nth(2).getByTestId('column-width'), '120');
    // 是否完成 → 开关
    await pickFrom(page, columnRows.nth(3).getByTestId('column-format'), '开关');
    // 截止日期 → 日期格式 YYYY年MM月DD日
    await pickFrom(page, columnRows.nth(4).getByTestId('column-format'), '日期格式');
    await expect(columnRows.nth(4).getByTestId('column-date-format')).toBeVisible();
    await fillControl(columnRows.nth(4).getByTestId('column-date-format'), 'YYYY年MM月DD日');
    // 客户列：先移除再通过「添加列」加回，并设置格式化「关联字段标题」
    await columnRows.nth(5).getByTestId('column-remove-btn').click();
    await expect(columnRows).toHaveCount(5);
    await pickSelectOption(page, 'column-add-field', '客户（customer）');
    await designer.getByTestId('column-add-btn').click();
    await expect(columnRows).toHaveCount(6);
    await expect(columnRows.nth(5)).toContainText('客户');
    await pickFrom(page, columnRows.nth(5).getByTestId('column-format'), '关联字段标题');

    // 搜索项：标题（包含）+ 状态（等于，下拉选择）
    await designer.getByTestId('search-item-add-btn').click();
    const searchRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(searchRows).toHaveCount(1);
    await expect(searchRows.nth(0)).toContainText('标题');
    await pickFrom(page, searchRows.nth(0).getByTestId('search-item-operator'), '包含');
    await designer.getByTestId('search-item-add-btn').click();
    await expect(searchRows).toHaveCount(2);
    await pickFrom(page, searchRows.nth(1).getByTestId('search-item-field'), '状态');
    await expect(searchRows.nth(1).getByTestId('search-item-operator')).toContainText('等于');
    await pickFrom(page, searchRows.nth(1).getByTestId('search-item-control'), '下拉选择');

    // 分页大小 10
    await pickSelectOption(page, 'view-designer-page-size', '10 条/页');
    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();

    const viewTableRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    const viewRow = viewTableRows.filter({ hasText: 'E2E 订单视图' });
    await expect(viewRow).toHaveCount(1);
    await expect(viewRow).toContainText('订单');
    await expect(viewRow).toContainText('10');

    // 后端已保存视图定义（列顺序/标题/宽度/格式化/搜索项/分页大小）
    interface ViewBody {
      id: number;
      name: string;
      formId: number;
      pageSize: number;
      columns: Array<{
        field: string;
        title: string;
        visible: boolean;
        order: number;
        width: number | null;
        format: string;
        dateFormat: string | null;
      }>;
      searchItems: Array<{ field: string; operator: string; control: string }>;
    }
    const views = await apiGetList<ViewBody>(request, token, '/api/views');
    const savedView = views.find((view) => view.name === 'E2E 订单视图');
    expect(savedView).toBeTruthy();
    expect(savedView!.formId).toBe(orderForm.id);
    expect(savedView!.pageSize).toBe(10);
    expect(savedView!.columns.map((column) => column.field)).toEqual([
      'title',
      'status',
      'amount',
      'done',
      'due_date',
      'customer',
    ]);
    expect(savedView!.columns[0]).toMatchObject({ title: '订单标题', format: 'none', visible: true });
    expect(savedView!.columns[1]).toMatchObject({ title: '状态', format: 'option' });
    expect(savedView!.columns[2]).toMatchObject({ title: '金额', width: 120, format: 'none' });
    expect(savedView!.columns[3]).toMatchObject({ format: 'switch' });
    expect(savedView!.columns[4]).toMatchObject({ format: 'date', dateFormat: 'YYYY年MM月DD日' });
    expect(savedView!.columns[5]).toMatchObject({ format: 'relation' });
    expect(savedView!.searchItems).toEqual([
      { field: 'title', operator: 'contains', control: 'input' },
      { field: 'status', operator: 'eq', control: 'select' },
    ]);

    // 编辑视图：设计器回填已保存配置，改名保存
    await viewRow.getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('view-designer-name')).toHaveValue('E2E 订单视图');
    await expect(columnRows).toHaveCount(6);
    await expect(searchRows).toHaveCount(2);
    await expect(columnRows.nth(0).getByTestId('column-title')).toHaveValue('订单标题');
    await designer.getByTestId('view-designer-name').fill('E2E 订单视图（改）');
    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();
    await expect(viewTableRows.filter({ hasText: 'E2E 订单视图（改）' })).toHaveCount(1);
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 应用管理：新建内容类型「视图」菜单并选择目标视图 ----------
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const menuWin = windowFor(page, 'app-manage');
    await expect(menuWin.getByTestId('menu-manage-page')).toBeVisible();
    await menuWin.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('订单台账');
    await page.getByTestId('menu-form-icon').fill('📋');
    const sortInput = page.getByTestId('menu-form-sort').locator('input');
    await sortInput.fill('15');
    await sortInput.press('Tab');
    await pickSelectOption(page, 'menu-form-content-type', /^视图$/);
    await pickSelectOption(page, 'menu-form-target-view', 'E2E 订单视图（改）');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    const menuRow = menuWin
      .getByTestId('menu-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '订单台账' });
    await expect(menuRow).toHaveCount(1);
    await expect(menuRow).toContainText('视图');
    await expect(menuRow).toContainText('视图：E2E 订单视图（改）');

    // 自动生成默认按钮 menu:<menuId>:add / edit / delete
    interface MenuBody {
      id: number;
      name: string;
      contentType: string;
      target: string | null;
      targetName: string | null;
    }
    const menus = await apiGetList<MenuBody>(request, token, '/api/menus');
    const viewMenu = menus.find((menu) => menu.name === '订单台账');
    expect(viewMenu).toMatchObject({
      contentType: 'view',
      target: String(savedView!.id),
      targetName: 'E2E 订单视图（改）',
    });
    const catalog = (await apiGet(request, token, '/api/buttons/catalog')) as {
      buttons: Array<{ menuId: number | null; name: string; code: string; isDefault: boolean }>;
    };
    const buttons = catalog.buttons.filter((button) => button.menuId === Number(viewMenu!.id));
    expect(buttons.map((button) => [button.code, button.name, button.isDefault])).toEqual([
      [`menu:${viewMenu!.id}:add`, '新增', true],
      [`menu:${viewMenu!.id}:edit`, '编辑', true],
      [`menu:${viewMenu!.id}:delete`, '删除', true],
    ]);
    await menuWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 3. 双击视图菜单：打开视图运行时（搜索 / 分页 / 列格式化） ----------
    const menuIcon = page.locator('.desktop-icon').filter({ hasText: '订单台账' });
    await expect(menuIcon).toHaveCount(1);
    const menuId = await menuIcon.getAttribute('data-menu-id');
    await menuIcon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    await expect(viewWin).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('E2E 订单视图（改）');

    const runtimeTable = viewWin.getByTestId('view-runtime-table');
    await expect(runtimeTable.locator('.el-table__header')).toContainText('订单标题');
    const rows = runtimeTable.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(10);

    // 列格式化：选项文本 / 开关
    const rowBing = rows.filter({ hasText: 'E2E 订单丙' });
    await expect(rowBing).toHaveCount(1);
    await expect(rowBing.getByTestId('view-cell-title')).toHaveText('E2E 订单丙');
    await expect(rowBing.getByTestId('view-cell-status')).toHaveText('待处理');
    await expect(rowBing.getByTestId('view-cell-done')).toHaveText('是');
    await expect(rowBing.getByTestId('view-cell-due_date')).toHaveText('2026年03月25日');
    await expect(rowBing.getByTestId('view-cell-customer')).toHaveText('');
    const rowYi = rows.filter({ hasText: 'E2E 订单乙' });
    await expect(rowYi.getByTestId('view-cell-status')).toHaveText('已完成');
    await expect(rowYi.getByTestId('view-cell-done')).toHaveText('是');

    // 分页：第 2 页为最早创建的「E2E 订单甲」（日期格式 + 关联字段标题 + 开关）
    const pagination = viewWin.getByTestId('view-pagination');
    await expect(pagination).toBeVisible();
    await pagination.locator('.btn-next').click();
    await expect(rows).toHaveCount(1);
    const rowJia = rows.filter({ hasText: 'E2E 订单甲' });
    await expect(rowJia).toBeVisible();
    await expect(rowJia.getByTestId('view-cell-status')).toHaveText('待处理');
    await expect(rowJia.getByTestId('view-cell-done')).toHaveText('否');
    await expect(rowJia.getByTestId('view-cell-due_date')).toHaveText('2026年01月15日');
    await expect(rowJia.getByTestId('view-cell-customer')).toHaveText('客户甲E2E');
    await pagination.locator('.btn-prev').click();
    await expect(rows).toHaveCount(10);

    // 顶部搜索：标题包含 + 状态等于；重置恢复全部
    await fillControl(viewWin.getByTestId('view-search-input-title'), '乙');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E 订单乙');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(10);
    await pickSelectOption(page, 'view-search-select-status', '待处理');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'E2E 订单丙' })).toHaveCount(1);
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(10);

    // ---------- 4. 行操作：新增/编辑在窗口内打开子标签，保存后自动关闭并刷新列表；删除为软删 ----------
    // 只有根标签时保持原标题栏样式，不显示标签栏
    await expect(viewWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-titlebar')).toBeVisible();

    await viewWin.getByTestId('view-add-btn').click();
    // 当前窗口内打开表单运行时子标签（不再打开独立虚拟窗口）
    const rootTab = viewWin.getByTestId('window-tab-root');
    await expect(rootTab).toHaveAttribute('data-active', 'false');
    await expect(rootTab.getByTestId('window-tab-close')).toHaveCount(0);
    const addTab = viewWin.getByTestId('window-tab');
    await expect(addTab).toHaveCount(1);
    await expect(addTab).toHaveAttribute('data-tab-kind', 'form');
    await expect(addTab).toContainText('新增：订单');
    await expect(page.locator('[data-testid="window"][data-menu-code^="form-runtime-"]')).toHaveCount(0);
    const addPane = viewWin.getByTestId('form-runtime-view');
    await expect(addPane).toBeVisible();
    await expect(addPane.getByTestId('runtime-mode')).toHaveText('新增记录');

    // 子标签切换保持各自状态；子标签可手动关闭（回到根标签）
    await addPane.getByTestId('runtime-field-title').fill('临时草稿');
    await rootTab.click();
    await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
    await expect(addPane).toBeHidden();
    await addTab.click();
    await expect(addPane).toBeVisible();
    await expect(addPane.getByTestId('runtime-field-title')).toHaveValue('临时草稿');
    await addTab.getByTestId('window-tab-close').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(viewWin.getByTestId('form-runtime-view')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-titlebar')).toBeVisible();

    // 窗口刷新仅重新挂载当前激活子标签：保留全部标签与激活状态，子标签内容重新拉取并重置为初始态
    await viewWin.getByTestId('view-add-btn').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(1);
    const refreshPane = viewWin.getByTestId('form-runtime-view');
    await expect(refreshPane).toBeVisible();
    await refreshPane.getByTestId('runtime-field-title').fill('刷新前临时输入');
    await viewWin.getByTestId('window-refresh').click();
    await expect(viewWin.getByTestId('window-tab-root')).toHaveCount(1);
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(1);
    await expect(viewWin.getByTestId('window-tab')).toHaveAttribute('data-active', 'true');
    await expect(viewWin.getByTestId('window-tabs')).toBeVisible();
    const refreshedPane = viewWin.getByTestId('form-runtime-view');
    await expect(refreshedPane).toBeVisible();
    await expect(refreshedPane.getByTestId('runtime-field-title')).toHaveValue('');
    // 手动关闭子标签回到根标签
    await viewWin.getByTestId('window-tab').getByTestId('window-tab-close').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(viewWin.getByTestId('form-runtime-view')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-titlebar')).toBeVisible();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('E2E 订单视图（改）');

    // 新增：填写保存后子标签自动关闭，列表自动刷新（新记录出现在第 1 页首行）
    await viewWin.getByTestId('view-add-btn').click();
    const createPane = viewWin.getByTestId('form-runtime-view');
    await expect(createPane).toBeVisible();
    await createPane.getByTestId('runtime-field-title').fill('E2E 窗口新增订单');
    await createPane.getByTestId('runtime-submit').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(viewWin.getByTestId('form-runtime-view')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-titlebar')).toBeVisible();
    const newRow = rows.filter({ hasText: 'E2E 窗口新增订单' });
    await expect(newRow).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E 窗口新增订单');

    // 编辑：打开编辑子标签回显记录（recordId），保存后子标签自动关闭并刷新列表
    await newRow.getByTestId('view-row-edit-btn').click();
    const editTab = viewWin.getByTestId('window-tab');
    await expect(editTab).toHaveCount(1);
    await expect(editTab).toContainText('编辑：订单');
    const editPane = viewWin.getByTestId('form-runtime-view');
    await expect(editPane).toBeVisible();
    await expect(editPane.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(editPane.getByTestId('runtime-field-title')).toHaveValue('E2E 窗口新增订单');
    await editPane.getByTestId('runtime-field-title').fill('E2E 窗口编辑订单');
    await editPane.getByTestId('runtime-submit').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    const editedRow = rows.filter({ hasText: 'E2E 窗口编辑订单' });
    await expect(editedRow).toHaveCount(1);

    // 删除：确认后软删，列表排除且后端记录 404
    await editedRow.getByTestId('view-row-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows.filter({ hasText: 'E2E 窗口编辑订单' })).toHaveCount(0);
    const afterDelete = (await apiGet(request, token, `/api/views/${savedView!.id}/data`)) as { total: number };
    expect(afterDelete.total).toBe(11);

    // ---------- 5. 菜单按钮权限：无按钮权限的用户看不到行操作按钮 ----------
    const roleRes = await request.post('/api/roles', {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: 'e2e-view-denied-role', menuIds: [viewMenu!.id], buttonIds: [] },
    });
    expect(roleRes.ok()).toBeTruthy();
    const roleId = ((await roleRes.json()).data as { id: number }).id;
    const userRes = await request.post('/api/users', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        username: 'e2e-view-denied-user',
        name: '无按钮权限用户',
        password: 'e2e-view-pass',
        roleIds: [roleId],
      },
    });
    expect(userRes.ok()).toBeTruthy();

    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login$/);
    await loginAs(page, 'e2e-view-denied-user', 'e2e-view-pass');
    const deniedIcon = page.locator('.desktop-icon').filter({ hasText: '订单台账' });
    await expect(deniedIcon).toBeVisible();
    const deniedMenuId = await deniedIcon.getAttribute('data-menu-id');
    await deniedIcon.dblclick();
    const deniedWin = page.locator(`[data-testid="window"][data-menu-id="${deniedMenuId}"]`);
    await expect(deniedWin.getByTestId('view-runtime-name')).toHaveText('E2E 订单视图（改）');
    const deniedRows = deniedWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(deniedRows).toHaveCount(10);
    // 无按钮权限：新增/编辑/删除按钮均不渲染
    await expect(deniedWin.getByTestId('view-add-btn')).toHaveCount(0);
    await expect(deniedWin.getByTestId('view-row-edit-btn')).toHaveCount(0);
    await expect(deniedWin.getByTestId('view-row-delete-btn')).toHaveCount(0);
    // 直接调用接口（携带 X-Menu-Id）返回 403
    const deniedLogin = await request.post('/api/auth/login', {
      data: { username: 'e2e-view-denied-user', password: 'e2e-view-pass' },
    });
    expect(deniedLogin.ok()).toBeTruthy();
    const deniedToken = (await deniedLogin.json()).data.token as string;
    const deniedCreate = await request.post(`/api/forms/${orderForm.id}/records`, {
      headers: { Authorization: `Bearer ${deniedToken}`, 'X-Menu-Id': String(deniedMenuId) },
      data: { title: '越权新增' },
    });
    expect(deniedCreate.status()).toBe(403);
  });

  test('视图菜单持有者：授予新增/编辑按钮后可打开主表单窗口新增记录，删除按钮仍不可见', async ({ page, request }) => {
    test.setTimeout(90_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '权限单',
      tableName: 'e2e_view_perm_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number; name: string };
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '现有记录' });
    const view = (await apiPost(request, token, '/api/views', {
      name: '权限视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
      searchItems: [{ field: 'title', operator: 'contains', control: 'input' }],
      pageSize: 20,
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '权限台账',
      icon: '📋',
      sort: 30,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };
    const addButton = await buttonDefinitionByCode<{ id: number; code: string }>(request, token, `menu:${menu.id}:add`);
    const editButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${menu.id}:edit`,
    );

    const roleRes = await request.post('/api/roles', {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: 'e2e-view-editor-role', menuIds: [menu.id], buttonIds: [addButton.id, editButton.id] },
    });
    expect(roleRes.ok()).toBeTruthy();
    const roleId = ((await roleRes.json()).data as { id: number }).id;
    const userRes = await request.post('/api/users', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        username: 'e2e-view-editor-user',
        name: '可新增编辑用户',
        password: 'e2e-view-pass',
        roleIds: [roleId],
      },
    });
    expect(userRes.ok()).toBeTruthy();

    await loginAs(page, 'e2e-view-editor-user', 'e2e-view-pass');
    const icon = page.locator('.desktop-icon').filter({ hasText: '权限台账' });
    await expect(icon).toBeVisible();
    const menuId = await icon.getAttribute('data-menu-id');
    await icon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('权限视图');
    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('现有记录');

    // 有新增/编辑按钮权限：新增/编辑可见，删除不可见
    await expect(viewWin.getByTestId('view-add-btn')).toBeVisible();
    await expect(rows.first().getByTestId('view-row-edit-btn')).toBeVisible();
    await expect(rows.first().getByTestId('view-row-delete-btn')).toHaveCount(0);

    // 新增：点击新增在窗口内打开表单子标签，保存后子标签自动关闭且列表自动刷新（X-Menu-Id 按钮权限校验通过）
    await viewWin.getByTestId('view-add-btn').click();
    const addTab = viewWin.getByTestId('window-tab');
    await expect(addTab).toHaveCount(1);
    await expect(addTab).toHaveAttribute('data-tab-kind', 'form');
    const addPane = viewWin.getByTestId('form-runtime-view');
    await expect(addPane).toBeVisible();
    await expect(addPane.getByTestId('runtime-mode')).toHaveText('新增记录');
    await addPane.getByTestId('runtime-field-title').fill('有权限新增记录');
    await addPane.getByTestId('runtime-submit').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-titlebar')).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('有权限新增记录');
    await expect(viewWin.getByTestId('view-row-delete-btn')).toHaveCount(0);

    // 编辑：在窗口内打开编辑子标签并进入编辑模式保存（X-Menu-Id 按标签携带），保存后自动关闭子标签
    await rows.first().getByTestId('view-row-edit-btn').click();
    const editTab = viewWin.getByTestId('window-tab');
    await expect(editTab).toContainText('编辑：权限单');
    const editPane = viewWin.getByTestId('form-runtime-view');
    await expect(editPane.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(editPane.getByTestId('runtime-field-title')).toHaveValue('有权限新增记录');
    await editPane.getByTestId('runtime-field-title').fill('有权限编辑记录');
    await editPane.getByTestId('runtime-submit').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(rows.first()).toContainText('有权限编辑记录');
  });

  test('视图编辑子标签为纯保存：无流程按钮，保存成功后自动关闭子标签并刷新父列表', async ({ page, request }) => {
    test.setTimeout(90_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '审批单',
      tableName: 'e2e_view_approval_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number; name: string };
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '待提交记录' });
    const approver = (await apiPost(request, token, '/api/users', {
      username: 'e2e-view-approver',
      name: '视图审批人',
      password: 'e2e-view-approver-pass',
      roleIds: [],
    })) as { id: number };
    await apiPost(request, token, '/api/flows', {
      name: '视图审批流',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始' },
          { id: 'approve_1', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approver.id] } },
          { id: 'end', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    });
    const view = (await apiPost(request, token, '/api/views', {
      name: '审批视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
      searchItems: [],
      pageSize: 20,
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '审批台账',
      icon: '📋',
      sort: 32,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`[data-testid="desktop-icon-menu-${menu.id}"]`).dblclick();
    const viewWin = windowFor(page, `menu-${menu.id}`);
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('审批视图');
    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('待提交记录');

    // 编辑入口=纯保存（#87 F3）：不显示流程按钮；保存成功后子标签自动关闭回根标签，父列表刷新
    await rows.first().getByTestId('view-row-edit-btn').click();
    const editTab = viewWin.getByTestId('window-tab');
    await expect(editTab).toHaveCount(1);
    await expect(editTab).toContainText('编辑：审批单');
    const editPane = viewWin.getByTestId('form-runtime-view');
    await expect(editPane.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(editPane.getByTestId('runtime-submit-approval')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(editPane.getByTestId('runtime-field-title')).toBeEnabled();
    await editPane.getByTestId('runtime-field-title').fill('编辑后记录');
    const listReload = page.waitForResponse(
      (response) => response.url().includes(`/api/views/${view.id}/data`) && response.request().method() === 'GET',
    );
    await editPane.getByTestId('runtime-submit').click();
    await listReload;
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(viewWin.getByTestId('form-runtime-view')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(viewWin.getByTestId('window-titlebar')).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('编辑后记录');

    interface RecordItem {
      title: string;
      flowStatus: string;
      flowInstanceId: number | null;
    }
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as { list: RecordItem[] };
    expect(records.list).toHaveLength(1);
    expect(records.list[0]).toMatchObject({ title: '编辑后记录', flowStatus: 'none', flowInstanceId: null });
  });
});
