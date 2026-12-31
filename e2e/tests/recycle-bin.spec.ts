import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiDelete,
  apiGet,
  apiPost,
  cleanupFileData,
  cleanupTestData,
  createUserWithPermissions,
  fixedButtonConfigId,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openWindowByIcon,
  purgeRecycleBin,
  toastOf,
} from '../helpers';

/**
 * 回收站（Seam B）：内置应用「回收站」三页签（数据/文件/内置应用）：
 * 数据按删除人隔离、文件与内置应用数据所有人可见、单条与全部恢复/彻底删除、强二次确认、
 * 菜单与固定按钮权限显隐（业务数据/内置应用四枚按钮）、分页默认 10 条、删除文件夹后恢复到根目录、
 * 新增「删除人」列。
 * 用例前后清空回收站；用例后清理用户/角色/菜单/表单与文件域数据。
 */
test.beforeEach(async ({ request }) => {
  await purgeRecycleBin(request);
});

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, forms: true });
  await cleanupFileData(request);
});

interface FormFixture {
  id: number;
  name: string;
  tableName: string;
}

interface MenuFixture {
  id: number;
  name: string;
}

interface RecordFixture {
  id: number;
}

interface FolderFixture {
  id: number;
  name: string;
}

interface FileFixture {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  folderId: number | null;
  folderName: string;
  folderPath: string[];
}

function visibleMessageBox(page: Page): Locator {
  // 连续二次确认时第一个弹窗在关闭过渡中仍可能可见：取最新（最后插入）的弹窗
  return page.locator('.el-message-box:visible').last();
}

async function createFormApi(request: APIRequestContext, token: string, name: string): Promise<FormFixture> {
  return (await apiPost(request, token, '/api/forms', {
    name,
    fields: [
      { name: 'title', label: '标题', type: 'input', required: true },
      { name: 'applicant', label: '申请人', type: 'input' },
    ],
  })) as FormFixture;
}

/** 夹具：创建指向表单的表单类菜单（普通用户经 X-Menu-Id 新增/删除业务记录的入口） */
async function createFormMenuApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  name: string,
): Promise<MenuFixture> {
  return (await apiPost(request, token, '/api/menus', {
    name,
    icon: '📝',
    sort: 250,
    contentType: 'form',
    target: formId,
  })) as MenuFixture;
}

async function createRecordApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  title: string,
  menuId?: number,
): Promise<RecordFixture> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (menuId !== undefined) {
    headers['X-Menu-Id'] = String(menuId);
  }
  const res = await request.post(`/api/forms/${formId}/records`, { headers, data: { title, applicant: '回收站测试' } });
  expect(res.ok(), `POST record ${title}`).toBeTruthy();
  return (await res.json()).data as RecordFixture;
}

async function deleteRecordApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  recordId: number,
  menuId?: number,
): Promise<void> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (menuId !== undefined) {
    headers['X-Menu-Id'] = String(menuId);
  }
  const res = await request.delete(`/api/forms/${formId}/records/${recordId}`, { headers });
  expect(res.ok(), `DELETE record ${recordId}`).toBeTruthy();
}

async function createFolderApi(
  request: APIRequestContext,
  token: string,
  name: string,
  parentId: number | null = null,
): Promise<FolderFixture> {
  return (await apiPost(request, token, '/api/files/folders', { name, parentId })) as FolderFixture;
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

test.describe('回收站（Seam B 冒烟）', () => {
  test('数据页签：仅展示本人删除的记录（admin 同样只看自己）、分页默认 10 条、单条恢复与彻底删除', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const form = await createFormApi(request, adminToken, 'E2E回收表单');
    const formMenu = await createFormMenuApi(request, adminToken, form.id, 'E2E回收表单入口');
    const recycleMenuId = await menuIdByCode(request, adminToken, 'recycle-bin');
    const recycleButtons = [
      await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'restoreBusiness'),
      await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'purgeBusiness'),
    ];
    const other = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-other',
      name: '他人',
      password: 'other-pass-1',
      roleName: 'E2E他人回收站',
      menuIds: [formMenu.id, recycleMenuId],
      buttonConfigIds: recycleButtons,
    });
    const otherToken = await loginToken(request, other.username, other.password);

    // admin 删除 11 条记录（跨第 1/2 页）；另留 1 条未删除记录
    const records: RecordFixture[] = [];
    for (let index = 1; index <= 11; index += 1) {
      const record = await createRecordApi(request, adminToken, form.id, `回收记录-${index}`);
      await deleteRecordApi(request, adminToken, form.id, record.id);
      records.push(record);
    }
    const active = await createRecordApi(request, adminToken, form.id, '在库记录');
    // 他人删除自己的 1 条记录：admin 不可见
    const otherRecord = await createRecordApi(request, otherToken, form.id, '他人删除的记录', formMenu.id);
    await deleteRecordApi(request, otherToken, form.id, otherRecord.id, formMenu.id);
    const otherList = (await apiGet(request, otherToken, '/api/recycle/records')) as {
      total: number;
      list: Array<{ recordTitle: string }>;
    };
    expect(otherList.total).toBe(1);
    expect(otherList.list.map((item) => item.recordTitle)).toEqual(['他人删除的记录']);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    await expect(win.getByTestId('recycle-page')).toBeVisible();
    // 默认「数据」页签
    await expect(win.getByTestId('recycle-tab-records')).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByTestId('recycle-panel-records')).toBeVisible();
    await expect(win.getByTestId('recycle-panel-files')).toBeHidden();

    const panel = win.getByTestId('recycle-records-panel');
    const rows = panel.locator('.el-table__body tbody tr');
    const pagination = panel.getByTestId('recycle-records-pagination');
    await expect(panel.locator('.el-table__header')).toContainText('删除人');
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 11 条');
    // 分页默认每页 10 条
    await expect(pagination).toContainText('10条/页');
    await expect(rows).toHaveCount(10);
    const firstRow = rows.first();
    await expect(firstRow.getByTestId('recycle-record-form-name')).toHaveText('E2E回收表单');
    await expect(firstRow.getByTestId('recycle-record-title')).toHaveText('回收记录-11');
    await expect(firstRow.getByTestId('recycle-record-deleted-by')).toHaveText('超级管理员');
    await expect(firstRow.getByTestId('recycle-record-deleted-at')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    await expect(panel.getByText('在库记录')).toHaveCount(0);
    await expect(panel.getByText('他人删除的记录')).toHaveCount(0);

    // 第 2 页：剩 1 条最早删除的记录
    await pagination
      .locator('.el-pager li')
      .filter({ hasText: /^\s*2\s*$/ })
      .click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByTestId('recycle-record-title')).toHaveText('回收记录-1');
    await pagination
      .locator('.el-pager li')
      .filter({ hasText: /^\s*1\s*$/ })
      .click();
    await expect(rows).toHaveCount(10);

    // 单条恢复：取消软删回到原表单可读
    await rows.first().getByTestId('recycle-record-restore-btn').click();
    await expect(toastOf(page, '记录已恢复')).toBeVisible();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 10 条');
    await expect(rows.first().getByTestId('recycle-record-title')).toHaveText('回收记录-10');
    const restoredRecord = records[10];
    const restored = await request.get(`/api/forms/${form.id}/records/${restoredRecord.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(restored.ok()).toBeTruthy();

    // 单条彻底删除：确认弹窗后物理删除（详情 404、回收站减少一条）
    await rows.first().getByTestId('recycle-record-purge-btn').click();
    const box = visibleMessageBox(page);
    await expect(box).toContainText('彻底删除记录');
    await expect(box).toContainText('不可恢复');
    await box.getByRole('button', { name: '彻底删除' }).click();
    await expect(toastOf(page, '记录已彻底删除')).toBeVisible();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 9 条');
    await expect(rows.first().getByTestId('recycle-record-title')).toHaveText('回收记录-9');
    const purgedRecord = records[9];
    const gone = await request.get(`/api/forms/${form.id}/records/${purgedRecord.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(gone.status()).toBe(404);
    // 未删除记录不受影响
    const activeDetail = await request.get(`/api/forms/${form.id}/records/${active.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(activeDetail.ok()).toBeTruthy();
  });

  test('数据页签：全部恢复 / 全部删除为强二次确认（任一取消不执行），全部删除后记录不可读', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const form = await createFormApi(request, adminToken, 'E2E批量表单');
    const createDeleted = async (title: string): Promise<RecordFixture> => {
      const record = await createRecordApi(request, adminToken, form.id, title);
      await deleteRecordApi(request, adminToken, form.id, record.id);
      return record;
    };
    const batch = [await createDeleted('批量甲'), await createDeleted('批量乙'), await createDeleted('批量丙')];
    const listRecords = async () => (await apiGet(request, adminToken, '/api/recycle/records')) as { total: number };

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    const panel = win.getByTestId('recycle-records-panel');
    const rows = panel.locator('.el-table__body tbody tr');
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 3 条');

    // 全部恢复：第一次弹窗取消 → 不执行
    await panel.getByTestId('recycle-records-restore-all-btn').click();
    await expect(visibleMessageBox(page)).toContainText('全部恢复');
    await visibleMessageBox(page).getByRole('button', { name: '取消' }).click();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 3 条');
    // 第二次弹窗取消 → 仍不执行（强二次确认）
    await panel.getByTestId('recycle-records-restore-all-btn').click();
    await visibleMessageBox(page).getByRole('button', { name: '继续', exact: true }).click();
    await expect(visibleMessageBox(page)).toContainText('确认全部恢复');
    await visibleMessageBox(page).getByRole('button', { name: '取消' }).click();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 3 条');
    expect((await listRecords()).total).toBe(3);

    // 两次都确认：全部恢复，记录回到原表单可读
    await panel.getByTestId('recycle-records-restore-all-btn').click();
    await visibleMessageBox(page).getByRole('button', { name: '继续', exact: true }).click();
    await visibleMessageBox(page).getByRole('button', { name: '确认恢复' }).click();
    await expect(toastOf(page, '已恢复 3 条数据')).toBeVisible();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 0 条');
    await expect(rows).toHaveCount(0);
    await expect(panel.getByText('回收站暂无已删除的数据')).toBeVisible();
    expect((await listRecords()).total).toBe(0);
    for (const record of batch) {
      const res = await request.get(`/api/forms/${form.id}/records/${record.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(res.ok()).toBeTruthy();
    }

    // 再删除 3 条；切换页签再切回复位刷新列表
    const purgeBatch = [await createDeleted('批删甲'), await createDeleted('批删乙'), await createDeleted('批删丙')];
    await win.getByTestId('recycle-tab-files').click();
    await expect(win.getByTestId('recycle-panel-files')).toBeVisible();
    await win.getByTestId('recycle-tab-records').click();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 3 条');
    await expect(rows).toHaveCount(3);

    // 全部删除：第一次弹窗取消不执行
    await panel.getByTestId('recycle-records-purge-all-btn').click();
    await expect(visibleMessageBox(page)).toContainText('全部彻底删除');
    await expect(visibleMessageBox(page)).toContainText('不可恢复');
    await visibleMessageBox(page).getByRole('button', { name: '取消' }).click();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 3 条');
    // 两次确认后全部彻底删除（物理删除业务表行）
    await panel.getByTestId('recycle-records-purge-all-btn').click();
    await visibleMessageBox(page).getByRole('button', { name: '继续', exact: true }).click();
    await expect(visibleMessageBox(page)).toContainText('最终确认：全部彻底删除');
    await visibleMessageBox(page).getByRole('button', { name: '彻底删除' }).click();
    await expect(toastOf(page, '已彻底删除 3 条数据')).toBeVisible();
    await expect(panel.getByTestId('recycle-records-total')).toHaveText('共 0 条');
    await expect(panel.getByText('回收站暂无已删除的数据')).toBeVisible();
    expect((await listRecords()).total).toBe(0);
    for (const record of purgeBatch) {
      const res = await request.get(`/api/forms/${form.id}/records/${record.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(res.status()).toBe(404);
    }
  });

  test('文件页签：内置应用数据所有人可见（显示删除人）、原文件夹路径、单条恢复/彻底删除；删除文件夹的文件恢复回到根目录', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const recycleMenuId = await menuIdByCode(request, adminToken, 'recycle-bin');
    const fileManageMenuId = await menuIdByCode(request, adminToken, 'file-manage');

    // 他人（文件管理 + 回收站）删除自己的 1 个文件：内置应用数据所有可见者都能看到（含 admin，显示删除人）
    const other = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-file-other',
      name: '他人文件',
      password: 'other-pass-1',
      roleName: 'E2E他人文件回收站',
      menuIds: [fileManageMenuId, recycleMenuId],
      buttonConfigIds: [
        await fixedButtonConfigId(request, adminToken, 'file-manage', 'upload'),
        await fixedButtonConfigId(request, adminToken, 'file-manage', 'createFolder'),
        await fixedButtonConfigId(request, adminToken, 'file-manage', 'delete'),
        await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'restoreBuiltin'),
        await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'purgeBuiltin'),
      ],
    });
    const otherToken = await loginToken(request, other.username, other.password);
    const otherFolder = await createFolderApi(request, otherToken, '他人夹');
    const otherFile = await uploadFileApi(request, otherToken, otherFolder.id, '他人文件.txt', 'other');
    await deleteFileApi(request, otherToken, otherFile.id);

    // admin：资料夹内两个文件（待恢复/待彻底删除）+ 将被删文件夹内的文件
    const folder = await createFolderApi(request, adminToken, 'E2E回收资料夹');
    const recoverFile = await uploadFileApi(request, adminToken, folder.id, '可恢复.txt', 'recover-me');
    const purgeFile = await uploadFileApi(request, adminToken, folder.id, '待彻底删除.txt', 'purge-me');
    await deleteFileApi(request, adminToken, recoverFile.id);
    await deleteFileApi(request, adminToken, purgeFile.id);
    const doomedFolder = await createFolderApi(request, adminToken, 'E2E将删夹');
    const orphanFile = await uploadFileApi(request, adminToken, doomedFolder.id, '孤儿文件.txt', 'orphan');
    await apiDelete(request, adminToken, `/api/files/folders/${doomedFolder.id}`);
    // 删除后直链 404
    expect((await request.get(recoverFile.url)).status()).toBe(404);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    await win.getByTestId('recycle-tab-files').click();
    await expect(win.getByTestId('recycle-tab-files')).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByTestId('recycle-panel-files')).toBeVisible();
    await expect(win.getByTestId('recycle-panel-records')).toBeHidden();

    const panel = win.getByTestId('recycle-files-panel');
    const rows = panel.locator('.el-table__body tbody tr');
    const rowOf = (name: string) => rows.filter({ hasText: name });
    await expect(panel.locator('.el-table__header')).toContainText('删除人');
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 4 个文件');
    await expect(panel.getByTestId('recycle-files-pagination')).toContainText('10条/页');
    await expect(rows).toHaveCount(4);
    const otherFileRow = rowOf('他人文件.txt');
    await expect(otherFileRow.getByTestId('recycle-file-folder-path')).toHaveText('他人夹');
    await expect(otherFileRow.getByTestId('recycle-file-deleted-by')).toHaveText('他人文件');

    const recoverRow = rowOf('可恢复.txt');
    await expect(recoverRow.getByTestId('recycle-file-folder-path')).toHaveText('E2E回收资料夹');
    await expect(recoverRow.getByTestId('recycle-file-size')).toHaveText('10 B');
    await expect(recoverRow.getByTestId('recycle-file-deleted-by')).toHaveText('超级管理员');
    await expect(recoverRow.getByTestId('recycle-file-deleted-at')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    await expect(rowOf('孤儿文件.txt').getByTestId('recycle-file-folder-path')).toHaveText('根目录');

    // 单条恢复：回到原文件夹，直链恢复可用
    await recoverRow.getByTestId('recycle-file-restore-btn').click();
    await expect(toastOf(page, '文件已恢复')).toBeVisible();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 3 个文件');
    expect((await request.get(recoverFile.url)).status()).toBe(200);
    const folderFiles = (await apiGet(request, adminToken, `/api/files?folderId=${folder.id}`)) as {
      list: Array<{ id: number }>;
    };
    expect(folderFiles.list.map((item) => item.id)).toContain(recoverFile.id);

    // 单条彻底删除：确认后删除元数据与磁盘文件（直链 404、文件夹列表不含）
    await rowOf('待彻底删除.txt').getByTestId('recycle-file-purge-btn').click();
    await expect(visibleMessageBox(page)).toContainText('彻底删除文件');
    await visibleMessageBox(page).getByRole('button', { name: '彻底删除' }).click();
    await expect(toastOf(page, '文件已彻底删除')).toBeVisible();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 2 个文件');
    expect((await request.get(purgeFile.url)).status()).toBe(404);
    const folderFilesAfter = (await apiGet(request, adminToken, `/api/files?folderId=${folder.id}`)) as {
      list: Array<{ id: number }>;
    };
    expect(folderFilesAfter.list.map((item) => item.id)).not.toContain(purgeFile.id);

    // 删除文件夹的文件：恢复回到根目录（folderId 为空），直链可用，出现在资源管理器根目录网格
    await rowOf('孤儿文件.txt').getByTestId('recycle-file-restore-btn').click();
    await expect(toastOf(page, '文件已恢复')).toBeVisible();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 1 个文件');
    expect((await request.get(orphanFile.url)).status()).toBe(200);
    const rootFiles = (await apiGet(request, adminToken, '/api/files?folderId=root')) as {
      list: Array<{ id: number; folderId: number | null }>;
    };
    expect(rootFiles.list.find((item) => item.id === orphanFile.id)).toMatchObject({ folderId: null });

    // 彻底删除他人删除的文件：内置应用权限可操作任意删除人的条目
    await rowOf('他人文件.txt').getByTestId('recycle-file-purge-btn').click();
    await expect(visibleMessageBox(page)).toContainText('彻底删除文件');
    await visibleMessageBox(page).getByRole('button', { name: '彻底删除' }).click();
    await expect(toastOf(page, '文件已彻底删除')).toBeVisible();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 0 个文件');
    expect((await request.get(otherFile.url)).status()).toBe(404);

    const fileWin = await openWindowByIcon(page, 'file-manage');
    await fileWin.getByTestId('file-page-tab-explorer').click();
    const explorerPanel = fileWin.locator('[data-testid="file-tab-panel"][data-tab-id="explorer"]');
    await expect(explorerPanel.getByTestId('explorer-breadcrumb')).toContainText('根目录');
    await expect(
      explorerPanel.locator('[data-testid="explorer-file-item"][data-file-name="孤儿文件.txt"]'),
    ).toBeVisible();
  });

  test('文件页签：全部恢复 / 全部删除为强二次确认（任一取消不执行），全部删除后元数据与直链均失效', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const folder = await createFolderApi(request, adminToken, 'E2E批量回收夹');
    const uploadAndDelete = async (name: string, content = 'bulk'): Promise<FileFixture> => {
      const file = await uploadFileApi(request, adminToken, folder.id, name, content);
      await deleteFileApi(request, adminToken, file.id);
      return file;
    };
    const batch = [await uploadAndDelete('批量恢复甲.txt'), await uploadAndDelete('批量恢复乙.txt')];
    const listFiles = async () => (await apiGet(request, adminToken, '/api/recycle/files')) as { total: number };

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    await win.getByTestId('recycle-tab-files').click();
    const panel = win.getByTestId('recycle-files-panel');
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 2 个文件');

    // 全部恢复：两次弹窗各取消一次均不执行
    await panel.getByTestId('recycle-files-restore-all-btn').click();
    await expect(visibleMessageBox(page)).toContainText('全部恢复');
    await visibleMessageBox(page).getByRole('button', { name: '取消' }).click();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 2 个文件');
    await panel.getByTestId('recycle-files-restore-all-btn').click();
    await visibleMessageBox(page).getByRole('button', { name: '继续', exact: true }).click();
    await expect(visibleMessageBox(page)).toContainText('确认全部恢复');
    await visibleMessageBox(page).getByRole('button', { name: '取消' }).click();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 2 个文件');
    expect((await listFiles()).total).toBe(2);

    // 两次确认：全部恢复，文件回到原文件夹且直链恢复可用
    await panel.getByTestId('recycle-files-restore-all-btn').click();
    await visibleMessageBox(page).getByRole('button', { name: '继续', exact: true }).click();
    await visibleMessageBox(page).getByRole('button', { name: '确认恢复' }).click();
    await expect(toastOf(page, '已恢复 2 个文件')).toBeVisible();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 0 个文件');
    await expect(panel.getByText('回收站暂无已删除的文件')).toBeVisible();
    for (const file of batch) {
      expect((await request.get(file.url)).status()).toBe(200);
    }
    const folderList = (await apiGet(request, adminToken, `/api/files?folderId=${folder.id}`)) as {
      list: Array<{ id: number }>;
    };
    expect(folderList.list.map((item) => item.id).sort()).toEqual(batch.map((file) => file.id).sort());

    // 再删除 2 个文件；切换页签再切回复位刷新列表
    const purgeBatch = [await uploadAndDelete('批量删除甲.txt'), await uploadAndDelete('批量删除乙.txt')];
    await win.getByTestId('recycle-tab-records').click();
    await win.getByTestId('recycle-tab-files').click();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 2 个文件');

    // 全部删除：第一次弹窗取消不执行；两次确认后元数据与磁盘文件均被删除
    await panel.getByTestId('recycle-files-purge-all-btn').click();
    await expect(visibleMessageBox(page)).toContainText('全部彻底删除');
    await expect(visibleMessageBox(page)).toContainText('不可恢复');
    await visibleMessageBox(page).getByRole('button', { name: '取消' }).click();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 2 个文件');
    await panel.getByTestId('recycle-files-purge-all-btn').click();
    await visibleMessageBox(page).getByRole('button', { name: '继续', exact: true }).click();
    await expect(visibleMessageBox(page)).toContainText('最终确认：全部彻底删除');
    await visibleMessageBox(page).getByRole('button', { name: '彻底删除' }).click();
    await expect(toastOf(page, '已彻底删除 2 个文件')).toBeVisible();
    await expect(panel.getByTestId('recycle-files-total')).toHaveText('共 0 个文件');
    await expect(panel.getByText('回收站暂无已删除的文件')).toBeVisible();
    for (const file of purgeBatch) {
      expect((await request.get(file.url)).status()).toBe(404);
    }
    const folderAfter = (await apiGet(request, adminToken, `/api/files?folderId=${folder.id}`)) as {
      list: Array<{ id: number }>;
    };
    // 之前全部恢复的 2 个文件仍在原文件夹；被彻底删除的 2 个文件已不在文件夹列表
    expect(folderAfter.list.map((item) => item.id).sort()).toEqual(batch.map((file) => file.id).sort());
    expect(purgeBatch.length).toBe(2);
    expect((await listFiles()).total).toBe(0);
  });

  test('权限与显隐：菜单权限控制桌面图标，恢复/彻底删除按钮按固定按钮权限显隐，admin 绕过', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const form = await createFormApi(request, adminToken, 'E2E权限表单');
    const formMenu = await createFormMenuApi(request, adminToken, form.id, 'E2E权限表单入口');
    const recycleMenuId = await menuIdByCode(request, adminToken, 'recycle-bin');
    const restoreConfigId = await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'restoreBusiness');

    // 1) 无回收站菜单权限（仅个人中心菜单）：桌面不显示回收站图标
    const profileMenuId = await menuIdByCode(request, adminToken, 'profile');
    const noMenuUser = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-nomenu',
      name: '无菜单',
      password: 'nomenu-pass-1',
      roleName: 'E2E无回收站菜单',
      menuIds: [profileMenuId],
    });
    await loginAs(page, noMenuUser.username, noMenuUser.password);
    await expect(page.getByTestId('desktop-icon-profile')).toBeVisible();
    await expect(page.getByTestId('desktop-icon-recycle-bin')).toHaveCount(0);
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);

    // 2) 有回收站菜单与表单菜单、无固定按钮：可看本人删除的记录，但行内与顶部操作按钮均不显示
    const viewer = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-viewer',
      name: '只读访客',
      password: 'viewer-pass-1',
      roleName: 'E2E回收站访客',
      menuIds: [formMenu.id, recycleMenuId],
    });
    const viewerToken = await loginToken(request, viewer.username, viewer.password);
    const viewerRecord = await createRecordApi(request, viewerToken, form.id, '访客删除的记录', formMenu.id);
    await deleteRecordApi(request, viewerToken, form.id, viewerRecord.id, formMenu.id);
    await loginAs(page, viewer.username, viewer.password);
    const viewerWin = await openWindowByIcon(page, 'recycle-bin');
    const viewerRecords = viewerWin.getByTestId('recycle-records-panel');
    await expect(viewerRecords.locator('.el-table__body tbody tr')).toHaveCount(1);
    await expect(viewerRecords.getByTestId('recycle-record-title')).toHaveText('访客删除的记录');
    await expect(viewerRecords.getByTestId('recycle-record-restore-btn')).toHaveCount(0);
    await expect(viewerRecords.getByTestId('recycle-record-purge-btn')).toHaveCount(0);
    await expect(viewerRecords.getByTestId('recycle-records-restore-all-btn')).toHaveCount(0);
    await expect(viewerRecords.getByTestId('recycle-records-purge-all-btn')).toHaveCount(0);
    await viewerWin.getByTestId('recycle-tab-files').click();
    await expect(viewerWin.getByTestId('recycle-files-restore-all-btn')).toHaveCount(0);
    await expect(viewerWin.getByTestId('recycle-files-purge-all-btn')).toHaveCount(0);
    await viewerWin.getByTestId('recycle-tab-builtin').click();
    const viewerBuiltin = viewerWin.getByTestId('recycle-builtin-panel');
    await expect(viewerBuiltin).toBeVisible();
    await expect(viewerBuiltin.getByTestId('recycle-builtin-restore-all-btn')).toHaveCount(0);
    await expect(viewerBuiltin.getByTestId('recycle-builtin-purge-all-btn')).toHaveCount(0);
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);

    // 3) 有菜单 + 仅恢复按钮：恢复可见可用，彻底删除与顶部全部删除不显示
    const restorer = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-restorer',
      name: '恢复员',
      password: 'restorer-pass-1',
      roleName: 'E2E回收站恢复员',
      menuIds: [formMenu.id, recycleMenuId],
      buttonConfigIds: [restoreConfigId],
    });
    const restorerToken = await loginToken(request, restorer.username, restorer.password);
    const restorerRecord = await createRecordApi(request, restorerToken, form.id, '恢复员删除的记录', formMenu.id);
    await deleteRecordApi(request, restorerToken, form.id, restorerRecord.id, formMenu.id);
    await loginAs(page, restorer.username, restorer.password);
    const restorerWin = await openWindowByIcon(page, 'recycle-bin');
    const restorerPanel = restorerWin.getByTestId('recycle-records-panel');
    await expect(restorerPanel.getByTestId('recycle-record-restore-btn')).toBeVisible();
    await expect(restorerPanel.getByTestId('recycle-record-purge-btn')).toHaveCount(0);
    await expect(restorerPanel.getByTestId('recycle-records-restore-all-btn')).toBeVisible();
    await expect(restorerPanel.getByTestId('recycle-records-purge-all-btn')).toHaveCount(0);
    // 仅业务数据恢复权限：文件与内置应用页签不显示恢复/彻底删除按钮
    await restorerWin.getByTestId('recycle-tab-files').click();
    await expect(restorerWin.getByTestId('recycle-files-restore-all-btn')).toHaveCount(0);
    await expect(restorerWin.getByTestId('recycle-files-purge-all-btn')).toHaveCount(0);
    await restorerWin.getByTestId('recycle-tab-records').click();
    await restorerPanel.getByTestId('recycle-record-restore-btn').click();
    await expect(toastOf(page, '记录已恢复')).toBeVisible();
    await expect(restorerPanel.getByTestId('recycle-records-total')).toHaveText('共 0 条');
    const restoredDetail = await request.get(`/api/forms/${form.id}/records/${restorerRecord.id}`, {
      headers: { Authorization: `Bearer ${restorerToken}` },
    });
    expect(restoredDetail.ok()).toBeTruthy();
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);

    // 4) admin 绕过：桌面可见回收站图标，面板显示恢复/彻底删除按钮
    await loginAsAdmin(page);
    const adminWin = await openWindowByIcon(page, 'recycle-bin');
    await expect(adminWin.getByTestId('recycle-records-restore-all-btn')).toBeVisible();
    await expect(adminWin.getByTestId('recycle-records-purge-all-btn')).toBeVisible();
    await adminWin.getByTestId('recycle-tab-files').click();
    await expect(adminWin.getByTestId('recycle-files-restore-all-btn')).toBeVisible();
    await expect(adminWin.getByTestId('recycle-files-purge-all-btn')).toBeVisible();
    await adminWin.getByTestId('recycle-tab-builtin').click();
    const adminBuiltin = adminWin.getByTestId('recycle-builtin-panel');
    await expect(adminBuiltin).toBeVisible();
    await expect(adminBuiltin.locator('.el-table__header')).toContainText('删除人');
    await expect(adminBuiltin.getByTestId('recycle-builtin-restore-all-btn')).toBeVisible();
    await expect(adminBuiltin.getByTestId('recycle-builtin-purge-all-btn')).toBeVisible();
  });

  test('数据页签应用名列（票 #84/#97）：表单菜单与引用该表单的视图菜单逗号分隔全部、无菜单引用显示 —，文件页签不加该列', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const form = await createFormApi(request, adminToken, 'E2E应用名表单');
    await createFormMenuApi(request, adminToken, form.id, 'E2E应用甲');
    await createFormMenuApi(request, adminToken, form.id, 'E2E应用乙');
    const orphanForm = await createFormApi(request, adminToken, 'E2E无菜单表单');
    // 票 #97：视图数据源包含该表单的视图菜单一并计入应用名（此处为单表单数据源）
    const view = (await apiPost(request, adminToken, '/api/views', {
      name: 'E2E应用名视图',
      formId: form.id,
    })) as { id: number };
    await apiPost(request, adminToken, '/api/menus', {
      name: 'E2E视图应用',
      icon: '📋',
      sort: 251,
      contentType: 'view',
      target: view.id,
    });
    // 票 #97：仅视图菜单引用的表单不再显示 —
    const viewOnlyForm = await createFormApi(request, adminToken, 'E2E仅视图表单');
    const viewOnlyView = (await apiPost(request, adminToken, '/api/views', {
      name: 'E2E仅视图视图',
      formId: viewOnlyForm.id,
    })) as { id: number };
    await apiPost(request, adminToken, '/api/menus', {
      name: 'E2E仅视图应用',
      icon: '📋',
      sort: 252,
      contentType: 'view',
      target: viewOnlyView.id,
    });

    const record = await createRecordApi(request, adminToken, form.id, '应用名记录');
    await deleteRecordApi(request, adminToken, form.id, record.id);
    const orphanRecord = await createRecordApi(request, adminToken, orphanForm.id, '无菜单记录');
    await deleteRecordApi(request, adminToken, orphanForm.id, orphanRecord.id);
    const viewOnlyRecord = await createRecordApi(request, adminToken, viewOnlyForm.id, '仅视图记录');
    await deleteRecordApi(request, adminToken, viewOnlyForm.id, viewOnlyRecord.id);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    const panel = win.getByTestId('recycle-records-panel');
    await expect(panel.locator('.el-table__header')).toContainText('应用名');

    const rows = panel.locator('.el-table__body tbody tr');
    const row = rows.filter({ hasText: '应用名记录' });
    await expect(row.getByTestId('recycle-record-app-name')).toHaveText('E2E应用甲,E2E应用乙,E2E视图应用');
    const orphanRow = rows.filter({ hasText: '无菜单记录' });
    await expect(orphanRow.getByTestId('recycle-record-app-name')).toHaveText('—');
    const viewOnlyRow = rows.filter({ hasText: '仅视图记录' });
    await expect(viewOnlyRow.getByTestId('recycle-record-app-name')).toHaveText('E2E仅视图应用');

    // 文件页签不加应用名列
    await win.getByTestId('recycle-tab-files').click();
    const filesPanel = win.getByTestId('recycle-files-panel');
    await expect(filesPanel).toBeVisible();
    await expect(filesPanel.locator('.el-table__header')).not.toContainText('应用名');
  });

  test('数据页签「查看」（票 #84）：回收站窗口内开只读详情标签（无流程按钮、不可编辑、不可保存），不泄漏他人删除的记录', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const form = await createFormApi(request, adminToken, 'E2E查看表单');
    const formMenu = await createFormMenuApi(request, adminToken, form.id, 'E2E查看表单入口');
    const recycleMenuId = await menuIdByCode(request, adminToken, 'recycle-bin');
    const recycleButtons = [
      await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'restoreBusiness'),
      await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'purgeBusiness'),
    ];
    const other = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-view-other',
      name: '他人',
      password: 'other-pass-1',
      roleName: 'E2E他人查看回收站',
      menuIds: [formMenu.id, recycleMenuId],
      buttonConfigIds: recycleButtons,
    });
    const otherToken = await loginToken(request, other.username, other.password);

    const record = await createRecordApi(request, adminToken, form.id, '查看用记录');
    await deleteRecordApi(request, adminToken, form.id, record.id);
    const otherRecord = await createRecordApi(request, otherToken, form.id, '他人删除的记录', formMenu.id);
    await deleteRecordApi(request, otherToken, form.id, otherRecord.id, formMenu.id);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    const panel = win.getByTestId('recycle-records-panel');
    const row = panel.locator('.el-table__body tbody tr').filter({ hasText: '查看用记录' });
    await row.getByTestId('recycle-record-view-btn').click();

    // 回收站窗口内出现「查看」子标签并渲染表单运行时只读详情
    await expect(win.getByTestId('window-tab')).toContainText('查看：E2E查看表单');
    const detail = win.getByTestId('form-runtime-view');
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId('runtime-deleted-readonly-tip')).toBeVisible();
    await expect(detail.getByTestId('runtime-record-id')).toContainText(String(record.id));
    // 已删记录字段值回显（回收站读取接口），输入控件全部禁用
    await expect(detail.locator('.runtime-form input').first()).toHaveValue('查看用记录');
    await expect(detail.locator('.runtime-form input:not([disabled])')).toHaveCount(0);
    // 无保存/草稿/重置按钮，也无流程按钮（提交审批、流程选择、审批人选择）
    await expect(detail.getByTestId('runtime-submit')).toHaveCount(0);
    await expect(detail.getByTestId('runtime-save-draft')).toHaveCount(0);
    await expect(detail.getByTestId('runtime-reset-button')).toHaveCount(0);
    await expect(detail.getByTestId('runtime-submit-approval')).toHaveCount(0);
    await expect(detail.getByTestId('runtime-flow-select')).toHaveCount(0);

    // 关闭子标签回到回收站列表
    await win.getByTestId('window-tab-close').click();
    await expect(panel).toBeVisible();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);

    // 他人删除的记录：列表不可见，读取接口对 admin 同样 404（不豁免）
    await expect(panel.getByText('他人删除的记录')).toHaveCount(0);
    const leaked = await request.get(`/api/recycle/records/${form.id}/${otherRecord.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(leaked.status()).toBe(404);
    const own = await request.get(`/api/recycle/records/${form.id}/${record.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(own.ok()).toBeTruthy();
  });

  test('数据页签「查看」（票 #98）：表单定义被软删后仍可开已删记录只读详情，定义读取按删除人隔离', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const form = await createFormApi(request, adminToken, 'E2E软删定义表单');
    const formMenu = await createFormMenuApi(request, adminToken, form.id, 'E2E软删定义入口');
    const recycleMenuId = await menuIdByCode(request, adminToken, 'recycle-bin');
    const recycleButtons = [
      await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'restoreBusiness'),
      await fixedButtonConfigId(request, adminToken, 'recycle-bin', 'purgeBusiness'),
    ];
    const other = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-softdel-other',
      name: '他人',
      password: 'other-pass-1',
      roleName: 'E2E软删定义他人',
      menuIds: [formMenu.id, recycleMenuId],
      buttonConfigIds: recycleButtons,
    });
    const otherToken = await loginToken(request, other.username, other.password);
    // 仅回收站菜单权限、在该表单下没有本人已删记录的账号（定义读取应 404）
    const bystander = await createUserWithPermissions(request, adminToken, {
      username: 'recycle-softdel-bystander',
      name: '旁观者',
      password: 'bystander-pass-1',
      roleName: 'E2E软删定义旁观',
      menuIds: [recycleMenuId],
      buttonConfigIds: recycleButtons,
    });
    const bystanderToken = await loginToken(request, bystander.username, bystander.password);

    const record = await createRecordApi(request, adminToken, form.id, '软删定义记录');
    await deleteRecordApi(request, adminToken, form.id, record.id);
    const otherRecord = await createRecordApi(request, otherToken, form.id, '他人软删定义记录', formMenu.id);
    await deleteRecordApi(request, otherToken, form.id, otherRecord.id, formMenu.id);

    // 软删表单定义（仅元数据软删，业务表保留）：普通定义接口对软删定义 404
    await apiDelete(request, adminToken, `/api/forms/${form.id}`);
    const plain = await request.get(`/api/forms/${form.id}`, { headers: { Authorization: `Bearer ${adminToken}` } });
    expect(plain.status()).toBe(404);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    const panel = win.getByTestId('recycle-records-panel');
    const row = panel.locator('.el-table__body tbody tr').filter({ hasText: '软删定义记录' });
    await expect(row).toBeVisible();
    await row.getByTestId('recycle-record-view-btn').click();

    // 回收站窗口内开「查看」子标签：定义走含软删的回收站接口，渲染只读详情
    await expect(win.getByTestId('window-tab')).toContainText('查看：E2E软删定义表单');
    const detail = win.getByTestId('form-runtime-view');
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId('runtime-deleted-readonly-tip')).toBeVisible();
    await expect(detail.locator('.runtime-form input').first()).toHaveValue('软删定义记录');
    await expect(detail.locator('.runtime-form input:not([disabled])')).toHaveCount(0);
    await expect(detail.getByTestId('runtime-submit')).toHaveCount(0);

    // 非超管（有回收站菜单权限 + 本人已删记录）读定义不再 403；无本人已删记录者 404（不泄漏他人表单定义）
    const otherDefinition = await request.get(`/api/recycle/forms/${form.id}`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    expect(otherDefinition.status()).toBe(200);
    const bystanderDefinition = await request.get(`/api/recycle/forms/${form.id}`, {
      headers: { Authorization: `Bearer ${bystanderToken}` },
    });
    expect(bystanderDefinition.status()).toBe(404);

    // 隔离不回归：他人删除的记录列表不可见、读取接口对 admin 同样 404
    await expect(panel.getByText('他人软删定义记录')).toHaveCount(0);
    const leaked = await request.get(`/api/recycle/records/${form.id}/${otherRecord.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(leaked.status()).toBe(404);
  });

  test('内置应用页签：展示被删内置应用实体（所属应用/类型/名称/删除人/删除时间），支持单条恢复与彻底删除', async ({
    page,
    request,
  }) => {
    const { token: adminToken } = await adminSession(request);
    const created = (await apiPost(request, adminToken, '/api/menus', {
      name: 'E2E内置应用菜单',
      icon: '🔗',
      sort: 260,
      contentType: 'external',
      target: 'https://example.com/',
    })) as { id: number };
    await apiDelete(request, adminToken, `/api/menus/${created.id}`);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'recycle-bin');
    await win.getByTestId('recycle-tab-builtin').click();
    await expect(win.getByTestId('recycle-tab-builtin')).toHaveAttribute('aria-selected', 'true');
    const panel = win.getByTestId('recycle-builtin-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.el-table__header')).toContainText('所属应用');
    await expect(panel.locator('.el-table__header')).toContainText('删除人');
    const row = panel.locator('.el-table__body tbody tr').filter({ hasText: 'E2E内置应用菜单' });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('recycle-builtin-app-name')).toHaveText('应用管理');
    await expect(row.getByTestId('recycle-builtin-type')).toHaveText('菜单');
    await expect(row.getByTestId('recycle-builtin-name')).toHaveText('E2E内置应用菜单');
    await expect(row.getByTestId('recycle-builtin-deleted-by')).toHaveText('超级管理员');
    await expect(row.getByTestId('recycle-builtin-deleted-at')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    // 单条恢复：回到菜单列表，内置应用页签不再显示
    await row.getByTestId('recycle-builtin-restore-btn').click();
    await expect(toastOf(page, '已恢复')).toBeVisible();
    await expect(panel.getByTestId('recycle-builtin-total')).toHaveText('共 0 条数据');
    const menusAfterRestore = (await apiGet(request, adminToken, '/api/menus?pageSize=100')) as {
      list: Array<{ id: number }>;
    };
    expect(menusAfterRestore.list.some((menu) => menu.id === created.id)).toBe(true);

    // 再次删除后彻底删除：确认弹窗 → 菜单物理删除
    await apiDelete(request, adminToken, `/api/menus/${created.id}`);
    await win.getByTestId('recycle-tab-records').click();
    await win.getByTestId('recycle-tab-builtin').click();
    const purgeRow = panel.locator('.el-table__body tbody tr').filter({ hasText: 'E2E内置应用菜单' });
    await expect(purgeRow).toHaveCount(1);
    await purgeRow.getByTestId('recycle-builtin-purge-btn').click();
    await expect(visibleMessageBox(page)).toContainText('彻底删除');
    await visibleMessageBox(page).getByRole('button', { name: '彻底删除' }).click();
    await expect(toastOf(page, '已彻底删除')).toBeVisible();
    await expect(panel.getByTestId('recycle-builtin-total')).toHaveText('共 0 条数据');
  });
});
