import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillControl,
  fillRight,
  loginAsAdmin,
  openDesignerFormConfig,
  openDesignerForNewForm,
  openRuntimeMenu,
  toastOf,
  windowFor,
} from '../helpers';

/** 表单事件持久化用例后清理：菜单 → 表单软删 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

const ON_SUBMIT_SCRIPT = [
  'function onSubmit($inject) {',
  '  const api = $inject.api;',
  "  api.message('表单提交事件执行一次');",
  '}',
].join('\n');

const ON_RESET_SCRIPT = [
  'function onReset($inject) {',
  '  const api = $inject.api;',
  "  api.message('表单重置事件执行一次');",
  '}',
].join('\n');

interface SavedForm {
  id: number;
  name: string;
  option: Record<string, unknown>;
  settings?: { events?: Record<string, string> };
}

test.describe('表单事件持久化（Seam B）', () => {
  test('onSubmit/onReset 完整函数形式双写 $FNX: 与 settings.events，运行时提交/重置各执行一次', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await loginAsAdmin(page);
    const { token } = await adminSession(request);
    const designer = await openDesignerForNewForm(page, '表单事件双写测试单');
    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');

    await openDesignerFormConfig(designer);
    const formConfig = designer.getByTestId('lc-form-config');
    await formConfig.getByTestId('settings-event-submit-btn').click();
    const dialog = page.getByTestId('event-config-dialog');
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('event-config-editor'), ON_SUBMIT_SCRIPT);
    await dialog.getByTestId('event-config-item-onReset').click();
    await fillControl(dialog.getByTestId('event-config-editor'), ON_RESET_SCRIPT);
    await dialog.getByTestId('event-config-save').click();
    await expect(dialog).toBeHidden();

    await clickDesignerToolbar(designer, '保存');
    await expect(page.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '表单事件双写测试单');
    expect(savedForm).toBeTruthy();
    expect(String(savedForm!.option.onSubmit ?? '')).toMatch(/^\$FNX:/);
    expect(String(savedForm!.option.onSubmit ?? '')).toContain('表单提交事件执行一次');
    expect(String(savedForm!.option.onReset ?? '')).toMatch(/^\$FNX:/);
    expect(String(savedForm!.option.onReset ?? '')).toContain('表单重置事件执行一次');
    expect(savedForm!.settings?.events?.onSubmit).toBe(ON_SUBMIT_SCRIPT);
    expect(savedForm!.settings?.events?.onReset).toBe(ON_RESET_SCRIPT);

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '表单事件双写菜单',
      icon: '🧾',
      sort: 35,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };

    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await runtimeWin.getByTestId('runtime-field-title').fill('事件测试');
    await runtimeWin.getByTestId('runtime-reset-button').click();
    await expect(toastOf(page, '表单重置事件执行一次')).toBeVisible();
    await expect(page.locator('.el-message').filter({ hasText: '表单重置事件执行一次' })).toHaveCount(1);
    await runtimeWin.getByTestId('runtime-field-title').fill('事件测试');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(toastOf(page, '表单提交事件执行一次')).toBeVisible();
    await expect(page.locator('.el-message').filter({ hasText: '表单提交事件执行一次' })).toHaveCount(1);
  });

  test('表单事件与按钮事件均拒绝裸语句体并提示完整函数形式（Seam B）', async ({ page }) => {
    test.setTimeout(180_000);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '表单事件格式校验测试单');
    await openDesignerFormConfig(designer);
    const formConfig = designer.getByTestId('lc-form-config');
    await formConfig.getByTestId('settings-event-submit-btn').click();
    const dialog = page.getByTestId('event-config-dialog');
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('event-config-editor'), "api.message('裸语句体');");
    await dialog.getByTestId('event-config-save').click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('event-config-error')).toContainText('完整函数形式');
    await expect(dialog.getByTestId('event-config-error')).toContainText('function onSubmit($inject){...}');
    await dialog.getByTestId('event-config-cancel').click();

    // 复用同一事件配置弹窗的按钮事件严格校验保持不变
    await formConfig.getByTestId('settings-custom-button-add').click();
    await formConfig.getByTestId('settings-custom-button-event-custom1').click();
    const buttonDialog = page.getByTestId('event-config-dialog');
    await expect(buttonDialog).toBeVisible();
    await fillControl(buttonDialog.getByTestId('event-config-editor'), "api.message('按钮裸语句体');");
    await buttonDialog.getByTestId('event-config-save').click();
    await expect(buttonDialog).toBeVisible();
    await expect(buttonDialog.getByTestId('event-config-error')).toContainText('function onClick($inject){...}');
  });

  test('双通道同时存在时运行时优先执行 $FNX: 且仅执行一次（Seam B）', async ({ page, request }) => {
    test.setTimeout(180_000);
    await loginAsAdmin(page);
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/forms', {
      name: '表单事件优先级测试单',
      rule: [{ type: 'input', field: 'title', title: '标题' }],
      option: {
        onSubmit: '$FNX:const api = $inject.api; api.message("优先提交事件");',
        onReset: '$FNX:const api = $inject.api; api.message("优先重置事件");',
      },
      settings: {
        events: {
          onSubmit: 'function onSubmit($inject) { $inject.api.message("兜底提交事件"); }',
          onReset: 'function onReset($inject) { $inject.api.message("兜底重置事件"); }',
        },
      },
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '表单事件优先级菜单',
      icon: '🧾',
      sort: 36,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };

    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await runtimeWin.getByTestId('runtime-field-title').fill('优先级测试');
    await runtimeWin.getByTestId('runtime-reset-button').click();
    await expect(page.locator('.el-message').filter({ hasText: '优先重置事件' })).toHaveCount(1);
    await expect(page.locator('.el-message').filter({ hasText: '兜底重置事件' })).toHaveCount(0);
    await runtimeWin.getByTestId('runtime-field-title').fill('优先级测试');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(page.locator('.el-message').filter({ hasText: '优先提交事件' })).toHaveCount(1);
    await expect(page.locator('.el-message').filter({ hasText: '兜底提交事件' })).toHaveCount(0);
  });

  test('清空表单事件后双通道同步移除，运行时不再执行旧事件（Seam B）', async ({ page, request }) => {
    test.setTimeout(180_000);
    await loginAsAdmin(page);
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/forms', {
      name: '表单事件清空测试单',
      rule: [{ type: 'input', field: 'title', title: '标题' }],
      option: {
        onSubmit: '$FNX:const api = $inject.api; api.message("旧提交事件");',
        onReset: '$FNX:const api = $inject.api; api.message("旧重置事件");',
      },
      settings: {
        events: {
          onSubmit: ON_SUBMIT_SCRIPT,
          onReset: ON_RESET_SCRIPT,
        },
      },
    })) as { id: number };

    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '表单事件清空测试单' });
    await expect(row).toHaveCount(1);
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await openDesignerFormConfig(designer);
    await designer.getByTestId('lc-form-config').getByTestId('settings-event-submit-btn').click();
    const dialog = page.getByTestId('event-config-dialog');
    await expect(dialog).toBeVisible();
    await fillControl(dialog.getByTestId('event-config-editor'), '');
    await dialog.getByTestId('event-config-item-onReset').click();
    await fillControl(dialog.getByTestId('event-config-editor'), '');
    await dialog.getByTestId('event-config-save').click();
    await expect(dialog).toBeHidden();
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();

    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.id === created.id);
    expect(savedForm!.option.onSubmit).toBeUndefined();
    expect(savedForm!.option.onReset).toBeUndefined();
    expect(savedForm!.settings?.events?.onSubmit).toBeUndefined();
    expect(savedForm!.settings?.events?.onReset).toBeUndefined();
  });
});
