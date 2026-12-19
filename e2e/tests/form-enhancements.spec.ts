import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  clickPaletteItem,
  createApprovalFlowFixture,
  fillRight,
  loginAsAdmin,
  rightItem,
  windowFor,
} from '../helpers';

/** 表单设计增强（#32）用例后清理：菜单 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, flows: true, forms: true });
});

interface FormBody {
  id: number;
  name: string;
  draftEnabled: boolean;
  mergeSaveSubmit: boolean;
  buttons: Array<{ buttonId: number; label: string; icon: string; visible: boolean; sort: number }>;
  fields: Array<{ name: string; label: string; type: string; required: boolean }>;
}

interface RecordBody {
  id: number;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

test.describe('表单设计增强（#32）：草稿与合并保存提交（Seam B）', () => {
  test('表单设置启用草稿 → 运行时保存草稿跳过必填校验 → 重新打开回填并正式保存', async ({ page, request }) => {
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 表单设计器：字段 + 表单设置开启「启用草稿」 ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('草稿增强测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_enh_draft');

    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    await rightItem(designer, '是否必填').locator('.el-switch').click();
    await clickPaletteItem(designer, '多行文本');
    await fillRight(designer, '字段 ID', 'note');
    await fillRight(designer, '字段名称', '备注');

    await designer.getByTestId('designer-settings-btn').click();
    const settingsDialog = page.getByTestId('designer-settings-dialog');
    await expect(settingsDialog).toBeVisible();
    await settingsDialog.getByTestId('settings-draft-enabled').click();
    await settingsDialog.getByTestId('settings-confirm').click();
    await expect(settingsDialog).toBeHidden();

    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<FormBody>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '草稿增强测试单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.draftEnabled).toBe(true);
    expect(savedForm!.mergeSaveSubmit).toBe(false);
    expect(savedForm!.buttons).toHaveLength(3);

    // ---------- 2. 创建表单菜单并打开运行时 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '草稿增强测试',
      icon: '📝',
      sort: 241,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('草稿增强测试单');
    await expect(runtimeWin.getByTestId('runtime-save-draft')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-submit-approval')).toHaveCount(0);

    // ---------- 3. 保存草稿：不填必填标题也能保存，flow_status = none ----------
    await runtimeWin.getByTestId('runtime-field-note').fill('草稿备注');
    await runtimeWin.getByTestId('runtime-save-draft').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('草稿已保存');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    expect(recordId).toBeGreaterThan(0);
    const draftRecord = (await apiGet(
      request,
      token,
      `/api/forms/${savedForm!.id}/records/${recordId}`,
    )) as RecordBody;
    expect(draftRecord).toMatchObject({ title: null, note: '草稿备注', flowStatus: 'none' });

    // ---------- 4. 重新打开记录回填草稿继续编辑 → 补齐必填正式保存 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-field-note')).toHaveValue('草稿备注');
    await restoredWin.getByTestId('runtime-field-title').fill('补齐标题');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const savedRecord = (await apiGet(
      request,
      token,
      `/api/forms/${savedForm!.id}/records/${recordId}`,
    )) as RecordBody;
    expect(savedRecord).toMatchObject({ title: '补齐标题', note: '草稿备注', flowStatus: 'none' });
  });

  test('合并保存与提交：不显示单独保存按钮，提交按钮一步保存并发起审批', async ({ page, request }) => {
    const { token, adminId } = await adminSession(request);
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '合并提交测试单',
      tableName: 'e2e_enh_merge',
      flowName: '合并提交流程',
      approverIds: [adminId],
    });
    await apiPut(request, token, `/api/forms/${fixture.formId}`, { mergeSaveSubmit: true });
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '合并提交测试',
      icon: '📝',
      sort: 242,
      contentType: 'form',
      target: String(fixture.formId),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('合并提交测试单');

    // 合并保存与提交：不显示单独「保存」按钮，只显示「提交」按钮（新记录也可提交）
    await expect(runtimeWin.getByTestId('runtime-submit')).toHaveCount(0);
    const submitButton = runtimeWin.getByTestId('runtime-submit-approval');
    await expect(submitButton).toBeVisible();
    await expect(submitButton).toContainText('提交');

    // 未填必填时提交被前端拦截，不产生记录
    await submitButton.click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toHaveCount(0);
    expect(((await apiGet(request, token, `/api/forms/${fixture.formId}/records`)) as { total: number }).total).toBe(0);

    // 填写后一步保存并发起审批
    await runtimeWin.getByTestId('runtime-field-title').fill('合并提交记录');
    await submitButton.click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
    await expect(runtimeWin.getByTestId('runtime-flow-status')).toHaveAttribute('data-flow-status', 'pending');

    const records = (await apiGet(request, token, `/api/forms/${fixture.formId}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ title: '合并提交记录', flowStatus: 'pending' });
    expect(records.list[0].flowInstanceId).toBeGreaterThan(0);
  });
});
