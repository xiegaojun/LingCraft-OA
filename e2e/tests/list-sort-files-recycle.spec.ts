import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiDelete,
  apiPost,
  cleanupFileData,
  cleanupTestData,
  loginAsAdmin,
  openWindowByIcon,
  purgeRecycleBin,
  windowFor,
} from '../helpers';

/**
 * 列排序：文件管理表格与回收站三个页签（ADR-0026，Seam B）：
 * - 文件管理「文件管理」页签表格：默认 createdAt 倒序（最新在前）；标量列（名称/大小/类型/来源/时间）显示排序箭头，
 *   点击列头 asc → desc → 取消回默认；排序参数透传到 /api/files 服务端排序；上传人列不可排序；
 * - 回收站数据 / 文件 / 内置应用三个页签：默认 deletedAt 倒序（最新删除在前）；标量列（表单名/名称/大小/删除人/删除时间）
 *   可排序，派生展示列（记录标识/应用名/原文件夹路径/所属应用/类型）不显示排序箭头；排序透传到对应列表接口；
 * - 资源管理器网格保留原排序菜单（既有 file.spec.ts 回归覆盖）。
 */
test.beforeEach(async ({ request }) => {
  await purgeRecycleBin(request);
});

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
  await cleanupFileData(request);
});

interface FolderFixture {
  id: number;
  name: string;
}

interface FileFixture {
  id: number;
  name: string;
}

async function createFolderApi(request: APIRequestContext, token: string, name: string): Promise<FolderFixture> {
  return (await apiPost(request, token, '/api/files/folders', { name, parentId: null })) as FolderFixture;
}

async function uploadFileApi(
  request: APIRequestContext,
  token: string,
  folderId: number,
  name: string,
  content: string,
  mimeType = 'text/plain',
): Promise<FileFixture> {
  const res = await request.post('/api/files/upload', {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      source: 'file',
      folderId: String(folderId),
      files: { name, mimeType, buffer: Buffer.from(content) },
    },
  });
  expect(res.ok(), `upload ${name}`).toBeTruthy();
  return ((await res.json()).data as FileFixture[])[0];
}

async function deleteFileApi(request: APIRequestContext, token: string, fileId: number): Promise<void> {
  await apiDelete(request, token, `/api/files/${fileId}`);
}

async function createFormApi(request: APIRequestContext, token: string, name: string): Promise<{ id: number }> {
  return (await apiPost(request, token, '/api/forms', {
    name,
    fields: [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'applicant', label: '申请人', type: 'input' },
    ],
  })) as { id: number };
}

async function createRecordApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  title: string,
): Promise<{ id: number }> {
  const res = await request.post(`/api/forms/${formId}/records`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { title, applicant: '排序测试' },
  });
  expect(res.ok(), `POST record ${title}`).toBeTruthy();
  return (await res.json()).data as { id: number };
}

async function deleteRecordApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  recordId: number,
): Promise<void> {
  await apiDelete(request, token, `/api/forms/${formId}/records/${recordId}`);
}

async function deleteExternalMenuApi(request: APIRequestContext, token: string, name: string): Promise<void> {
  const menu = (await apiPost(request, token, '/api/menus', {
    name,
    icon: '🔗',
    sort: 260,
    contentType: 'external',
    target: 'https://example.com/',
  })) as { id: number };
  await apiDelete(request, token, `/api/menus/${menu.id}`);
}

function headerCell(table: Locator, title: string): Locator {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return table.locator('.el-table__header th').filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
}

/** 等待列表请求带上期望的 sortField / sortOrder 查询参数 */
function waitForListRequest(page: Page, path: string, expected: { sortField: string; sortOrder: string }) {
  return page.waitForRequest((req) => {
    const url = new URL(req.url());
    if (!url.pathname.endsWith(path)) {
      return false;
    }
    return (
      url.searchParams.get('sortField') === expected.sortField &&
      url.searchParams.get('sortOrder') === expected.sortOrder
    );
  });
}

/** 按行序取表格单元格文本（指定 data-testid） */
async function cellTexts(table: Locator, testId: string): Promise<string[]> {
  const texts = await table.locator(`.el-table__body tbody tr [data-testid="${testId}"]`).allTextContents();
  return texts.map((text) => text.trim());
}

test.describe('列排序：文件管理表格与回收站页签（Seam B）', () => {
  test('文件管理表格：默认 createdAt 倒序最新在前；名称/大小/时间列升序降序取消回默认；上传人列无排序箭头', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const folder = await createFolderApi(request, token, '列排序夹');
    // 上传顺序：b(10B) → c(30B) → a(20B)；同秒创建按 id 倒序，默认最新在前 a、c、b
    await uploadFileApi(request, token, folder.id, 'b.txt', '0123456789');
    await uploadFileApi(request, token, folder.id, 'c.txt', '012345678901234567890123456789');
    await uploadFileApi(request, token, folder.id, 'a.txt', '01234567890123456789');

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'file-manage');
    await expect(win.getByTestId('file-manage-page')).toBeVisible();
    const panel = win.locator('[data-testid="file-tab-panel"][data-tab-id="manage"]');
    await panel.locator('[data-testid="file-folder-node"][data-folder-name="列排序夹"]').click();
    const table = panel.getByTestId('file-table');
    const rows = table.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(3);

    // 默认 createdAt 倒序（最新在前）；默认排序指示器在时间列
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['a.txt', 'c.txt', 'b.txt']);
    await expect(headerCell(table, '时间')).toHaveAttribute('aria-sort', 'descending');

    // 标量列显示排序箭头；上传人（关联显示名）与操作列不显示
    for (const title of ['名称', '大小', '类型', '来源', '时间']) {
      await expect(headerCell(table, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    await expect(headerCell(table, '上传人').locator('.caret-wrapper')).toHaveCount(0);

    // 名称升序：请求携带 sortField=name&sortOrder=asc，行按名称升序
    const nameAsc = waitForListRequest(page, '/api/files', { sortField: 'name', sortOrder: 'asc' });
    await headerCell(table, '名称').click();
    await nameAsc;
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['a.txt', 'b.txt', 'c.txt']);
    await expect(headerCell(table, '名称')).toHaveAttribute('aria-sort', 'ascending');

    // 大小升序 / 降序 / 第三次取消回默认 createdAt 倒序
    const sizeAsc = waitForListRequest(page, '/api/files', { sortField: 'size', sortOrder: 'asc' });
    await headerCell(table, '大小').click();
    await sizeAsc;
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['b.txt', 'a.txt', 'c.txt']);
    await expect(headerCell(table, '大小')).toHaveAttribute('aria-sort', 'ascending');

    const sizeDesc = waitForListRequest(page, '/api/files', { sortField: 'size', sortOrder: 'desc' });
    await headerCell(table, '大小').click();
    await sizeDesc;
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['c.txt', 'a.txt', 'b.txt']);
    await expect(headerCell(table, '大小')).toHaveAttribute('aria-sort', 'descending');

    const sizeReset = waitForListRequest(page, '/api/files', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(table, '大小').click();
    await sizeReset;
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['a.txt', 'c.txt', 'b.txt']);
    await expect(headerCell(table, '时间')).toHaveAttribute('aria-sort', 'descending');
    await expect(headerCell(table, '大小')).not.toHaveAttribute('aria-sort', /ascending|descending/);

    // 默认排序列「时间」：点击切升序，再次点击回降序（默认）
    const timeAsc = waitForListRequest(page, '/api/files', { sortField: 'createdAt', sortOrder: 'asc' });
    await headerCell(table, '时间').click();
    await timeAsc;
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['b.txt', 'c.txt', 'a.txt']);
    await expect(headerCell(table, '时间')).toHaveAttribute('aria-sort', 'ascending');

    const timeDesc = waitForListRequest(page, '/api/files', { sortField: 'createdAt', sortOrder: 'desc' });
    await headerCell(table, '时间').click();
    await timeDesc;
    await expect.poll(() => cellTexts(table, 'file-name')).toEqual(['a.txt', 'c.txt', 'b.txt']);
    await expect(headerCell(table, '时间')).toHaveAttribute('aria-sort', 'descending');
  });

  test('回收站三页签：数据/文件/内置应用默认最新删除在前，可排序列交互并透传排序参数，派生列无排序箭头', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);

    // ---------- 夹具：数据页签（两个表单，删除时间按秒错开保证默认顺序确定） ----------
    const formA = await createFormApi(request, token, 'Alpha排序表单');
    const formB = await createFormApi(request, token, 'Beta排序表单');
    const recordA1 = await createRecordApi(request, token, formA.id, 'Alpha记录1');
    const recordA2 = await createRecordApi(request, token, formA.id, 'Alpha记录2');
    const recordB1 = await createRecordApi(request, token, formB.id, 'Beta记录1');
    await deleteRecordApi(request, token, formA.id, recordA1.id);
    await page.waitForTimeout(1100);
    await deleteRecordApi(request, token, formB.id, recordB1.id);
    await page.waitForTimeout(1100);
    await deleteRecordApi(request, token, formA.id, recordA2.id);

    // ---------- 夹具：文件页签（删除时间按秒错开：b 最早 → c → a 最新） ----------
    const folder = await createFolderApi(request, token, 'E2E回收排序列');
    const fileB = await uploadFileApi(request, token, folder.id, 'b.txt', '0123456789');
    const fileC = await uploadFileApi(request, token, folder.id, 'c.txt', '012345678901234567890123456789');
    const fileA = await uploadFileApi(request, token, folder.id, 'a.txt', '01234567890123456789');
    await deleteFileApi(request, token, fileB.id);
    await page.waitForTimeout(1100);
    await deleteFileApi(request, token, fileC.id);
    await page.waitForTimeout(1100);
    await deleteFileApi(request, token, fileA.id);

    // ---------- 夹具：内置应用页签（删除时间按秒错开：Alpha 最早 → Beta → Gamma 最新） ----------
    await deleteExternalMenuApi(request, token, 'Alpha内置菜单');
    await page.waitForTimeout(1100);
    await deleteExternalMenuApi(request, token, 'Beta内置菜单');
    await page.waitForTimeout(1100);
    await deleteExternalMenuApi(request, token, 'Gamma内置菜单');

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    await expect(win.getByTestId('recycle-page')).toBeVisible();

    // ===== 数据页签 =====
    const recordsPanel = win.getByTestId('recycle-records-panel');
    const recordsTable = recordsPanel.getByTestId('recycle-records-table');
    await expect(recordsTable.locator('.el-table__body tbody tr')).toHaveCount(3);
    await expect
      .poll(() => cellTexts(recordsTable, 'recycle-record-title'))
      .toEqual(['Alpha记录2', 'Beta记录1', 'Alpha记录1']);
    await expect(headerCell(recordsTable, '删除时间')).toHaveAttribute('aria-sort', 'descending');
    // 可排序列：表单名/删除人/删除时间；派生列（记录标识/应用名）不显示排序箭头
    for (const title of ['表单名', '删除人', '删除时间']) {
      await expect(headerCell(recordsTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    await expect(headerCell(recordsTable, '记录标识').locator('.caret-wrapper')).toHaveCount(0);
    await expect(headerCell(recordsTable, '应用名').locator('.caret-wrapper')).toHaveCount(0);

    const recordsAsc = waitForListRequest(page, '/api/recycle/records', { sortField: 'formName', sortOrder: 'asc' });
    await headerCell(recordsTable, '表单名').click();
    await recordsAsc;
    await expect
      .poll(() => cellTexts(recordsTable, 'recycle-record-title'))
      .toEqual(['Alpha记录1', 'Alpha记录2', 'Beta记录1']);
    await expect(headerCell(recordsTable, '表单名')).toHaveAttribute('aria-sort', 'ascending');

    const recordsDesc = waitForListRequest(page, '/api/recycle/records', { sortField: 'formName', sortOrder: 'desc' });
    await headerCell(recordsTable, '表单名').click();
    await recordsDesc;
    await expect
      .poll(() => cellTexts(recordsTable, 'recycle-record-title'))
      .toEqual(['Beta记录1', 'Alpha记录2', 'Alpha记录1']);

    const recordsReset = waitForListRequest(page, '/api/recycle/records', {
      sortField: 'deletedAt',
      sortOrder: 'desc',
    });
    await headerCell(recordsTable, '表单名').click();
    await recordsReset;
    await expect
      .poll(() => cellTexts(recordsTable, 'recycle-record-title'))
      .toEqual(['Alpha记录2', 'Beta记录1', 'Alpha记录1']);
    await expect(headerCell(recordsTable, '删除时间')).toHaveAttribute('aria-sort', 'descending');
    await expect(headerCell(recordsTable, '表单名')).not.toHaveAttribute('aria-sort', /ascending|descending/);

    // ===== 文件页签 =====
    await win.getByTestId('recycle-tab-files').click();
    const filesPanel = win.getByTestId('recycle-files-panel');
    await expect(filesPanel).toBeVisible();
    const filesTable = filesPanel.getByTestId('recycle-files-table');
    await expect(filesTable.locator('.el-table__body tbody tr')).toHaveCount(3);
    await expect.poll(() => cellTexts(filesTable, 'recycle-file-name')).toEqual(['a.txt', 'c.txt', 'b.txt']);
    await expect(headerCell(filesTable, '删除时间')).toHaveAttribute('aria-sort', 'descending');
    for (const title of ['名称', '大小', '删除人', '删除时间']) {
      await expect(headerCell(filesTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    await expect(headerCell(filesTable, '原文件夹路径').locator('.caret-wrapper')).toHaveCount(0);

    const filesNameAsc = waitForListRequest(page, '/api/recycle/files', { sortField: 'name', sortOrder: 'asc' });
    await headerCell(filesTable, '名称').click();
    await filesNameAsc;
    await expect.poll(() => cellTexts(filesTable, 'recycle-file-name')).toEqual(['a.txt', 'b.txt', 'c.txt']);

    const filesSizeAsc = waitForListRequest(page, '/api/recycle/files', { sortField: 'size', sortOrder: 'asc' });
    await headerCell(filesTable, '大小').click();
    await filesSizeAsc;
    await expect.poll(() => cellTexts(filesTable, 'recycle-file-name')).toEqual(['b.txt', 'a.txt', 'c.txt']);

    const filesSizeDesc = waitForListRequest(page, '/api/recycle/files', { sortField: 'size', sortOrder: 'desc' });
    await headerCell(filesTable, '大小').click();
    await filesSizeDesc;
    await expect.poll(() => cellTexts(filesTable, 'recycle-file-name')).toEqual(['c.txt', 'a.txt', 'b.txt']);

    const filesReset = waitForListRequest(page, '/api/recycle/files', { sortField: 'deletedAt', sortOrder: 'desc' });
    await headerCell(filesTable, '大小').click();
    await filesReset;
    await expect.poll(() => cellTexts(filesTable, 'recycle-file-name')).toEqual(['a.txt', 'c.txt', 'b.txt']);
    await expect(headerCell(filesTable, '删除时间')).toHaveAttribute('aria-sort', 'descending');

    // ===== 内置应用页签 =====
    await win.getByTestId('recycle-tab-builtin').click();
    const builtinPanel = win.getByTestId('recycle-builtin-panel');
    await expect(builtinPanel).toBeVisible();
    const builtinTable = builtinPanel.getByTestId('recycle-builtin-table');
    await expect(builtinTable.locator('.el-table__body tbody tr')).toHaveCount(3);
    await expect
      .poll(() => cellTexts(builtinTable, 'recycle-builtin-name'))
      .toEqual(['Gamma内置菜单', 'Beta内置菜单', 'Alpha内置菜单']);
    await expect(headerCell(builtinTable, '删除时间')).toHaveAttribute('aria-sort', 'descending');
    for (const title of ['名称', '删除人', '删除时间']) {
      await expect(headerCell(builtinTable, title).locator('.caret-wrapper')).toHaveCount(1);
    }
    await expect(headerCell(builtinTable, '所属应用').locator('.caret-wrapper')).toHaveCount(0);
    await expect(headerCell(builtinTable, '类型').locator('.caret-wrapper')).toHaveCount(0);

    const builtinAsc = waitForListRequest(page, '/api/recycle/builtin', { sortField: 'name', sortOrder: 'asc' });
    await headerCell(builtinTable, '名称').click();
    await builtinAsc;
    await expect
      .poll(() => cellTexts(builtinTable, 'recycle-builtin-name'))
      .toEqual(['Alpha内置菜单', 'Beta内置菜单', 'Gamma内置菜单']);
    await expect(headerCell(builtinTable, '名称')).toHaveAttribute('aria-sort', 'ascending');

    const builtinDesc = waitForListRequest(page, '/api/recycle/builtin', { sortField: 'name', sortOrder: 'desc' });
    await headerCell(builtinTable, '名称').click();
    await builtinDesc;
    await expect
      .poll(() => cellTexts(builtinTable, 'recycle-builtin-name'))
      .toEqual(['Gamma内置菜单', 'Beta内置菜单', 'Alpha内置菜单']);

    const builtinReset = waitForListRequest(page, '/api/recycle/builtin', {
      sortField: 'deletedAt',
      sortOrder: 'desc',
    });
    await headerCell(builtinTable, '名称').click();
    await builtinReset;
    await expect
      .poll(() => cellTexts(builtinTable, 'recycle-builtin-name'))
      .toEqual(['Gamma内置菜单', 'Beta内置菜单', 'Alpha内置菜单']);
    await expect(headerCell(builtinTable, '删除时间')).toHaveAttribute('aria-sort', 'descending');
    await expect(headerCell(builtinTable, '名称')).not.toHaveAttribute('aria-sort', /ascending|descending/);

    // 关闭窗口回归：窗口仍可正常关闭
    await windowFor(page, 'recycle-bin').getByTestId('window-close').click();
    await expect(windowFor(page, 'recycle-bin')).toHaveCount(0);
  });
});
