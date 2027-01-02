import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGetList,
  apiPost,
  cleanupTestData,
  fillControl,
  loginAsAdmin,
  openWindowByIcon,
  pickFrom,
} from '../helpers';

/** 条件运算符扩展用例后清理测试数据：按钮 → 菜单 → 视图 → 表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true, views: true, forms: true });
});

const OPERATOR_FIELDS = [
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
  {
    name: 'tags',
    label: '标签',
    type: 'multiSelect',
    options: [
      { label: 'A', value: 'a' },
      { label: 'B', value: 'b' },
    ],
  },
  { name: 'remark', label: '备注', type: 'input' },
];

test.describe('条件运算符扩展：搜索项运算符切换与值控件（Seam B 冒烟）', () => {
  test('设计器回显新运算符并切换；运行时值控件随运算符变化（多选/无值/双控件）且查询生效', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '运算符表单',
      fields: OPERATOR_FIELDS,
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: 'Alpha 订单',
      amount: 100,
      status: 'todo',
      done: false,
      tags: ['a'],
      remark: '备注甲',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: 'Beta 订单',
      amount: 200,
      status: 'done',
      done: true,
      tags: ['a', 'b'],
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: 'Gamma 订单',
      amount: 300,
      status: 'todo',
      done: true,
      tags: ['b'],
    });
    const viewA = (await apiPost(request, token, '/api/views', {
      name: '运算符视图',
      formId: form.id,
      searchItems: [
        { field: 'title', operator: 'startsWith', control: 'input' },
        { field: 'status', operator: 'in', control: 'select' },
        { field: 'tags', operator: 'notContains', control: 'select' },
        { field: 'amount', operator: 'between', control: 'number' },
      ],
    })) as { id: number };
    const viewB = (await apiPost(request, token, '/api/views', {
      name: '为空运算符视图',
      formId: form.id,
      searchItems: [
        { field: 'remark', operator: 'isNull', control: 'input' },
        { field: 'status', operator: 'in', control: 'select' },
      ],
    })) as { id: number };
    await apiPost(request, token, '/api/menus', {
      name: '运算符台账',
      icon: '🧪',
      sort: 98,
      contentType: 'view',
      target: String(viewA.id),
    });
    await apiPost(request, token, '/api/menus', {
      name: '为空台账',
      icon: '🧪',
      sort: 99,
      contentType: 'view',
      target: String(viewB.id),
    });

    await loginAsAdmin(page);

    // ---------- 1. 视图设计器：回显新运算符；为空运算符禁用控件选择；切换运算符并保存 ----------
    const designWin = await openWindowByIcon(page, 'view-design');
    await expect(designWin.getByTestId('view-manage-page')).toBeVisible();
    const viewRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    await viewRows
      .filter({ hasText: '运算符视图' })
      .filter({ hasNotText: '为空运算符视图' })
      .getByTestId('view-edit-btn')
      .click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();
    const searchRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(searchRows).toHaveCount(4);
    await expect(searchRows.nth(0).getByTestId('search-item-operator')).toContainText('开头是');
    await expect(searchRows.nth(1).getByTestId('search-item-operator')).toContainText('属于');
    await expect(searchRows.nth(2).getByTestId('search-item-operator')).toContainText('不包含');
    await expect(searchRows.nth(3).getByTestId('search-item-operator')).toContainText('介于');
    // 标题搜索项运算符切换：开头是 → 属于，保存
    await pickFrom(page, searchRows.nth(0).getByTestId('search-item-operator'), '属于');
    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();
    interface ViewBody {
      id: number;
      name: string;
      searchItems: Array<{ field: string; operator: string; control: string }>;
    }
    const savedViews = await apiGetList<ViewBody>(request, token, '/api/views');
    const savedA = savedViews.find((item) => item.name === '运算符视图')!;
    expect(savedA.searchItems[0]).toEqual({ field: 'title', operator: 'in', control: 'input' });

    // 为空运算符视图：设计器回显「为空」并禁用值控件选择
    await viewRows.filter({ hasText: '为空运算符视图' }).getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    const nullRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(nullRows).toHaveCount(2);
    await expect(nullRows.nth(0).getByTestId('search-item-operator')).toContainText('为空');
    await expect(nullRows.nth(0).getByTestId('search-item-control').locator('input').first()).toBeDisabled();
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 运算符视图运行时：多选 / 双控件 / 查询生效 ----------
    const menuA = page.locator('.desktop-icon').filter({ hasText: '运算符台账' });
    await expect(menuA).toHaveCount(1);
    const menuAId = await menuA.getAttribute('data-menu-id');
    await menuA.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menuAId}"]`);
    await expect(viewWin).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(3);

    // 值控件随运算符变化：属于多选、介于双控件（标题为自由输入多选，状态为可选项多选）
    await expect(viewWin.getByTestId('view-search-multi-title')).toBeVisible();
    await expect(viewWin.getByTestId('view-search-multi-status')).toBeVisible();
    await expect(viewWin.getByTestId('view-search-between-start-amount')).toBeVisible();
    await expect(viewWin.getByTestId('view-search-between-end-amount')).toBeVisible();

    // 属于（自由输入多选，title in ['Alpha 订单']）：输入后点选下拉中的新建项
    const titleSearch = viewWin.getByTestId('view-search-multi-title');
    await titleSearch.click();
    const titleInput = titleSearch.locator('input').first();
    await titleInput.fill('Alpha 订单');
    await page.locator('.el-select-dropdown__item:visible', { hasText: 'Alpha 订单' }).first().click();
    await page.keyboard.press('Escape');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Alpha 订单');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(3);

    // 属于（可选项多选，status in ['done']）
    await pickFrom(page, viewWin.getByTestId('view-search-multi-status'), '已完成');
    await page.keyboard.press('Escape');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Beta 订单');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(3);

    // 不包含（多选字段 notContains 'b'）：仅 Alpha
    await pickFrom(page, viewWin.getByTestId('view-search-select-tags'), 'B');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Alpha 订单');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(3);

    // 介于（闭区间 [100, 200]）：Alpha / Beta
    await fillControl(viewWin.getByTestId('view-search-between-start-amount'), '100');
    await fillControl(viewWin.getByTestId('view-search-between-end-amount'), '200');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Alpha 订单' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Beta 订单' })).toHaveCount(1);
    await viewWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 3. 为空运算符视图运行时：无值控件，查询与多选组合生效 ----------
    const menuB = page.locator('.desktop-icon').filter({ hasText: '为空台账' });
    await expect(menuB).toHaveCount(1);
    const menuBId = await menuB.getAttribute('data-menu-id');
    await menuB.dblclick();
    const nullWin = page.locator(`[data-testid="window"][data-menu-id="${menuBId}"]`);
    await expect(nullWin).toBeVisible();
    await nullWin.getByTestId('window-maximize').click();
    const nullTableRows = nullWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(nullTableRows).toHaveCount(3);
    await expect(nullWin.getByTestId('view-search-novalue-remark')).toBeVisible();
    // ADR-0032：为空搜索项默认不参与查询，须显式启用开关
    const nullSwitch = nullWin.getByTestId('view-search-novalue-enable-remark');
    await expect(nullSwitch.locator('input')).not.toBeChecked();
    await nullWin.getByTestId('view-search-btn').click();
    await expect(nullTableRows).toHaveCount(3);
    // 启用「为空」：remark 未填写 → Beta / Gamma
    await nullSwitch.locator('.el-switch__core').click();
    await expect(nullSwitch.locator('input')).toBeChecked();
    await nullWin.getByTestId('view-search-btn').click();
    await expect(nullTableRows).toHaveCount(2);
    await expect(nullTableRows.filter({ hasText: 'Alpha 订单' })).toHaveCount(0);
    // 为空 + 属于组合：remark 为空且 status = done → 仅 Beta
    await pickFrom(page, nullWin.getByTestId('view-search-multi-status'), '已完成');
    await page.keyboard.press('Escape');
    await nullWin.getByTestId('view-search-btn').click();
    await expect(nullTableRows).toHaveCount(1);
    await expect(nullTableRows.first()).toContainText('Beta 订单');
    await nullWin.getByTestId('view-search-reset').click();
    await expect(nullTableRows).toHaveCount(3);
    await expect(nullSwitch.locator('input')).not.toBeChecked();
  });
});
