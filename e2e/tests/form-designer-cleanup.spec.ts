import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  loginAsAdmin,
  openDesignerForNewForm,
  openDesignerFormConfig,
  openRuntimeMenu,
  rightItem,
  runtimeFormItem,
  selectDesignerOutlineItem,
  windowFor,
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

test.describe('隐藏配置入口收敛（#103）', () => {
  test('隐藏入口只保留 LingCraft 扩展 › 隐藏字段；隐藏后不渲染/不校验必填/不入参，历史值与列保留且保存重开仍隐藏', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '隐藏入口收敛单',
      tableName: 'e2e_t103_hidden',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'secret', label: '密文', type: 'input', required: true },
      ],
    })) as { id: number };
    const oldRecord = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '旧记录',
      secret: '旧密文',
    })) as { id: number };

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '隐藏入口收敛单' });
    await expect(row).toHaveCount(1);
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();

    // 选中字段组件：右侧仅「LingCraft 扩展 › 隐藏字段」一处隐藏入口；原生「属性」面板顶部「隐藏」开关不再出现
    await selectDesignerOutlineItem(designer, '密文');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext).toBeVisible();
    await expect(ext).toContainText('隐藏字段');
    await expect(ext.getByTestId('lc-ext-hidden')).toBeVisible();
    await expect(designer.locator('._fc-r-tab-props > ._fd-config-item')).toBeHidden();
    await expect(designer.locator('._fc-r-tab-props > ._fd-config-item ._fd-ci-label')).toBeHidden();

    // 勾选隐藏字段 → 保存（载荷顶层白名单剔除原生规则级 hidden/display）
    await ext.getByTestId('lc-ext-hidden').click();
    await expect(ext.getByTestId('lc-ext-hidden')).toHaveClass(/is-checked/);
    const saveRequestPromise = page.waitForRequest(
      (saveRequest) => saveRequest.method() === 'PUT' && saveRequest.url().includes(`/api/forms/${form.id}`),
    );
    await clickDesignerToolbar(designer, '保存');
    const savePayload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; props?: Record<string, unknown>; hidden?: unknown; display?: unknown }>;
    };
    expect(savePayload.rule.find((node) => node.field === 'secret')?.props).toMatchObject({ lcHidden: true });
    for (const node of savePayload.rule) {
      expect(node).not.toHaveProperty('hidden');
      expect(node).not.toHaveProperty('display');
    }
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    // 后端：字段 hidden=true、规则保留 props.lcHidden；列与历史值保留
    const savedForm = (await apiGet(request, token, `/api/forms/${form.id}`)) as {
      fields: Array<{ name: string; hidden: boolean }>;
      rule: Array<{ field?: string; props?: Record<string, unknown> }>;
    };
    expect(savedForm.fields.find((field) => field.name === 'secret')).toMatchObject({ hidden: true });
    expect(savedForm.fields.find((field) => field.name === 'title')).toMatchObject({ hidden: false });
    expect(savedForm.rule.find((node) => node.field === 'secret')?.props).toMatchObject({ lcHidden: true });
    const oldAfter = (await apiGet(request, token, `/api/forms/${form.id}/records/${oldRecord.id}`)) as Record<
      string,
      unknown
    >;
    expect(oldAfter).toMatchObject({ title: '旧记录', secret: '旧密文' });

    // 保存后重新打开：隐藏保持勾选；字段演进区块不再有「隐藏/停用」开关（仅保留修改类型）
    const savedRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '隐藏入口收敛单' });
    await savedRow.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    await selectDesignerOutlineItem(reopened, '密文');
    await expect(reopened.getByTestId('lc-ext-hidden')).toHaveClass(/is-checked/);
    await openDesignerFormConfig(reopened);
    const evolution = reopened.getByTestId('designer-evolution');
    await expect(evolution).toBeVisible();
    await expect(evolution.locator('.el-switch')).toHaveCount(0);
    await expect(evolution.getByTestId('evolution-hidden-secret')).toHaveCount(0);
    await expect(evolution).toContainText('修改类型');
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 运行时：隐藏字段不渲染、不校验必填、不入保存入参；历史值保留
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '隐藏入口收敛',
      icon: '🧪',
      sort: 954,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeFormItem(runtimeWin, 'title')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'secret')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('form-runtime-form')).not.toContainText('密文');
    await runtimeWin.getByTestId('runtime-field-title').fill('新记录');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(records.total).toBe(2);
    expect(records.list.find((record) => record.title === '新记录')).toMatchObject({ title: '新记录', secret: null });
    const oldFinal = (await apiGet(request, token, `/api/forms/${form.id}/records/${oldRecord.id}`)) as Record<
      string,
      unknown
    >;
    expect(oldFinal.secret).toBe('旧密文');
  });
});
