import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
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

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

const FIELDS = [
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
];

async function openLinkageDesigner(
  page: Page,
  request: APIRequestContext,
  formName: string,
  tableName: string,
): Promise<Locator> {
  const { token } = await adminSession(request);
  await apiPost(request, token, '/api/forms', { name: formName, tableName, fields: FIELDS });
  await loginAsAdmin(page);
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

function linkageOf(designer: Locator): Locator {
  return designer.getByTestId('lc-component-ext').getByTestId('lc-linkage-section');
}

test.describe('联动编辑器可靠写回（#145 Seam B）', () => {
  test('JSON 编辑未写回时明确提示并拦下保存；校验并写回后保存成功', async ({ page, request }) => {
    test.setTimeout(180_000);
    await openLinkageDesigner(page, request, '写回JSON单', 'e2e_t145_json_dirty');
    await selectDesignerOutlineItem(page.getByTestId('form-designer'), '类型');
    const designer = page.getByTestId('form-designer');
    const linkage = linkageOf(designer);
    await linkage.getByTestId('lc-linkage-mode-json').click();

    const jsonInput = linkage.getByTestId('lc-linkage-json');
    const entries = [{ rule: ['remark'], condition: '==', value: 'formal', method: 'hide' }];
    await jsonInput.fill(JSON.stringify(entries));
    await expect(linkage.getByTestId('lc-linkage-json-dirty')).toContainText('尚未写回');

    await clickDesignerToolbar(designer, '保存');
    await expect(designer.getByTestId('designer-error')).toContainText('尚未写回');
    await expect(designer).toBeVisible();

    await linkage.getByTestId('lc-linkage-json-apply').click();
    await expect(linkage.getByTestId('lc-linkage-json-dirty')).toHaveCount(0);
    await expect(linkage.getByTestId('lc-linkage-json-ok')).toContainText('已校验通过');

    // 写回后切换组件、撤销重做仍保留
    await selectDesignerOutlineItem(designer, '金额');
    await selectDesignerOutlineItem(designer, '类型');
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');
    await designer.locator('._fc-m-tools .icon-pre-step').click();
    await designer.locator('._fc-m-tools .icon-next-step').click();
    await selectDesignerOutlineItem(designer, '类型');
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');

    const saveRequestPromise = page.waitForRequest(
      (request) => request.method() === 'PUT' && request.url().includes('/api/forms/'),
    );
    await clickDesignerToolbar(designer, '保存');
    const payload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; control?: unknown }>;
    };
    expect(payload.rule.find((node) => node.field === 'kind')?.control).toEqual(entries);
  });

  test('非判空条件缺少比较值在保存前被拦下并定位到该条条件', async ({ page, request }) => {
    test.setTimeout(180_000);
    await openLinkageDesigner(page, request, '写回缺值单', 'e2e_t145_missing_value');
    await selectDesignerOutlineItem(page.getByTestId('form-designer'), '类型');
    const designer = page.getByTestId('form-designer');
    const linkage = linkageOf(designer);

    await linkage.getByTestId('lc-linkage-add').click();
    const rule0 = linkage.getByTestId('lc-linkage-rule-0');
    await pickFrom(page, rule0.getByTestId('lc-linkage-method-0'), '隐藏');
    await pickFrom(page, rule0.getByTestId('lc-linkage-targets-0'), '备注');
    await page.keyboard.press('Escape');

    await clickDesignerToolbar(designer, '保存');
    await expect(designer.getByTestId('designer-error')).toContainText('缺少比较值');
    await expect(rule0).toHaveClass(/is-invalid/);
    await expect(designer).toBeVisible();

    await pickFrom(page, rule0.getByTestId('lc-linkage-value-0'), '正式');
    await expect(rule0).not.toHaveClass(/is-invalid/);

    const saveRequestPromise = page.waitForRequest(
      (request) => request.method() === 'PUT' && request.url().includes('/api/forms/'),
    );
    await clickDesignerToolbar(designer, '保存');
    const payload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; control?: unknown }>;
    };
    expect(payload.rule.find((node) => node.field === 'kind')?.control).toEqual([
      { rule: ['remark'], condition: '==', value: 'formal', method: 'hide' },
    ]);
  });

  test('切换选中组件与撤销重做不静默丢失已写回的联动配置', async ({ page, request }) => {
    test.setTimeout(180_000);
    await openLinkageDesigner(page, request, '写回切换单', 'e2e_t145_switch_undo');
    await selectDesignerOutlineItem(page.getByTestId('form-designer'), '类型');
    const designer = page.getByTestId('form-designer');
    const linkage = linkageOf(designer);
    await linkage.getByTestId('lc-linkage-add').click();
    const rule0 = linkage.getByTestId('lc-linkage-rule-0');
    await pickFrom(page, rule0.getByTestId('lc-linkage-value-0'), '正式');
    await pickFrom(page, rule0.getByTestId('lc-linkage-method-0'), '显示');
    await pickFrom(page, rule0.getByTestId('lc-linkage-targets-0'), '备注');
    await page.keyboard.press('Escape');
    await expect(linkage.getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');

    await selectDesignerOutlineItem(designer, '金额');
    await selectDesignerOutlineItem(designer, '类型');
    await expect(linkageOf(designer).getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');

    await designer.locator('._fc-m-tools .icon-pre-step').click();
    await designer.locator('._fc-m-tools .icon-next-step').click();
    await selectDesignerOutlineItem(designer, '类型');
    await expect(linkageOf(designer).getByTestId('lc-linkage-count')).toHaveText('1 / 30 条');

    const saveRequestPromise = page.waitForRequest(
      (request) => request.method() === 'PUT' && request.url().includes('/api/forms/'),
    );
    await clickDesignerToolbar(designer, '保存');
    const payload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; control?: unknown }>;
    };
    expect(payload.rule.find((node) => node.field === 'kind')?.control).toEqual([
      { rule: ['remark'], condition: '==', value: 'formal', method: 'visible' },
    ]);
  });

  test('JSON 空比较值写回被拦下；未写回 JSON 在切换组件时给出明确提示', async ({ page, request }) => {
    test.setTimeout(180_000);
    await openLinkageDesigner(page, request, '写回空值单', 'e2e_t145_empty_json');
    await selectDesignerOutlineItem(page.getByTestId('form-designer'), '类型');
    const designer = page.getByTestId('form-designer');
    const linkage = linkageOf(designer);
    await linkage.getByTestId('lc-linkage-mode-json').click();
    const jsonInput = linkage.getByTestId('lc-linkage-json');

    for (const value of ['""', '[]', 'null']) {
      await jsonInput.fill(`[{"rule":["remark"],"condition":"==","value":${value},"method":"hide"}]`);
      await linkage.getByTestId('lc-linkage-json-apply').click();
      await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText('联动条件缺少比较值');
      await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText('未回写');
    }
    await jsonInput.fill('[{"rule":["remark"],"condition":"between","value":[10,""],"method":"hide"}]');
    await linkage.getByTestId('lc-linkage-json-apply').click();
    await expect(linkage.getByTestId('lc-linkage-json-error')).toContainText('联动条件缺少比较值');

    await jsonInput.fill('[{"rule":["remark"],"condition":"==","value":"formal","method":"hide"}]');
    await expect(linkage.getByTestId('lc-linkage-json-dirty')).toBeVisible();
    await selectDesignerOutlineItem(designer, '金额');
    await expect(designer.getByTestId('designer-error')).toContainText('尚未写回');
  });

  test('可视化文本比较值可靠保存，运行时 visible/hide/disable/enable 均生效', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '写回运行单',
      tableName: 'e2e_t145_runtime_actions',
      fields: [
        { name: 'kind', label: '类型', type: 'input' },
        { name: 'remark', label: '备注', type: 'input', required: true },
        { name: 'note', label: '说明', type: 'input' },
        { name: 'secret', label: '密文', type: 'input' },
        { name: 'access', label: '解锁', type: 'input' },
      ],
    })) as { id: number };

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '写回运行单' });
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await selectDesignerOutlineItem(designer, '类型');

    const linkage = linkageOf(designer);
    const actions: Array<[string, string]> = [
      ['显示', '备注'],
      ['隐藏', '说明'],
      ['禁用', '密文'],
      ['启用', '解锁'],
    ];
    for (let index = 0; index < actions.length; index += 1) {
      const [action, target] = actions[index];
      await linkage.getByTestId('lc-linkage-add').click();
      const rule = linkage.getByTestId(`lc-linkage-rule-${index}`);
      await fillControl(rule.getByTestId(`lc-linkage-value-${index}`), 'go');
      await pickFrom(page, rule.getByTestId(`lc-linkage-method-${index}`), action);
      await pickFrom(page, rule.getByTestId(`lc-linkage-targets-${index}`), target);
      await page.keyboard.press('Escape');
    }

    const saveRequestPromise = page.waitForRequest(
      (req) => req.method() === 'PUT' && req.url().includes(`/api/forms/${form.id}`),
    );
    await clickDesignerToolbar(designer, '保存');
    const payload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; control?: unknown }>;
    };
    expect(payload.rule.find((node) => node.field === 'kind')?.control).toEqual(
      actions.map((_action, index) => ({
        rule: [['remark', 'note', 'secret', 'access'][index]],
        condition: '==',
        value: 'go',
        method: ['visible', 'hide', 'disable', 'enable'][index],
      })),
    );

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '写回运行时',
      icon: '🧪',
      sort: 957,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeFormItem(runtimeWin, 'remark')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'note')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-secret')).toBeEnabled();
    await expect(runtimeWin.getByTestId('runtime-field-access')).toBeDisabled();

    await runtimeWin.getByTestId('runtime-field-kind').fill('go');
    await expect(runtimeFormItem(runtimeWin, 'remark')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'note')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('runtime-field-secret')).toBeDisabled();
    await expect(runtimeWin.getByTestId('runtime-field-access')).toBeEnabled();

    await runtimeWin.getByTestId('runtime-field-remark').fill('r1');
    await runtimeWin.getByTestId('runtime-field-access').fill('u1');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ kind: 'go', remark: 'r1', note: null, secret: null, access: 'u1' });
  });

  test('联动 JSON 未写回后切换到非字段组件，提示后清零脏标记，保存不被误阻', async ({ page, request }) => {
    test.setTimeout(180_000);
    await openLinkageDesigner(page, request, '写回切非字段单', 'e2e_t147_dirty_nonfield');
    await selectDesignerOutlineItem(page.getByTestId('form-designer'), '类型');
    const designer = page.getByTestId('form-designer');
    const designWin = windowFor(page, 'form-design');
    const linkage = linkageOf(designer);
    await linkage.getByTestId('lc-linkage-mode-json').click();
    await linkage
      .getByTestId('lc-linkage-json')
      .fill(JSON.stringify([{ rule: ['remark'], condition: '==', value: 'formal', method: 'hide' }]));
    await expect(linkage.getByTestId('lc-linkage-json-dirty')).toBeVisible();

    await designer.locator('._fc-l-tab').filter({ hasText: '组件' }).click();
    await clickPaletteExact(designer, '分割线');
    await expect(designer.getByTestId('designer-error')).toContainText('尚未写回');
    await expect(designer.getByTestId('lc-component-ext')).toHaveCount(0);

    const saveRequestPromise = page.waitForRequest(
      (req) => req.method() === 'PUT' && req.url().includes('/api/forms/'),
    );
    await clickDesignerToolbar(designer, '保存');
    await saveRequestPromise;
    await expect(designWin.getByTestId('form-table')).toBeVisible();
  });

  test('表格表单列内子字段纳入联动目标，且缺比较值在保存前被拦下', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/forms', {
      name: '表格列联动单',
      tableName: 'e2e_t147_table_column_linkage',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'kind', title: '类型', props: {} },
        {
          type: 'tableForm',
          _fc_drag_tag: 'tableForm',
          field: 'tableform_cols',
          title: '表格表单',
          props: {
            columns: [
              {
                label: '列一',
                rule: [
                  { type: 'input', _fc_drag_tag: 'input', field: 'col_sub', title: '列内子字段', props: {} },
                ],
              },
            ],
          },
        },
      ],
    });
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '表格列联动单' });
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();

    // 联动目标下拉须包含表格表单列内子字段，JSON 校验写回通过后保存
    await selectDesignerOutlineItem(designer, '类型');
    const linkage = linkageOf(designer);
    await linkage.getByTestId('lc-linkage-mode-json').click();
    const entries = [{ rule: ['col_sub'], condition: '==', value: 'go', method: 'hide' }];
    await linkage.getByTestId('lc-linkage-json').fill(JSON.stringify(entries));
    await linkage.getByTestId('lc-linkage-json-apply').click();
    await expect(linkage.getByTestId('lc-linkage-json-ok')).toContainText('已校验通过');

    // 表格表单列内子字段自身缺比较值时，保存前由设计器拦下并定位
    await selectDesignerOutlineItem(designer, '列内子字段');
    const subLinkage = linkageOf(designer);
    await subLinkage.getByTestId('lc-linkage-add').click();
    const rule0 = subLinkage.getByTestId('lc-linkage-rule-0');
    await pickFrom(page, rule0.getByTestId('lc-linkage-method-0'), '隐藏');
    await pickFrom(page, rule0.getByTestId('lc-linkage-targets-0'), '类型');
    await page.keyboard.press('Escape');

    await clickDesignerToolbar(designer, '保存');
    await expect(designer.getByTestId('designer-error')).toContainText('列内子字段');
    await expect(designer.getByTestId('designer-error')).toContainText('缺少比较值');
    await expect(rule0).toHaveClass(/is-invalid/);
  });
});
