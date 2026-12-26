import { expect, test, type APIRequestContext, type Locator } from '@playwright/test';
import {
  adminToken,
  apiGetList,
  apiPost,
  cleanupFileData,
  loginAsAdmin,
  openWindowByIcon,
  pickPageSize,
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

function explorerFolder(panel: Locator, name: string) {
  return panel.locator(`[data-testid="explorer-folder-item"][data-folder-name="${name}"]`);
}

function explorerFile(panel: Locator, name: string) {
  return panel.locator(`[data-testid="explorer-file-item"][data-file-name="${name}"]`);
}

function explorerCrumb(panel: Locator, folderId: number | 'root') {
  return panel.locator(`[data-testid="explorer-crumb"][data-folder-id="${folderId}"]`);
}

interface FolderFixture {
  id: number;
  name: string;
  parentId: number | null;
  kind: string;
  readonly: boolean;
}

interface FileFixture {
  id: number;
  name: string;
  url: string;
}

/** 夹具：经 API 创建用户文件夹（parentId 为空表示根级） */
async function createFolderApi(
  request: APIRequestContext,
  token: string,
  name: string,
  parentId: number | null = null,
): Promise<FolderFixture> {
  return (await apiPost(request, token, '/api/files/folders', { name, parentId })) as FolderFixture;
}

/** 夹具：经 API 向用户文件夹上传单个文件 */
async function uploadFileApi(
  request: APIRequestContext,
  token: string,
  folderId: number,
  name: string,
  mimeType: string,
  content: string | Buffer,
): Promise<FileFixture> {
  const res = await request.post('/api/files/upload', {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      source: 'file',
      folderId: String(folderId),
      files: { name, mimeType, buffer: Buffer.isBuffer(content) ? content : Buffer.from(content) },
    },
  });
  expect(res.ok(), `upload ${name}`).toBeTruthy();
  return ((await res.json()).data as FileFixture[])[0];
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
    // 页签 1 默认在根目录（「系统文件」只读归档根）；页签 2 默认在资源管理器虚拟根
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('系统文件');

    // 页签 1 新建文件夹并上传文件（归档根选中时创建在根级）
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

    // 切到页签 2：独立实例仍在根目录，但网格已刷新出页签 1 新建的文件夹
    await tab2.click();
    await expect(tab2).toHaveAttribute('data-active', 'true');
    await expect(panel2).toHaveAttribute('data-active', 'true');
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('根目录');
    await expect(explorerFolder(panel2, '双签夹')).toBeVisible();
    // 页签 2 在根级新建目标夹（留在根目录并选中新文件夹），再双击进入 双签夹
    await panel2.getByTestId('explorer-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('目标夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(explorerFolder(panel2, '目标夹')).toHaveAttribute('data-selected', 'true');
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('根目录');
    await explorerFolder(panel2, '双签夹').dblclick();
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('双签夹');
    await expect(explorerFile(panel2, '双签文件.txt')).toBeVisible();

    // 切回页签 1：仍保持自己的选中目录与列表状态
    await tab1.click();
    await expect(activePanel(win)).toHaveAttribute('data-tab-id', 'manage');
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('双签夹');
    await expect(panel1.locator('.el-table__row', { hasText: '双签文件.txt' })).toBeVisible();

    // 页签 2 选中文件后重命名 → 页签 1 切回刷新后看到新名称
    await tab2.click();
    await explorerFile(panel2, '双签文件.txt').click();
    await panel2.getByTestId('explorer-rename-btn').click();
    await page.getByTestId('file-rename-input').fill('改名文件.txt');
    await page.getByTestId('file-rename-submit').click();
    await expect(toastOf(page, '文件已重命名')).toBeVisible();
    await expect(explorerFile(panel2, '改名文件.txt')).toBeVisible();
    await tab1.click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(1);
    await expect(panel1.locator('.el-table__row', { hasText: '改名文件.txt' })).toBeVisible();
    await expect(panel1.locator('.el-table__row', { hasText: '双签文件.txt' })).toHaveCount(0);

    // 页签 2 移动文件到 目标夹 → 页签 1 切回刷新后 双签夹 为空
    await tab2.click();
    await explorerFile(panel2, '改名文件.txt').click();
    await panel2.getByTestId('explorer-move-btn').click();
    await pickSelectOption(page, 'file-move-select', '目标夹');
    await page.getByTestId('file-move-submit').click();
    await expect(toastOf(page, '文件已移动')).toBeVisible();
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(0);
    await tab1.click();
    await expect(panel1.locator('.el-table__row')).toHaveCount(0);

    // 页签 1 选中 目标夹 可见文件；页签 2 在 目标夹 选中文件并删除 → 页签 1 切回刷新后为空
    await folderNode(panel1, '目标夹').click();
    await expect(panel1.locator('.el-table__row', { hasText: '改名文件.txt' })).toBeVisible();
    await tab2.click();
    await folderNode(panel2, '目标夹').click();
    await expect(explorerFile(panel2, '改名文件.txt')).toBeVisible();
    await explorerFile(panel2, '改名文件.txt').click();
    await panel2.getByTestId('explorer-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toastOf(page, '文件已删除')).toBeVisible();
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(0);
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

    // 页签 2（资源管理器）也可全局搜索，结果以图标网格展示所在文件夹路径，且不影响页签 1 各自的列表状态
    await tab2.click();
    await panel2.getByTestId('explorer-search-input').fill('报告');
    await panel2.getByTestId('explorer-search-btn').click();
    await expect(panel2.getByTestId('explorer-search-banner')).toContainText('报告');
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(1);
    await expect(explorerFile(panel2, '报告乙.txt')).toBeVisible();
    await expect(panel2.getByTestId('explorer-file-path')).toContainText('项目夹 / 子夹');
    await panel2.getByTestId('explorer-search-exit-btn').click();
    await expect(panel2.getByTestId('explorer-search-banner')).toHaveCount(0);
    // 资源管理器全局搜索默认 50/页（11 个文件同页展示），切换为 10 条/页后切页仍展示所在文件夹路径
    await panel2.getByTestId('explorer-search-input').fill('批量');
    await panel2.getByTestId('explorer-search-btn').click();
    await expect(panel2.getByTestId('explorer-search-banner')).toContainText('批量');
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(11);
    await expect(panel2.getByTestId('explorer-total')).toContainText('共 11 个文件');
    await pickPageSize(page, panel2.getByTestId('explorer-pagination'), 10);
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(10);
    await panel2.getByTestId('explorer-pagination').locator('.el-pager li').filter({ hasText: /^2$/ }).click();
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(1);
    await expect(panel2.getByTestId('explorer-file-path')).toContainText('报销夹');
    await panel2.getByTestId('explorer-search-exit-btn').click();
    await expect(panel2.getByTestId('explorer-search-banner')).toHaveCount(0);
    await tab1.click();
    await expect(panel1.getByTestId('file-global-search-banner')).toHaveCount(0);
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('报销夹');
    await expect(panel1.locator('.el-table__row')).toHaveCount(10);
  });

  test('资源管理器页签：大图标网格文件夹优先、双击进入、后退/前进/上一级/面包屑与左侧导航', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const folder = await createFolderApi(request, token, '资料夹');
    const sub = await createFolderApi(request, token, '子夹', folder.id);
    await createFolderApi(request, token, '旁边夹');
    await uploadFileApi(request, token, folder.id, '笔记.txt', 'text/plain', 'notes');
    await uploadFileApi(request, token, folder.id, '照片.png', 'image/png', 'png-bytes');

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    const tab1 = win.getByTestId('file-page-tab-manage');
    const tab2 = win.getByTestId('file-page-tab-explorer');
    const panel1 = tabPanel(win, 'manage');
    const panel2 = tabPanel(win, 'explorer');

    // 页签 1 默认停在归档根（系统文件）；页签 2 独立默认在虚拟根「根目录」
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('系统文件');
    await tab2.click();
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('根目录');
    await expect(explorerCrumb(panel2, 'root')).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-back-btn')).toBeDisabled();
    await expect(panel2.getByTestId('explorer-forward-btn')).toBeDisabled();
    await expect(panel2.getByTestId('explorer-up-btn')).toBeDisabled();

    // 根目录网格只展示顶级文件夹（归档根 + 根级用户文件夹），不直接展示文件
    await expect(explorerFolder(panel2, '系统文件')).toBeVisible();
    await expect(explorerFolder(panel2, '业务文件')).toBeVisible();
    await expect(explorerFolder(panel2, '资料夹')).toBeVisible();
    await expect(explorerFolder(panel2, '旁边夹')).toBeVisible();
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(0);
    await expect(panel2.getByTestId('explorer-total')).toContainText('共 4 个文件夹，0 个文件');

    // 双击文件夹进入：文件夹优先于文件，文件按类型图标展示（名称在下）
    await explorerFolder(panel2, '资料夹').dblclick();
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('根目录');
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-back-btn')).toBeEnabled();
    await expect(panel2.getByTestId('explorer-forward-btn')).toBeDisabled();
    await expect(panel2.getByTestId('explorer-up-btn')).toBeEnabled();
    await expect(panel2.getByTestId('explorer-folder-item')).toHaveCount(1);
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(2);
    const names = await panel2.getByTestId('explorer-item-name').allTextContents();
    expect(names[0]).toBe('子夹');
    expect(names.slice(1).sort()).toEqual(['照片.png', '笔记.txt'].sort());
    await expect(explorerFile(panel2, '照片.png')).toHaveAttribute('data-file-icon', 'image');
    // 非真实图片字节加载失败后回退为原类型图标（保留 data-file-icon="image"）
    await expect.poll(() => explorerFile(panel2, '照片.png').getByTestId('explorer-image-thumb').count()).toBe(0);
    await expect(explorerFile(panel2, '笔记.txt')).toHaveAttribute('data-file-icon', 'txt');

    // 双击子文件夹进入：面包屑逐级累加，空目录显示空态
    await explorerFolder(panel2, '子夹').dblclick();
    await expect(explorerCrumb(panel2, sub.id)).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('资料夹');
    await expect(panel2.getByTestId('explorer-breadcrumb')).toContainText('子夹');
    await expect(panel2.getByTestId('explorer-empty')).toBeVisible();

    // 后退 → 资料夹；前进 → 子夹
    await panel2.getByTestId('explorer-back-btn').click();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(2);
    await expect(panel2.getByTestId('explorer-forward-btn')).toBeEnabled();
    await panel2.getByTestId('explorer-forward-btn').click();
    await expect(explorerCrumb(panel2, sub.id)).toHaveAttribute('aria-current', 'true');

    // 上一级 → 资料夹 → 根目录（上一级置灰；新导航截断前进历史）
    await panel2.getByTestId('explorer-up-btn').click();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-forward-btn')).toBeDisabled();
    await panel2.getByTestId('explorer-up-btn').click();
    await expect(explorerCrumb(panel2, 'root')).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-up-btn')).toBeDisabled();

    // 面包屑可点击跳转：进入 资料夹 后点「根目录」面包屑回到根
    await explorerFolder(panel2, '资料夹').dblclick();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(explorerCrumb(panel2, 'root')).not.toHaveAttribute('aria-current', 'true');
    await explorerCrumb(panel2, 'root').click();
    await expect(explorerCrumb(panel2, 'root')).toHaveAttribute('aria-current', 'true');
    await expect(explorerFolder(panel2, '资料夹')).toBeVisible();

    // 左侧导航窗格：点击文件夹树节点与「根目录」节点切换当前目录
    await folderNode(panel2, '资料夹').click();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(explorerFile(panel2, '笔记.txt')).toBeVisible();
    await panel2.getByTestId('explorer-root-node').click();
    await expect(explorerCrumb(panel2, 'root')).toHaveAttribute('aria-current', 'true');

    // 两页签目录独立：切到页签 1 仍在系统文件，切回页签 2 保持自己的目录
    await explorerFolder(panel2, '资料夹').dblclick();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await tab1.click();
    await expect(panel1.getByTestId('file-breadcrumb')).toContainText('系统文件');
    await tab2.click();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(explorerFile(panel2, '笔记.txt')).toBeVisible();
  });

  test('文件类型图标：列表与资源管理器按 mime/扩展名渲染彩色折角纸图标，文件夹为扁平双色文件夹', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const folder = await createFolderApi(request, token, '图标检验夹');
    await createFolderApi(request, token, '子夹', folder.id);
    // [文件名, mime, 期望图标种类]
    const cases: Array<[string, string, string]> = [
      ['规程.pdf', 'application/pdf', 'pdf'],
      ['汇报.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word'],
      ['台账.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'excel'],
      ['演示.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'ppt'],
      ['记录.txt', 'text/plain', 'txt'],
      ['归档.zip', 'application/zip', 'zip'],
      ['配置.ts', 'text/plain', 'code'],
      ['提示音.mp3', 'audio/mpeg', 'audio'],
      ['培训.mp4', 'video/mp4', 'video'],
      ['固件.bin', 'application/octet-stream', 'unknown'],
    ];
    for (const [name, mime] of cases) {
      await uploadFileApi(request, token, folder.id, name, mime, 'icon-check');
    }

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await expect(win.getByTestId('file-manage-page')).toBeVisible();
    const panel1 = tabPanel(win, 'manage');
    const panel2 = tabPanel(win, 'explorer');

    // 列表页签：选中用户文件夹，名称列按类型渲染折角纸图标（data-file-kind）
    await folderNode(panel1, '图标检验夹').click();
    const table = panel1.getByTestId('file-table');
    await expect(table.locator('.el-table__body tbody tr')).toHaveCount(cases.length);
    for (const [name, , kind] of cases) {
      const row = table.locator('.el-table__body tbody tr').filter({ hasText: name });
      await expect(row.getByTestId('file-type-icon')).toHaveAttribute('data-file-kind', kind);
    }
    // 折角纸为内联 SVG（彩色底板 + 白色图形/缩写）
    await expect(
      table
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '规程.pdf' })
        .getByTestId('file-type-icon')
        .locator('svg'),
    ).toBeVisible();

    // 资源管理器页签：进入文件夹，文件 data-file-icon 与折角纸图标，文件夹为双色扁平文件夹
    await win.getByTestId('file-page-tab-explorer').click();
    await explorerFolder(panel2, '图标检验夹').dblclick();
    await expect(explorerCrumb(panel2, folder.id)).toHaveAttribute('aria-current', 'true');
    await expect(panel2.getByTestId('explorer-file-item')).toHaveCount(cases.length);
    for (const [name, , kind] of cases) {
      await expect(explorerFile(panel2, name)).toHaveAttribute('data-file-icon', kind);
    }
    // 子文件夹图标为扁平双色文件夹（data-file-kind=folder，内联 SVG）
    const subFolder = explorerFolder(panel2, '子夹');
    await expect(subFolder.getByTestId('file-type-icon')).toHaveAttribute('data-file-kind', 'folder');
    await expect(subFolder.getByTestId('file-type-icon').locator('svg')).toBeVisible();
    // 非图片文件渲染折角纸 SVG；图片字节非法时缩略图加载失败回退为 image 折角纸图标
    await expect(explorerFile(panel2, '记录.txt').getByTestId('file-type-icon').locator('svg')).toBeVisible();
    await expect(explorerFile(panel2, '固件.bin').getByTestId('file-type-icon')).toHaveAttribute(
      'data-file-kind',
      'unknown',
    );
  });

  test('资源管理器页签：排序菜单（名称/修改日期/大小）文件夹始终优先，全局搜索结果同样按排序展示', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const folder = await createFolderApi(request, token, '排序夹');
    await createFolderApi(request, token, '乙夹', folder.id);
    await createFolderApi(request, token, '甲夹', folder.id);
    await uploadFileApi(request, token, folder.id, 'b.txt', 'text/plain', '0123456789');
    await uploadFileApi(request, token, folder.id, 'c.txt', 'text/plain', '012345678901234567890123456789');
    await uploadFileApi(request, token, folder.id, 'a.txt', 'text/plain', '01234567890123456789');

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    const panel = tabPanel(win, 'explorer');
    await win.getByTestId('file-page-tab-explorer').click();

    const itemNames = () => panel.getByTestId('explorer-item-name').allTextContents();
    const sortButton = panel.getByTestId('explorer-sort-btn');

    // 进入排序夹：默认按修改日期（最新上传在前），文件夹保持树顺序且始终优先
    await folderNode(panel, '排序夹').click();
    await expect(explorerFile(panel, 'a.txt')).toBeVisible();
    await expect(sortButton).toContainText('修改日期');
    expect(await itemNames()).toEqual(['乙夹', '甲夹', 'a.txt', 'c.txt', 'b.txt']);

    // 按名称：文件夹与文件均按名称升序（中文按拼音），文件夹仍优先
    await sortButton.click();
    await page.getByTestId('explorer-sort-name').click();
    await expect(sortButton).toContainText('名称');
    await expect.poll(itemNames).toEqual(['甲夹', '乙夹', 'a.txt', 'b.txt', 'c.txt']);

    // 按大小：文件夹保持树顺序，文件按大小降序
    await sortButton.click();
    await page.getByTestId('explorer-sort-size').click();
    await expect(sortButton).toContainText('大小');
    await expect.poll(itemNames).toEqual(['乙夹', '甲夹', 'c.txt', 'a.txt', 'b.txt']);

    // 按修改日期：最新上传在前
    await sortButton.click();
    await page.getByTestId('explorer-sort-date').click();
    await expect(sortButton).toContainText('修改日期');
    await expect.poll(itemNames).toEqual(['乙夹', '甲夹', 'a.txt', 'c.txt', 'b.txt']);

    // 全局搜索结果沿用当前排序（名称升序）
    await sortButton.click();
    await page.getByTestId('explorer-sort-name').click();
    await expect(sortButton).toContainText('名称');
    await panel.getByTestId('explorer-search-input').fill('txt');
    await panel.getByTestId('explorer-search-btn').click();
    await expect(panel.getByTestId('explorer-search-banner')).toBeVisible();
    await expect.poll(itemNames).toEqual(['a.txt', 'b.txt', 'c.txt']);

    // 退出搜索回到当前文件夹，排序保持
    await panel.getByTestId('explorer-search-exit-btn').click();
    await expect.poll(itemNames).toEqual(['甲夹', '乙夹', 'a.txt', 'b.txt', 'c.txt']);
  });

  test('资源管理器页签：右键菜单与工具栏操作（新建文件夹、上传、重命名、移动、复制访问地址、下载、删除）', async ({
    page,
    context,
    request,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await win.getByTestId('file-page-tab-explorer').click();
    const panel = tabPanel(win, 'explorer');
    const origin = new URL(page.url()).origin;
    const ctxMenu = page.getByTestId('explorer-context-menu');
    const content = panel.getByTestId('explorer-content');

    async function rightClickBlank(): Promise<void> {
      const rect = await content.boundingBox();
      expect(rect).toBeTruthy();
      await page.mouse.click(rect!.x + rect!.width - 16, rect!.y + rect!.height - 16, { button: 'right' });
    }

    // 空白区域右键菜单：上传文件 / 新建文件夹 / 排序方式子菜单 / 刷新
    await expect(explorerFolder(panel, '系统文件')).toBeVisible();
    await rightClickBlank();
    await expect(ctxMenu).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-upload')).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-new-folder')).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-refresh')).toBeVisible();
    await ctxMenu.getByTestId('explorer-ctx-sort').click();
    await expect(ctxMenu.getByTestId('explorer-ctx-sort-menu')).toBeVisible();
    await ctxMenu.getByTestId('explorer-ctx-sort-name').click();
    await expect(panel.getByTestId('explorer-sort-btn')).toContainText('名称');
    await expect(ctxMenu).toHaveCount(0);

    // 右键「新建文件夹」创建根级文件夹「操作夹」（留在根目录并选中）
    await rightClickBlank();
    await page.getByTestId('explorer-ctx-new-folder').click();
    await page.getByTestId('file-folder-name-input').fill('操作夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(explorerFolder(panel, '操作夹')).toHaveAttribute('data-selected', 'true');

    // 双击进入 操作夹，工具栏上传多选文件
    await explorerFolder(panel, '操作夹').dblclick();
    await expect(panel.getByTestId('explorer-breadcrumb')).toContainText('操作夹');
    await panel.getByTestId('explorer-upload-input').setInputFiles([
      { name: '文档.txt', mimeType: 'text/plain', buffer: Buffer.from('doc-content') },
      { name: '照片.png', mimeType: 'image/png', buffer: Buffer.from('png-content') },
    ]);
    await expect(toastOf(page, '已上传 2 个文件')).toBeVisible();
    await expect(explorerFile(panel, '文档.txt')).toBeVisible();
    await expect(explorerFile(panel, '照片.png')).toBeVisible();

    // 工具栏：选中文件后可复制完整访问地址（origin + /files/<uuid>）并可直接访问
    await explorerFile(panel, '文档.txt').click();
    await expect(explorerFile(panel, '文档.txt')).toHaveAttribute('data-selected', 'true');
    await panel.getByTestId('explorer-copy-btn').click();
    await expect(toastOf(page, '访问地址已复制')).toBeVisible();
    const copiedUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedUrl.startsWith(`${origin}/files/`)).toBeTruthy();
    expect((await request.get(copiedUrl)).status()).toBe(200);

    // 右键文件：复制访问地址 / 下载 / 重命名 / 移动 / 删除
    await explorerFile(panel, '照片.png').click({ button: 'right' });
    await expect(ctxMenu).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-copy')).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-rename')).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-move')).toBeVisible();
    await expect(ctxMenu.getByTestId('explorer-ctx-delete')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await ctxMenu.getByTestId('explorer-ctx-download').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('照片.png');
    await expect(ctxMenu).toHaveCount(0);

    // 右键文件重命名
    await explorerFile(panel, '照片.png').click({ button: 'right' });
    await page.getByTestId('explorer-ctx-rename').click();
    await page.getByTestId('file-rename-input').fill('照片-改.png');
    await page.getByTestId('file-rename-submit').click();
    await expect(toastOf(page, '文件已重命名')).toBeVisible();
    await expect(explorerFile(panel, '照片-改.png')).toBeVisible();

    // 工具栏在当前用户文件夹下新建子文件夹，右键子文件夹重命名
    await panel.getByTestId('explorer-new-folder-btn').click();
    await page.getByTestId('file-folder-name-input').fill('子夹');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已创建')).toBeVisible();
    await expect(explorerFolder(panel, '子夹')).toHaveAttribute('data-selected', 'true');
    await explorerFolder(panel, '子夹').click({ button: 'right' });
    await expect(page.getByTestId('explorer-ctx-open')).toBeVisible();
    await expect(page.getByTestId('explorer-ctx-upload')).toHaveCount(0);
    await page.getByTestId('explorer-ctx-rename').click();
    await page.getByTestId('file-folder-name-input').fill('子夹改');
    await page.getByTestId('file-folder-submit').click();
    await expect(toastOf(page, '文件夹已重命名')).toBeVisible();
    await expect(explorerFolder(panel, '子夹改')).toBeVisible();
    await expect(explorerFolder(panel, '子夹')).toHaveCount(0);

    // 右键子文件夹移动到根目录，再从根目录移回 操作夹（移动目标不含自身；网格与面包屑同步刷新）
    await explorerFolder(panel, '子夹改').click({ button: 'right' });
    await page.getByTestId('explorer-ctx-move').click();
    await pickSelectOption(page, 'file-folder-move-select', '根目录');
    await page.getByTestId('file-folder-move-submit').click();
    await expect(toastOf(page, '文件夹已移动')).toBeVisible();
    await expect(explorerFolder(panel, '子夹改')).toHaveCount(0);
    await panel.getByTestId('explorer-root-node').click();
    await expect(explorerFolder(panel, '子夹改')).toBeVisible();
    await explorerFolder(panel, '子夹改').click({ button: 'right' });
    await page.getByTestId('explorer-ctx-move').click();
    await pickSelectOption(page, 'file-folder-move-select', '操作夹');
    await page.getByTestId('file-folder-move-submit').click();
    await expect(toastOf(page, '文件夹已移动')).toBeVisible();
    await expect(explorerFolder(panel, '子夹改')).toHaveCount(0);
    await folderNode(panel, '操作夹').click();
    await expect(explorerFolder(panel, '子夹改')).toBeVisible();

    // 右键文件移动到 子夹改
    await explorerFile(panel, '文档.txt').click({ button: 'right' });
    await page.getByTestId('explorer-ctx-move').click();
    await pickSelectOption(page, 'file-move-select', '子夹改');
    await page.getByTestId('file-move-submit').click();
    await expect(toastOf(page, '文件已移动')).toBeVisible();
    await expect(panel.getByTestId('explorer-file-item')).toHaveCount(1);
    await explorerFolder(panel, '子夹改').dblclick();
    await expect(explorerFile(panel, '文档.txt')).toBeVisible();
    await panel.getByTestId('explorer-up-btn').click();
    await expect(explorerFolder(panel, '子夹改')).toBeVisible();

    // 右键文件夹删除（递归删除子文件夹与其中文件）
    await explorerFolder(panel, '子夹改').click({ button: 'right' });
    await page.getByTestId('explorer-ctx-delete').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(toastOf(page, '文件夹已删除')).toBeVisible();
    await expect(explorerFolder(panel, '子夹改')).toHaveCount(0);

    // 归档文件夹只读：右键菜单仅「打开」，进入后上传禁用并显示只读提示，空白右键上传为禁用态
    await panel.getByTestId('explorer-root-node').click();
    await explorerFolder(panel, '系统文件').click({ button: 'right' });
    await expect(page.getByTestId('explorer-ctx-open')).toBeVisible();
    await expect(page.getByTestId('explorer-ctx-rename')).toHaveCount(0);
    await expect(page.getByTestId('explorer-ctx-move')).toHaveCount(0);
    await expect(page.getByTestId('explorer-ctx-delete')).toHaveCount(0);
    await page.getByTestId('explorer-ctx-open').click();
    await expect(panel.getByTestId('explorer-breadcrumb')).toContainText('系统文件');
    await expect(panel.getByTestId('explorer-readonly-hint')).toBeVisible();
    await expect(panel.getByTestId('explorer-upload-btn')).toBeDisabled();
    await rightClickBlank();
    await expect(page.getByTestId('explorer-ctx-upload')).toHaveClass(/is-disabled/);
    await page.getByTestId('explorer-ctx-upload').click();
    await expect(toastOf(page, '归档文件夹只读，请选择或新建用户文件夹后上传')).toBeVisible();
  });

  test('资源管理器默认分页 50（文件管理仍 10）、图片缩略图加载与右键大图预览', async ({ page, request }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const folder = await createFolderApi(request, token, '图库夹');
    // 1x1 真实有效 PNG（红色像素）
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await uploadFileApi(request, token, folder.id, '预览甲.png', 'image/png', pngBuffer);
    await uploadFileApi(request, token, folder.id, '预览乙.png', 'image/png', pngBuffer);
    await uploadFileApi(request, token, folder.id, '说明.txt', 'text/plain', 'not an image');

    const explorerInitialRequest = page.waitForRequest((req) => {
      const url = new URL(req.url());
      return url.pathname === '/api/files' && url.searchParams.get('folderId') === 'root';
    });
    const manageInitialRequest = page.waitForRequest((req) => {
      const url = new URL(req.url());
      return (
        url.pathname === '/api/files' &&
        url.searchParams.get('folderId') !== null &&
        url.searchParams.get('folderId') !== 'root'
      );
    });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    const [explorerReq, manageReq] = await Promise.all([explorerInitialRequest, manageInitialRequest]);
    expect(new URL(explorerReq.url()).searchParams.get('pageSize')).toBe('50');
    expect(new URL(manageReq.url()).searchParams.get('pageSize')).toBe('10');

    const panel1 = tabPanel(win, 'manage');
    const panel2 = tabPanel(win, 'explorer');
    await expect(panel1.getByTestId('file-pagination').locator('.el-pagination__sizes')).toContainText('10');
    await win.getByTestId('file-page-tab-explorer').click();
    await expect(panel2.getByTestId('explorer-pagination').locator('.el-pagination__sizes')).toContainText('50');

    await folderNode(panel2, '图库夹').click();
    const itemA = explorerFile(panel2, '预览甲.png');
    const itemB = explorerFile(panel2, '预览乙.png');
    const thumbA = itemA.getByTestId('explorer-image-thumb');
    await expect(thumbA).toBeVisible();
    await expect.poll(() => thumbA.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(itemB.getByTestId('explorer-image-thumb')).toBeVisible();
    // 非图片文件不渲染缩略图 img，仍显示彩色折角纸类型图标
    await expect(explorerFile(panel2, '说明.txt').getByTestId('explorer-image-thumb')).toHaveCount(0);
    await expect(explorerFile(panel2, '说明.txt').getByTestId('file-type-icon')).toHaveAttribute(
      'data-file-kind',
      'txt',
    );
    await expect(explorerFile(panel2, '说明.txt').getByTestId('file-type-icon').locator('svg')).toBeVisible();

    const previewDialog = page.getByTestId('file-image-preview-dialog');
    // 单击图片只选中，不弹预览
    await itemA.click();
    await expect(itemA).toHaveAttribute('data-selected', 'true');
    await expect(previewDialog).toBeHidden();

    // 右键「预览」打开大图预览：放大后按当前页顺序切换相邻图片重置缩放，首/末边界按钮禁用；Esc 关闭
    const imageNames = await panel2
      .locator('[data-testid="explorer-file-item"][data-file-icon="image"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-file-name')));
    await itemA.click({ button: 'right' });
    await expect(page.getByTestId('explorer-context-menu')).toBeVisible();
    await page.getByTestId('explorer-ctx-preview').click();
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).toContainText('预览甲.png');
    await expect(previewDialog.getByTestId('file-image-preview-zoom')).toHaveText('100%');
    await previewDialog.getByTestId('file-image-preview-zoom-in').click();
    await expect(previewDialog.getByTestId('file-image-preview-zoom')).toHaveText('125%');
    const indexA = imageNames.indexOf('预览甲.png');
    if (indexA < imageNames.length - 1) {
      await previewDialog.getByTestId('file-image-preview-next').click();
      await expect(previewDialog).toContainText(String(imageNames[indexA + 1]));
      await expect(previewDialog.getByTestId('file-image-preview-next')).toBeDisabled();
      await expect(previewDialog.getByTestId('file-image-preview-prev')).toBeEnabled();
    } else {
      await previewDialog.getByTestId('file-image-preview-prev').click();
      await expect(previewDialog).toContainText(String(imageNames[indexA - 1]));
      await expect(previewDialog.getByTestId('file-image-preview-prev')).toBeDisabled();
      await expect(previewDialog.getByTestId('file-image-preview-next')).toBeEnabled();
    }
    await expect(previewDialog.getByTestId('file-image-preview-zoom')).toHaveText('100%');
    await page.keyboard.press('Escape');
    await expect(previewDialog).toBeHidden();

    // 右键菜单「预览」打开，弹层内下载与关闭按钮可用；非图片右键菜单无「预览」
    await itemB.click({ button: 'right' });
    await expect(page.getByTestId('explorer-context-menu')).toBeVisible();
    await page.getByTestId('explorer-ctx-preview').click();
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).toContainText('预览乙.png');
    const downloadPromise = page.waitForEvent('download');
    await previewDialog.getByTestId('file-image-preview-download').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('预览乙.png');
    await previewDialog.locator('.el-dialog__close').click();
    await expect(previewDialog).toBeHidden();

    await explorerFile(panel2, '说明.txt').click({ button: 'right' });
    await expect(page.getByTestId('explorer-context-menu')).toBeVisible();
    await expect(page.getByTestId('explorer-ctx-download')).toBeVisible();
    await expect(page.getByTestId('explorer-ctx-preview')).toHaveCount(0);
  });

  test('双击文件（文件管理列表行 / 资源管理器图标）在浏览器新标签打开直链，图片不再弹站内预览、右键预览仍可用、文件夹双击仍进入', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const folder = await createFolderApi(request, token, '双击夹');
    const child = await createFolderApi(request, token, '双击子夹', folder.id);
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const image = await uploadFileApi(request, token, folder.id, '双击图.png', 'image/png', pngBuffer);
    const text = await uploadFileApi(request, token, folder.id, '双击文.txt', 'text/plain', 'hello dblclick');

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    const origin = new URL(page.url()).origin;
    const panel1 = tabPanel(win, 'manage');
    const panel2 = tabPanel(win, 'explorer');
    const previewDialog = page.getByTestId('file-image-preview-dialog');

    // 文件管理列表：双击文件行 → 浏览器新标签打开直链
    await folderNode(panel1, '双击夹').click();
    const textRow = panel1.locator('.el-table__row', { hasText: '双击文.txt' });
    await expect(textRow).toBeVisible();
    const [managePopup] = await Promise.all([
      page.context().waitForEvent('page'),
      textRow.getByTestId('file-name').dblclick(),
    ]);
    await managePopup.waitForLoadState('domcontentloaded');
    expect(managePopup.url()).toBe(`${origin}${text.url}`);
    await managePopup.close();

    // 资源管理器：双击文件图标 → 新标签打开直链（图片同样如此，不再弹站内预览弹窗）
    await win.getByTestId('file-page-tab-explorer').click();
    await folderNode(panel2, '双击夹').click();
    await expect(explorerFile(panel2, '双击图.png')).toBeVisible();
    const [explorerPopup] = await Promise.all([
      page.context().waitForEvent('page'),
      explorerFile(panel2, '双击图.png').dblclick(),
    ]);
    await explorerPopup.waitForLoadState('domcontentloaded');
    expect(explorerPopup.url()).toBe(`${origin}${image.url}`);
    await expect(previewDialog).toBeHidden();
    await explorerPopup.close();

    // 站内预览入口保留在右键菜单
    await explorerFile(panel2, '双击图.png').click({ button: 'right' });
    await expect(page.getByTestId('explorer-context-menu')).toBeVisible();
    await page.getByTestId('explorer-ctx-preview').click();
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).toContainText('双击图.png');
    await previewDialog.locator('.el-dialog__close').click();
    await expect(previewDialog).toBeHidden();

    // 文件夹双击行为不变：进入文件夹
    await explorerFolder(panel2, '双击子夹').dblclick();
    await expect(explorerCrumb(panel2, child.id)).toBeVisible();
    await expect(panel2.getByTestId('explorer-empty')).toBeVisible();
  });
});
