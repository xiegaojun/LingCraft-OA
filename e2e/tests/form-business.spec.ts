import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('123456');
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

/** 通过 HTTP API 以 admin 登录（返回令牌与 admin 用户 id） */
async function adminSession(request: APIRequestContext): Promise<{ token: string; adminId: number }> {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  expect(login.ok()).toBeTruthy();
  const data = (await login.json()).data;
  return { token: data.token as string, adminId: data.user.id as number };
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

/** 在设计器左侧调色板拖拽组件到画布 */
async function dragPaletteItem(page: Page, designer: Locator, label: string): Promise<void> {
  const item = designer.locator('._fc-l-item').filter({ hasText: label }).first();
  await expect(item).toBeVisible();
  await item.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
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

test.describe('表单业务组件：设计器配置 → 运行时选择保存 → 流水号生成（Seam B 冒烟）', () => {
  test('设计器拖入四类业务组件并配置目标表单/流水号前缀 → 运行时选择用户/部门/关联记录并保存 → 流水号生成且编辑回显', async ({
    page,
    request,
  }) => {
    // ---------- 夹具：目标表单「客户档案E2E」及其记录 ----------
    const { token, adminId } = await adminSession(request);
    const targetForm = (await apiPost(request, token, '/api/forms', {
      name: '客户档案E2E',
      tableName: 'e2e_biz_customer',
      fields: [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }],
    })) as { id: number };
    const targetRecord = (await apiPost(request, token, `/api/forms/${targetForm.id}/records`, {
      customer_name: '客户甲',
    })) as { id: number };
    const depts = (await apiGet(request, token, '/api/form-options/depts')) as {
      depts: Array<{ id: number; name: string }>;
    };
    const rootDept = depts.depts.find((dept) => dept.name === '总部');
    expect(rootDept).toBeTruthy();

    await loginAsAdmin(page);

    // ---------- 1. 表单设计器：拖入 1 个原子组件 + 4 个业务组件并配置 ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('业务组件测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_biz_form');

    // 调色板含四类业务组件
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    for (const label of ['用户选择', '部门选择', '关联表单', '流水号']) {
      expect(paletteLabels).toContain(label);
    }

    // 标题（原子组件）
    await dragPaletteItem(page, designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '单据标题');

    // 用户选择
    await dragPaletteItem(page, designer, '用户选择');
    await fillRight(designer, '字段 ID', 'applicant');
    await fillRight(designer, '字段名称', '申请人');

    // 部门选择
    await dragPaletteItem(page, designer, '部门选择');
    await fillRight(designer, '字段 ID', 'dept');
    await fillRight(designer, '字段名称', '所属部门');

    // 关联表单：配置目标表单「客户档案E2E」
    await dragPaletteItem(page, designer, '关联表单');
    await fillRight(designer, '字段 ID', 'related');
    await fillRight(designer, '字段名称', '关联客户');
    const targetSelect = rightItem(designer, '目标表单').locator('.el-select').first();
    await expect(targetSelect).toBeVisible();
    await targetSelect.click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '客户档案E2E' }).first().click();
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // 流水号：配置前缀 SQ
    await dragPaletteItem(page, designer, '流水号');
    await fillRight(designer, '字段 ID', 'serial_no');
    await fillRight(designer, '字段名称', '单据编号');
    await fillRight(designer, '流水号前缀', 'SQ');

    const canvasText = await designer.locator('._fc-m').innerText();
    for (const text of ['单据标题', '申请人', '所属部门', '关联客户', '单据编号']) {
      expect(canvasText).toContain(text);
    }

    // 保存 → 后端校验并建表
    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '业务组件测试单' });
    await expect(savedRow).toHaveCount(1);
    await expect(savedRow).toContainText('e2e_biz_form');
    await expect(savedRow).toContainText('5');

    // 后端字段元数据：业务类型、目标表单 id、流水号前缀均正确保存
    interface SavedField {
      name: string;
      type: string;
      targetFormId?: number;
      serialPrefix?: string;
    }
    const forms = (await apiGet(request, token, '/api/forms')) as Array<{
      id: number;
      name: string;
      tableName: string;
      fields: SavedField[];
    }>;
    const savedForm = forms.find((form) => form.name === '业务组件测试单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.tableName).toBe('e2e_biz_form');
    expect(savedForm!.fields.map((field) => `${field.name}:${field.type}`)).toEqual([
      'title:input',
      'applicant:userSelect',
      'dept:deptSelect',
      'related:relation',
      'serial_no:serial',
    ]);
    expect(savedForm!.fields[3].targetFormId).toBe(targetForm.id);
    expect(savedForm!.fields[4].serialPrefix).toBe('SQ');
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 创建表单菜单并打开运行时窗口 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '业务组件测试',
      icon: '🧩',
      sort: 15,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('业务组件测试单');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');

    // 四类业务组件控件均已渲染；流水号只读且提示保存后自动生成
    await expect(runtimeWin.getByTestId('runtime-item-applicant')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-dept')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-related')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-item-serial_no')).toBeVisible();
    const serialInput = runtimeWin.getByTestId('runtime-field-serial_no');
    await expect(serialInput).toBeDisabled();
    await expect(serialInput).toHaveAttribute('placeholder', '保存后自动生成');

    // 填写：标题 + 选择启用用户（admin）+ 部门树选择（总部）+ 关联表单记录（客户甲）
    await runtimeWin.getByTestId('runtime-field-title').fill('业务单据一');
    await runtimeWin.getByTestId('runtime-field-applicant').click();
    // 用户选择为树形选择（按部门分组）：点击用户叶子节点
    await page.locator('.el-tree-node__content:visible', { hasText: '超级管理员' }).first().click();
    await expect(runtimeWin.getByTestId('runtime-item-applicant')).toContainText('超级管理员');
    // 等待用户选择弹层收起（部门选择同为树形选择，避免两个弹层的树节点同时可见）
    await expect(page.locator('.el-select__popper:visible')).toHaveCount(0);

    await runtimeWin.getByTestId('runtime-field-dept').click();
    await page.locator('.el-select__popper:visible .el-tree-node__content', { hasText: '总部' }).first().click();
    await expect(runtimeWin.getByTestId('runtime-item-dept')).toContainText('总部');

    await runtimeWin.getByTestId('runtime-field-related').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '客户甲' }).first().click();
    await expect(runtimeWin.getByTestId('runtime-item-related')).toContainText('客户甲');

    // 保存 → 成功；流水号由后端生成并回填（SQ + 8 位日期 + 0001）
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(serialInput).toHaveValue(/^SQ\d{8}0001$/);
    const serialValue = await serialInput.inputValue();
    const recordIdText = await runtimeWin.getByTestId('runtime-record-id').innerText();
    const recordId = Number(/(\d+)/.exec(recordIdText)![1]);
    expect(recordId).toBeGreaterThan(0);

    // 后端已落库：保存的是用户/部门/记录 ID，接口回显姓名/名称/标题
    interface RecordPageBody {
      list: Array<Record<string, unknown>>;
      total: number;
    }
    const records = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as RecordPageBody;
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      id: recordId,
      title: '业务单据一',
      applicant: adminId,
      applicantName: '超级管理员',
      dept: rootDept!.id,
      deptName: '总部',
      related: targetRecord.id,
      relatedTitle: '客户甲',
      serial_no: serialValue,
    });

    // ---------- 3. 编辑回显：路由带 recordId 时回显已选名称、标题与流水号；再次保存流水号不变 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    await expect(page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`)).toBeVisible();
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await page.waitForTimeout(300);
    if ((await restoredWin.count()) === 0) {
      await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    }
    await expect(restoredWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-record-id')).toContainText(`记录 ID：${recordId}`);
    await expect(restoredWin.getByTestId('runtime-field-title')).toHaveValue('业务单据一');
    await expect(restoredWin.getByTestId('runtime-item-applicant')).toContainText('超级管理员');
    await expect(restoredWin.getByTestId('runtime-item-dept')).toContainText('总部');
    await expect(restoredWin.getByTestId('runtime-item-related')).toContainText('客户甲');
    await expect(restoredWin.getByTestId('runtime-field-serial_no')).toHaveValue(serialValue);

    await restoredWin.getByTestId('runtime-field-title').fill('业务单据一改');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText(`记录 ID：${recordId}`);
    await expect(restoredWin.getByTestId('runtime-field-serial_no')).toHaveValue(serialValue);
    const updated = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as Record<
      string,
      unknown
    >;
    expect(updated).toMatchObject({
      title: '业务单据一改',
      applicant: adminId,
      applicantName: '超级管理员',
      dept: rootDept!.id,
      deptName: '总部',
      related: targetRecord.id,
      relatedTitle: '客户甲',
      serial_no: serialValue,
    });

    // ---------- 4. 再次编辑已保存表单：业务组件回填设计器并原样保存（元数据与业务属性保持） ----------
    await restoredWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin2 = windowFor(page, 'form-design');
    await expect(designWin2.getByTestId('form-manage-page')).toBeVisible();
    await designWin2.getByTestId('window-maximize').click();
    const editRow = designWin2
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '业务组件测试单' });
    await expect(editRow).toHaveCount(1);
    await editRow.getByTestId('form-edit-btn').click();
    const designer2 = designWin2.getByTestId('form-designer');
    await expect(designer2).toBeVisible();
    await expect(designer2.locator('._fc-m')).toContainText('申请人');
    await expect(designer2.locator('._fc-m')).toContainText('所属部门');
    await expect(designer2.locator('._fc-m')).toContainText('关联客户');
    await expect(designer2.locator('._fc-m')).toContainText('单据编号');
    await designer2.getByTestId('designer-save').click();
    await expect(designWin2.getByTestId('form-table')).toBeVisible();
    const afterEdit = (await apiGet(request, token, `/api/forms/${savedForm!.id}`)) as { fields: SavedField[] };
    expect(afterEdit.fields.map((field) => `${field.name}:${field.type}`)).toEqual([
      'title:input',
      'applicant:userSelect',
      'dept:deptSelect',
      'related:relation',
      'serial_no:serial',
    ]);
    expect(afterEdit.fields[3].targetFormId).toBe(targetForm.id);
    expect(afterEdit.fields[4].serialPrefix).toBe('SQ');
  });
});
