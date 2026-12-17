import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

async function loginAs(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
}

async function loginAsAdmin(page: Page): Promise<void> {
  await loginAs(page, 'admin', '123456');
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

async function adminSession(request: APIRequestContext): Promise<{ token: string }> {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  expect(login.ok()).toBeTruthy();
  const data = (await login.json()).data;
  return { token: data.token as string };
}

async function apiGet(request: APIRequestContext, token: string, url: string): Promise<unknown> {
  const res = await request.get(url, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok(), `GET ${url}`).toBeTruthy();
  return (await res.json()).data;
}

async function apiPost(request: APIRequestContext, token: string, url: string, data: unknown): Promise<unknown> {
  const res = await request.post(url, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok(), `POST ${url}`).toBeTruthy();
  return (await res.json()).data;
}

/**
 * 每个用例后清理测试数据：删除非内置用户（解除角色引用）→ 删除角色 → 删除非内置菜单（级联按钮）→ 删除视图 → 软删全部表单。
 */
test.afterEach(async ({ request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = { Authorization: `Bearer ${token}` };

  const usersRes = await request.get('/api/users', { headers });
  if (usersRes.ok()) {
    for (const user of (await usersRes.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!user.isBuiltin) {
        await request.delete(`/api/users/${user.id}`, { headers });
      }
    }
  }
  const rolesRes = await request.get('/api/roles', { headers });
  if (rolesRes.ok()) {
    for (const role of (await rolesRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/roles/${role.id}`, { headers });
    }
  }
  const menusRes = await request.get('/api/menus', { headers });
  if (menusRes.ok()) {
    for (const menu of (await menusRes.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!menu.isBuiltin) {
        await request.delete(`/api/menus/${menu.id}`, { headers });
      }
    }
  }
  const viewsRes = await request.get('/api/views', { headers });
  if (viewsRes.ok()) {
    for (const view of (await viewsRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/views/${view.id}`, { headers });
    }
  }
  const formsRes = await request.get('/api/forms', { headers });
  if (formsRes.ok()) {
    for (const form of (await formsRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/forms/${form.id}`, { headers });
    }
  }
});

function windowFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="window"][data-menu-code="${menuCode}"]`);
}

/** 点开指定下拉框并点选可见选项（先等待其它下拉框的关闭动画结束，避免点到正在关闭的选项） */
async function pickFrom(page: Page, trigger: Locator, optionText: string | RegExp): Promise<void> {
  await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
  await trigger.click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
}

async function pickSelectOption(page: Page, selectTestId: string, optionText: string | RegExp): Promise<void> {
  await pickFrom(page, page.getByTestId(selectTestId), optionText);
}

/** 填写输入框（兼容 data-testid 落在 input 本身或外层容器两种渲染） */
async function fillControl(trigger: Locator, value: string): Promise<void> {
  const tag = await trigger.evaluate((el) => el.tagName.toLowerCase());
  const input = tag === 'input' || tag === 'textarea' ? trigger : trigger.locator('input, textarea').first();
  await input.fill(value);
  await input.press('Tab');
}

const CUSTOMER_FIELDS = [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }];

function orderFields(targetFormId: number) {
  return [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
    {
      name: 'status',
      label: '状态',
      type: 'select',
      options: [
        { label: '待处理', value: 'todo' },
        { label: '已完成', value: 'done' },
      ],
    },
    { name: 'done', label: '是否完成', type: 'switch' },
    { name: 'due_date', label: '截止日期', type: 'date' },
    { name: 'customer', label: '客户', type: 'relation', targetFormId },
  ];
}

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
      fields: orderFields(customerForm.id),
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
    const views = (await apiGet(request, token, '/api/views')) as ViewBody[];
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
    const menus = (await apiGet(request, token, '/api/menus')) as MenuBody[];
    const viewMenu = menus.find((menu) => menu.name === '订单台账');
    expect(viewMenu).toMatchObject({
      contentType: 'view',
      target: String(savedView!.id),
      targetName: 'E2E 订单视图（改）',
    });
    const buttons = (await apiGet(request, token, `/api/buttons?menuId=${viewMenu!.id}`)) as Array<{
      name: string;
      code: string;
      isDefault: boolean;
    }>;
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

    // ---------- 4. 行操作：新增/编辑打开主表单窗口，保存后列表刷新；删除为软删 ----------
    await viewWin.getByTestId('view-add-btn').click();
    const formWin = page.locator(`[data-testid="window"][data-menu-code="form-runtime-${orderForm.id}"]`);
    await expect(formWin).toBeVisible();
    await expect(formWin.getByTestId('window-titlebar')).toContainText('订单');
    await expect(formWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    await formWin.getByTestId('runtime-field-title').fill('E2E 窗口新增订单');
    await formWin.getByTestId('runtime-submit').click();
    await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');

    // 保存后视图列表自动刷新：新记录出现在第 1 页首行
    const newRow = rows.filter({ hasText: 'E2E 窗口新增订单' });
    await expect(newRow).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E 窗口新增订单');
    await formWin.getByTestId('window-close').click();
    await expect(formWin).toHaveCount(0);

    // 编辑：重新打开主表单窗口并进入编辑模式回显记录，保存后列表刷新
    await newRow.getByTestId('view-row-edit-btn').click();
    await expect(formWin).toBeVisible();
    await expect(formWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(formWin.getByTestId('runtime-field-title')).toHaveValue('E2E 窗口新增订单');
    await formWin.getByTestId('runtime-field-title').fill('E2E 窗口编辑订单');
    await formWin.getByTestId('runtime-submit').click();
    await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const editedRow = rows.filter({ hasText: 'E2E 窗口编辑订单' });
    await expect(editedRow).toHaveCount(1);
    await formWin.getByTestId('window-close').click();
    await expect(formWin).toHaveCount(0);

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
    const buttons = (await apiGet(request, token, `/api/buttons?menuId=${menu.id}`)) as Array<{
      id: number;
      code: string;
    }>;
    const addButton = buttons.find((button) => button.code === `menu:${menu.id}:add`)!;
    const editButton = buttons.find((button) => button.code === `menu:${menu.id}:edit`)!;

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

    // 新增：点击新增打开主表单窗口，保存后列表自动刷新（X-Menu-Id 按钮权限校验通过）
    await viewWin.getByTestId('view-add-btn').click();
    const formWin = page.locator(`[data-testid="window"][data-menu-code="form-runtime-${form.id}"]`);
    await expect(formWin).toBeVisible();
    await expect(formWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    await formWin.getByTestId('runtime-field-title').fill('有权限新增记录');
    await formWin.getByTestId('runtime-submit').click();
    await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('有权限新增记录');
    await expect(viewWin.getByTestId('view-row-delete-btn')).toHaveCount(0);
    await formWin.getByTestId('window-close').click();
    await expect(formWin).toHaveCount(0);

    // 编辑：点击编辑重新打开主表单窗口并进入编辑模式保存
    await rows.first().getByTestId('view-row-edit-btn').click();
    await expect(formWin).toBeVisible();
    await expect(formWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(formWin.getByTestId('runtime-field-title')).toHaveValue('有权限新增记录');
    await formWin.getByTestId('runtime-field-title').fill('有权限编辑记录');
    await formWin.getByTestId('runtime-submit').click();
    await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(rows.first()).toContainText('有权限编辑记录');
  });
});
