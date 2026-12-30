import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillControl,
  loginAsAdmin,
  pickFrom,
  selectDesignerOutlineItem,
  windowFor,
} from '../helpers';

/** 组件联动「可视化 + JSON」配置编辑器（#110 Seam B）用例后清理：菜单 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

/** 打开既有表单的设计器（表单设计应用 → 编辑目标表单行） */
async function openExistingFormDesigner(page: Page, formName: string): Promise<Locator> {
  await page.getByTestId('desktop-icon-form-design').dblclick();
  const designWin = windowFor(page, 'form-design');
  await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
  await designWin.getByTestId('window-maximize').click();
  const row = designWin
    .getByTestId('form-table')
    .locator('.el-table__body tbody tr')
    .filter({ hasText: formName });
  await expect(row).toHaveCount(1);
  await row.getByTestId('form-edit-btn').click();
  const designer = designWin.getByTestId('form-designer');
  await expect(designer).toBeVisible();
  return designer;
}

/** 多选下拉逐项选择：每选一项后关闭下拉，避免下拉保持展开导致下一次 pickFrom 等待失败 */
async function pickMulti(page: Page, trigger: Locator, optionTexts: string[]): Promise<void> {
  for (const text of optionTexts) {
    await pickFrom(page, trigger, text);
    await page.keyboard.press('Escape');
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
  }
}

/** 切换设计器左侧面板到「组件」调色板页签（selectDesignerOutlineItem 会切到「大纲」） */
async function openDesignerPalette(designer: Locator): Promise<void> {
  await designer.locator('._fc-l-tab').filter({ hasText: '组件' }).click();
}

const LINKAGE_FIELDS = [
  {
    name: 'kind',
    label: '类型',
    type: 'select',
    options: [
      { label: '正式', value: 'formal' },
      { label: '草稿', value: 'draft' },
    ],
  },
  { name: 'amount', label: '金额', type: 'number' },
  { name: 'remark', label: '备注', type: 'input' },
  { name: 'note', label: '说明', type: 'input' },
  { name: 'secret', label: '密文', type: 'input' },
];

test.describe('组件联动「可视化 + JSON」配置编辑器（#110 Seam B）', () => {
  test('可视化模式：条件/值/动作/目标字段按组件类型适配，增删规则并保存；原生联动编辑关闭；无字段组件无入口', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '联动编辑器单',
      tableName: 'e2e_t110_linkage_ui',
      fields: LINKAGE_FIELDS,
    })) as { id: number };

    await loginAsAdmin(page);
    const designer = await openExistingFormDesigner(page, '联动编辑器单');

    // 选中带字段组件：LingCraft 扩展出现「组件联动」区块与「可视化 | JSON」切换；原生联动结构化编辑器不再出现
    await selectDesignerOutlineItem(designer, '类型');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext).toBeVisible();
    const linkage = ext.getByTestId('lc-linkage-section');
    await expect(linkage).toBeVisible();
    await expect(linkage.getByTestId('lc-linkage-mode-visual')).toBeVisible();
    await expect(linkage.getByTestId('lc-linkage-mode-json')).toBeVisible();
    await expect(linkage.getByTestId('lc-linkage-empty')).toBeVisible();
    await expect(designer.locator('._fc-r .el-form-item__label').filter({ hasText: /^组件联动$/ })).toHaveCount(0);

    // 1. 类型为下拉字段：比较值随组件类型适配为选项下拉
    await linkage.getByTestId('lc-linkage-add').click();
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');
    const rule0 = linkage.getByTestId('lc-linkage-rule-0');
    await expect(rule0).toBeVisible();
    await pickFrom(page, rule0.getByTestId('lc-linkage-value-0'), '正式');
    await pickFrom(page, rule0.getByTestId('lc-linkage-method-0'), '显示');
    await pickFrom(page, rule0.getByTestId('lc-linkage-targets-0'), '备注');
    await page.keyboard.press('Escape');

    // 2. 为空条件不显示值输入；动作隐藏；目标多选
    await linkage.getByTestId('lc-linkage-add').click();
    const rule1 = linkage.getByTestId('lc-linkage-rule-1');
    await pickFrom(page, rule1.getByTestId('lc-linkage-condition-1'), '为空');
    await expect(rule1.getByTestId('lc-linkage-value-1')).toHaveCount(0);
    await pickFrom(page, rule1.getByTestId('lc-linkage-method-1'), '隐藏');
    await pickMulti(page, rule1.getByTestId('lc-linkage-targets-1'), ['说明', '密文']);

    // 3. 删除规则生效
    await rule1.getByTestId('lc-linkage-remove-1').click();
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');
    await expect(linkage.getByTestId('lc-linkage-rule-1')).toHaveCount(0);

    // 4. 数字字段：介于显示两个数字输入
    await selectDesignerOutlineItem(designer, '金额');
    const amountLinkage = designer.getByTestId('lc-component-ext').getByTestId('lc-linkage-section');
    await amountLinkage.getByTestId('lc-linkage-add').click();
    await pickFrom(page, amountLinkage.getByTestId('lc-linkage-condition-0'), '介于');
    await expect(amountLinkage.getByTestId('lc-linkage-value-0-0')).toBeVisible();
    await expect(amountLinkage.getByTestId('lc-linkage-value-0-1')).toBeVisible();
    await fillControl(amountLinkage.getByTestId('lc-linkage-value-0-0'), '10');
    await fillControl(amountLinkage.getByTestId('lc-linkage-value-0-1'), '20');
    await pickFrom(page, amountLinkage.getByTestId('lc-linkage-method-0'), '禁用');
    await pickFrom(page, amountLinkage.getByTestId('lc-linkage-targets-0'), '备注');
    await page.keyboard.press('Escape');

    // 5. 无字段组件（标题）不出现 LingCraft 扩展 / 联动入口
    await openDesignerPalette(designer);
    await clickPaletteExact(designer, '标题');
    await expect(designer.getByTestId('lc-component-ext')).toHaveCount(0);

    // 6. 保存并核对落盘 rule.control
    const saveRequestPromise = page.waitForRequest(
      (saveRequest) => saveRequest.method() === 'PUT' && saveRequest.url().includes(`/api/forms/${form.id}`),
    );
    await clickDesignerToolbar(designer, '保存');
    const payload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; control?: unknown }>;
    };
    expect(payload.rule.find((node) => node.field === 'kind')?.control).toEqual([
      { rule: ['remark'], condition: '==', value: 'formal', method: 'visible' },
    ]);
    expect(payload.rule.find((node) => node.field === 'amount')?.control).toEqual([
      { rule: ['remark'], condition: 'between', value: [10, 20], method: 'disable' },
    ]);
  });
});
