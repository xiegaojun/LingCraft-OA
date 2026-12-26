import { expect, test } from '@playwright/test';
import { adminSession, apiPost, cleanupTestData, loginAsAdmin } from '../helpers';

/**
 * 票 #81（v5-H）：视图按钮无 icon + 数据行双击进只读详情。
 * - V1：视图按钮 icon 为空字符串 = 真无图标（运行时不回退按钮目录默认图标）；
 * - V2：双击数据行打开该记录的查看（只读）详情，且不与勾选冲突（双击不触发两次勾选/取消勾选）。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, buttons: true, menus: true, views: true, forms: true });
});

const FIELDS = [{ name: 'title', label: '标题', type: 'input', required: true }];

interface Seeded {
  viewId: number;
  menuId: number;
}

async function seedView(
  request: Parameters<typeof apiPost>[0],
  token: string,
  options: { tableName: string; viewName: string; menuName: string; sort: number; buttons: unknown[] },
): Promise<Seeded> {
  const form = (await apiPost(request, token, '/api/forms', {
    name: `${options.viewName}表单`,
    tableName: options.tableName,
    fields: FIELDS,
  })) as { id: number };
  for (const title of ['双击甲', '双击乙', '双击丙']) {
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title });
  }
  const view = (await apiPost(request, token, '/api/views', {
    name: options.viewName,
    sourceType: 'single',
    formId: form.id,
    selectionMode: 'multi',
    columns: [{ field: 'title', title: '标题' }],
    searchItems: [],
    buttons: options.buttons,
    pageSize: 10,
  })) as { id: number };
  const menu = (await apiPost(request, token, '/api/menus', {
    name: options.menuName,
    icon: '🧪',
    sort: options.sort,
    contentType: 'view',
    target: view.id,
  })) as { id: number };
  return { viewId: view.id, menuId: menu.id };
}

test.describe('视图按钮无 icon（#81 V1）', () => {
  test('视图按钮 icon 为空时渲染纯文字（不回退按钮目录默认图标），显式配置的图标仍渲染', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const { menuId } = await seedView(request, token, {
      tableName: 'e2e_v81_icon',
      viewName: '无图标视图',
      menuName: '无图标台账',
      sort: 97,
      buttons: [
        { action: 'add', label: '新增', icon: '', position: 'toolbar', visible: true, sort: 10 },
        { action: 'edit', label: '编辑', icon: 'EditPen', position: 'row', visible: true, sort: 20 },
        { action: 'view', label: '查看', icon: '', position: 'row', visible: true, sort: 30 },
        {
          action: null,
          key: 'plain',
          label: '纯文字按钮',
          icon: '',
          position: 'toolbar',
          visible: true,
          sort: 40,
          events: { click: "function onClick($inject) { $inject.api.message('纯文字'); }" },
        },
      ],
    });

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${menuId}"]`).dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();

    const iconOf = (testId: string) => viewWin.getByTestId(testId).locator('.view-custom-button-icon');

    // 空 icon：纯文字，无图标节点
    await expect(viewWin.getByTestId('view-add-btn')).toContainText('新增');
    await expect(iconOf('view-add-btn')).toHaveCount(0);
    await expect(viewWin.getByTestId('view-custom-button-plain')).toContainText('纯文字按钮');
    await expect(iconOf('view-custom-button-plain')).toHaveCount(0);

    // 行操作按钮每行一个：空 icon 的「查看」全部无图标节点
    const rowViewButtons = viewWin.getByTestId('view-row-view-btn');
    await expect(rowViewButtons).toHaveCount(3);
    await expect(rowViewButtons.first()).toContainText('查看');
    await expect(rowViewButtons.locator('.view-custom-button-icon')).toHaveCount(0);

    // 显式配置的图标仍渲染（每行一个）
    const rowEditButtons = viewWin.getByTestId('view-row-edit-btn');
    await expect(rowEditButtons).toHaveCount(3);
    await expect(rowEditButtons.locator('.view-custom-button-icon')).toHaveCount(3);
  });
});

test.describe('数据行双击进详情（#81 V2）', () => {
  test('双击数据行打开只读详情且不改动勾选；双击勾选单元格不打开详情且只勾选一次', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const { menuId } = await seedView(request, token, {
      tableName: 'e2e_v81_dbl',
      viewName: '双击视图',
      menuName: '双击台账',
      sort: 98,
      buttons: [
        { action: 'add', label: '新增', icon: '', position: 'toolbar', visible: true, sort: 10 },
        { action: 'view', label: '查看', icon: '', position: 'row', visible: true, sort: 20 },
      ],
    });

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${menuId}"]`).dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();

    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(3);
    const summary = viewWin.getByTestId('view-selection-summary');
    await expect(summary).toContainText('已选 0 项');

    // 单击勾选「双击甲」
    await rows.filter({ hasText: '双击甲' }).locator('.el-checkbox').click();
    await expect(summary).toContainText('已选 1 项');

    // 双击「双击乙」勾选单元格：只勾选一次（不触发两次勾选/取消勾选），且不打开详情
    await rows.filter({ hasText: '双击乙' }).locator('.el-checkbox').dblclick();
    await expect(summary).toContainText('已选 2 项');
    await expect(viewWin.getByTestId('form-runtime-view')).toHaveCount(0);

    // 双击「双击丙」数据单元格：打开该记录的只读详情
    await rows.filter({ hasText: '双击丙' }).getByTestId('view-cell-title').dblclick();
    const formPane = viewWin.getByTestId('form-runtime-view');
    await expect(formPane).toBeVisible();
    await expect(formPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(formPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();
    await expect(formPane.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(formPane.getByTestId('runtime-field-title')).toHaveValue('双击丙');
    await expect(formPane.getByTestId('runtime-submit')).toHaveCount(0);

    // 回到列表：双击数据行未改动勾选
    await viewWin.getByTestId('window-tab-root').click();
    await expect(summary).toContainText('已选 2 项');
  });
});
