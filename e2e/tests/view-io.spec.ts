import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupFileData,
  cleanupTestData,
  createUserWithPermissions,
  fillControl,
  loginAs,
  loginAsAdmin,
  pickFrom,
  pickSelectOption,
  toastOf,
} from '../helpers';

/** 用例后清理测试数据：用户/角色 → 菜单 → 视图 → 表单 → 文件 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, forms: true });
  await cleanupFileData(request);
});

const TARGET_FIELDS = [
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
];

const SOURCE_FIELDS = [
  { name: 'title', label: '标题', type: 'input' },
  { name: 'amount', label: '金额', type: 'input' },
  { name: 'status', label: '状态', type: 'input' },
];

interface UploadedFileBody {
  id: number;
  url: string;
}

interface ViewBody {
  id: number;
  name: string;
  buttons: Array<{
    action: string | null;
    buttonId: number;
    label: string;
    icon: string;
    position: string;
    visible: boolean;
    sort: number;
    templateUrl: string;
  }>;
}

interface GrantButtonNode {
  configId: number;
  code: string;
  buttonCode: string;
  name: string;
  label: string;
}

interface GrantMenuNode {
  id: number;
  code: string | null;
  children: GrantButtonNode[];
}

async function uploadFile(
  request: APIRequestContext,
  token: string,
  name: string,
  buffer: Buffer,
): Promise<UploadedFileBody> {
  const res = await request.post('/api/files/upload', {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      source: 'system',
      file: {
        name,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer,
      },
    },
  });
  expect(res.ok(), `POST /api/files/upload ${name}`).toBeTruthy();
  const payload = (await res.json()).data as UploadedFileBody[];
  return payload[0];
}

async function exportViewBuffer(
  request: APIRequestContext,
  token: string,
  viewId: number,
  filters?: unknown[],
): Promise<Buffer> {
  const query = filters && filters.length > 0 ? `?filters=${encodeURIComponent(JSON.stringify(filters))}` : '';
  const res = await request.get(`/api/views/${viewId}/export${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.ok(), `GET /api/views/${viewId}/export`).toBeTruthy();
  expect(res.headers()['content-type']).toContain('spreadsheetml.sheet');
  return Buffer.from(await res.body());
}

async function createView(
  request: APIRequestContext,
  token: string,
  payload: Record<string, unknown>,
): Promise<ViewBody> {
  return (await apiPost(request, token, '/api/views', payload)) as ViewBody;
}

async function createMenu(
  request: APIRequestContext,
  token: string,
  viewId: number,
  name: string,
): Promise<{ id: number; name: string }> {
  return (await apiPost(request, token, '/api/menus', {
    name,
    icon: 'View',
    sort: 95,
    contentType: 'view',
    target: String(viewId),
  })) as { id: number; name: string };
}

async function roleGrantButtons(request: APIRequestContext, token: string, menuId: number): Promise<GrantButtonNode[]> {
  const data = (await apiGet(request, token, '/api/roles/grant-options')) as { tree: GrantMenuNode[] };
  const node = data.tree.find((item) => item.id === menuId);
  expect(node, `grant tree menu ${menuId}`).toBeTruthy();
  return node!.children;
}

test.describe('视图标准按钮与导入/导出/导入模板（Seam B）', () => {
  test('设计器：固定 8 个标准按钮、默认带入 4 个、导入模板地址配置与回显', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '标准按钮表单',
      tableName: 'e2e_vio_design_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const templateFile = await uploadFile(request, token, '导入模板.xlsx', Buffer.from('PK fake template'));

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const designWin = page.locator('[data-testid="window"][data-menu-code="view-design"]');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('view-manage-page')).toBeVisible();
    await designWin.getByTestId('view-create-btn').click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();

    await designer.getByTestId('view-designer-name').fill('E2E 标准按钮视图');
    await pickSelectOption(page, 'view-designer-form', '标准按钮表单');

    const buttonSection = designer.getByTestId('designer-button-config');
    const buttonRows = buttonSection.getByTestId('designer-button-table').locator('.el-table__body tbody tr');
    await expect(buttonRows).toHaveCount(4);
    await expect(buttonRows.nth(0)).toContainText('新增');
    await expect(buttonRows.nth(0)).toContainText('action:add');
    await expect(buttonRows.nth(1)).toContainText('编辑');
    await expect(buttonRows.nth(1)).toContainText('action:edit');
    await expect(buttonRows.nth(2)).toContainText('删除');
    await expect(buttonRows.nth(2)).toContainText('action:delete');
    await expect(buttonRows.nth(3)).toContainText('查看');
    await expect(buttonRows.nth(3)).toContainText('action:view');
    await expect(buttonSection).toContainText('批量删除与删除共用删除权限');

    const addSelect = designer.getByTestId('view-button-add-select');
    for (const [index, optionText] of [
      '（action:import）',
      '（action:importTemplate）',
      '（action:export）',
      '（action:batchDelete）',
    ].entries()) {
      await pickFrom(page, addSelect, optionText);
      await designer.getByTestId('view-button-add-btn').click();
      await expect(buttonRows).toHaveCount(5 + index);
    }
    await expect(buttonRows.nth(4)).toContainText('导入');
    await expect(buttonRows.nth(4).getByTestId('view-button-template-url')).toHaveCount(0);
    await expect(buttonRows.nth(5)).toContainText('导入模板');
    await fillControl(buttonRows.nth(5).getByTestId('view-button-template-url'), templateFile.url);
    await expect(buttonRows.nth(6)).toContainText('导出');
    await expect(buttonRows.nth(7)).toContainText('批量删除');

    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();

    const views = await apiGetList<ViewBody>(request, token, '/api/views');
    const saved = views.find((item) => item.name === 'E2E 标准按钮视图')!;
    expect(saved).toBeTruthy();
    expect(saved.buttons.map((button) => button.action)).toEqual([
      'add',
      'edit',
      'delete',
      'view',
      'import',
      'importTemplate',
      'export',
      'batchDelete',
    ]);
    expect(saved.buttons.map((button) => button.sort)).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
    expect(saved.buttons[0].position).toBe('toolbar');
    expect(saved.buttons[1].position).toBe('row');
    expect(saved.buttons[5].templateUrl).toBe(templateFile.url);
    expect(
      saved.buttons.filter((button) => button.action !== 'importTemplate').every((button) => button.templateUrl === ''),
    ).toBeTruthy();

    const viewRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    await viewRows.filter({ hasText: 'E2E 标准按钮视图' }).getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    const editRows = designer
      .getByTestId('designer-button-config')
      .getByTestId('designer-button-table')
      .locator('.el-table__body tbody tr');
    await expect(editRows).toHaveCount(8);
    await expect(editRows.nth(5).getByTestId('view-button-template-url')).toHaveValue(templateFile.url);
    await designer.getByTestId('designer-cancel-btn').click();
    await expect(designer).toBeHidden();
    await designWin.getByTestId('window-close').click();
    expect(form.id).toBeGreaterThan(0);
  });

  test('运行时：筛选导出全部页下载、导入成功整批新增、错误文件整体不写入并列出错误行、模板下载', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const targetForm = (await apiPost(request, token, '/api/forms', {
      name: '导入目标表单',
      tableName: 'e2e_vio_target_form',
      fields: TARGET_FIELDS,
    })) as { id: number };
    for (let index = 1; index <= 24; index += 1) {
      await apiPost(request, token, `/api/forms/${targetForm.id}/records`, {
        title: `目标记录${index}`,
        amount: index,
        status: index % 2 === 1 ? 'todo' : 'done',
      });
    }

    const sourceForm = (await apiPost(request, token, '/api/forms', {
      name: '导入源表单',
      tableName: 'e2e_vio_source_form',
      fields: SOURCE_FIELDS,
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${sourceForm.id}/records`, {
      title: '导入甲',
      amount: '123',
      status: '待处理',
    });
    await apiPost(request, token, `/api/forms/${sourceForm.id}/records`, {
      title: '导入乙',
      amount: '456',
      status: '已完成',
    });
    const sourceView = await createView(request, token, {
      name: '导入源视图',
      sourceType: 'single',
      formId: sourceForm.id,
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
        { field: 'status', title: '状态' },
      ],
      searchItems: [],
      pageSize: 20,
    });
    const validBuffer = await exportViewBuffer(request, token, sourceView.id);
    expect(validBuffer.length).toBeGreaterThan(500);

    // 再补两条非法源数据（缺必填标题 / 金额非数字 / 非法选项），导出的 xlsx 用于错误导入校验
    for (const record of [
      { title: '错误行一', amount: 'abc', status: '不存在' },
      { amount: '100', status: '待处理' },
    ]) {
      await apiPost(request, token, `/api/forms/${sourceForm.id}/records`, record);
    }
    const invalidBuffer = await exportViewBuffer(request, token, sourceView.id);
    expect(invalidBuffer.length).toBeGreaterThan(500);

    const templateFile = await uploadFile(request, token, '导入模板.xlsx', validBuffer);
    const targetView = await createView(request, token, {
      name: '导入导出目标视图',
      sourceType: 'single',
      formId: targetForm.id,
      selectionMode: 'multi',
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
        { field: 'status', title: '状态' },
      ],
      searchItems: [{ field: 'status', operator: 'eq', control: 'select' }],
      buttons: [
        { action: 'add', label: '', icon: '', position: 'toolbar', visible: true, sort: 10, templateUrl: '' },
        { action: 'import', label: '', icon: '', position: 'toolbar', visible: true, sort: 20, templateUrl: '' },
        {
          action: 'importTemplate',
          label: '',
          icon: '',
          position: 'toolbar',
          visible: true,
          sort: 30,
          templateUrl: templateFile.url,
        },
        { action: 'export', label: '', icon: '', position: 'toolbar', visible: true, sort: 40, templateUrl: '' },
        { action: 'batchDelete', label: '', icon: '', position: 'toolbar', visible: true, sort: 50, templateUrl: '' },
        { action: 'edit', label: '', icon: '', position: 'row', visible: true, sort: 60, templateUrl: '' },
        { action: 'delete', label: '', icon: '', position: 'row', visible: true, sort: 70, templateUrl: '' },
        { action: 'view', label: '', icon: '', position: 'row', visible: true, sort: 80, templateUrl: '' },
      ],
      pageSize: 10,
    });
    const menu = await createMenu(request, token, targetView.id, '导入导出目标台账');

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('导入导出目标视图');
    await expect(viewWin.getByTestId('view-toolbar-btn-import')).toBeVisible();
    await expect(viewWin.getByTestId('view-toolbar-btn-importTemplate')).toBeVisible();
    await expect(viewWin.getByTestId('view-toolbar-btn-export')).toBeVisible();
    await expect(viewWin.getByTestId('view-toolbar-btn-batchDelete')).toBeVisible();

    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(10);

    // 按筛选条件导出（当前页仅 10 行，服务端导出全部匹配的 12 行，跨 2 页）
    await pickFrom(page, viewWin.getByTestId('view-search-select-status'), '待处理');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(viewWin.getByTestId('view-pagination')).toContainText('12');
    await expect(rows).toHaveCount(10);
    const exportPromise = page.waitForEvent('download');
    await viewWin.getByTestId('view-toolbar-btn-export').click();
    const exportDownload = await exportPromise;
    expect(exportDownload.suggestedFilename()).toBe('导入导出目标视图.xlsx');
    const exportedBytes = readFileSync((await exportDownload.path())!);
    expect(exportedBytes.length).toBeGreaterThan(500);
    expect(exportedBytes.subarray(0, 2).toString('utf8')).toBe('PK');
    await viewWin.getByTestId('view-search-reset').click();
    await expect(viewWin.getByTestId('view-pagination')).toContainText('24');

    // 导入模板下载：站内 /files/<uuid> 直链文件内容一致
    const templatePromise = page.waitForEvent('download');
    await viewWin.getByTestId('view-toolbar-btn-importTemplate').click();
    const templateDownload = await templatePromise;
    expect(templateDownload.suggestedFilename()).toContain('导入模板');
    expect(templateDownload.suggestedFilename().endsWith('.xlsx')).toBeTruthy();
    expect(readFileSync((await templateDownload.path())!).equals(validBuffer)).toBeTruthy();

    // 导入合法文件：整批新增
    await viewWin.getByTestId('view-toolbar-btn-import').click();
    await expect(page.getByTestId('view-import-dialog')).toBeVisible();
    await page.getByTestId('view-import-file').setInputFiles({
      name: '合法导入.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: validBuffer,
    });
    await page.getByTestId('view-import-submit').click();
    await expect(toastOf(page, '已导入 2 条记录')).toBeVisible();
    await expect(page.getByTestId('view-import-dialog')).toBeHidden();
    await expect(viewWin.getByTestId('view-runtime-table')).toContainText('导入甲');
    const afterImport = (await apiGet(request, token, `/api/views/${targetView.id}/data?page=1&pageSize=100`)) as {
      total: number;
      list: Array<Record<string, unknown>>;
    };
    expect(afterImport.total).toBe(26);

    // 导入错误文件：整体不写入，弹窗列出错误行号与原因
    await viewWin.getByTestId('view-toolbar-btn-import').click();
    await expect(page.getByTestId('view-import-dialog')).toBeVisible();
    await page.getByTestId('view-import-file').setInputFiles({
      name: '错误导入.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: invalidBuffer,
    });
    await page.getByTestId('view-import-submit').click();
    const errorBox = page.getByTestId('view-import-errors');
    await expect(errorBox).toBeVisible();
    const errorRows = errorBox.getByTestId('view-import-error-row');
    await expect(errorRows).toHaveCount(2);
    await expect(errorBox).toContainText('第 2 行');
    await expect(errorBox).toContainText('第 3 行');
    await expect(errorBox).toContainText('字段「标题」为必填项');
    await expect(errorBox).toContainText('字段「金额」必须是数字');
    await expect(errorBox).toContainText('字段「状态」的值不在可选项中');
    await expect(toastOf(page, '导入校验未通过')).toBeVisible();
    const afterInvalid = (await apiGet(request, token, `/api/views/${targetView.id}/data?page=1&pageSize=100`)) as {
      total: number;
      list: Array<Record<string, unknown>>;
    };
    expect(afterInvalid.total).toBe(26);
    expect(afterInvalid.list.some((record) => record.title === '错误行一')).toBeFalsy();
    await page.keyboard.press('Escape');
    await viewWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('权限：批量删除仅需删除权限（与删除共用权限码）；导入/导出/模板按动作按钮权限显隐且导出可用', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '权限导入导出表单',
      tableName: 'e2e_vio_perm_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    for (const title of ['权限记录甲', '权限记录乙', '权限记录丙']) {
      await apiPost(request, token, `/api/forms/${form.id}/records`, { title });
    }
    const templateFile = await uploadFile(request, token, '权限导入模板.xlsx', Buffer.from('PK permission template'));
    const view = await createView(request, token, {
      name: '权限导入导出视图',
      sourceType: 'single',
      formId: form.id,
      selectionMode: 'multi',
      columns: [{ field: 'title', title: '标题' }],
      searchItems: [],
      buttons: [
        { action: 'add', label: '', icon: '', position: 'toolbar', visible: true, sort: 10, templateUrl: '' },
        { action: 'edit', label: '', icon: '', position: 'row', visible: true, sort: 20, templateUrl: '' },
        { action: 'delete', label: '', icon: '', position: 'row', visible: true, sort: 30, templateUrl: '' },
        { action: 'view', label: '', icon: '', position: 'row', visible: true, sort: 40, templateUrl: '' },
        { action: 'import', label: '', icon: '', position: 'toolbar', visible: true, sort: 50, templateUrl: '' },
        {
          action: 'importTemplate',
          label: '',
          icon: '',
          position: 'toolbar',
          visible: true,
          sort: 60,
          templateUrl: templateFile.url,
        },
        { action: 'export', label: '', icon: '', position: 'toolbar', visible: true, sort: 70, templateUrl: '' },
        { action: 'batchDelete', label: '', icon: '', position: 'toolbar', visible: true, sort: 80, templateUrl: '' },
      ],
      pageSize: 20,
    });
    const menu = await createMenu(request, token, view.id, '权限导入导出台账');
    const grantButtons = await roleGrantButtons(request, token, menu.id);
    expect(grantButtons.map((button) => button.code)).not.toContain(`menu:${menu.id}:batchDelete`);
    expect(grantButtons).toHaveLength(7);
    const configIdOf = (buttonCode: string): number => {
      const found = grantButtons.find((button) => button.buttonCode === buttonCode);
      expect(found, buttonCode).toBeTruthy();
      return found!.configId;
    };
    const deleteConfigId = configIdOf('action:delete');
    const importConfigId = configIdOf('action:import');
    const exportConfigId = configIdOf('action:export');
    const templateConfigId = configIdOf('action:importTemplate');

    const deleteUser = await createUserWithPermissions(request, token, {
      username: 'e2e_vio_delete_user',
      name: '视图仅删除用户',
      password: 'e2e-view-pass',
      roleName: 'e2e-vio-delete-role',
      menuIds: [menu.id],
      buttonConfigIds: [deleteConfigId],
    });
    const ioUser = await createUserWithPermissions(request, token, {
      username: 'e2e_vio_io_user',
      name: '视图导入导出用户',
      password: 'e2e-view-pass',
      roleName: 'e2e-vio-io-role',
      menuIds: [menu.id],
      buttonConfigIds: [importConfigId, exportConfigId, templateConfigId],
    });

    // 仅删除权限：行删除 + 批量删除可见（批量删除共用 menu:<menuId>:delete），其它动作不可见；可执行批量删除
    await loginAs(page, deleteUser.username, deleteUser.password);
    const deleteIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(deleteIcon).toBeVisible();
    await deleteIcon.dblclick();
    const deleteWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(deleteWin.getByTestId('view-runtime-view')).toBeVisible();
    await deleteWin.getByTestId('window-maximize').click();
    await expect(deleteWin.getByTestId('view-toolbar-btn-batchDelete')).toBeVisible();
    await expect(deleteWin.getByTestId('view-row-delete-btn')).toHaveCount(3);
    await expect(deleteWin.getByTestId('view-toolbar-btn-import')).toHaveCount(0);
    await expect(deleteWin.getByTestId('view-toolbar-btn-export')).toHaveCount(0);
    await expect(deleteWin.getByTestId('view-toolbar-btn-importTemplate')).toHaveCount(0);
    const deleteRows = deleteWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(deleteRows).toHaveCount(3);
    await deleteRows.nth(0).locator('.el-checkbox').click();
    await expect(deleteWin.getByTestId('view-selection-summary')).toContainText('已选 1 项');
    await deleteWin.getByTestId('view-toolbar-btn-batchDelete').click();
    const confirmBox = page.locator('.el-message-box');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText('确定删除选中的 1 条记录吗');
    await confirmBox.locator('.el-button--primary').click();
    await expect(toastOf(page, '已删除 1 条记录')).toBeVisible();
    await expect(deleteRows).toHaveCount(2);
    await deleteWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login/);

    // 导入/导出/导入模板权限：仅对应按钮可见；导出与模板下载携带视图入口菜单权限校验通过
    await loginAs(page, ioUser.username, ioUser.password);
    const ioIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(ioIcon).toBeVisible();
    await ioIcon.dblclick();
    const ioWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(ioWin.getByTestId('view-runtime-view')).toBeVisible();
    await ioWin.getByTestId('window-maximize').click();
    await expect(ioWin.getByTestId('view-toolbar-btn-import')).toBeVisible();
    await expect(ioWin.getByTestId('view-toolbar-btn-importTemplate')).toBeVisible();
    await expect(ioWin.getByTestId('view-toolbar-btn-export')).toBeVisible();
    await expect(ioWin.getByTestId('view-toolbar-btn-batchDelete')).toHaveCount(0);
    await expect(ioWin.getByTestId('view-row-delete-btn')).toHaveCount(0);
    await expect(ioWin.getByTestId('view-row-edit-btn')).toHaveCount(0);
    await expect(ioWin.getByTestId('view-add-btn')).toHaveCount(0);
    const ioRows = ioWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(ioRows).toHaveCount(2);

    const roleExportPromise = page.waitForEvent('download');
    await ioWin.getByTestId('view-toolbar-btn-export').click();
    const roleExportDownload = await roleExportPromise;
    expect(roleExportDownload.suggestedFilename()).toBe('权限导入导出视图.xlsx');
    expect(
      readFileSync((await roleExportDownload.path())!)
        .subarray(0, 2)
        .toString('utf8'),
    ).toBe('PK');

    const roleTemplatePromise = page.waitForEvent('download');
    await ioWin.getByTestId('view-toolbar-btn-importTemplate').click();
    const roleTemplateDownload = await roleTemplatePromise;
    expect(roleTemplateDownload.suggestedFilename().endsWith('.xlsx')).toBeTruthy();
    expect(readFileSync((await roleTemplateDownload.path())!).toString('utf8')).toBe('PK permission template');

    await ioWin.getByTestId('view-toolbar-btn-import').click();
    await expect(page.getByTestId('view-import-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await ioWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('组合/API 视图运行时：导入按钮禁用并提示仅单表单可用', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '限制数据源表单',
      tableName: 'e2e_vio_limit_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const joinView = await createView(request, token, {
      name: '组合导入限制视图',
      sourceType: 'join',
      formId: form.id,
      columns: [{ field: 'title', title: '标题' }],
      searchItems: [],
      buttons: [
        { action: 'import', label: '', icon: '', position: 'toolbar', visible: true, sort: 10, templateUrl: '' },
        { action: 'export', label: '', icon: '', position: 'toolbar', visible: true, sort: 20, templateUrl: '' },
      ],
      pageSize: 20,
    });
    const serverPort = process.env.E2E_SERVER_PORT || '7101';
    const apiView = await createView(request, token, {
      name: 'API导入限制视图',
      sourceType: 'api',
      apiConfig: {
        url: `http://127.0.0.1:${serverPort}/api/views/button-options`,
        method: 'GET',
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
        pageParam: 'page',
        pageSizeParam: 'pageSize',
        listPath: 'data.buttons',
        totalPath: null,
        timeoutMs: 5000,
      },
      columns: [{ field: 'name', title: '名称' }],
      searchItems: [],
      buttons: [
        { action: 'import', label: '', icon: '', position: 'toolbar', visible: true, sort: 10, templateUrl: '' },
        { action: 'export', label: '', icon: '', position: 'toolbar', visible: true, sort: 20, templateUrl: '' },
      ],
      pageSize: 20,
      selectionMode: 'none',
    });
    const joinMenu = await createMenu(request, token, joinView.id, '组合导入限制台账');
    const apiMenu = await createMenu(request, token, apiView.id, 'API导入限制台账');

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${joinMenu.id}"]`).dblclick();
    const joinWin = page.locator(`[data-testid="window"][data-menu-id="${joinMenu.id}"]`);
    await expect(joinWin.getByTestId('view-runtime-view')).toBeVisible();
    await joinWin.getByTestId('window-maximize').click();
    await expect(joinWin.getByTestId('view-runtime-view')).toHaveAttribute('data-source-type', 'join');
    await expect(joinWin.getByTestId('view-toolbar-btn-import')).toBeDisabled();
    await expect(joinWin.getByTestId('view-import-disabled-hint')).toContainText('仅数据源为单表单的视图支持导入');
    await expect(joinWin.getByTestId('view-toolbar-btn-export')).toBeEnabled();
    await joinWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    await page.locator(`.desktop-icon[data-menu-id="${apiMenu.id}"]`).dblclick();
    const apiWin = page.locator(`[data-testid="window"][data-menu-id="${apiMenu.id}"]`);
    await expect(apiWin.getByTestId('view-runtime-view')).toBeVisible();
    await apiWin.getByTestId('window-maximize').click();
    await expect(apiWin.getByTestId('view-runtime-view')).toHaveAttribute('data-source-type', 'api');
    await expect(apiWin.getByTestId('view-toolbar-btn-import')).toBeDisabled();
    await expect(apiWin.getByTestId('view-import-disabled-hint')).toContainText('仅数据源为单表单的视图支持导入');
    await expect(apiWin.getByTestId('view-toolbar-btn-export')).toBeEnabled();
    await apiWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });
});
