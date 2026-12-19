import { expect, test, type Page } from '@playwright/test';
import { adminSession, apiPost, cleanupTestData, loginAsAdmin } from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true, views: true, forms: true });
});

function toastOf(page: Page, text: string) {
  return page.locator('.el-message').filter({ hasText: text }).last();
}

test.describe('视图自定义按钮：视图 api 执行器（Seam B）', () => {
  test('目录自定义按钮配置到视图菜单 → 运行时读取勾选行/调用 API/提示/刷新，并支持 openForm 打开表单标签', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);

    const form = (await apiPost(request, token, '/api/forms', {
      name: '视图脚本表单',
      tableName: 'e2e_view_script_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number; name: string };
    for (const title of ['E2E 视图记录甲', 'E2E 视图记录乙', 'E2E 视图记录丙']) {
      await apiPost(request, token, `/api/forms/${form.id}/records`, { title });
    }
    const view = (await apiPost(request, token, '/api/views', {
      name: '视图脚本台账',
      formId: form.id,
    })) as { id: number };

    const reportButton = (await apiPost(request, token, '/api/buttons', {
      name: '选中汇总',
      code: 'view:report',
      type: 'custom',
      category: 'view',
      position: 'toolbar',
      icon: 'Printer',
      visible: true,
      sort: 10,
      script: [
        'const rows = api.getSelectedRows();',
        "const names = rows.map((row) => row.title).join(',');",
        "const me = await api.callApi('/api/auth/me');",
        "api.message('已选 ' + rows.length + ' 行: ' + names + ' 用户:' + me.username + ' 菜单:' + ctx.menuId);",
        `const created = await api.callApi({ url: '/api/forms/${form.id}/records', method: 'POST', data: { title: '脚本新增' }, headers: { 'X-Menu-Id': String(ctx.menuId) } });`,
        "api.message('已新增 ' + created.title);",
        'await api.refresh();',
      ].join('\n'),
    })) as { id: number };
    const openFormButton = (await apiPost(request, token, '/api/buttons', {
      name: '打开新增表单',
      code: 'view:openForm',
      type: 'custom',
      category: 'view',
      position: 'toolbar',
      icon: 'Plus',
      visible: true,
      sort: 20,
      script: `api.openForm(${form.id});`,
    })) as { id: number };

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '视图脚本台账菜单',
      icon: '📋',
      sort: 32,
      contentType: 'view',
      target: view.id,
      buttonConfigs: [
        { buttonId: reportButton.id, label: '选中汇总', icon: 'Printer', position: 'toolbar', visible: true, sort: 10 },
        {
          buttonId: openFormButton.id,
          label: '打开新增表单',
          icon: 'Plus',
          position: 'toolbar',
          visible: true,
          sort: 20,
        },
      ],
    })) as { id: number };

    await loginAsAdmin(page);
    const viewIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(viewIcon).toBeVisible();
    await viewIcon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('视图脚本台账');

    // 自定义按钮按菜单按钮配置渲染（本地名称/图标）
    const reportButtonEl = viewWin.getByTestId('view-custom-button-view:report');
    await expect(reportButtonEl).toBeVisible();
    await expect(reportButtonEl).toContainText('选中汇总');
    await expect(viewWin.getByTestId('view-custom-button-view:openForm')).toContainText('打开新增表单');

    // 勾选前两行 → 执行视图 api：getSelectedRows / callApi（带认证与 X-Menu-Id）/ message / refresh
    const bodyRows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(bodyRows).toHaveCount(3);
    await expect(viewWin.getByTestId('view-add-btn')).toBeVisible();
    const firstTitle = (await bodyRows.nth(0).getByTestId('view-cell-title').innerText()).trim();
    const secondTitle = (await bodyRows.nth(1).getByTestId('view-cell-title').innerText()).trim();
    await bodyRows.nth(0).locator('.el-checkbox').click();
    await bodyRows.nth(1).locator('.el-checkbox').click();
    await reportButtonEl.click();
    const summaryToast = toastOf(page, '已选 2 行');
    await expect(summaryToast).toBeVisible();
    await expect(summaryToast).toContainText(`${firstTitle},${secondTitle}`);
    await expect(summaryToast).toContainText('用户:admin');
    await expect(summaryToast).toContainText(`菜单:${menu.id}`);
    await expect(toastOf(page, '已新增 脚本新增')).toBeVisible();
    await expect(bodyRows).toHaveCount(4);
    await expect(
      viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr').filter({ hasText: '脚本新增' }),
    ).toHaveCount(1);

    // openForm 走窗口内标签页机制：在当前窗口打开表单运行时子标签
    await viewWin.getByTestId('view-custom-button-view:openForm').click();
    await expect(viewWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(viewWin.getByTestId('runtime-form-name')).toHaveText('视图脚本表单');
  });
});
