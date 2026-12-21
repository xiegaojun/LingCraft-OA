import { expect, test, type Locator } from '@playwright/test';
import {
  adminToken,
  apiGetList,
  cleanupFileData,
  loginAsAdmin,
  openWindowByIcon,
  pickSelectOption,
  toastOf,
} from '../helpers';

/** 用例后清理文件测试数据（软删全部文件并删除全部用户文件夹，归档根保留） */
test.afterEach(async ({ request }) => {
  await cleanupFileData(request);
});

function folderNode(panel: Locator, name: string) {
  return panel.locator(`[data-testid="file-folder-node"][data-folder-name="${name}"]`);
}

function tabPanel(win: Locator, id: 'manage' | 'explorer') {
  return win.locator(`[data-testid="file-tab-panel"][data-tab-id="${id}"]`);
}

function activePanel(win: Locator) {
  return win.locator('[data-testid="file-tab-panel"][data-active="true"]');
}

test.describe('文件管理（Seam B 冒烟）', () => {
  test('归档根只读、新建文件夹、多选上传、复制完整访问地址、下载、重命名、搜索、移动与软删直链失效', async ({
    page,
    context,
    request,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await expect(win.getByTestId('file-manage-page')).toBeVisible();
    const panel = activePanel(win);

    // 固定归档根可见且只读：选中「系统文件」时禁止上传并提示只读
    await expect(folderNode(panel, '系统文件')).toBeVisible();
    await expect(folderNode(panel, '业务文件')).toBeVisible();
    await folderNode(panel, '系统文件').click();
    await expect(panel.getByTestId('file-upload-btn')).toBeDisabled();
    await expect(panel.getByTestId('file-readonly-hint')).toBeVisible();
    await expect(panel.getByTestId('file-folder-rename-btn')).toHaveCount(0);

    // 新建用户文件夹（归档选中时创建在根级），创建后自动选中
    await panel.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('项目资料');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(folderNode(panel, '项目资料')).toBeVisible();
    await expect(panel.getByTestId('file-breadcrumb')).toContainText('项目资料');
    await expect(panel.getByTestId('file-upload-btn')).toBeEnabled();

    // 多选上传：两个文件落在用户文件夹，列表展示名称/大小/类型/来源/上传人/时间
    await panel.getByTestId('file-upload-input').setInputFiles([
      { name: '计划.txt', mimeType: 'text/plain', buffer: Buffer.from('plan-content') },
      { name: '预算.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2') },
    ]);
    await expect(toastOf(page, '已上传 2 个文件')).toBeVisible();
    const planRow = panel.locator('.el-table__row', { hasText: '计划.txt' });
    const budgetRow = panel.locator('.el-table__row', { hasText: '预算.csv' });
    await expect(planRow).toBeVisible();
    await expect(budgetRow).toBeVisible();
    await expect(planRow).toContainText('12 B');
    await expect(planRow).toContainText('text/plain');
    await expect(planRow).toContainText('文件管理');
    await expect(planRow).toContainText('超级管理员');
    await expect(planRow).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);

    // 复制访问地址：剪贴板得到完整地址（origin + /files/<uuid>），免登录直链可直接访问
    const origin = new URL(page.url()).origin;
    await planRow.getByTestId('file-copy-btn').click();
    await expect(toastOf(page, '访问地址已复制')).toBeVisible();
    const copiedUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedUrl.startsWith(`${origin}/files/`)).toBeTruthy();
    const key = copiedUrl.slice(`${origin}/files/`.length);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    const directRes = await request.get(copiedUrl);
    expect(directRes.status()).toBe(200);
    expect(await directRes.text()).toBe('plan-content');

    // 下载：触发浏览器下载事件，文件名保持原名
    const downloadPromise = page.waitForEvent('download');
    await planRow.getByTestId('file-download-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('计划.txt');

    // 重命名文件
    await planRow.getByTestId('file-rename-btn').click();
    await page.getByTestId('file-rename-input').fill('计划2026.txt');
    await page.getByTestId('file-rename-submit').click();
    await expect(toastOf(page, '文件已重命名')).toBeVisible();
    await expect(panel.locator('.el-table__row', { hasText: '计划2026.txt' })).toBeVisible();

    // 关键词搜索/重置（当前文件夹内）
    await panel.getByTestId('file-search-input').fill('预算');
    await panel.getByTestId('file-search-btn').click();
    await expect(panel.locator('.el-table__row')).toHaveCount(1);
    await expect(panel.locator('.el-table__row', { hasText: '预算.csv' })).toBeVisible();
    await panel.getByTestId('file-reset-btn').click();
    await expect(panel.locator('.el-table__row')).toHaveCount(2);

    // 新建目标文件夹（创建后自动选中），再回到项目资料移动 预算.csv 过去
    await panel.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('目标夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(folderNode(panel, '目标夹')).toBeVisible();
    await folderNode(panel, '项目资料').click();
    await expect(panel.locator('.el-table__row')).toHaveCount(2);
    await panel.locator('.el-table__row', { hasText: '预算.csv' }).getByTestId('file-move-btn').click();
    await pickSelectOption(page, 'file-move-select', '目标夹');
    await page.getByTestId('file-move-submit').click();
    await expect(toastOf(page, '文件已移动')).toBeVisible();
    await expect(panel.locator('.el-table__row')).toHaveCount(1);

    // 目标夹中可见 预算.csv；记录直链后删除文件：列表移除且直链立即 404
    await folderNode(panel, '目标夹').click();
    const movedRow = panel.locator('.el-table__row', { hasText: '预算.csv' });
    await expect(movedRow).toBeVisible();
    await movedRow.getByTestId('file-copy-btn').click();
    await expect(toastOf(page, '访问地址已复制')).toBeVisible();
    const budgetUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(budgetUrl.startsWith(`${origin}/files/`)).toBeTruthy();
    expect((await request.get(budgetUrl)).status()).toBe(200);
    await movedRow.getByTestId('file-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toastOf(page, '文件已删除')).toBeVisible();
    await expect(panel.locator('.el-table__row')).toHaveCount(0);
    expect((await request.get(budgetUrl)).status()).toBe(404);
  });

  test('文件夹重命名、移动与递归删除（含子文件直链失效）', async ({ page, request }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await expect(win.getByTestId('file-manage-page')).toBeVisible();
    const panel = activePanel(win);

    // 新建父文件夹，再在其下新建子文件夹（新建位置跟随当前选中文件夹）
    await panel.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('父夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(folderNode(panel, '父夹')).toBeVisible();
    await panel.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('子夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(folderNode(panel, '子夹')).toBeVisible();
    await expect(panel.getByTestId('file-breadcrumb')).toContainText('父夹');
    await expect(panel.getByTestId('file-breadcrumb')).toContainText('子夹');

    // 子夹中上传文件，并记录其免登录直链
    await panel
      .getByTestId('file-upload-input')
      .setInputFiles([{ name: 'child.txt', mimeType: 'text/plain', buffer: Buffer.from('nested') }]);
    await expect(toastOf(page, '已上传 1 个文件')).toBeVisible();
    const token = await adminToken(request);
    const listed = await apiGetList<{ id: number; name: string; url: string }>(
      request,
      token,
      '/api/files?keyword=child',
    );
    expect(listed).toHaveLength(1);
    const childUrl = new URL(listed[0].url, new URL(page.url()).origin).toString();
    expect((await request.get(childUrl)).status()).toBe(200);

    // 重命名子文件夹
    await panel.getByTestId('file-folder-rename-btn').click();
    await page.getByTestId('file-folder-name-input').fill('子夹2');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已重命名')).toBeVisible();
    await expect(folderNode(panel, '子夹2')).toBeVisible();
    await expect(folderNode(panel, '子夹')).toHaveCount(0);

    // 移动到根目录 → 面包屑只剩自身；再移回父夹 → 面包屑恢复父子层级
    await panel.getByTestId('file-folder-move-btn').click();
    await pickSelectOption(page, 'file-folder-move-select', '根目录');
    await page.getByTestId('file-folder-move-submit').click();
    await expect(toastOf(page, '文件夹已移动')).toBeVisible();
    await expect(panel.getByTestId('file-breadcrumb')).toHaveText(/^\s*子夹2\s*$/);
    await panel.getByTestId('file-folder-move-btn').click();
    await pickSelectOption(page, 'file-folder-move-select', '父夹');
    await page.getByTestId('file-folder-move-submit').click();
    await expect(toastOf(page, '文件夹已移动')).toBeVisible();
    await expect(panel.getByTestId('file-breadcrumb')).toContainText('父夹');
    await expect(panel.getByTestId('file-breadcrumb')).toContainText('子夹2');

    // 删除非空父文件夹：子树与其中文件一并删除，文件直链失效
    await folderNode(panel, '父夹').click();
    await panel.getByTestId('file-folder-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toastOf(page, '文件夹已删除')).toBeVisible();
    await expect(folderNode(panel, '父夹')).toHaveCount(0);
    await expect(folderNode(panel, '子夹2')).toHaveCount(0);
    expect((await request.get(childUrl)).status()).toBe(404);
  });

  test('页内固定双页签：两个不可关闭页签各为独立实例，一侧重命名/移动/删除后另一侧切回刷新', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await expect(win.getByTestId('file-manage-page')).toBeVisible();

    // 固定 2 个不可关闭页签，无新增/关闭按钮；默认激活页签 1「文件管理」，无关闭图标
    const tabBar = win.getByTestId('file-page-tabs');
    await expect(tabBar.locator('.app-window-tab')).toHaveCount(2);
    await expect(tabBar.locator('.app-window-tab-close')).toHaveCount(0);
    const tab1 = win.getByTestId('file-page-tab-manage');
    const tab2 = win.getByTestId('file-page-tab-explorer');
    await expect(tab1).toContainText('文件管理');
    await expect(tab2).toContainText('资源管理器');
    await expect(tab1).toHaveAttribute('data-active', 'true');
    await expect(tab2).toHaveAttribute('data-active', 'false');
    const panel1 = tabPanel(win, 'manage');
    const panel2 = tabPanel(win, 'explorer');
    await expect(panel1).toHaveAttribute('data-active', 'true');
    // 两个页签默认都在根目录（「系统文件」只读归档根）
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('系统文件');

    // 页签 1 新建文件夹并上传文件
    await panel1.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('双签夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('双签夹');
    await panel1
      .getByTestId('file-upload-input')
      .setInputFiles([{ name: '双签文件.txt', mimeType: 'text/plain', buffer: Buffer.from('dual-tab') }]);
    await expect(toastOf(page, '已上传 1 个文件')).toBeVisible();
    await expect(panel1.locator('.el-table__row', { hasText: '双签文件.txt' })).toBeVisible();

    // 切到页签 2：独立实例仍在根目录，但文件夹树已刷新出页签 1 新建的文件夹
    await tab2.click();
    await expect(tab2).toHaveAttribute('data-active', 'true');
    await expect(panel2).toHaveAttribute('data-active', 'true');
    await expect(panel2.getByTestId('file-breadcrumb')).toContainText('系统文件');
    await expect(folderNode(panel2, '双签夹')).toBeVisible();
    // 页签 2 在根级新建目标夹（创建后自动选中），再选 双签夹
    await panel2.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('目标夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(panel2.getByTestId('file-breadcrumb')).toContainText('目标夹');
    await folderNode(panel2, '双签夹').click();
    await expect(panel2.locator('.el-table__row', { hasText: '双签文件.txt' })).toBeVisible();

    // 切回页签 1：仍保持自己的选中目录与列表状态
    await tab1.click();
    await expect(activePanel(win)).toHaveAttribute('data-tab-id', 'manage');
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('双签夹');
    await expect(panel1.locator('.el-table__row', { hasText: '双签文件.txt' })).toBeVisible();

    // 页签 2 重命名文件 → 页签 1 切回刷新后看到新名称
    await tab2.click();
    const row2 = panel2.locator('.el-table__row', { hasText: '双签文件.txt' });
    await row2.getByTestId('file-rename-btn').click();
    await page.getByTestId('file-rename-input').fill('改名文件.txt');
    await page.getByTestId('file-rename-submit').click();
    await expect(toastOf(page, '文件已重命名')).toBeVisible();
    await expect(panel2.locator('.el-table__row', { hasText: '改名文件.txt' })).toBeVisible();
    await tab1.click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(1);
    await expect(panel1.locator('.el-table__row', { hasText: '改名文件.txt' })).toBeVisible();
    await expect(panel1.locator('.el-table__row', { hasText: '双签文件.txt' })).toHaveCount(0);

    // 页签 2 移动文件到 目标夹 → 页签 1 切回刷新后 双签夹 为空
    await tab2.click();
    await panel2.locator('.el-table__row', { hasText: '改名文件.txt' }).getByTestId('file-move-btn').click();
    await pickSelectOption(page, 'file-move-select', '目标夹');
    await page.getByTestId('file-move-submit').click();
    await expect(toastOf(page, '文件已移动')).toBeVisible();
    await expect(panel2.locator('.el-table__row')).toHaveCount(0);
    await tab1.click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(0);

    // 页签 1 选中 目标夹 可见文件；页签 2 在 目标夹 删除文件 → 页签 1 切回刷新后为空
    await folderNode(panel1, '目标夹').click();
    await expect(panel1.locator('.el-table__row', { hasText: '改名文件.txt' })).toBeVisible();
    await tab2.click();
    await folderNode(panel2, '目标夹').click();
    const movedRow = panel2.locator('.el-table__row', { hasText: '改名文件.txt' });
    await expect(movedRow).toBeVisible();
    await movedRow.getByTestId('file-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toastOf(page, '文件已删除')).toBeVisible();
    await expect(panel2.locator('.el-table__row')).toHaveCount(0);
    await tab1.click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(0);
  });

  test('全局搜索：跨文件夹按文件名匹配并展示所在文件夹路径，支持分页与既有操作，两个页签均可用', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    const panel1 = tabPanel(win, 'manage');
    const panel2 = tabPanel(win, 'explorer');
    const tab1 = win.getByTestId('file-page-tab-manage');
    const tab2 = win.getByTestId('file-page-tab-explorer');

    // 夹具：项目夹/报告甲.txt、项目夹/子夹/报告乙.txt、报销夹/无关.txt
    await panel1.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('项目夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('项目夹');
    await panel1
      .getByTestId('file-upload-input')
      .setInputFiles([{ name: '报告甲.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }]);
    await expect(toastOf(page, '已上传 1 个文件')).toBeVisible();
    await expect(panel1.locator('.el-table__row', { hasText: '报告甲.txt' })).toBeVisible();
    await panel1.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('子夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('子夹');
    await panel1
      .getByTestId('file-upload-input')
      .setInputFiles([{ name: '报告乙.txt', mimeType: 'text/plain', buffer: Buffer.from('b') }]);
    await expect(toastOf(page, '已上传 1 个文件')).toBeVisible();
    await expect(panel1.locator('.el-table__row', { hasText: '报告乙.txt' })).toBeVisible();
    await folderNode(panel1, '系统文件').click();
    await panel1.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('报销夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('报销夹');
    await panel1
      .getByTestId('file-upload-input')
      .setInputFiles([{ name: '无关.txt', mimeType: 'text/plain', buffer: Buffer.from('c') }]);
    await expect(toastOf(page, '已上传 1 个文件')).toBeVisible();

    // 当前选中归档根（不含匹配文件），全局搜索跨文件夹命中并展示所在文件夹路径
    await folderNode(panel1, '系统文件').click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(0);
    await panel1.getByTestId('file-search-input').fill('报告');
    await panel1.getByTestId('file-global-search-btn').click();
    await expect(panel1.getByTestId('file-global-search-banner')).toContainText('报告');
    await expect(panel1.locator('.el-table__row')).toHaveCount(2);
    await expect(panel1.locator('.file-total')).toContainText('共 2 个文件');
    const rowA = panel1.locator('.el-table__row', { hasText: '报告甲.txt' });
    await expect(rowA.getByTestId('file-folder-path')).toContainText('项目夹');
    const rowB = panel1.locator('.el-table__row', { hasText: '报告乙.txt' });
    await expect(rowB.getByTestId('file-folder-path')).toContainText('项目夹 / 子夹');
    await expect(panel1.locator('.el-table__row', { hasText: '无关.txt' })).toHaveCount(0);

    // 既有操作：全局搜索结果中重命名后仍保持在全局搜索并刷新结果
    await rowA.getByTestId('file-rename-btn').click();
    await page.getByTestId('file-rename-input').fill('报告甲-改.txt');
    await page.getByTestId('file-rename-submit').click();
    await expect(toastOf(page, '文件已重命名')).toBeVisible();
    await expect(panel1.locator('.el-table__row', { hasText: '报告甲-改.txt' })).toBeVisible();
    await expect(panel1.getByTestId('file-global-search-banner')).toBeVisible();

    // 全局搜索结果中删除文件
    await panel1.locator('.el-table__row', { hasText: '报告甲-改.txt' }).getByTestId('file-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toastOf(page, '文件已删除')).toBeVisible();
    await expect(panel1.locator('.el-table__row')).toHaveCount(1);
    await expect(panel1.locator('.el-table__row', { hasText: '报告乙.txt' })).toBeVisible();

    // 重置退出全局搜索，回到当前文件夹列表
    await panel1.getByTestId('file-reset-btn').click();
    await expect(panel1.getByTestId('file-global-search-banner')).toHaveCount(0);
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('系统文件');

    // 分页：报销夹上传 11 个同关键词文件，全局搜索默认 10/页 跨页展示
    await folderNode(panel1, '报销夹').click();
    await panel1.getByTestId('file-upload-input').setInputFiles(
      Array.from({ length: 11 }, (_, index) => ({
        name: `批量-${String(index + 1).padStart(2, '0')}.txt`,
        mimeType: 'text/plain',
        buffer: Buffer.from(`batch-${index}`),
      })),
    );
    await expect(toastOf(page, '已上传 11 个文件')).toBeVisible();
    await panel1.getByTestId('file-search-input').fill('批量');
    await panel1.getByTestId('file-global-search-btn').click();
    await expect(panel1.getByTestId('file-global-search-banner')).toBeVisible();
    await expect(panel1.locator('.el-table__row')).toHaveCount(10);
    await expect(panel1.locator('.file-total')).toContainText('共 11 个文件');
    await panel1.locator('.el-pager li').filter({ hasText: /^2$/ }).click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(1);
    await expect(panel1.locator('.el-table__row').getByTestId('file-folder-path')).toContainText('报销夹');
    await panel1.getByTestId('file-reset-btn').click();
    await expect(panel1.getByTestId('file-global-search-banner')).toHaveCount(0);
    await expect(panel1.locator('.el-table__row')).toHaveCount(10);

    // 页签 2 也可全局搜索，且不影响页签 1 各自的列表状态
    await tab2.click();
    await panel2.getByTestId('file-search-input').fill('报告');
    await panel2.getByTestId('file-global-search-btn').click();
    await expect(panel2.getByTestId('file-global-search-banner')).toContainText('报告');
    await expect(panel2.locator('.el-table__row')).toHaveCount(1);
    await expect(panel2.locator('.el-table__row', { hasText: '报告乙.txt' })).toBeVisible();
    await expect(panel2.locator('.el-table__row').getByTestId('file-folder-path')).toContainText('项目夹 / 子夹');
    await tab1.click();
    await expect(panel1.getByTestId('file-global-search-banner')).toHaveCount(0);
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('报销夹');
    await expect(panel1.locator('.el-table__row')).toHaveCount(10);
  });
});
