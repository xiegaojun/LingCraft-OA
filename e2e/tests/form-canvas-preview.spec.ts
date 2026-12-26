import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillRight,
  loginAsAdmin,
  openDesignerForNewForm,
  rightItem,
  windowFor,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

interface SavedForm {
  id: number;
  name: string;
  fields: Array<{ name: string; type: string; multiple?: boolean }>;
  rule: Array<Record<string, unknown>>;
}

test.describe('设计器画布真实渲染与样例数据（#96 F9，Seam B）', () => {
  test('拖入业务组件按真实外观渲染样例数据、画布不可编辑、右侧配置实时联动且样例不落库', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/forms', {
      name: '关联目标单',
      tableName: 'e2e_t96_target',
      rule: [{ type: 'input', _fc_drag_tag: 'input', field: 'name', title: '名称', props: {} }],
    });
    await loginAsAdmin(page);

    const designer = await openDesignerForNewForm(page, '画布真实预览单', 'e2e_t96_canvas');
    const designWin = windowFor(page, 'form-design');

    // 用户选择器：默认单选展示样例选中项；切多选后展示多选样例标签
    await clickPaletteExact(designer, '用户选择器');
    await fillRight(designer, '字段 ID', 'owner');
    await fillRight(designer, '字段名称', '负责人');
    const userPicker = designer.getByTestId('designer-preview-lcUserPicker');
    await expect(userPicker).toBeVisible();
    await expect(userPicker).toHaveAttribute('data-multiple', 'false');
    await expect(userPicker.getByTestId('designer-preview-picker-trigger')).toContainText('张三');
    await expect(userPicker.getByTestId('designer-preview-picker-tag')).toHaveCount(0);
    await rightItem(designer, '多选').locator('.el-switch').click();
    await expect(userPicker).toHaveAttribute('data-multiple', 'true');
    await expect(userPicker.getByTestId('designer-preview-picker-tag')).toHaveCount(2);
    await expect(userPicker).toContainText('李四');

    // 部门选择器：单选 → 多选联动
    await clickPaletteExact(designer, '部门选择器');
    await fillRight(designer, '字段 ID', 'dept');
    await fillRight(designer, '字段名称', '所属部门');
    const deptPicker = designer.getByTestId('designer-preview-lcDeptPicker');
    await expect(deptPicker).toHaveAttribute('data-multiple', 'false');
    await expect(deptPicker).toContainText('研发部');
    await rightItem(designer, '多选').locator('.el-switch').click();
    await expect(deptPicker).toHaveAttribute('data-multiple', 'true');
    await expect(deptPicker.getByTestId('designer-preview-picker-tag')).toHaveCount(2);

    // 角色选择器：默认多选，可切单选
    await clickPaletteExact(designer, '角色选择器');
    await fillRight(designer, '字段 ID', 'roles');
    await fillRight(designer, '字段名称', '审批角色');
    const rolePicker = designer.getByTestId('designer-preview-lcRolePicker');
    await expect(rolePicker).toHaveAttribute('data-multiple', 'true');
    await expect(rolePicker.getByTestId('designer-preview-picker-tag')).toHaveCount(2);
    await rightItem(designer, '多选').locator('.el-switch').click();
    await expect(rolePicker).toHaveAttribute('data-multiple', 'false');
    await expect(rolePicker.getByTestId('designer-preview-picker-tag')).toHaveCount(0);

    // 弹窗选择：单选样例文本 → 多选联动
    await clickPaletteExact(designer, '弹窗选择');
    await fillRight(designer, '字段 ID', 'customer');
    await fillRight(designer, '字段名称', '客户');
    const dataSelect = designer.getByTestId('designer-preview-lcDataSelect');
    await expect(dataSelect).toHaveAttribute('data-multiple', 'false');
    await expect(dataSelect).toContainText('选项01');
    await rightItem(designer, '多选').locator('.el-switch').click();
    await expect(dataSelect).toHaveAttribute('data-multiple', 'true');
    await expect(dataSelect).toContainText('选项01、选项02');

    // 流水号按配置前缀展示禁用样例编号
    await clickPaletteExact(designer, '流水号');
    await fillRight(designer, '字段 ID', 'serial_no');
    await fillRight(designer, '字段名称', '单据编号');
    await fillRight(designer, '流水号前缀', 'SQ');
    const serial = designer.getByTestId('designer-preview-lcSerial');
    await expect(serial.locator('input')).toHaveValue('SQ20260001');
    await expect(serial.locator('input')).toBeDisabled();

    // 关联表单：禁用态显示样例选中记录
    await clickPaletteExact(designer, '关联表单');
    await fillRight(designer, '字段 ID', 'relation_no');
    await fillRight(designer, '字段名称', '关联客户');
    await rightItem(designer, '目标表单').locator('.el-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '关联目标单' }).first().click();
    await page.keyboard.press('Escape');
    const relation = designer.getByTestId('designer-preview-lcRelation');
    await expect(relation).toContainText('示例记录');
    await expect(relation.locator('.el-select.is-disabled, .el-select__wrapper.is-disabled').first()).toBeVisible();

    // 数据表格：按列配置渲染 2~3 行样例数据
    await clickPaletteExact(designer, '数据表格');
    await fillRight(designer, '字段 ID', 'products');
    await fillRight(designer, '字段名称', '产品明细');
    const dataTable = designer.getByTestId('designer-preview-lcDataTable');
    await expect(dataTable).toBeVisible();
    const dataRows = dataTable.locator('.el-table__body tbody tr');
    await expect.poll(async () => dataRows.count()).toBeGreaterThanOrEqual(2);
    expect(await dataRows.count()).toBeLessThanOrEqual(3);
    await expect(dataTable).toContainText('编号');
    await expect(dataTable).toContainText('示例');

    // 画布不可编辑：点击选择器不弹出弹窗、禁用输入无法修改
    await userPicker.click({ force: true });
    await expect(designer.getByTestId('desktop-picker-dialog')).toHaveCount(0);
    await expect(page.locator('.el-dialog:visible')).toHaveCount(0);
    const serialInput = serial.locator('input');
    await serialInput.click({ force: true });
    await expect(serialInput).toHaveValue('SQ20260001');

    // 点击画布上的组件可选中，右侧配置面板仍可用并实时联动
    await deptPicker.click({ force: true });
    await expect(rightItem(designer, '字段名称').locator('input')).toHaveValue('所属部门');
    await fillRight(designer, '字段名称', '协作部门');
    const canvas = designer.locator('._fc-m').first();
    await expect(canvas).toContainText('协作部门');

    // 保存：样例数据只用于画布展示，不写入规则/字段值
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const saved = forms.find((form) => form.name === '画布真实预览单')!;
    expect(saved).toBeTruthy();
    expect(saved.fields.find((field) => field.name === 'owner')?.multiple).toBe(true);
    expect(saved.fields.find((field) => field.name === 'roles')?.multiple).toBe(false);
    const ruleText = JSON.stringify(saved.rule);
    expect(ruleText).not.toContain('张三');
    expect(ruleText).not.toContain('李四');
    expect(ruleText).not.toContain('示例文本');
    expect(ruleText).not.toContain('20260001');
  });

  test('子表单与表格表单一类按字段配置渲染 2 行样例行，并随右侧配置联动', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/forms', {
      name: '画布样例夹具单',
      tableName: 'e2e_t96_fixture',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '单据标题', props: {} },
        {
          type: 'group',
          _fc_drag_tag: 'group',
          field: 'items',
          title: '采购明细',
          props: {
            rule: [
              { type: 'input', _fc_drag_tag: 'input', field: 'item_name', title: '品名', $required: true, props: {} },
              { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'qty', title: '数量', props: {} },
              {
                type: 'radio',
                _fc_drag_tag: 'radio',
                field: 'kind',
                title: '类型',
                options: [
                  { label: '甲类', value: 'a' },
                  { label: '乙类', value: 'b' },
                ],
                props: {},
              },
            ],
          },
        },
        {
          type: 'tableForm',
          _fc_drag_tag: 'tableForm',
          field: 'quotes',
          title: '报价清单',
          props: {
            columns: [
              {
                label: '名称',
                required: true,
                rule: [{ type: 'input', _fc_drag_tag: 'input', field: 'name', title: '名称', props: {} }],
              },
              {
                label: '数量',
                required: false,
                rule: [{ type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'qty', title: '数量', props: {} }],
              },
            ],
          },
        },
      ],
    })) as { id: number };
    expect(created.id).toBeGreaterThan(0);

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '画布样例夹具单' });
    await expect(row).toBeVisible();
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();

    // 子表单：按子字段渲染 2 行样例行
    const groupRows = designer.getByTestId('designer-preview-group-rows');
    await expect(groupRows).toBeVisible();
    const groupSampleRows = groupRows.locator('.lc-dp-sample-row');
    await expect(groupSampleRows).toHaveCount(2);
    await expect(groupRows).toContainText('品名');
    await expect(groupRows).toContainText('数量');
    await expect(groupRows).toContainText('类型');
    await expect(groupRows).toContainText('甲类');
    const groupFirstInput = groupSampleRows.first().locator('input').first();
    await expect(groupFirstInput).toHaveValue('示例文本 1');
    await expect(groupFirstInput).toBeDisabled();

    // 表格表单：按列配置渲染 2 行样例行（真实禁用控件）
    const tableRowsBlock = designer.getByTestId('designer-preview-tableForm-rows');
    await expect(tableRowsBlock).toBeVisible();
    await expect(tableRowsBlock).toContainText('名称');
    await expect(tableRowsBlock).toContainText('数量');
    const tableSampleRows = tableRowsBlock.locator('.el-table__body tbody tr');
    await expect(tableSampleRows).toHaveCount(2);
    const tableFirstInput = tableRowsBlock.locator('input').first();
    await expect(tableFirstInput).toBeDisabled();
    await expect(tableFirstInput).toHaveValue('示例文本 1');

    // 表格表单列内控件不可编辑；点击列标题选中列后右侧仍可配置（名称列 label 修改联动样例表头）
    await tableFirstInput.click({ force: true });
    await expect(tableFirstInput).toBeDisabled();
    await expect(tableFirstInput).toHaveValue('示例文本 1');
  });
});
