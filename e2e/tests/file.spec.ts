import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminToken, apiGetList, cleanupFileData, loginAsAdmin, openWindowByIcon, pickSelectOption } from '../helpers';

/** 用例后清理文件测试数据（软删全部文件并删除全部用户文件夹，归档根保留） */
test.afterEach(async ({ request }) => {
  await cleanupFileData(request);
});

function toast(page: Page, text: string) {
  return page.locator('.el-message').filter({ hasText: text }).last();
}

function folderNode(win: Locator, name: string) {
  return win.locator(`[data-testid="file-folder-node"][data-folder-name="${name}"]`);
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

    // 固定归档根可见且只读：选中「系统文件」时禁止上传并提示只读
    await expect(folderNode(win, '系统文件')).toBeVisible();
    await expect(folderNode(win, '业务文件')).toBeVisible();
    await folderNode(win, '系统文件').click();
    await expect(win.getByTestId('file-upload-btn')).toBeDisabled();
    await expect(win.getByTestId('file-readonly-hint')).toBeVisible();
    await expect(win.getByTestId('file-folder-rename-btn')).toHaveCount(0);

    // 新建用户文件夹（归档选中时创建在根级），创建后自动选中
    await win.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('项目资料');
    await page.getByTestId('file-folder-submit').click();
    await expect(toast(page, '文件夹已创建')).toBeVisible();
    await expect(folderNode(win, '项目资料')).toBeVisible();
    await expect(win.getByTestId('file-breadcrumb')).toContainText('项目资料');
    await expect(win.getByTestId('file-upload-btn')).toBeEnabled();

    // 多选上传：两个文件落在用户文件夹，列表展示名称/大小/类型/来源/上传人/时间
    await win.getByTestId('file-upload-input').setInputFiles([
      { name: '计划.txt', mimeType: 'text/plain', buffer: Buffer.from('plan-content') },
      { name: '预算.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2') },
    ]);
    await expect(toast(page, '已上传 2 个文件')).toBeVisible();
    const planRow = win.locator('.el-table__row', { hasText: '计划.txt' });
    const budgetRow = win.locator('.el-table__row', { hasText: '预算.csv' });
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
    await expect(toast(page, '访问地址已复制')).toBeVisible();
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
    await expect(toast(page, '文件已重命名')).toBeVisible();
    await expect(win.locator('.el-table__row', { hasText: '计划2026.txt' })).toBeVisible();

    // 关键词搜索/重置（当前文件夹内）
    await win.getByTestId('file-search-input').fill('预算');
    await win.getByTestId('file-search-btn').click();
    await expect(win.locator('.el-table__row')).toHaveCount(1);
    await expect(win.locator('.el-table__row', { hasText: '预算.csv' })).toBeVisible();
    await win.getByTestId('file-reset-btn').click();
    await expect(win.locator('.el-table__row')).toHaveCount(2);

    // 新建目标文件夹（创建后自动选中），再回到项目资料移动 预算.csv 过去
    await win.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('目标夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toast(page, '文件夹已创建')).toBeVisible();
    await expect(folderNode(win, '目标夹')).toBeVisible();
    await folderNode(win, '项目资料').click();
    await expect(win.locator('.el-table__row')).toHaveCount(2);
    await win.locator('.el-table__row', { hasText: '预算.csv' }).getByTestId('file-move-btn').click();
    await pickSelectOption(page, 'file-move-select', '目标夹');
    await page.getByTestId('file-move-submit').click();
    await expect(toast(page, '文件已移动')).toBeVisible();
    await expect(win.locator('.el-table__row')).toHaveCount(1);

    // 目标夹中可见 预算.csv；记录直链后删除文件：列表移除且直链立即 404
    await folderNode(win, '目标夹').click();
    const movedRow = win.locator('.el-table__row', { hasText: '预算.csv' });
    await expect(movedRow).toBeVisible();
    await movedRow.getByTestId('file-copy-btn').click();
    await expect(toast(page, '访问地址已复制')).toBeVisible();
    const budgetUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(budgetUrl.startsWith(`${origin}/files/`)).toBeTruthy();
    expect((await request.get(budgetUrl)).status()).toBe(200);
    await movedRow.getByTestId('file-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toast(page, '文件已删除')).toBeVisible();
    await expect(win.locator('.el-table__row')).toHaveCount(0);
    expect((await request.get(budgetUrl)).status()).toBe(404);
  });

  test('文件夹重命名、移动与递归删除（含子文件直链失效）', async ({ page, request }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await expect(win.getByTestId('file-manage-page')).toBeVisible();

    // 新建父文件夹，再在其下新建子文件夹（新建位置跟随当前选中文件夹）
    await win.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('父夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(folderNode(win, '父夹')).toBeVisible();
    await win.getByTestId('file-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('子夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(folderNode(win, '子夹')).toBeVisible();
    await expect(win.getByTestId('file-breadcrumb')).toContainText('父夹');
    await expect(win.getByTestId('file-breadcrumb')).toContainText('子夹');

    // 子夹中上传文件，并记录其免登录直链
    await win
      .getByTestId('file-upload-input')
      .setInputFiles([{ name: 'child.txt', mimeType: 'text/plain', buffer: Buffer.from('nested') }]);
    await expect(toast(page, '已上传 1 个文件')).toBeVisible();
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
    await win.getByTestId('file-folder-rename-btn').click();
    await page.getByTestId('file-folder-name-input').fill('子夹2');
    await page.getByTestId('file-folder-submit').click();
    await expect(toast(page, '文件夹已重命名')).toBeVisible();
    await expect(folderNode(win, '子夹2')).toBeVisible();
    await expect(folderNode(win, '子夹')).toHaveCount(0);

    // 移动到根目录 → 面包屑只剩自身；再移回父夹 → 面包屑恢复父子层级
    await win.getByTestId('file-folder-move-btn').click();
    await pickSelectOption(page, 'file-folder-move-select', '根目录');
    await page.getByTestId('file-folder-move-submit').click();
    await expect(toast(page, '文件夹已移动')).toBeVisible();
    await expect(win.getByTestId('file-breadcrumb')).toHaveText(/^\s*子夹2\s*$/);
    await win.getByTestId('file-folder-move-btn').click();
    await pickSelectOption(page, 'file-folder-move-select', '父夹');
    await page.getByTestId('file-folder-move-submit').click();
    await expect(toast(page, '文件夹已移动')).toBeVisible();
    await expect(win.getByTestId('file-breadcrumb')).toContainText('父夹');
    await expect(win.getByTestId('file-breadcrumb')).toContainText('子夹2');

    // 删除非空父文件夹：子树与其中文件一并删除，文件直链失效
    await folderNode(win, '父夹').click();
    await win.getByTestId('file-folder-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toast(page, '文件夹已删除')).toBeVisible();
    await expect(folderNode(win, '父夹')).toHaveCount(0);
    await expect(folderNode(win, '子夹2')).toHaveCount(0);
    expect((await request.get(childUrl)).status()).toBe(404);
  });
});
