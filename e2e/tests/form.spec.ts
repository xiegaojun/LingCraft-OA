import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

const API_TOKEN_KEY = 'lingcraft_oa_token';

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('123456');
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

/** 通过 HTTP API 以 admin 登录并返回令牌（用于夹具准备/清理与结果断言） */
async function adminToken(request: APIRequestContext): Promise<string> {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  expect(login.ok()).toBeTruthy();
  return (await login.json()).data.token as string;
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

/** 每个用例后清理测试数据：删除非内置菜单（级联清理按钮）与软删全部表单 */
test.afterEach(async ({ request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = { Authorization: `Bearer ${token}` };
  const menus = await request.get('/api/menus', { headers });
  if (menus.ok()) {
    for (const menu of (await menus.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!menu.isBuiltin) {
        await request.delete(`/api/menus/${menu.id}`, { headers });
      }
    }
  }
  const forms = await request.get('/api/forms', { headers });
  if (forms.ok()) {
    for (const form of (await forms.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/forms/${form.id}`, { headers });
    }
  }
});

function windowFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="window"][data-menu-code="${menuCode}"]`);
}

/** 当前打开的下拉框中点选指定文本的选项 */
async function pickSelectOption(page: Page, selectTestId: string, optionText: string): Promise<void> {
  await page.getByTestId(selectTestId).click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
}

/** 在设计器左侧调色板拖拽组件到画布 */
async function dragPaletteItem(page: Page, designer: Locator, label: string): Promise<void> {
  const item = designer.locator('._fc-l-item').filter({ hasText: label }).first();
  await expect(item).toBeVisible();
  const canvas = designer.locator('._fc-m').first();
  const itemBox = await item.boundingBox();
  const canvasBox = await canvas.boundingBox();
  if (!itemBox || !canvasBox) {
    throw new Error(`cannot resolve palette/canvas box for ${label}`);
  }
  await page.mouse.move(itemBox.x + itemBox.width / 2, itemBox.y + itemBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(itemBox.x + 40, itemBox.y + 20, { steps: 4 });
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height - 40, { steps: 15 });
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(350);
}

/** 设计器右侧配置面板：按表单项标签精确定位 */
function rightItem(designer: Locator, label: string): Locator {
  return designer
    .locator('._fc-r .el-form-item')
    .filter({ has: designer.page().locator('.el-form-item__label', { hasText: new RegExp(`^${label}$`) }) })
    .first();
}

async function fillRight(designer: Locator, label: string, value: string): Promise<void> {
  const input = rightItem(designer, label).locator('input, textarea').first();
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press('Tab');
  await designer.page().waitForTimeout(120);
}

test.describe('表单设计器、建表与表单运行时（Seam B 冒烟）', () => {
  test('设计器保存表单（建表）→ 菜单选择表单并生成默认按钮 → 窗口录入保存 → 刷新重置 → 编辑记录', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);

    // ---------- 1. 表单设计器：拖入全部原子组件与组合组件，并编辑字段属性 ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();

    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('报销申请单');
    await designer.getByTestId('designer-table-name').fill('e2e_expense_claim');

    // 调色板：10 个原子组件预设 + 3 个组合组件（分组、分栏、标签页）+ 4 个业务组件（用户选择、部门选择、关联表单、流水号）
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    expect(paletteLabels).toEqual([
      '单行文本',
      '多行文本',
      '数字',
      '日期',
      '日期时间',
      '单选',
      '多选',
      '下拉单选',
      '下拉多选',
      '开关',
      '分组',
      '分栏',
      '标签页',
      '用户选择',
      '部门选择',
      '关联表单',
      '流水号',
    ]);

    // 先拖入单行文本（拖入后自动选中）：编辑中文标签/列名/默认值/占位提示/必填
    await dragPaletteItem(page, designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '报销标题');
    await fillRight(designer, '默认值', '默认报销');
    await fillRight(designer, '输入框占位文本', '请输入报销标题');
    await rightItem(designer, '是否必填').locator('.el-switch').click();

    // 再拖入其余原子组件与 3 种组合组件（分组、标签页、分栏）
    for (const label of ['多行文本', '数字', '日期', '日期时间', '单选', '多选', '下拉单选', '下拉多选', '开关']) {
      await dragPaletteItem(page, designer, label);
    }
    for (const label of ['分组', '标签页', '分栏']) {
      await dragPaletteItem(page, designer, label);
    }
    const canvasText = await designer.locator('._fc-m').innerText();
    for (const text of ['报销标题', '多行文本', '数字', '日期', '日期时间', '单选', '多选', '下拉单选', '下拉多选', '开关', '分组', '选项卡']) {
      expect(canvasText).toContain(text);
    }

    // 保存 → 后端校验并创建业务表（自定义表名）→ 回到列表
    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const formRows = designWin.getByTestId('form-table').locator('.el-table__body tbody tr');
    const savedRow = formRows.filter({ hasText: '报销申请单' });
    await expect(savedRow).toHaveCount(1);
    await expect(savedRow).toContainText('e2e_expense_claim');
    await expect(savedRow).toContainText('10');

    // 校验后端已建表并写入规范化字段元数据（业务表存在性由记录写入在下方验证）
    const token = await adminToken(request);
    const forms = (await apiGet(request, token, '/api/forms')) as Array<{
      id: number;
      name: string;
      tableName: string;
      fields: Array<{ name: string; label: string; type: string; required: boolean; defaultValue: unknown; placeholder: string; options: unknown[] }>;
      layout: Array<{ type: string }>;
    }>;
    const savedForm = forms.find((form) => form.name === '报销申请单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.tableName).toBe('e2e_expense_claim');
    expect(savedForm!.fields).toHaveLength(10);
    expect(savedForm!.fields.find((field) => field.name === 'title')).toMatchObject({
      label: '报销标题',
      type: 'input',
      required: true,
      defaultValue: '默认报销',
      placeholder: '请输入报销标题',
    });
    expect(savedForm!.fields.map((field) => field.type).sort()).toEqual(
      ['checkbox', 'date', 'datetime', 'input', 'multiSelect', 'number', 'radio', 'select', 'switch', 'textarea'].sort(),
    );
    expect(savedForm!.layout.map((node) => node.type)).toEqual(
      expect.arrayContaining(['group', 'grid', 'tabs']),
    );
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 应用管理：新建内容类型「表单」菜单并选择目标表单 ----------
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const menuWin = windowFor(page, 'app-manage');
    await expect(menuWin.getByTestId('menu-manage-page')).toBeVisible();
    await menuWin.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('报销申请');
    await page.getByTestId('menu-form-icon').fill('🧾');
    const sortInput = page.getByTestId('menu-form-sort').locator('input');
    await sortInput.fill('15');
    await sortInput.press('Tab');
    await pickSelectOption(page, 'menu-form-content-type', '表单');
    await pickSelectOption(page, 'menu-form-target-form', '报销申请单');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    const menuRow = menuWin.getByTestId('menu-table').locator('.el-table__body tbody tr').filter({ hasText: '报销申请' });
    await expect(menuRow).toHaveCount(1);
    await expect(menuRow).toContainText('表单');
    await expect(menuRow).toContainText('表单：报销申请单');

    // 自动生成默认按钮 menu:<menuId>:submit（提交审批）
    const menus = (await apiGet(request, token, '/api/menus')) as Array<{ id: number; name: string; contentType: string; target: string | null }>;
    const formMenu = menus.find((menu) => menu.name === '报销申请');
    expect(formMenu).toMatchObject({ contentType: 'form', target: String(savedForm!.id) });
    const buttons = (await apiGet(request, token, `/api/buttons?menuId=${formMenu!.id}`)) as Array<{
      name: string;
      code: string;
      isDefault: boolean;
    }>;
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ name: '提交审批', code: `menu:${formMenu!.id}:submit`, isDefault: true });
    await menuWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 桌面出现新菜单图标（排序值 15，位于应用管理 10 与用户管理 20 之间）
    const labels = page.getByTestId('desktop-icon-label');
    await expect(labels).toHaveCount(12);
    await expect(labels.nth(1)).toHaveText('报销申请');

    // ---------- 3. 双击表单菜单：打开表单运行时窗口并录入保存 ----------
    const formIcon = page.locator('.desktop-icon').filter({ hasText: '报销申请' });
    const menuId = await formIcon.getAttribute('data-menu-id');
    await formIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    await expect(runtimeWin).toBeVisible();
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(runtimeWin.getByTestId('window-titlebar')).toContainText('报销申请');
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('报销申请单');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    // 规范化布局：分组、分栏、标签页容器与各字段控件均已渲染
    await expect(runtimeWin.getByTestId('runtime-group')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-grid')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-tabs')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-title')).toBeVisible();
    await expect(runtimeWin.locator('.el-form-item').filter({ hasText: '下拉多选' })).toBeVisible();

    // 默认值回填：新建录入时标题带出字段默认值
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认报销');

    // 必填校验：清空标题直接保存被前端拦截并给出提示（不产生记录）
    await runtimeWin.getByTestId('runtime-field-title').fill('');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-item-title').locator('.el-form-item__error')).toContainText(
      '请输入报销标题',
    );
    await expect(runtimeWin.getByTestId('runtime-save-success')).toHaveCount(0);

    // 填写并保存
    await runtimeWin.getByTestId('runtime-field-title').fill('差旅费报销');
    const numberItem = runtimeWin.locator('.el-form-item').filter({ hasText: '数字' }).first();
    await numberItem.locator('input').fill('120.5');
    await numberItem.locator('input').press('Tab');
    const radioItem = runtimeWin.locator('.el-form-item').filter({ hasText: '单选' }).first();
    await radioItem.getByText('选项01').click();
    const multiSelectItem = runtimeWin.locator('.el-form-item').filter({ hasText: '下拉多选' }).first();
    await multiSelectItem.locator('.el-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '选项02' }).first().click();
    await page.keyboard.press('Escape');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    const recordIdText = await runtimeWin.getByTestId('runtime-record-id').innerText();
    const recordId = Number(/(\d+)/.exec(recordIdText)![1]);
    expect(recordId).toBeGreaterThan(0);

    // 后端已落库：记录值类型正确、系统列由 JWT 用户写入
    interface RecordItem {
      id: number;
      title: string;
      createdBy: number;
      updatedBy: number;
      flowStatus: string;
      flowInstanceId: number | null;
      [field: string]: unknown;
    }
    interface RecordPage {
      list: RecordItem[];
      total: number;
    }
    const numberField = savedForm!.fields.find((field) => field.type === 'number')!;
    const records = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as RecordPage;
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      id: recordId,
      title: '差旅费报销',
      createdBy: 1,
      updatedBy: 1,
      flowStatus: 'none',
      flowInstanceId: null,
    });
    expect(records.list[0][numberField.name]).toBe(120.5);

    // ---------- 4. 窗口刷新按钮重置表单（重新挂载组件，数据回到初始状态/字段默认值） ----------
    await runtimeWin.getByTestId('runtime-field-title').fill('临时修改未保存');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('临时修改未保存');
    await runtimeWin.getByTestId('window-refresh').click();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认报销');
    await expect(runtimeWin.getByTestId('runtime-save-success')).toHaveCount(0);

    // ---------- 5. 编辑模式：路由带 recordId 时加载已有记录并更新 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    await expect(page.locator('.desktop-icon').filter({ hasText: '报销申请' })).toBeVisible();
    // 窗口集合从 localStorage 恢复：原运行时窗口仍在，并按路由 recordId 进入编辑模式
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    if ((await restoredWin.count()) === 0) {
      await page.locator('.desktop-icon').filter({ hasText: '报销申请' }).dblclick();
    }
    await expect(restoredWin).toBeVisible();
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-record-id')).toContainText(`记录 ID：${recordId}`);
    await expect(restoredWin.getByTestId('runtime-field-title')).toHaveValue('差旅费报销');

    await restoredWin.getByTestId('runtime-field-title').fill('差旅费报销（已修改）');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText(`记录 ID：${recordId}`);
    const updatedRecord = (await apiGet(
      request,
      token,
      `/api/forms/${savedForm!.id}/records/${recordId}`,
    )) as RecordItem;
    expect(updatedRecord.title).toBe('差旅费报销（已修改）');
    expect((await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as RecordPage).toMatchObject({ total: 1 });
  });

  test('表单设计列表：table 展示、搜索、编辑（回填设计器）与删除（仅软删，不删除业务表）', async ({
    page,
    request,
  }) => {
    // 夹具：通过 API 准备两个表单
    const token = await adminToken(request);
    const formA = (await apiPost(request, token, '/api/forms', {
      name: '列表测试甲',
      tableName: 'e2e_list_form_a',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
      ],
    })) as { id: number; tableName: string };
    const formB = (await apiPost(request, token, '/api/forms', {
      name: '列表测试乙',
      fields: [{ name: 'remark', label: '备注', type: 'textarea' }],
    })) as { id: number; tableName: string };
    expect(formB.tableName).toBe(`lc_form_${formB.id}`);

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const win = windowFor(page, 'form-design');
    await expect(win.getByTestId('form-manage-page')).toBeVisible();
    const rows = win.getByTestId('form-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(win.getByTestId('form-table')).toContainText('列表测试甲');
    await expect(win.getByTestId('form-table')).toContainText('e2e_list_form_a');
    await expect(win.getByTestId('form-table')).toContainText(`lc_form_${formB.id}`);

    // 搜索：按名称/表名过滤
    await win.getByTestId('form-search-input').fill('甲');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('列表测试甲');
    await win.getByTestId('form-search-input').fill('lc_form_');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('列表测试乙');
    await win.getByTestId('form-search-input').fill('');
    await expect(rows).toHaveCount(2);

    // 编辑：打开设计器并回填已保存字段，修改表单名称后保存
    await rows.filter({ hasText: '列表测试甲' }).getByTestId('form-edit-btn').click();
    const designer = win.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('designer-form-name')).toHaveValue('列表测试甲');
    await expect(designer.getByTestId('designer-table-name')).toBeDisabled();
    await expect(designer.locator('._fc-m')).toContainText('标题');
    await expect(designer.locator('._fc-m')).toContainText('金额');
    await designer.getByTestId('designer-form-name').fill('列表测试甲改');
    await designer.getByTestId('designer-save').click();
    await expect(win.getByTestId('form-table')).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: '列表测试甲改' })).toContainText('e2e_list_form_a');

    // 删除（软删）：列表移除；后端表单定义 404，但物理业务表仍在（重复表名被拒）
    await rows.filter({ hasText: '列表测试甲改' }).getByTestId('form-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows).toHaveCount(1);
    await expect(win.getByTestId('form-table')).not.toContainText('列表测试甲改');

    const detail = await request.get(`/api/forms/${formA.id}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(detail.status()).toBe(404);
    const reuse = await request.post('/api/forms', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: '复用表名',
        tableName: 'e2e_list_form_a',
        fields: [{ name: 'title', label: '标题', type: 'input' }],
      },
    });
    expect(reuse.status()).toBe(400);
    expect((await reuse.json()).message).toBe('表名「e2e_list_form_a」已存在');

    // 页面刷新后的登录令牌键保持不变（供后续扩展测试复用）
    expect(await page.evaluate((key) => Boolean(localStorage.getItem(key)), API_TOKEN_KEY)).toBe(true);
  });

  test('编辑已保存表单：新增字段、改类型（风险确认）与隐藏停用，运行时显示新字段且不显示隐藏字段', async ({
    page,
    request,
  }) => {
    // 夹具：通过 API 准备表单、旧记录与表单菜单
    const token = await adminToken(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '演进测试单',
      tableName: 'e2e_form_evolution',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'note', label: '备注', type: 'input' },
      ],
    })) as { id: number; tableName: string };
    const oldRecord = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '旧记录',
      amount: 120,
      note: '旧备注',
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '演进测试',
      icon: '🧪',
      sort: 15,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);

    // ---------- 1. 表单设计：编辑已保存表单（字段演进面板） ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '演进测试单' });
    await expect(row).toHaveCount(1);
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    const evolution = designer.getByTestId('designer-evolution');
    await expect(evolution).toBeVisible();
    await expect(evolution.getByTestId('evolution-row-title')).toContainText('标题');
    await expect(evolution.getByTestId('evolution-row-amount')).toContainText('金额');
    await expect(evolution.getByTestId('evolution-row-note')).toContainText('备注');

    // 改类型：金额 数字 → 单行文本（保存前需确认数据转换风险）
    await pickSelectOption(page, 'evolution-type-amount', '单行文本');
    // 隐藏/停用：备注
    await evolution.getByTestId('evolution-hidden-note').click();
    await expect(evolution.getByTestId('evolution-hidden-note')).toHaveClass(/is-checked/);

    // 新增字段：拖入单行文本并设置列名/中文标签
    await dragPaletteItem(page, designer, '单行文本');
    await fillRight(designer, '字段 ID', 'extra_note');
    await fillRight(designer, '字段名称', '补充说明');

    // 保存 → 弹出修改字段类型风险确认
    await designer.getByTestId('designer-save').click();
    const confirmBox = page.locator('.el-message-box');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText('修改字段类型');
    await expect(confirmBox).toContainText('数据转换风险');
    await expect(confirmBox).toContainText('金额（数字 → 单行文本）');
    await confirmBox.getByRole('button', { name: '继续保存' }).click();

    // 回到列表：字段数变为 4
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '演进测试单' });
    await expect(savedRow).toContainText('4');

    // 后端已受控演进：新列 extra_note、amount 改类型、note 隐藏；旧记录按新类型读回且历史数据保留
    const updatedForm = (await apiGet(request, token, `/api/forms/${form.id}`)) as {
      fields: Array<{ name: string; type: string; hidden: boolean }>;
    };
    expect(updatedForm.fields.map((field) => `${field.name}:${field.type}:${field.hidden}`)).toEqual([
      'title:input:false',
      'amount:input:false',
      'note:input:true',
      'extra_note:input:false',
    ]);
    const oldRecordAfter = (await apiGet(
      request,
      token,
      `/api/forms/${form.id}/records/${oldRecord.id}`,
    )) as Record<string, unknown>;
    expect(oldRecordAfter).toMatchObject({
      title: '旧记录',
      amount: '120.0000',
      note: '旧备注',
      extra_note: null,
    });

    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 运行时：新字段显示，隐藏字段不显示且不接受输入 ----------
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-item-title')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-extra_note')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-amount')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-note')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('form-runtime-form')).not.toContainText('备注');

    // 录入保存：新字段可写入；隐藏字段不随提交写入（新记录该列为空），不阻塞保存
    await runtimeWin.getByTestId('runtime-field-title').fill('新记录');
    await runtimeWin.getByTestId('runtime-field-extra_note').fill('补充内容');
    await runtimeWin.getByTestId('runtime-field-amount').fill('88.8');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');

    interface RecordPage {
      list: Array<Record<string, unknown>>;
      total: number;
    }
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as RecordPage;
    expect(records.total).toBe(2);
    const newest = records.list.find((record) => record.title === '新记录');
    expect(newest).toMatchObject({ title: '新记录', amount: '88.8', note: null, extra_note: '补充内容' });

    // 旧记录的隐藏字段历史数据仍在
    const oldRecordFinal = (await apiGet(
      request,
      token,
      `/api/forms/${form.id}/records/${oldRecord.id}`,
    )) as Record<string, unknown>;
    expect(oldRecordFinal.note).toBe('旧备注');
  });
});
