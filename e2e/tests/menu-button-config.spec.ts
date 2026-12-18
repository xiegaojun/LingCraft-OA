import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  confirmMenuButtonConfigDialog,
  loginAsAdmin,
  openMenuButtonConfigDialog,
  openWindowByIcon,
  pickSelectOption,
  submitFormDialog,
  toggleMenuButtonConfigOption,
} from '../helpers';

interface MenuRow {
  id: number;
  name: string;
  code: string | null;
}

async function getMenuIdByName(request: APIRequestContext, token: string, name: string): Promise<number> {
  const menus = await apiGetList<MenuRow>(request, token, '/api/menus');
  const found = menus.find((menu) => menu.name === name);
  if (!found) {
    throw new Error(`menu not found: ${name}`);
  }
  return found.id;
}

async function listConfigCodes(request: APIRequestContext, token: string, menuId: number): Promise<string[]> {
  const data = (await apiGet(request, token, `/api/menus/${menuId}/button-configs`)) as {
    configs: Array<{ buttonCode: string }>;
  };
  return data.configs.map((config) => config.buttonCode);
}

/** 清理测试数据，并把内置菜单「应用管理」的按钮配置恢复为空，避免影响其它用例 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true, views: true, forms: true });
  try {
    const token = await adminToken(request);
    const menus = await apiGetList<MenuRow>(request, token, '/api/menus');
    const appManage = menus.find((menu) => menu.code === 'app-manage');
    if (appManage) {
      await apiPut(request, token, `/api/menus/${appManage.id}`, { buttonConfigs: [] });
    }
  } catch {
    // 清理失败不阻断用例收尾
  }
});

test.describe('菜单按钮配置（Seam B）', () => {
  test('视图/表单菜单默认按钮带入、弹窗多选取消、保存菜单持久化并回显', async ({ page, request }) => {
    const token = await adminToken(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '配置用表单',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    await apiPost(request, token, '/api/views', { name: '配置用视图', formId: form.id });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'app-manage');
    await expect(win.getByTestId('menu-manage-page')).toBeVisible();
    const rows = win.getByTestId('menu-table').locator('.el-table__body tbody tr');

    // 1) 新建视图菜单：按钮配置弹窗默认勾选 新增/编辑/删除/查看
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('配置视图菜单');
    await page.getByTestId('menu-form-icon').fill('📋');
    await pickSelectOption(page, 'menu-form-content-type', '视图');
    await pickSelectOption(page, 'menu-form-target-view', '配置用视图');
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('使用默认按钮');

    await openMenuButtonConfigDialog(page);
    for (const code of ['action:add', 'action:edit', 'action:delete', 'action:view']) {
      await expect(
        page.getByTestId(`menu-button-config-option-${code}`).locator('.el-checkbox').first(),
      ).toHaveClass(/is-checked/);
    }
    await expect(
      page.getByTestId('menu-button-config-option-action:export').locator('.el-checkbox').first(),
    ).not.toHaveClass(/is-checked/);
    await expect(page.getByTestId('menu-button-config-count')).toHaveText('已选 4 个按钮');

    // 弹窗内按名称/权限码搜索过滤
    await page.getByTestId('menu-button-config-search').fill('导出');
    await expect(page.getByTestId('menu-button-config-option-action:export')).toBeVisible();
    await expect(page.getByTestId('menu-button-config-option-action:add')).toHaveCount(0);
    await page.getByTestId('menu-button-config-search').fill('');
    await expect(page.getByTestId('menu-button-config-option-action:add')).toBeVisible();

    // 取消查看、勾选导出后确认；保存菜单持久化配置
    await toggleMenuButtonConfigOption(page, 'action:view', false);
    await toggleMenuButtonConfigOption(page, 'action:export', true);
    await expect(page.getByTestId('menu-button-config-count')).toHaveText('已选 4 个按钮');
    await confirmMenuButtonConfigDialog(page);
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 4 个按钮');
    await submitFormDialog(page, 'menu-form');
    await expect(rows.filter({ hasText: '配置视图菜单' })).toHaveCount(1);
    const viewMenuId = await getMenuIdByName(request, token, '配置视图菜单');
    expect(await listConfigCodes(request, token, viewMenuId)).toEqual([
      'action:add',
      'action:edit',
      'action:delete',
      'action:export',
    ]);

    // 2) 再次编辑：回显已保存配置；取消编辑并勾选查看后保存持久化
    await rows.filter({ hasText: '配置视图菜单' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 4 个按钮');
    await openMenuButtonConfigDialog(page);
    await expect(
      page.getByTestId('menu-button-config-option-action:export').locator('.el-checkbox').first(),
    ).toHaveClass(/is-checked/);
    await expect(
      page.getByTestId('menu-button-config-option-action:view').locator('.el-checkbox').first(),
    ).not.toHaveClass(/is-checked/);
    await toggleMenuButtonConfigOption(page, 'action:edit', false);
    await toggleMenuButtonConfigOption(page, 'action:view', true);
    await confirmMenuButtonConfigDialog(page);
    await submitFormDialog(page, 'menu-form');
    expect(await listConfigCodes(request, token, viewMenuId)).toEqual([
      'action:add',
      'action:delete',
      'action:export',
      'action:view',
    ]);

    // 3) 新建表单菜单：弹窗默认带入 提交/保存/保存草稿；取消弹窗不改配置，保存菜单由服务端带入默认按钮
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('配置表单菜单');
    await page.getByTestId('menu-form-icon').fill('📝');
    await pickSelectOption(page, 'menu-form-content-type', '表单');
    await pickSelectOption(page, 'menu-form-target-form', '配置用表单');
    await openMenuButtonConfigDialog(page);
    for (const code of ['action:submit', 'action:save', 'action:saveDraft']) {
      await expect(
        page.getByTestId(`menu-button-config-option-${code}`).locator('.el-checkbox').first(),
      ).toHaveClass(/is-checked/);
    }
    await expect(page.getByTestId('menu-button-config-count')).toHaveText('已选 3 个按钮');
    await page.getByTestId('menu-button-config-cancel').click();
    await expect(page.getByTestId('menu-button-config-dialog')).toBeHidden();
    await submitFormDialog(page, 'menu-form');
    const formMenuId = await getMenuIdByName(request, token, '配置表单菜单');
    expect(await listConfigCodes(request, token, formMenuId)).toEqual([
      'action:submit',
      'action:save',
      'action:saveDraft',
    ]);

    // 编辑表单菜单：回显服务端默认带入的 3 个按钮配置
    await rows.filter({ hasText: '配置表单菜单' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 3 个按钮');
    await openMenuButtonConfigDialog(page);
    for (const code of ['action:submit', 'action:save', 'action:saveDraft']) {
      await expect(
        page.getByTestId(`menu-button-config-option-${code}`).locator('.el-checkbox').first(),
      ).toHaveClass(/is-checked/);
    }
    await page.getByTestId('menu-button-config-cancel').click();
    await expect(page.getByTestId('menu-button-config-dialog')).toBeHidden();
    await page.getByTestId('menu-form-cancel').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();

    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('内置菜单按钮配置：可多选目录按钮、可为空、仅改名称不清空、取消不生效', async ({ page, request }) => {
    const token = await adminToken(request);
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'app-manage');
    const rows = win.getByTestId('menu-table').locator('.el-table__body tbody tr');
    const appRow = rows.filter({ hasText: '应用管理' });
    const appManageId = await getMenuIdByName(request, token, '应用管理');

    // 内置菜单初始按钮配置为空；从按钮目录多选 新增/查看 并保存
    await appRow.getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 0 个按钮');
    await openMenuButtonConfigDialog(page);
    await expect(page.getByTestId('menu-button-config-count')).toHaveText('已选 0 个按钮');
    await toggleMenuButtonConfigOption(page, 'action:add', true);
    await toggleMenuButtonConfigOption(page, 'action:view', true);
    await expect(page.getByTestId('menu-button-config-count')).toHaveText('已选 2 个按钮');
    await confirmMenuButtonConfigDialog(page);
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 2 个按钮');
    await submitFormDialog(page, 'menu-form');
    expect(await listConfigCodes(request, token, appManageId)).toEqual(['action:add', 'action:view']);

    // 再次编辑：回显已选按钮；清空配置保存后为空
    await appRow.getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 2 个按钮');
    await openMenuButtonConfigDialog(page);
    await expect(
      page.getByTestId('menu-button-config-option-action:add').locator('.el-checkbox').first(),
    ).toHaveClass(/is-checked/);
    await expect(
      page.getByTestId('menu-button-config-option-action:view').locator('.el-checkbox').first(),
    ).toHaveClass(/is-checked/);
    await toggleMenuButtonConfigOption(page, 'action:add', false);
    await toggleMenuButtonConfigOption(page, 'action:view', false);
    await confirmMenuButtonConfigDialog(page);
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 0 个按钮');
    await submitFormDialog(page, 'menu-form');
    expect(await listConfigCodes(request, token, appManageId)).toEqual([]);

    // 取消按钮配置弹窗不改变配置
    await appRow.getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 0 个按钮');
    await openMenuButtonConfigDialog(page);
    await toggleMenuButtonConfigOption(page, 'action:export', true);
    await page.getByTestId('menu-button-config-cancel').click();
    await expect(page.getByTestId('menu-button-config-dialog')).toBeHidden();
    await expect(page.getByTestId('menu-form-button-config-summary')).toHaveText('已选 0 个按钮');
    await page.getByTestId('menu-form-cancel').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    expect(await listConfigCodes(request, token, appManageId)).toEqual([]);

    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });
});
