import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  clickPaletteExact,
  loginAsAdmin,
  openDesignerForNewForm,
  openRuntimeMenu,
  rightItem,
} from '../helpers';

/**
 * 票 #95（v5-G1 F8）：删除内联用户/部门组件 + 弹窗选择器多选配置。
 * - 物料面板不再提供 lcUserSelect / lcDeptSelect（选人、选部门一律走弹窗选择器）；
 * - 旧定义残留未知组件类型时运行时不白屏（表单仍可渲染与保存）；
 * - 角色选择器默认多选、可配置为单选（单选存标量 ID 并回显 `<列名>Name`）。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true, roles: true });
});

interface SavedField {
  name: string;
  label: string;
  type: string;
  multiple?: boolean;
}

interface RecordBody {
  id: number;
  [field: string]: unknown;
}

test.describe('内联用户/部门组件移除与选择器多选配置（#95 F8）', () => {
  test('物料面板不再提供内联用户/部门组件；旧定义残留未知类型时运行时不白屏且仍可保存', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);

    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '废弃组件清理', 'e2e_t95_legacy_ui');
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    expect(paletteLabels, '物料面板不应再有内联用户选择').not.toContain('用户选择');
    expect(paletteLabels, '物料面板不应再有内联部门选择').not.toContain('部门选择');
    expect(paletteLabels).toContain('用户选择器');
    expect(paletteLabels).toContain('部门选择器');
    expect(paletteLabels).toContain('角色选择器');

    // 旧定义残留：服务端仍容忍历史 lcUserSelect / lcDeptSelect 规则（存量兼容），前端不再注册/渲染
    const legacyForm = (await apiPost(request, token, '/api/forms', {
      name: '旧内联组件残留单',
      tableName: 'e2e_t95_legacy_rule',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        { type: 'lcUserSelect', _fc_drag_tag: 'lcUserSelect', field: 'owner', title: '负责人' },
        { type: 'lcDeptSelect', _fc_drag_tag: 'lcDeptSelect', field: 'dept', title: '部门' },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '旧内联组件残留',
      icon: '🧪',
      sort: 952,
      contentType: 'form',
      target: String(legacyForm.id),
    })) as { id: number };

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    // 不白屏：表单与正常字段照常渲染
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('旧内联组件残留单');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toBeVisible();
    // 废弃组件不再由运行时适配器渲染
    await expect(runtimeWin.locator('.lc-runtime-field')).toHaveCount(0);
    await expect(runtimeWin.locator('.lc-runtime-field--lcUserSelect')).toHaveCount(0);
    await expect(runtimeWin.locator('.lc-runtime-field--lcDeptSelect')).toHaveCount(0);

    // 仍可正常保存记录
    await runtimeWin.getByTestId('runtime-field-title').fill('残留类型可保存');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    expect(pageErrors, `运行时应无未捕获错误：${pageErrors.join(' | ')}`).toEqual([]);
  });

  test('角色选择器默认多选、可配置为单选；单选存标量 ID 并回显名称', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const role = (await apiPost(request, token, '/api/roles', { name: '单选角色' })) as { id: number; name: string };

    await loginAsAdmin(page);
    // 设计器：角色选择器带「多选」开关，默认开启，可切为单选
    const designer = await openDesignerForNewForm(page, '角色多选配置', 'e2e_t95_role_cfg');
    await clickPaletteExact(designer, '角色选择器');
    const multiItem = rightItem(designer, '多选');
    await expect(multiItem).toBeVisible();
    await expect(multiItem.locator('input')).toHaveAttribute('aria-checked', 'true');
    await multiItem.locator('.el-switch').click();
    await expect(multiItem.locator('input')).toHaveAttribute('aria-checked', 'false');

    // 运行时：单选角色选择器
    const form = (await apiPost(request, token, '/api/forms', {
      name: '角色单选表单',
      tableName: 'e2e_t95_role_single',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'role', label: '角色', type: 'rolePicker', multiple: false },
      ],
    })) as { id: number; fields: SavedField[] };
    const savedField = form.fields.find((field) => field.name === 'role')!;
    expect(savedField.type).toBe('rolePicker');
    expect(savedField.multiple, '显式配置的单选角色字段应落库 multiple=false').toBe(false);

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '角色单选',
      icon: '🧪',
      sort: 953,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await runtimeWin.getByTestId('runtime-field-title').fill('角色单选单');
    await runtimeWin.getByTestId('runtime-field-role').click();
    const roleDialog = page.getByTestId('runtime-role-picker-dialog');
    await expect(roleDialog).toBeVisible();
    await roleDialog.locator('[data-testid^="runtime-role-picker-option-"]').filter({ hasText: '单选角色' }).click();
    await page.getByTestId('runtime-role-picker-confirm').click();
    await expect(roleDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-role')).toContainText('单选角色');

    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');

    // 单选存标量 ID，回显键为 `<列名>Name`（多选才是 ID 数组 + `<列名>Names`）
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      title: '角色单选单',
      role: role.id,
      roleName: '单选角色',
    });
    expect(records.list[0].roleNames).toBeUndefined();
  });
});
