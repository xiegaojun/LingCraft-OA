import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillControl,
  loginAsAdmin,
  openRuntimeMenu,
  pickFrom,
  runtimeFormItem,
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
  const row = designWin.getByTestId('form-table').locator('.el-table__body tbody tr').filter({ hasText: formName });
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

  test('JSON 模式：格式化与校验失败不回写；合法写回同步可视化；handle 脚本保留行可改动作/删除且保存不丢数据；运行时生效', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '联动JSON单',
      tableName: 'e2e_t110_linkage_json',
      fields: LINKAGE_FIELDS,
    })) as { id: number };

    await loginAsAdmin(page);
    const designer = await openExistingFormDesigner(page, '联动JSON单');
    await selectDesignerOutlineItem(designer, '类型');
    const linkage = designer.getByTestId('lc-component-ext').getByTestId('lc-linkage-section');

    // 切到 JSON：初始为空数组；格式化非法 JSON 报语法错误
    await linkage.getByTestId('lc-linkage-mode-json').click();
    const jsonInput = linkage.getByTestId('lc-linkage-json');
    await expect(jsonInput).toBeVisible();
    await expect(jsonInput).toHaveValue('[]');
    await jsonInput.fill('[{');
    await linkage.getByTestId('lc-linkage-json-format').click();
    await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText('JSON 语法错误');

    // 校验失败（缺少比较值）：报错且不回写
    await jsonInput.fill('[{"rule":["remark"],"condition":"==","method":"visible"}]');
    await linkage.getByTestId('lc-linkage-json-apply').click();
    await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText('联动条件缺少比较值');
    await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText('未回写');

    // 其他非法输入：非法动作 / 目标含自身 / 目标不存在 / 超上限（30 条、20 字段）
    const invalidCases: Array<[string, string]> = [
      ['[{"rule":["remark"],"condition":"==","value":"x","method":"explode"}]', '不支持的联动动作'],
      ['[{"rule":["kind"],"condition":"==","value":"x","method":"hide"}]', '不能引用自身'],
      ['[{"rule":["ghost"],"condition":"==","value":"x","method":"hide"}]', '联动目标字段「ghost」不存在'],
      [
        JSON.stringify(
          Array.from({ length: 31 }, () => ({ rule: ['remark'], condition: '==', value: 'x', method: 'hide' })),
        ),
        '不能超过 30 条',
      ],
      [
        JSON.stringify([
          {
            rule: Array.from({ length: 21 }, (_, index) => `f${index}`),
            condition: '==',
            value: 'x',
            method: 'hide',
          },
        ]),
        '不能超过 20 个',
      ],
    ];
    for (const [text, message] of invalidCases) {
      await jsonInput.fill(text);
      await linkage.getByTestId('lc-linkage-json-apply').click();
      await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText(message);
    }

    // 切回可视化时非法 JSON 不写回且停留在 JSON
    await jsonInput.fill('[{"rule":["remark"],"condition":"==","method":"visible"}]');
    await linkage.getByTestId('lc-linkage-mode-visual').click();
    await expect(linkage.getByTestId('lc-linkage-json-error')).toBeVisible();
    await expect(linkage.getByTestId('lc-linkage-json')).toBeVisible();

    // 合法 JSON（含 handle 脚本）：格式化 → 校验并写回 → 切回可视化同步
    const validEntries = [
      { rule: ['remark'], condition: '==', value: 'formal', method: 'hide' },
      { rule: ['note'], method: 'enable', handle: "$FNX:return String($inject ?? '').length > 1;" },
      { rule: ['secret'], method: 'disable', handle: "$FNX:return String($inject).startsWith('go');" },
    ];
    await jsonInput.fill(JSON.stringify(validEntries));
    await linkage.getByTestId('lc-linkage-json-format').click();
    await expect(linkage.getByTestId('lc-linkage-json-ok')).toContainText('已格式化');
    await expect(jsonInput).toHaveValue(JSON.stringify(validEntries, null, 2));
    await linkage.getByTestId('lc-linkage-json-apply').click();
    await expect(linkage.getByTestId('lc-linkage-json-ok')).toContainText('已校验通过');
    await linkage.getByTestId('lc-linkage-mode-visual').click();

    // 可视化同步 3 条规则：第 1 条普通规则动作隐藏；第 2/3 条为只读「脚本条件」保留行
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('3 / 30 条');
    await expect(linkage.getByTestId('lc-linkage-rule-0')).not.toContainText('脚本条件');
    await expect(linkage.getByTestId('lc-linkage-method-0')).toContainText('隐藏');
    await expect(linkage.getByTestId('lc-linkage-rule-1')).toContainText('脚本条件');
    await expect(linkage.getByTestId('lc-linkage-rule-1')).toContainText(
      "$FNX:return String($inject ?? '').length > 1;",
    );
    await expect(linkage.getByTestId('lc-linkage-condition-1')).toHaveCount(0);
    await expect(linkage.getByTestId('lc-linkage-method-1')).toContainText('启用');
    await expect(linkage.getByTestId('lc-linkage-rule-2')).toContainText('脚本条件');

    // 脚本保留行：改动作（启用 → 显示）并删除另一条脚本行，保存后 handle 不丢
    await pickFrom(page, linkage.getByTestId('lc-linkage-method-1'), '显示');
    await linkage.getByTestId('lc-linkage-remove-2').click();
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('2 / 30 条');

    const saveRequestPromise = page.waitForRequest(
      (saveRequest) => saveRequest.method() === 'PUT' && saveRequest.url().includes(`/api/forms/${form.id}`),
    );
    await clickDesignerToolbar(designer, '保存');
    const payload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; control?: unknown }>;
    };
    expect(payload.rule.find((node) => node.field === 'kind')?.control).toEqual([
      { rule: ['remark'], condition: '==', value: 'formal', method: 'hide' },
      { rule: ['note'], method: 'visible', handle: "$FNX:return String($inject ?? '').length > 1;" },
    ]);

    // 运行时预览：初始 note 因 handle 条件不成立被隐藏；选择「正式」后 remark 隐藏、note 显示
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '联动JSON运行',
      icon: '🧪',
      sort: 955,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeFormItem(runtimeWin, 'remark')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'note')).toHaveCount(0);
    await pickFrom(page, runtimeWin.getByTestId('runtime-field-kind'), '正式');
    await expect(runtimeFormItem(runtimeWin, 'remark')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'note')).toBeVisible();
    await runtimeWin.getByTestId('runtime-field-note').fill('n1');
    await pickFrom(page, runtimeWin.getByTestId('runtime-field-kind'), '草稿');
    await expect(runtimeFormItem(runtimeWin, 'remark')).toBeVisible();
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ kind: 'draft', remark: null, note: 'n1' });
  });

  test('保存后运行时预览：可视化配置的显示/隐藏/禁用生效，隐藏字段跳过必填与入参、禁用保留值', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '联动运行时单',
      tableName: 'e2e_t110_linkage_runtime',
      fields: [
        {
          name: 'kind',
          label: '类型',
          type: 'select',
          options: [
            { label: '正式', value: 'formal' },
            { label: '草稿', value: 'draft' },
          ],
        },
        { name: 'remark', label: '备注', type: 'input', required: true },
        { name: 'note', label: '说明', type: 'input' },
        { name: 'secret', label: '密文', type: 'input' },
      ],
    })) as { id: number };

    await loginAsAdmin(page);
    const designer = await openExistingFormDesigner(page, '联动运行时单');
    await selectDesignerOutlineItem(designer, '类型');
    const linkage = designer.getByTestId('lc-component-ext').getByTestId('lc-linkage-section');

    // 规则 1：类型等于「正式」→ 显示 备注（不满足时隐藏，必填跳过）
    await linkage.getByTestId('lc-linkage-add').click();
    const rule0 = linkage.getByTestId('lc-linkage-rule-0');
    await pickFrom(page, rule0.getByTestId('lc-linkage-value-0'), '正式');
    await pickFrom(page, rule0.getByTestId('lc-linkage-method-0'), '显示');
    await pickFrom(page, rule0.getByTestId('lc-linkage-targets-0'), '备注');
    await page.keyboard.press('Escape');

    // 规则 2：类型等于「草稿」→ 隐藏 说明
    await linkage.getByTestId('lc-linkage-add').click();
    const rule1 = linkage.getByTestId('lc-linkage-rule-1');
    await pickFrom(page, rule1.getByTestId('lc-linkage-value-1'), '草稿');
    await pickFrom(page, rule1.getByTestId('lc-linkage-method-1'), '隐藏');
    await pickFrom(page, rule1.getByTestId('lc-linkage-targets-1'), '说明');
    await page.keyboard.press('Escape');

    // 规则 3：类型等于「草稿」→ 禁用 密文（可见但不可编辑，保留提交值）
    await linkage.getByTestId('lc-linkage-add').click();
    const rule2 = linkage.getByTestId('lc-linkage-rule-2');
    await pickFrom(page, rule2.getByTestId('lc-linkage-value-2'), '草稿');
    await pickFrom(page, rule2.getByTestId('lc-linkage-method-2'), '禁用');
    await pickFrom(page, rule2.getByTestId('lc-linkage-targets-2'), '密文');
    await page.keyboard.press('Escape');

    await clickDesignerToolbar(designer, '保存');
    await expect(windowFor(page, 'form-design').getByTestId('form-table')).toBeVisible();

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '联动运行时',
      icon: '🧪',
      sort: 956,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    // 初始：类型为空 → 备注隐藏（必填字段不渲染不校验）、说明可见、密文可编辑
    await expect(runtimeFormItem(runtimeWin, 'remark')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'note')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-secret')).toBeEnabled();

    // 选择「正式」→ 备注显示且必填校验生效
    await pickFrom(page, runtimeWin.getByTestId('runtime-field-kind'), '正式');
    await expect(runtimeFormItem(runtimeWin, 'remark')).toBeVisible();
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeFormItem(runtimeWin, 'remark').locator('.el-form-item__error')).toContainText('请输入备注');
    await runtimeWin.getByTestId('runtime-field-remark').fill('r1');
    await runtimeWin.getByTestId('runtime-field-note').fill('n1');

    // 选择「草稿」→ 备注隐藏、说明隐藏（卸载）、密文禁用（保留值）
    await runtimeWin.getByTestId('runtime-field-secret').fill('s1');
    await pickFrom(page, runtimeWin.getByTestId('runtime-field-kind'), '草稿');
    await expect(runtimeFormItem(runtimeWin, 'remark')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'note')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'secret')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-secret')).toBeDisabled();
    await expect(runtimeWin.getByTestId('runtime-field-secret')).toHaveValue('s1');

    // 保存：隐藏字段（备注/说明）跳过必填与入参，禁用字段密文保留提交值
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ kind: 'draft', remark: null, note: null, secret: 's1' });
  });

  test('上限与旧动作：30 条规则禁用添加、目标字段最多 20 个（第 21 个不可选）、旧 display/disabled 如实显示为显示/启用', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const fields = [
      { name: 'kind', label: '触发', type: 'input' },
      ...Array.from({ length: 21 }, (_, index) => ({
        name: `f${index + 1}`,
        label: `字段${index + 1}`,
        type: 'input',
      })),
    ];
    const firstTargets = Array.from({ length: 20 }, (_, index) => `f${index + 1}`);
    const control = [
      { rule: firstTargets, condition: '==', value: 'on', method: 'display' },
      ...Array.from({ length: 29 }, () => ({
        rule: ['f1'],
        condition: '==',
        value: 'x',
        method: 'disabled',
      })),
    ];
    await apiPost(request, token, '/api/forms', {
      name: '联动上限单',
      tableName: 'e2e_t110_linkage_limit',
      fields,
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'kind', title: '触发', control },
        ...fields.slice(1).map((field) => ({
          type: 'input',
          _fc_drag_tag: 'input',
          field: field.name,
          title: field.label,
        })),
      ],
    });

    await loginAsAdmin(page);
    const designer = await openExistingFormDesigner(page, '联动上限单');
    await selectDesignerOutlineItem(designer, '触发');
    const linkage = designer.getByTestId('lc-component-ext').getByTestId('lc-linkage-section');

    // 30 条规则：计数 30/30，添加按钮禁用；旧动作 display → 显示、disabled → 启用
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('30 / 30 条');
    await expect(linkage.getByTestId('lc-linkage-add')).toBeDisabled();
    await expect(linkage.getByTestId('lc-linkage-method-0')).toContainText('显示');
    await expect(linkage.getByTestId('lc-linkage-method-1')).toContainText('启用');

    // 第 1 条已选 20 个目标字段：第 21 个字段选项禁用
    await linkage.getByTestId('lc-linkage-targets-0').click();
    const dropdown = page.locator('.el-select-dropdown:visible').last();
    const option21 = dropdown.locator('.el-select-dropdown__item').filter({ hasText: '字段21' }).first();
    await expect(option21).toBeVisible();
    await expect(option21).toHaveClass(/is-disabled/);
    await page.keyboard.press('Escape');
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);

    // 删除一条后计数 29/30，添加按钮恢复可用
    await linkage.getByTestId('lc-linkage-remove-29').click();
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('29 / 30 条');
    await expect(linkage.getByTestId('lc-linkage-add')).toBeEnabled();
  });
});
