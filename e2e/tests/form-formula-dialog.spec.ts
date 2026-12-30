import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  apiGet,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteItem,
  fillControl,
  fillRight,
  loginAsAdmin,
  openDesignerForNewForm,
  windowFor,
} from '../helpers';

/** 票 #112：计算公式可视化弹窗（字段/函数插入、着色、试算、IF 条件向导、保存回读） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { forms: true });
});

interface SavedFormBody {
  id: number;
  fields: Array<{ name: string; label: string; computed?: string }>;
  rule: Array<{ field?: string; props?: Record<string, unknown> }>;
}

async function openFormulaDialog(designer: Locator): Promise<Locator> {
  const ext = designer.getByTestId('lc-component-ext');
  await expect(ext).toBeVisible();
  await ext.getByTestId('lc-computed-configure').click();
  const dialog = designer.page().getByTestId('lc-formula-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function selectOutlineNode(designer: Locator, title: string): Promise<void> {
  await designer.locator('._fc-l-tab').filter({ hasText: '大纲' }).click();
  const node = designer.locator('._fc-tree-node').filter({ hasText: title }).first();
  await expect(node).toBeVisible();
  await node.click();
  await expect(designer.getByTestId('lc-component-ext')).toBeVisible();
}

async function openEditForm(designWin: Locator, formName: string): Promise<Locator> {
  const row = designWin.getByTestId('form-table').locator('.el-table__body tbody tr').filter({ hasText: formName });
  await expect(row).toBeVisible();
  await row.getByTestId('form-edit-btn').click();
  const designer = designWin.getByTestId('form-designer');
  await expect(designer).toBeVisible();
  return designer;
}

test.describe('表单计算公式弹窗（Seam B）：字段/函数插入、着色校验、试算与保存回读', () => {
  test('字段/函数/运算符插入、高亮与实时校验、试算、取消/确定、保存回读与旧数据再编辑', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '公式弹窗设计单', 'e2e_t112_formula_dialog');

    // 金额 / 单价 / 数量（数字）
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'amount');
    await fillRight(designer, '字段名称', '金额');
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'price');
    await fillRight(designer, '字段名称', '单价');
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'qty');
    await fillRight(designer, '字段名称', '数量');
    // 合计字段：配置公式
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'total');
    await fillRight(designer, '字段名称', '合计');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText('未配置');

    const dialog = await openFormulaDialog(designer);
    await expect(dialog).toContainText('合计');
    await expect(dialog).toContainText('total');

    // 左侧字段：仅主表单字段且排除当前字段，显示中文名+列名+类型标签，可搜索
    const fieldItems = dialog.getByTestId('lc-formula-field-item');
    await expect(fieldItems).toHaveCount(3);
    await expect(dialog.locator('[data-testid="lc-formula-field-item"][data-field="total"]')).toHaveCount(0);
    await expect(dialog.locator('[data-testid="lc-formula-field-item"][data-field="amount"]')).toContainText('金额');
    await expect(dialog.locator('[data-testid="lc-formula-field-item"][data-field="amount"]')).toContainText('amount');
    await expect(dialog.locator('[data-testid="lc-formula-field-item"][data-field="amount"]')).toContainText('数字');
    const search = dialog.getByTestId('lc-formula-search');
    await fillControl(search, '单价');
    await expect(fieldItems).toHaveCount(1);
    await expect(dialog.locator('[data-testid="lc-formula-field-item"][data-field="price"]')).toBeVisible();
    await fillControl(search, '');

    // 左侧函数：35 个白名单函数按逻辑/数学/文本/日期分组，带签名与中文说明，可搜索
    await dialog.getByTestId('lc-formula-tab-functions').click();
    await expect(dialog.getByTestId('lc-formula-function-item')).toHaveCount(35);
    const groupTitles = await dialog.getByTestId('lc-formula-function-group').allInnerTexts();
    expect(groupTitles).toEqual(['逻辑', '数学', '文本', '日期']);
    await fillControl(search, 'ROUND');
    await expect(dialog.getByTestId('lc-formula-function-item')).toHaveCount(1);
    const roundItem = dialog.locator('[data-testid="lc-formula-function-item"][data-function="ROUND"]');
    await expect(roundItem).toContainText('ROUND(数值, 小数位?)');
    await expect(roundItem).toContainText('四舍五入');
    await fillControl(search, '');

    // 光标处插入：函数插入骨架并把光标放进括号，字段/运算符在光标处插入
    const input = dialog.getByTestId('lc-formula-input');
    await fillControl(input, '');
    await roundItem.click();
    await expect(input).toHaveValue('ROUND()');
    await dialog.getByTestId('lc-formula-tab-fields').click();
    await dialog.locator('[data-testid="lc-formula-field-item"][data-field="price"]').click();
    await expect(input).toHaveValue('ROUND(price)');
    await dialog.locator('[data-testid="lc-formula-op"][data-op="*"]').click();
    await expect(input).toHaveValue('ROUND(price*)');
    await dialog.locator('[data-testid="lc-formula-field-item"][data-field="qty"]').click();
    await expect(input).toHaveValue('ROUND(price*qty)');
    await dialog.locator('[data-testid="lc-formula-op"][data-op=","]').click();
    await expect(input).toBeFocused();
    await page.keyboard.type('2');
    await expect(input).toHaveValue('ROUND(price*qty,2)');

    // 着色：函数/字段着色，未知标识符标红
    const highlight = dialog.getByTestId('lc-formula-highlight');
    await expect(highlight.locator('.tok-fn')).toHaveText('ROUND');
    await expect(highlight.locator('.tok-field').nth(0)).toHaveText('price');
    await expect(highlight.locator('.tok-field').nth(1)).toHaveText('qty');
    await expect(highlight.locator('.tok-num')).toHaveText('2');
    await fillControl(input, 'ghost + price');
    await expect(highlight.locator('.tok-bad')).toHaveText('ghost');
    await expect(highlight.locator('.tok-field')).toHaveText('price');

    // 实时校验：语法错误与位置、未知字段、自引用 → 「确定」禁用
    const errors = dialog.getByTestId('lc-formula-errors');
    await expect(errors).toContainText('未知字段');
    await expect(errors).toContainText('ghost');
    await expect(dialog.getByTestId('lc-formula-confirm')).toBeDisabled();
    await fillControl(input, 'price + )');
    await expect(errors).toContainText('语法错误');
    await expect(errors).toContainText('第');
    await expect(dialog.getByTestId('lc-formula-confirm')).toBeDisabled();
    await fillControl(input, 'total + 1');
    await expect(errors).toContainText('自引用');
    await expect(dialog.getByTestId('lc-formula-confirm')).toBeDisabled();
    await fillControl(input, 'ROUND(price*qty, 2)');
    await expect(dialog.getByTestId('lc-formula-valid')).toContainText('✓ 公式有效');
    await expect(dialog.getByTestId('lc-formula-valid')).toContainText('price');
    await expect(dialog.getByTestId('lc-formula-valid')).toContainText('qty');
    await expect(dialog.getByTestId('lc-formula-confirm')).toBeEnabled();

    // 试算区：为引用字段生成默认示例值，修改即时显示结果；空/错误公式给回退提示
    await dialog.getByTestId('lc-formula-trial-toggle').click();
    await expect(dialog.getByTestId('lc-formula-trial')).toBeVisible();
    const priceTrial = dialog.getByTestId('lc-formula-trial-input-price');
    const qtyTrial = dialog.getByTestId('lc-formula-trial-input-qty');
    await expect(priceTrial).toHaveValue('10');
    await expect(qtyTrial).toHaveValue('10');
    await expect(dialog.getByTestId('lc-formula-trial-result')).toContainText('结果 = 100');
    await fillControl(priceTrial, '20');
    await expect(dialog.getByTestId('lc-formula-trial-result')).toContainText('结果 = 200');
    await fillControl(input, '');
    await expect(dialog.getByTestId('lc-formula-trial-hint')).toContainText('未配置公式');
    await expect(dialog.getByTestId('lc-formula-trial-result')).toHaveCount(0);
    await fillControl(input, 'price + )');
    await expect(dialog.getByTestId('lc-formula-trial-hint')).toContainText('公式存在错误');
    await fillControl(input, 'ROUND(price*qty, 2)');
    await expect(dialog.getByTestId('lc-formula-trial-result')).toContainText('结果 = 200');

    // 取消不改动已保存公式（弹窗关闭、摘要仍为未配置）
    await dialog.getByTestId('lc-formula-cancel').click();
    await expect(dialog).toBeHidden();
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText('未配置');

    // 确定写回公式字符串；摘要与校验状态同步
    await ext.getByTestId('lc-computed-configure').click();
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('lc-formula-input'), 'ROUND(price*qty, 2)');
    await dialog.getByTestId('lc-formula-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText('ROUND(price*qty, 2)');
    await expect(ext.getByTestId('lc-computed-status')).toHaveAttribute('data-status', 'valid');

    // 清空公式并确定：删除 props.lcComputed（摘要回「未配置」）
    await ext.getByTestId('lc-computed-configure').click();
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('lc-formula-input'), '');
    await expect(dialog.getByTestId('lc-formula-footer-status')).toContainText('未配置公式');
    await dialog.getByTestId('lc-formula-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText('未配置');
    await expect(ext.getByTestId('lc-computed-status')).toHaveCount(0);

    // 重新配置并保存：回读 fields.computed 与 rule.props.lcComputed
    await ext.getByTestId('lc-computed-configure').click();
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('lc-formula-input'), 'ROUND(price*qty, 2)');
    await dialog.getByTestId('lc-formula-confirm').click();
    await expect(dialog).toBeHidden();
    await clickDesignerToolbar(designer, '保存');
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = (await apiGet(request, token, '/api/forms?pageSize=100')) as unknown as { list: SavedFormBody[] };
    const saved = forms.list.find((form) => form.tableName === 'e2e_t112_formula_dialog');
    expect(saved).toBeTruthy();
    expect(saved!.fields.find((field) => field.name === 'total')!.computed).toBe('ROUND(price*qty, 2)');
    expect(saved!.rule.find((node) => node.field === 'total')!.props).toMatchObject({
      lcComputed: 'ROUND(price*qty, 2)',
    });

    // 重新打开旧数据：摘要显示原公式，弹窗载入原公式且可继续编辑保存
    const reopened = await openEditForm(designWin, '公式弹窗设计单');
    await selectOutlineNode(reopened, '合计');
    const reopenedExt = reopened.getByTestId('lc-component-ext');
    await expect(reopenedExt.getByTestId('lc-computed-summary')).toHaveText('ROUND(price*qty, 2)');
    await reopenedExt.getByTestId('lc-computed-configure').click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('lc-formula-input')).toHaveValue('ROUND(price*qty, 2)');
    await fillControl(dialog.getByTestId('lc-formula-input'), 'ROUND(price*qty, 3)');
    await expect(dialog.getByTestId('lc-formula-valid')).toContainText('✓ 公式有效');
    await dialog.getByTestId('lc-formula-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(reopenedExt.getByTestId('lc-computed-summary')).toHaveText('ROUND(price*qty, 3)');
    await clickDesignerToolbar(reopened, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedAgain = (await apiGet(request, token, `/api/forms/${saved!.id}`)) as unknown as SavedFormBody;
    expect(savedAgain.fields.find((field) => field.name === 'total')!.computed).toBe('ROUND(price*qty, 3)');
  });

  test('IF 条件向导：且/或多条件（含为空/不为空）、实时预览、应用到公式、单个 IF 直接载入与非 IF 确认替换', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '公式向导设计单', 'e2e_t112_formula_wizard');

    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'amount');
    await fillRight(designer, '字段名称', '金额');
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'status');
    await fillRight(designer, '字段名称', '状态');
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'score');
    await fillRight(designer, '字段名称', '得分');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext).toBeVisible();

    // 空公式切向导：直接载入默认模板（不弹确认）
    let dialog = await openFormulaDialog(designer);
    await dialog.getByTestId('lc-formula-mode-wizard').click();
    await expect(dialog.getByTestId('lc-formula-wizard')).toBeVisible();
    await expect(page.locator('.el-message-box:visible')).toHaveCount(0);
    const preview = dialog.getByTestId('lc-formula-wizard-preview');
    await expect(preview).toHaveText('IF(amount > 0, amount, 0)');

    // 配置单条件与两个返回值：实时预览生成的 IF(...)
    const rows = dialog.getByTestId('lc-formula-wizard-condition');
    await expect(rows).toHaveCount(1);
    await fillControl(rows.nth(0).getByTestId('lc-formula-wizard-left'), 'amount');
    await rows.nth(0).getByTestId('lc-formula-wizard-op').selectOption('>');
    await fillControl(rows.nth(0).getByTestId('lc-formula-wizard-right'), '100');
    await fillControl(dialog.getByTestId('lc-formula-wizard-then'), 'amount*0.9');
    await fillControl(dialog.getByTestId('lc-formula-wizard-else'), 'amount');
    await expect(preview).toHaveText('IF(amount > 100, amount*0.9, amount)');
    await expect(dialog.getByTestId('lc-formula-wizard-status')).toContainText('语法与字段校验通过');

    // 多条件：且/或切换与为空/不为空运算符（为空/不为空无右值输入）
    await dialog.getByTestId('lc-formula-wizard-add-condition').click();
    await expect(rows).toHaveCount(2);
    await fillControl(rows.nth(1).getByTestId('lc-formula-wizard-left'), 'status');
    await rows.nth(1).getByTestId('lc-formula-wizard-op').selectOption('empty');
    await expect(rows.nth(1).getByTestId('lc-formula-wizard-right')).toHaveCount(0);
    await dialog.getByTestId('lc-formula-wizard-join').selectOption('or');
    await expect(preview).toHaveText('IF((amount > 100) || (ISEMPTY(status)), amount*0.9, amount)');
    await rows.nth(1).getByTestId('lc-formula-wizard-op').selectOption('notEmpty');
    await expect(preview).toHaveText('IF((amount > 100) || (!ISEMPTY(status)), amount*0.9, amount)');
    await dialog.getByTestId('lc-formula-wizard-join').selectOption('and');
    await expect(preview).toHaveText('IF((amount > 100) && (!ISEMPTY(status)), amount*0.9, amount)');

    // 应用到公式：切回表达式模式，公式写回编辑区并通过校验
    await dialog.getByTestId('lc-formula-wizard-apply').click();
    const input = dialog.getByTestId('lc-formula-input');
    await expect(input).toBeVisible();
    const wizardFormula = 'IF((amount > 100) && (!ISEMPTY(status)), amount*0.9, amount)';
    await expect(input).toHaveValue(wizardFormula);
    await expect(dialog.getByTestId('lc-formula-valid')).toContainText('✓ 公式有效');
    await dialog.getByTestId('lc-formula-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText(wizardFormula);
    await expect(ext.getByTestId('lc-computed-status')).toHaveAttribute('data-status', 'valid');

    await clickDesignerToolbar(designer, '保存');
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = (await apiGet(request, token, '/api/forms?pageSize=100')) as unknown as { list: SavedFormBody[] };
    const saved = forms.list.find((form) => form.tableName === 'e2e_t112_formula_wizard');
    expect(saved).toBeTruthy();
    expect(saved!.fields.find((field) => field.name === 'score')!.computed).toBe(wizardFormula);

    // 重新打开：单个 IF(...) 公式切向导可直接载入（不弹确认），字段与返回值完整回填
    const reopened = await openEditForm(designWin, '公式向导设计单');
    await selectOutlineNode(reopened, '得分');
    const reopenedExt = reopened.getByTestId('lc-component-ext');
    await expect(reopenedExt.getByTestId('lc-computed-summary')).toHaveText(wizardFormula);
    await reopenedExt.getByTestId('lc-computed-configure').click();
    dialog = page.getByTestId('lc-formula-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('lc-formula-mode-wizard').click();
    await expect(dialog.getByTestId('lc-formula-wizard')).toBeVisible();
    await expect(page.locator('.el-message-box:visible')).toHaveCount(0);
    const loadedRows = dialog.getByTestId('lc-formula-wizard-condition');
    await expect(loadedRows).toHaveCount(2);
    await expect(loadedRows.nth(0).getByTestId('lc-formula-wizard-left')).toHaveValue('amount');
    await expect(loadedRows.nth(0).getByTestId('lc-formula-wizard-op')).toHaveValue('>');
    await expect(loadedRows.nth(0).getByTestId('lc-formula-wizard-right')).toHaveValue('100');
    await expect(loadedRows.nth(1).getByTestId('lc-formula-wizard-left')).toHaveValue('status');
    await expect(loadedRows.nth(1).getByTestId('lc-formula-wizard-op')).toHaveValue('notEmpty');
    await expect(dialog.getByTestId('lc-formula-wizard-join')).toHaveValue('and');
    await expect(dialog.getByTestId('lc-formula-wizard-then')).toHaveValue('amount*0.9');
    await expect(dialog.getByTestId('lc-formula-wizard-else')).toHaveValue('amount');
    await expect(dialog.getByTestId('lc-formula-wizard-preview')).toHaveText(wizardFormula);

    // 非 IF 公式切向导：先确认替换；取消保持表达式不变，确认后载入默认模板并可应用
    await dialog.getByTestId('lc-formula-mode-expression').click();
    await fillControl(dialog.getByTestId('lc-formula-input'), 'amount + 1');
    await dialog.getByTestId('lc-formula-mode-wizard').click();
    let messageBox = page.locator('.el-message-box');
    await expect(messageBox).toBeVisible();
    await expect(messageBox).toContainText('切换 IF 条件向导');
    await messageBox.getByRole('button', { name: '取消' }).click();
    await expect(messageBox).toBeHidden();
    await expect(dialog.getByTestId('lc-formula-input')).toHaveValue('amount + 1');

    await dialog.getByTestId('lc-formula-mode-wizard').click();
    messageBox = page.locator('.el-message-box');
    await expect(messageBox).toBeVisible();
    await messageBox.getByRole('button', { name: '继续切换' }).click();
    await expect(messageBox).toBeHidden();
    await expect(dialog.getByTestId('lc-formula-wizard-preview')).toHaveText('IF(amount > 0, amount, 0)');

    // 应用替换后的向导公式并确定：摘要更新为新的 IF(...) 公式
    await dialog.getByTestId('lc-formula-wizard-apply').click();
    await expect(dialog.getByTestId('lc-formula-input')).toHaveValue('IF(amount > 0, amount, 0)');
    await dialog.getByTestId('lc-formula-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(reopenedExt.getByTestId('lc-computed-summary')).toHaveText('IF(amount > 0, amount, 0)');
    await clickDesignerToolbar(reopened, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedReplaced = (await apiGet(request, token, `/api/forms/${saved!.id}`)) as unknown as SavedFormBody;
    expect(savedReplaced.fields.find((field) => field.name === 'score')!.computed).toBe('IF(amount > 0, amount, 0)');
  });
});
