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
});
