import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminToken,
  apiPost,
  cleanupTestData,
  loginAsAdmin,
  openWindowByIcon,
  pickSelectOption,
  selectElementIcon,
  submitFormDialog,
} from '../helpers';

const WEB_PORT = process.env.E2E_WEB_PORT || '4273';
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;

const FRAME_OK_URL = `${WEB_ORIGIN}/__e2e__/frame-ok`;
const FRAME_DENY_URL = `${WEB_ORIGIN}/__e2e__/frame-deny`;

async function openAppManageWindow(page: Page): Promise<Locator> {
  const win = await openWindowByIcon(page, 'app-manage');
  await expect(win.getByTestId('menu-manage-page')).toBeVisible();
  return win;
}

function menuRows(win: Locator): Locator {
  return win.getByTestId('menu-table').locator('.el-table__body tbody tr');
}

/** 菜单/按钮用例后清理测试数据，保证内置 12 个菜单的基线不被破坏 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true });
});

test.describe('菜单管理与按钮管理（Seam B 冒烟）', () => {
  test('应用管理：table 列出内置菜单并可搜索；内置菜单不可删除但可修改名称/图标', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openAppManageWindow(page);

    const rows = menuRows(win);
    await expect(rows).toHaveCount(13);
    await expect(rows.first()).toContainText('应用管理');
    await expect(rows.first()).toContainText('内置');

    // 搜索过滤（点击搜索按钮生效），重置清空关键字并恢复全部
    await win.getByTestId('menu-search-input').fill('用户');
    await win.getByTestId('menu-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('用户管理');
    await win.getByTestId('menu-reset-btn').click();
    await expect(rows).toHaveCount(13);

    // 勾选列：内置菜单禁用勾选并提示；批量删除按钮在未勾选时禁用
    const builtinUserRow = rows.filter({ hasText: '用户管理' });
    await expect(builtinUserRow.locator('.el-checkbox').first()).toHaveClass(/is-disabled/);
    await expect(builtinUserRow.locator('.menu-origin-builtin')).toHaveAttribute(
      'title',
      '内置菜单不可删除，不可勾选批量删除',
    );
    await expect(win.getByTestId('menu-selected-count')).toHaveText('已选 0 项');
    await expect(win.getByTestId('menu-batch-delete-btn')).toBeDisabled();
    await expect(win.getByTestId('menu-pagination')).toBeVisible();

    // 内置菜单不可删除（删除按钮禁用）
    const userRow = rows.filter({ hasText: '用户管理' });
    await expect(userRow.getByTestId('menu-delete-btn')).toBeDisabled();

    // 内置菜单可修改名称/图标：对话框不提供内容类型与目标编辑
    const appRow = rows.filter({ hasText: '应用管理' });
    await appRow.getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-content-type')).toHaveCount(0);
    await expect(page.getByTestId('menu-form-target')).toHaveCount(0);
    await expect(page.getByTestId('menu-form').locator('text=内置（不可修改）')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('应用管理X');
    await page.getByTestId('menu-form-icon').fill('🧱');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    await expect(rows.filter({ hasText: '应用管理X' })).toContainText('🧱');
    // 桌面图标同步更新
    await expect(page.getByTestId('desktop-icon-app-manage').getByTestId('desktop-icon-label')).toHaveText('应用管理X');

    // 还原内置菜单名称/图标，避免影响其它用例
    await rows.filter({ hasText: '应用管理X' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('应用管理');
    await page.getByTestId('menu-form-icon').fill('🧩');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    await expect(page.getByTestId('desktop-icon-app-manage').getByTestId('desktop-icon-label')).toHaveText('应用管理');

    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('外链菜单：新建 → 桌面出现图标 → 窗口内 iframe 打开；拒绝嵌入时回退新标签页并提示；删除菜单', async ({
    page,
  }) => {
    // 同源测试桩：可嵌入页面与 X-Frame-Options: DENY 页面（由 Playwright 路由拦截提供，不依赖公网）
    const context = page.context();
    await context.route(FRAME_OK_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body><h1>外链嵌入页</h1><p id="ok-marker">iframe-ok-content</p></body></html>',
      }),
    );
    await context.route(FRAME_DENY_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'X-Frame-Options': 'DENY' },
        body: '<!doctype html><html><body><h1>拒绝嵌入页</h1></body></html>',
      }),
    );

    await loginAsAdmin(page);
    const win = await openAppManageWindow(page);

    // 新建外链菜单：表单/视图/看板内容类型均可选
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-content-type').click();
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: /^表单$/ })).not.toHaveClass(
      /is-disabled/,
    );
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: /^视图$/ })).not.toHaveClass(
      /is-disabled/,
    );
    await expect(page.locator('.el-select-dropdown__item:visible', { hasText: /^看板$/ })).not.toHaveClass(
      /is-disabled/,
    );
    await page.locator('.el-select-dropdown__item:visible', { hasText: '外链' }).first().click();

    await page.getByTestId('menu-form-name').fill('外链测试');
    await page.getByTestId('menu-form-icon').fill('🌐');
    const sortInput = page.getByTestId('menu-form-sort').locator('input');
    await sortInput.fill('15');
    await sortInput.press('Tab');
    await page.getByTestId('menu-form-target').fill(FRAME_OK_URL);

    // 目标地址校验：服务端错误在对话框内明确提示
    await page.getByTestId('menu-form-target').fill('ftp://invalid-target');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form-error')).toContainText('外链目标必须是合法的 http(s) URL');
    await page.getByTestId('menu-form-target').fill(FRAME_OK_URL);
    await page.getByTestId('menu-form-submit').click();

    await expect(page.getByTestId('menu-form')).toBeHidden();
    const row = menuRows(win).filter({ hasText: '外链测试' });
    await expect(row).toContainText('外链');
    await expect(row).toContainText(FRAME_OK_URL);

    // 桌面出现新图标（默认按排序值：应用管理 10 → 外链测试 15 → 用户管理 20）
    const labels = page.getByTestId('desktop-icon-label');
    await expect(labels).toHaveCount(14);
    await expect(labels.nth(0)).toHaveText('应用管理');
    await expect(labels.nth(1)).toHaveText('外链测试');
    await expect(labels.nth(2)).toHaveText('用户管理');

    // 关闭应用管理窗口，双击新图标打开窗口：窗口内 iframe 加载成功
    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    const externalIcon = page.locator('.desktop-icon').filter({ hasText: '外链测试' });
    await externalIcon.dblclick();
    const extWin = page.locator('[data-testid="window"]').filter({ hasText: '外链测试' });
    await expect(extWin).toBeVisible();
    await expect(extWin.getByTestId('window-titlebar')).toContainText('外链测试');
    await expect(extWin.getByTestId('external-link-view')).toHaveAttribute('data-status', 'loaded');
    await expect(extWin.getByTestId('external-iframe')).toBeVisible();
    const frame = extWin.frameLocator('[data-testid="external-iframe"]');
    await expect(frame.getByText('iframe-ok-content')).toBeVisible();
    await expect(extWin.getByTestId('external-fallback')).toHaveCount(0);

    // 编辑该菜单：把目标改为拒绝嵌入的页面（X-Frame-Options: DENY）
    await extWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    const manageWin = await openAppManageWindow(page);
    await menuRows(manageWin).filter({ hasText: '外链测试' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-target').fill(FRAME_DENY_URL);
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    await expect(menuRows(manageWin).filter({ hasText: '外链测试' })).toContainText(FRAME_DENY_URL);
    await manageWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 再次双击打开：拒绝嵌入 → 回退新标签页并显示提示
    await externalIcon.dblclick();
    const deniedWin = page.locator('[data-testid="window"]').filter({ hasText: '外链测试' });
    await expect(deniedWin).toBeVisible();
    await expect(deniedWin.getByTestId('external-link-view')).toHaveAttribute('data-status', 'fallback');
    const fallback = deniedWin.getByTestId('external-fallback');
    await expect(fallback).toBeVisible();
    await expect(fallback).toContainText('无法在窗口内嵌入显示该外链');
    await expect(fallback).toContainText('拒绝在窗口内嵌入');
    await expect(fallback).toContainText('新标签页');
    await expect(deniedWin.getByTestId('external-iframe')).toHaveCount(0);
    const fallbackLink = fallback.getByTestId('external-fallback-link');
    await expect(fallbackLink).toHaveAttribute('href', FRAME_DENY_URL);
    await expect(fallbackLink).toHaveAttribute('target', '_blank');
    await expect(fallbackLink).toContainText('在新标签页打开');
    await expect(fallback.getByTestId('external-fallback-retry')).toBeVisible();
    await deniedWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 删除菜单：从菜单管理与桌面移除
    const deleteWin = await openAppManageWindow(page);
    await menuRows(deleteWin).filter({ hasText: '外链测试' }).getByTestId('menu-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(menuRows(deleteWin)).toHaveCount(13);
    await expect(menuRows(deleteWin).filter({ hasText: '外链测试' })).toHaveCount(0);
    await expect(page.getByTestId('desktop-icon-label')).toHaveCount(13);
    await expect(page.locator('.desktop-icon').filter({ hasText: '外链测试' })).toHaveCount(0);
  });

  test('应用管理：勾选自定义菜单批量删除成功刷新列表并清空勾选；清除勾选可用', async ({ page, request }) => {
    const token = await adminToken(request);
    await apiPost(request, token, '/api/menus', {
      name: '批量外链A',
      icon: '🔗',
      sort: 300,
      contentType: 'external',
      target: 'https://example.com/batch-a',
    });
    await apiPost(request, token, '/api/menus', {
      name: '批量外链B',
      icon: '🔗',
      sort: 310,
      contentType: 'external',
      target: 'https://example.com/batch-b',
    });

    await loginAsAdmin(page);
    const win = await openAppManageWindow(page);
    const rows = menuRows(win);
    await expect(rows).toHaveCount(15);

    const rowA = rows.filter({ hasText: '批量外链A' });
    const rowB = rows.filter({ hasText: '批量外链B' });
    await expect(rowA.locator('.el-checkbox').first()).not.toHaveClass(/is-disabled/);

    // 勾选/清除勾选
    await rowA.locator('.el-checkbox').first().click();
    await rowB.locator('.el-checkbox').first().click();
    await expect(win.getByTestId('menu-selected-count')).toHaveText('已选 2 项');
    await expect(win.getByTestId('menu-batch-delete-btn')).toBeEnabled();
    await win.getByTestId('menu-clear-selection-btn').click();
    await expect(win.getByTestId('menu-selected-count')).toHaveText('已选 0 项');
    await expect(win.getByTestId('menu-batch-delete-btn')).toBeDisabled();

    // 重新勾选并批量删除
    await rowA.locator('.el-checkbox').first().click();
    await rowB.locator('.el-checkbox').first().click();
    await win.getByTestId('menu-batch-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows).toHaveCount(13);
    await expect(rows.filter({ hasText: '批量外链A' })).toHaveCount(0);
    await expect(win.getByTestId('menu-selected-count')).toHaveText('已选 0 项');
    await expect(page.getByTestId('desktop-icon-label')).toHaveCount(13);

    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('按钮管理：内置标准按钮列表、搜索、新增/编辑/删除自定义按钮与校验、内置保护', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'button-manage');
    await expect(win.getByTestId('button-manage-page')).toBeVisible();

    const rows = win.getByTestId('button-table').locator('.el-table__body tbody tr');
    // 启动种子 16 个内置标准按钮
    await expect(rows).toHaveCount(16);

    // 内置标记与新字段展示；内置按钮禁用勾选与删除
    const addRow = rows.filter({ hasText: 'action:add' });
    await expect(addRow).toHaveCount(1);
    await expect(addRow).toContainText('新增');
    await expect(addRow).toContainText('视图');
    await expect(addRow).toContainText('顶部工具栏');
    await expect(addRow).toContainText('标准');
    await expect(addRow).toContainText('显示');
    await expect(addRow.getByTestId('button-icon-cell').locator('[data-testid="menu-icon"]')).toHaveAttribute(
      'data-icon-name',
      'Plus',
    );
    await expect(addRow.locator('.button-origin-builtin')).toHaveText('内置');
    await expect(addRow.locator('.button-origin-builtin')).toHaveAttribute(
      'title',
      '内置按钮不可删除，不可勾选批量删除',
    );
    await expect(addRow.locator('.el-checkbox').first()).toHaveClass(/is-disabled/);
    await expect(addRow.getByTestId('button-delete-btn')).toBeDisabled();
    await expect(win.getByTestId('button-selected-count')).toHaveText('已选 0 项');
    await expect(win.getByTestId('button-batch-delete-btn')).toBeDisabled();
    await expect(win.getByTestId('button-pagination')).toBeVisible();

    // 按名称/权限码搜索；重置恢复全部
    await win.getByTestId('button-search-input').fill('导入');
    await win.getByTestId('button-search-btn').click();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('导入');
    await expect(rows.nth(1)).toContainText('导入模板');
    await win.getByTestId('button-search-input').fill('action:approve');
    await win.getByTestId('button-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('同意');
    await win.getByTestId('button-reset-btn').click();
    await expect(rows).toHaveCount(16);

    // 新增自定义按钮：名称/权限码/所属/位置/图标/是否显示/类型/脚本完整表单
    await win.getByTestId('button-create-btn').click();
    await expect(page.getByTestId('button-form')).toBeVisible();
    await page.getByTestId('button-form-name').fill('打印');
    await page.getByTestId('button-form-code').fill('order:print');
    await pickSelectOption(page, 'button-form-category', '表单');
    await pickSelectOption(page, 'button-form-position', '行操作');
    await selectElementIcon(page, 'button-form', 'Printer');
    await page.getByTestId('button-form-script').fill('api.print(ctx);');
    await page.getByTestId('button-form-visible').click();
    await submitFormDialog(page, 'button-form');
    await expect(rows).toHaveCount(17);
    const createdRow = rows.filter({ hasText: 'order:print' });
    await expect(createdRow).toContainText('打印');
    await expect(createdRow).toContainText('表单');
    await expect(createdRow).toContainText('行操作');
    await expect(createdRow).toContainText('自定义');
    await expect(createdRow).toContainText('隐藏');
    await expect(createdRow.locator('.button-origin-custom')).toHaveText('自定义');
    await expect(createdRow.getByTestId('button-icon-cell').locator('[data-testid="menu-icon"]')).toHaveAttribute(
      'data-icon-name',
      'Printer',
    );
    await expect(createdRow.locator('.el-checkbox').first()).not.toHaveClass(/is-disabled/);

    // 权限码唯一/格式与自定义脚本语法校验：错误在对话框内明确提示且不关闭
    await win.getByTestId('button-create-btn').click();
    await page.getByTestId('button-form-name').fill('重复权限码');
    await page.getByTestId('button-form-code').fill('order:print');
    await page.getByTestId('button-form-submit').click();
    await expect(page.getByTestId('button-form-error')).toContainText('权限码「order:print」已存在');
    await expect(page.getByTestId('button-form')).toBeVisible();
    await page.getByTestId('button-form-code').fill('badcode');
    await page.getByTestId('button-form-submit').click();
    await expect(page.getByTestId('button-form-error')).toContainText('权限码格式应为 <模块>:<动作>');
    await page.getByTestId('button-form-code').fill('order:badscript');
    await page.getByTestId('button-form-script').fill('function (');
    await page.getByTestId('button-form-submit').click();
    await expect(page.getByTestId('button-form-error')).toContainText('自定义按钮脚本语法错误');
    await page.getByTestId('button-form-cancel').click();
    await expect(page.getByTestId('button-form')).toBeHidden();
    await expect(rows).toHaveCount(17);

    // 编辑自定义按钮：改名称/权限码/位置/图标/是否显示
    await createdRow.getByTestId('button-edit-btn').click();
    await expect(page.getByTestId('button-form')).toBeVisible();
    await expect(page.getByTestId('button-form-code')).toHaveValue('order:print');
    await expect(page.getByTestId('button-form-script')).toHaveValue('api.print(ctx);');
    await page.getByTestId('button-form-name').fill('打印单据');
    await page.getByTestId('button-form-code').fill('order:print2');
    await pickSelectOption(page, 'button-form-position', '顶部工具栏');
    await selectElementIcon(page, 'button-form', 'Tickets');
    await page.getByTestId('button-form-visible').click();
    await submitFormDialog(page, 'button-form');
    const editedRow = rows.filter({ hasText: 'order:print2' });
    await expect(editedRow).toContainText('打印单据');
    await expect(editedRow).toContainText('顶部工具栏');
    await expect(editedRow).toContainText('显示');
    await expect(editedRow.getByTestId('button-icon-cell').locator('[data-testid="menu-icon"]')).toHaveAttribute(
      'data-icon-name',
      'Tickets',
    );

    // 编辑内置标准按钮：仅可改名/图标/是否显示/位置，不可改动作语义
    await rows.filter({ hasText: 'action:view' }).getByTestId('button-edit-btn').click();
    await expect(page.getByTestId('button-form')).toBeVisible();
    await expect(page.getByTestId('button-form-code')).toBeDisabled();
    await expect(page.getByTestId('button-form-builtin-hint')).toBeVisible();
    await expect(page.getByTestId('button-form-script')).toHaveCount(0);
    await page.getByTestId('button-form-name').fill('查看副本');
    await selectElementIcon(page, 'button-form', 'FolderAdd');
    await pickSelectOption(page, 'button-form-position', '表单内联');
    await page.getByTestId('button-form-visible').click();
    await submitFormDialog(page, 'button-form');
    const builtinRow = rows.filter({ hasText: 'action:view' });
    await expect(builtinRow).toContainText('查看副本');
    await expect(builtinRow).toContainText('表单内联');
    await expect(builtinRow).toContainText('隐藏');
    await expect(builtinRow.getByTestId('button-icon-cell').locator('[data-testid="menu-icon"]')).toHaveAttribute(
      'data-icon-name',
      'FolderAdd',
    );
    await expect(builtinRow.locator('.button-origin-builtin')).toHaveText('内置');

    // 还原内置按钮，避免影响其它用例
    await builtinRow.getByTestId('button-edit-btn').click();
    await expect(page.getByTestId('button-form')).toBeVisible();
    await page.getByTestId('button-form-name').fill('查看');
    await selectElementIcon(page, 'button-form', 'View');
    await pickSelectOption(page, 'button-form-position', '行操作');
    await page.getByTestId('button-form-visible').click();
    await submitFormDialog(page, 'button-form');
    await expect(builtinRow).toContainText('查看');
    await expect(builtinRow).toContainText('显示');
    await expect(builtinRow).not.toContainText('查看副本');

    // 删除自定义按钮
    await rows.filter({ hasText: 'order:print2' }).getByTestId('button-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows).toHaveCount(16);
    await expect(rows.filter({ hasText: 'order:print2' })).toHaveCount(0);

    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });
});
