import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteItem,
  createApprovalFlowFixture,
  fillControl,
  fillRight,
  loginAsAdmin,
  openDesignerFormConfig,
  pickFrom,
  rightItem,
  windowFor,
} from '../helpers';

/** 表单设计增强（#32）用例后清理：用户 → 菜单 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, menus: true, flows: true, forms: true });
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

    // 右侧「表单配置」页签内嵌 LingCraft 区块：启用草稿
    await openDesignerFormConfig(designer);
    const formConfig = designer.getByTestId('lc-form-config');
    await expect(formConfig).toBeVisible();
    await formConfig.getByTestId('settings-draft-enabled').click();

    await clickDesignerToolbar(designer, '保存');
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
    const draftRecord = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody;
    expect(draftRecord).toMatchObject({ title: null, note: '草稿备注', flowStatus: 'none' });

    // ---------- 4. 重新打开记录回填草稿继续编辑 → 补齐必填正式保存 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-field-note')).toHaveValue('草稿备注');
    await restoredWin.getByTestId('runtime-field-title').fill('补齐标题');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const savedRecord = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody;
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

interface FlowBindingBody {
  id: number;
  name: string;
  formId: number | null;
  formName: string | null;
}

test.describe('表单设计增强（#32）：表单设置绑定流程（Seam B）', () => {
  test('表单设置新建流程由表单上下文带入（预置 formId 不再选表单）→ 保存自动绑定 → 取消勾选解绑', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '绑定流程表单',
      tableName: 'e2e_enh_flowbind',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number; name: string };
    const approver = (await apiPost(request, token, '/api/users', {
      username: 'enh_approver',
      name: '审批人甲',
      password: 'enh_approver-pass',
      roleIds: [],
    })) as { id: number; name: string };
    const approverOptionId = approver.id;

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    // 列表中点击「编辑」进入设计器
    const formRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '绑定流程表单' });
    await expect(formRow).toHaveCount(1);
    await formRow.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();

    // 右侧「表单配置」页签：绑定流程初始为空
    await openDesignerFormConfig(designer);
    const dialog = designer.getByTestId('lc-form-config');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('settings-flows-empty')).toBeVisible();

    // 新建流程：同窗口打开流程设计器子标签，表单上下文带入（预置绑定表单，不再自行选表单）
    await dialog.getByTestId('settings-create-flow').click();
    await expect(designer).toBeHidden();
    const flowTab = designWin.getByTestId('window-tab').filter({ hasText: '新建流程' });
    await expect(flowTab).toHaveAttribute('data-tab-kind', 'flow-designer');
    const flowDesigner = designWin.getByTestId('flow-designer');
    await expect(flowDesigner).toBeVisible();
    await expect(flowDesigner.getByTestId('flow-form-context')).toHaveValue('绑定表单：绑定流程表单');
    await expect(flowDesigner.getByTestId('flow-form-select')).toHaveCount(0);
    await flowDesigner.getByTestId('flow-name-input').fill('绑定流程测试');

    // 画布：开始 → 审批（指定成员 审批人甲）→ 结束
    const canvas = flowDesigner.getByTestId('flow-canvas');
    const nodeNamed = (name: string) => canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
    await flowDesigner.getByTestId('flow-palette-start').click();
    await flowDesigner.getByTestId('flow-palette-approval').click();
    await expect(flowDesigner.getByTestId('flow-approver-select')).toBeVisible();
    await flowDesigner.getByTestId('flow-approver-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '审批人甲' }).first().click();
    await page.keyboard.press('Escape');
    await flowDesigner.getByTestId('flow-palette-end').click();
    await flowDesigner.getByTestId('flow-palette-edge').click();
    await nodeNamed('开始').click();
    await nodeNamed('审批').click();
    await flowDesigner.getByTestId('flow-palette-edge').click();
    await nodeNamed('审批').click();
    await nodeNamed('结束').click();
    await flowDesigner.getByTestId('flow-save-btn').click();
    await expect(flowDesigner).toHaveCount(0);

    // 保存后流程自动绑定到本表单（formId 由上下文带入）
    const flows = await apiGetList<FlowBindingBody>(request, token, '/api/flows');
    const savedFlow = flows.find((flow) => flow.name === '绑定流程测试');
    expect(savedFlow).toBeTruthy();
    expect(savedFlow!.formId).toBe(form.id);
    expect(savedFlow!.formName).toBe('绑定流程表单');
    const bound = (await apiGet(request, token, `/api/flows/bound?formId=${form.id}`)) as {
      flows: Array<{ id: number }>;
    };
    expect(bound.flows.map((flow) => flow.id)).toEqual([savedFlow!.id]);

    // 表单配置中自动回显已勾选
    await openDesignerFormConfig(designer);
    await expect(dialog).toBeVisible();
    const option = dialog.getByTestId(`settings-flow-option-${savedFlow!.id}`);
    const optionCheckbox = option.locator('.el-checkbox').first();
    await expect(option).toBeVisible();
    await expect(option).toContainText('绑定流程测试');
    await expect(optionCheckbox).toHaveClass(/is-checked/);

    // 取消勾选 → 解绑（flow_def.formId 置空），运行时不再绑定流程
    await optionCheckbox.click();
    await expect
      .poll(async () => {
        const list = await apiGetList<FlowBindingBody>(request, token, '/api/flows');
        const found = list.find((flow) => flow.id === savedFlow!.id);
        return found ? found.formId : 'missing';
      })
      .toBeNull();
    const boundAfter = (await apiGet(request, token, `/api/flows/bound?formId=${form.id}`)) as {
      flows: Array<{ id: number }>;
    };
    expect(boundAfter.flows).toEqual([]);
    await expect(optionCheckbox).not.toHaveClass(/is-checked/);
    expect(approverOptionId).toBeGreaterThan(0);
  });
});

interface SavedEnhanceForm {
  id: number;
  fields: Array<{
    name: string;
    type: string;
    defaultValue: unknown;
    multiple?: boolean;
    carryOver?: Array<{ source: string; target: string }>;
  }>;
}

test.describe('表单设计增强（#32）：隐藏域与带出字段（Seam B）', () => {
  test('设计器配置隐藏域默认值与弹窗选择器带出映射 → 运行时选中带出写入目标字段（多选逗号分隔）→ 保存回显', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const zhangSan = (await apiPost(request, token, '/api/users', {
      username: 'enh_carry',
      name: '带出张三',
      password: 'enh_carry-pass',
      phone: '13900002222',
      email: 'carryzs@example.com',
      roleIds: [],
    })) as { id: number; name: string };

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('隐藏与带出测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_enh_carry');

    // 普通文本 + 隐藏域（默认值）+ 两个用户选择器（单选/多选）
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    await clickPaletteItem(designer, '隐藏域');
    await fillRight(designer, '字段 ID', 'hidden_value');
    await fillRight(designer, '字段名称', '隐藏值');
    await fillRight(designer, '默认值', '默认隐藏');
    // 组件页签 LingCraft 扩展：带出字段映射（负责人 姓名→隐藏值、手机→标题）
    await clickPaletteItem(designer, '用户选择器');
    await fillRight(designer, '字段 ID', 'owner');
    await fillRight(designer, '字段名称', '负责人');
    await designer.getByTestId('lc-ext-carry-add').click();
    const ownerRow0 = designer.getByTestId('lc-ext-carry-row-0');
    await ownerRow0.getByPlaceholder('目标字段列名').fill('hidden_value');
    await ownerRow0.getByPlaceholder('目标字段列名').press('Tab');
    await designer.getByTestId('lc-ext-carry-add').click();
    const ownerRow1 = designer.getByTestId('lc-ext-carry-row-1');
    await ownerRow1.locator('.el-select').click();
    await page
      .locator('.el-select-dropdown__item:visible', { hasText: /^手机$/ })
      .first()
      .click();
    await page.keyboard.press('Escape');
    await ownerRow1.getByPlaceholder('目标字段列名').fill('title');
    await ownerRow1.getByPlaceholder('目标字段列名').press('Tab');

    // 成员（多选）：姓名 → 标题（多选逗号分隔）
    await clickPaletteItem(designer, '用户选择器');
    await fillRight(designer, '字段 ID', 'members');
    await fillRight(designer, '字段名称', '成员');
    await rightItem(designer, '多选').locator('.el-switch').click();
    await page.waitForTimeout(150);
    await designer.getByTestId('lc-ext-carry-add').click();
    const memberRow0 = designer.getByTestId('lc-ext-carry-row-0');
    await memberRow0.getByPlaceholder('目标字段列名').fill('title');
    await memberRow0.getByPlaceholder('目标字段列名').press('Tab');

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<SavedEnhanceForm>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '隐藏与带出测试单');
    expect(savedForm).toBeTruthy();
    const fieldsByName = new Map(savedForm!.fields.map((field) => [field.name, field]));
    expect(fieldsByName.get('hidden_value')).toMatchObject({
      type: 'hidden',
      defaultValue: '默认隐藏',
    });
    expect(fieldsByName.get('owner')!.carryOver).toEqual([
      { source: 'name', target: 'hidden_value' },
      { source: 'phone', target: 'title' },
    ]);
    expect(fieldsByName.get('members')!.carryOver).toEqual([{ source: 'name', target: 'title' }]);

    // 创建菜单并打开运行时
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '隐藏与带出测试',
      icon: '📝',
      sort: 243,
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

    // 隐藏域不渲染
    await expect(runtimeWin.getByTestId('runtime-item-hidden_value')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('runtime-field-hidden_value')).toHaveCount(0);

    // 单选用户选择器：选中带出张三 → 手机带出写入普通字段（响应式更新），姓名写入隐藏域
    const userDialog = page.getByTestId('runtime-user-picker-dialog');
    await runtimeWin.getByTestId('runtime-field-owner').click();
    await expect(userDialog).toBeVisible();
    await userDialog.locator('[data-testid^="runtime-user-picker-option-"]').filter({ hasText: '带出张三' }).click();
    await page.getByTestId('runtime-user-picker-confirm').click();
    await expect(userDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('13900002222');

    // 多选用户选择器：选两个用户 → 姓名以英文逗号分隔写入目标字段
    await runtimeWin.getByTestId('runtime-field-members').click();
    await expect(userDialog).toBeVisible();
    await userDialog.locator('[data-testid^="runtime-user-picker-option-"]').filter({ hasText: '超级管理员' }).click();
    await userDialog.locator('[data-testid^="runtime-user-picker-option-"]').filter({ hasText: '带出张三' }).click();
    await page.getByTestId('runtime-user-picker-confirm').click();
    await expect(userDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('超级管理员,带出张三');

    // 保存 → 后端记录带出值与隐藏域值
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    const record = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody;
    expect(record).toMatchObject({
      title: '超级管理员,带出张三',
      hidden_value: '带出张三',
      owner: zhangSan.id,
    });
    expect(record.members).toEqual(expect.arrayContaining([zhangSan.id]));

    // 重新打开编辑：选择器回显且隐藏域值随记录回填后再次保存不丢失
    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-field-owner')).toContainText('带出张三');
    await expect(restoredWin.getByTestId('runtime-field-title')).toHaveValue('超级管理员,带出张三');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const savedAgain = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody;
    expect(savedAgain).toMatchObject({ hidden_value: '带出张三', title: '超级管理员,带出张三' });
  });
});

test.describe('表单设计增强（#32）：审批记录业务组件（Seam B）', () => {
  test('设计器配置审批记录标题 → 运行时无实例空态 → 提交审批展示进度与历史 → 审批通过后展示同意记录', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token, adminId } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 设计器：字段 + 审批记录组件（配置标题） ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('审批记录测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_enh_record');
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    expect(paletteLabels).toContain('审批记录');
    await clickPaletteItem(designer, '审批记录');
    await fillRight(designer, '标题', '我的审批记录');
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<{
      id: number;
      name: string;
      fields: Array<{ name: string }>;
      layout: Array<{ type: string; title?: string; name?: string }>;
    }>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '审批记录测试单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.fields.map((field) => field.name)).toEqual(['title']);
    expect(savedForm!.layout).toEqual([
      { type: 'field', name: 'title' },
      { type: 'approvalRecord', title: '我的审批记录' },
    ]);

    // ---------- 2. 流程绑定本表单 + 表单菜单 ----------
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '审批记录测试流程',
      formId: savedForm!.id,
      definition: {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '记录审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
        ],
      },
    })) as { id: number };
    expect(flow.id).toBeGreaterThan(0);
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '审批记录测试',
      icon: '📝',
      sort: 244,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 3. 运行时：新增记录空态 → 保存后仍空态 → 提交审批后展示进度 ----------
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('approval-record-title')).toHaveText('我的审批记录');
    await expect(runtimeWin.getByTestId('approval-record-empty')).toBeVisible();

    await runtimeWin.getByTestId('runtime-field-title').fill('审批记录单据');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    await expect(runtimeWin.getByTestId('approval-record-empty')).toContainText('暂无审批记录');

    await runtimeWin.getByTestId('runtime-submit-approval').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
    await expect(runtimeWin.getByTestId('approval-record-status')).toHaveText('审批中');
    await expect(runtimeWin.getByTestId('approval-record-flow-name')).toHaveText('审批记录测试流程');
    const progressItems = runtimeWin.getByTestId('approval-record-progress-item');
    await expect(progressItems.filter({ hasText: '记录审批' })).toHaveAttribute('data-status', 'current');
    await expect(runtimeWin.getByTestId('approval-record-history')).toContainText('暂无审批记录');

    // ---------- 4. 审批人同意 → 重新打开记录展示已通过与同意历史 ----------
    const todo = (await apiGet(request, token, '/api/flow-center/todo')) as {
      list: Array<{ taskId: number; formId: number; recordId: number }>;
    };
    const task = todo.list.find((item) => item.formId === savedForm!.id && item.recordId === recordId);
    expect(task).toBeTruthy();
    await apiPost(request, token, `/api/flow-center/tasks/${task!.taskId}/approve`, { comment: '同意通过' });

    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(restoredWin.getByTestId('approval-record-status')).toHaveText('已通过');
    await expect(
      restoredWin.getByTestId('approval-record-progress-item').filter({ hasText: '记录审批' }),
    ).toHaveAttribute('data-status', 'done');
    const history = restoredWin.getByTestId('approval-record-history');
    await expect(history).toContainText('同意');
    await expect(history).toContainText('同意通过');
  });
});

interface SavedSubformField {
  name: string;
  type: string;
  subFields?: Array<{
    name: string;
    label: string;
    type: string;
    required: boolean;
    options: Array<{ label: string; value: string }>;
  }>;
}

test.describe('表单设计增强（#32）：子表单业务组件（Seam B）', () => {
  test('设计器配置子字段（不可嵌套）→ 运行时增删行与逐行校验 → 保存为 JSON 数组并回显编辑', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 设计器：标题 + 子表单（3 个子字段：品名必填 / 数量数字 / 类型单选） ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('子表单测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_enh_subform');
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    expect(paletteLabels).toContain('子表单');
    await clickPaletteItem(designer, '子表单');
    await fillRight(designer, '字段 ID', 'items');
    await fillRight(designer, '字段名称', '采购明细');

    await designer.getByTestId('designer-events-sync').click();
    await designer.getByTestId('sub-add-items').click();
    await page.getByTestId('sub-label-items-0').fill('品名');
    await page.getByTestId('sub-name-items-0').fill('item_name');
    await page.getByTestId('sub-required-items-0').locator('.el-switch__core').click();

    await designer.getByTestId('sub-add-items').click();
    await page.getByTestId('sub-label-items-1').fill('数量');
    await page.getByTestId('sub-name-items-1').fill('qty');
    // 子字段类型不含「子表单」（不可嵌套）
    await page.getByTestId('sub-type-items-1').click();
    const dropdownItems = page.locator('.el-select-dropdown:visible .el-select-dropdown__item');
    await expect(dropdownItems.first()).toBeVisible();
    await expect(dropdownItems.filter({ hasText: '子表单' })).toHaveCount(0);
    await dropdownItems
      .filter({ hasText: /^数字$/ })
      .first()
      .click();

    await designer.getByTestId('sub-add-items').click();
    await page.getByTestId('sub-label-items-2').fill('类型');
    await page.getByTestId('sub-name-items-2').fill('kind');
    await page.getByTestId('sub-type-items-2').scrollIntoViewIfNeeded();
    await pickFrom(page, page.getByTestId('sub-type-items-2'), /^单选$/);
    await expect(page.getByTestId('sub-options-items-2')).toBeVisible();
    await page.getByTestId('sub-options-items-2').fill('甲类:a,乙类:b');

    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<{ id: number; name: string; fields: SavedSubformField[] }>(
      request,
      token,
      '/api/forms',
    );
    const savedForm = forms.find((form) => form.name === '子表单测试单');
    expect(savedForm).toBeTruthy();
    const itemsField = savedForm!.fields.find((field) => field.name === 'items')!;
    expect(itemsField.type).toBe('subform');
    expect(itemsField.subFields).toEqual([
      { name: 'item_name', label: '品名', type: 'input', required: true, options: [] },
      { name: 'qty', label: '数量', type: 'number', required: false, options: [] },
      {
        name: 'kind',
        label: '类型',
        type: 'radio',
        required: false,
        options: [
          { label: '甲类', value: 'a' },
          { label: '乙类', value: 'b' },
        ],
      },
    ]);

    // ---------- 2. 运行时：增删行、逐行校验、保存 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '子表单测试',
      icon: '📝',
      sort: 245,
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
    await runtimeWin.getByTestId('runtime-field-title').fill('采购单甲');

    await expect(runtimeWin.getByTestId('runtime-subform-empty-items')).toBeVisible();
    await runtimeWin.getByTestId('runtime-subform-add-items').click();
    await runtimeWin.getByTestId('runtime-subform-items-0-item_name').fill('铅笔');
    await fillControl(runtimeWin.getByTestId('runtime-subform-items-0-qty'), '10');
    await runtimeWin
      .getByTestId('runtime-subform-items-0-kind')
      .locator('.el-radio')
      .filter({ hasText: '甲类' })
      .click();

    // 第二行缺少必填品名 → 保存被后端逐行校验拦截
    await runtimeWin.getByTestId('runtime-subform-add-items').click();
    await fillControl(runtimeWin.getByTestId('runtime-subform-items-1-qty'), '2');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-form-error')).toContainText('第 2 行');
    await expect(runtimeWin.getByTestId('runtime-form-error')).toContainText('品名');

    // 补齐第二行；添加第三行后删除（验证删行）
    await runtimeWin.getByTestId('runtime-subform-items-1-item_name').fill('橡皮');
    await runtimeWin.getByTestId('runtime-subform-add-items').click();
    await expect(runtimeWin.getByTestId('runtime-subform-row-items-2')).toBeVisible();
    await runtimeWin.getByTestId('runtime-subform-remove-items-2').click();
    await expect(runtimeWin.getByTestId('runtime-subform-row-items-2')).toHaveCount(0);

    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    const record = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody & {
      items?: unknown;
    };
    expect(record.title).toBe('采购单甲');
    expect(record.items).toEqual([
      { item_name: '铅笔', qty: 10, kind: 'a' },
      { item_name: '橡皮', qty: 2, kind: null },
    ]);

    // ---------- 3. 重新打开回显并追加行保存 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-subform-items-0-item_name')).toHaveValue('铅笔');
    await expect(restoredWin.getByTestId('runtime-subform-items-1-item_name')).toHaveValue('橡皮');
    await restoredWin.getByTestId('runtime-subform-add-items').click();
    await restoredWin.getByTestId('runtime-subform-items-2-item_name').fill('钢笔');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const savedAgain = (await apiGet(
      request,
      token,
      `/api/forms/${savedForm!.id}/records/${recordId}`,
    )) as RecordBody & { items?: unknown };
    expect(savedAgain.items).toEqual([
      { item_name: '铅笔', qty: 10, kind: 'a' },
      { item_name: '橡皮', qty: 2, kind: null },
      { item_name: '钢笔', qty: null, kind: null },
    ]);
  });
});

interface ButtonCatalogBody {
  id: number;
  name: string;
  code: string;
  type: string;
}

test.describe('表单设计增强（#32）：表单按钮配置（Seam B）', () => {
  test('默认带入提交/保存/保存草稿 → 本地改名/显隐/从目录添加自定义按钮 → 运行时按配置显示并执行脚本', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const custom = (await apiPost(request, token, '/api/buttons', {
      name: '打印自定义',
      code: 'enh:print',
      icon: 'Printer',
      category: 'form',
      position: 'formFooter',
      visible: true,
      type: 'custom',
      script: "api.setValue('title', '自定义按钮已执行'); api.message('自定义按钮触发');",
      sort: 40,
    })) as { id: number; name: string };
    const catalog = await apiGetList<ButtonCatalogBody>(request, token, '/api/buttons');
    const idOf = (code: string): number => catalog.find((button) => button.code === code)!.id;
    const submitId = idOf('action:submit');
    const saveId = idOf('action:save');
    const saveDraftId = idOf('action:saveDraft');

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('按钮配置测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_enh_buttons');
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');

    // 右侧「表单配置」页签：默认带入提交/保存/保存草稿；启用草稿并隐藏保存草稿；改名保存；添加自定义按钮
    await openDesignerFormConfig(designer);
    const dialog = designer.getByTestId('lc-form-config');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId(`settings-button-row-${submitId}`)).toBeVisible();
    await expect(dialog.getByTestId(`settings-button-row-${saveId}`)).toBeVisible();
    await expect(dialog.getByTestId(`settings-button-row-${saveDraftId}`)).toBeVisible();
    await dialog.getByTestId('settings-button-label-' + saveId).fill('保存单据');
    await dialog.getByTestId('settings-draft-enabled').click();
    await dialog.getByTestId(`settings-button-visible-${saveDraftId}`).locator('.el-switch__core').click();
    await pickFrom(page, dialog.getByTestId('settings-button-add'), /enh:print/);
    await expect(dialog.getByTestId(`settings-button-row-${custom.id}`)).toBeVisible();
    await dialog.getByTestId(`settings-button-label-${custom.id}`).fill('执行自定义');
    await dialog.getByTestId(`settings-button-icon-${custom.id}`).fill('Printer');

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<{
      id: number;
      name: string;
      draftEnabled: boolean;
      buttons: Array<{ buttonId: number; label: string; icon: string; visible: boolean; sort: number }>;
    }>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '按钮配置测试单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.draftEnabled).toBe(true);
    expect(savedForm!.buttons).toEqual([
      { buttonId: submitId, label: '', icon: '', visible: true, sort: 10 },
      { buttonId: saveId, label: '保存单据', icon: '', visible: true, sort: 20 },
      { buttonId: saveDraftId, label: '', icon: '', visible: false, sort: 30 },
      { buttonId: custom.id, label: '执行自定义', icon: 'Printer', visible: true, sort: 40 },
    ]);

    // 运行时：按配置显示（保存改名、隐藏的保存草稿不显示、自定义按钮执行脚本）
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '按钮配置测试',
      icon: '📝',
      sort: 246,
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

    const saveButton = runtimeWin.getByTestId('runtime-submit');
    await expect(saveButton).toContainText('保存单据');
    await expect(runtimeWin.getByTestId('runtime-save-draft')).toHaveCount(0);
    const customButton = runtimeWin.getByTestId(`runtime-action-button-${custom.id}`);
    await expect(customButton).toBeVisible();
    await expect(customButton).toContainText('执行自定义');

    await customButton.click();
    await expect(page.locator('.el-message').filter({ hasText: '自定义按钮触发' })).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('自定义按钮已执行');

    await saveButton.click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    const record = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody;
    expect(record.title).toBe('自定义按钮已执行');
  });
});

test.describe('表单设计增强（#32）：进入设计器自动最大化（Seam B）', () => {
  test('从表单设计列表新建/编辑进入设计器时窗口自动最大化，返回根标签后保持最大化且不误切换还原', async ({
    page,
    request,
  }) => {
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '自动最大化测试单',
      tableName: 'e2e_enh_maximize',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
    })) as { id: number; name: string };
    expect(form.id).toBeGreaterThan(0);

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'false');

    // 新建：窗口自动最大化，子标签进入设计器，根标签行为保持
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
    await expect(designWin.getByTestId('window-tab')).toHaveCount(1);
    await expect(designWin.getByTestId('window-tab')).toHaveAttribute('data-tab-kind', 'form-designer');
    await expect(designWin.getByTestId('window-tab-root')).toHaveAttribute('data-active', 'false');

    // 返回列表（根标签激活）：窗口仍保持最大化
    await designer.getByTestId('designer-back').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    await expect(designWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tab-root')).toHaveAttribute('data-active', 'true');
    await expect(designWin).toHaveAttribute('data-maximized', 'true');

    // 编辑：已最大化窗口再次进入设计器保持最大化（不切换回还原）
    const formRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '自动最大化测试单' });
    await expect(formRow).toHaveCount(1);
    await formRow.getByTestId('form-edit-btn').click();
    await expect(designWin.getByTestId('form-designer')).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
    await expect(designWin.getByTestId('designer-form-name')).toHaveValue('自动最大化测试单');
  });
});
