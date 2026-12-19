import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  fillRight,
  loginAsAdmin,
  windowFor,
} from '../helpers';

/** 表单用例后清理测试数据：删除非内置菜单（级联清理按钮）与软删全部表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

/** 按精确文案点击调色板项（避免「弹窗」误点「弹窗选择」、「数据表格」与其他包含关系） */
async function clickPaletteExact(designer: Locator, label: string): Promise<void> {
  const item = designer
    .locator('._fc-l-item')
    .filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
    .first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(designer.locator('._fc-m').first()).toBeVisible();
  await designer.page().waitForTimeout(200);
}

async function openDesignerForNewForm(page: Page, name: string, tableName?: string): Promise<Locator> {
  await page.getByTestId('desktop-icon-form-design').dblclick();
  const designWin = windowFor(page, 'form-design');
  await expect(designWin).toBeVisible();
  await designWin.getByTestId('window-maximize').click();
  await designWin.getByTestId('form-create-btn').click();
  const designer = designWin.getByTestId('form-designer');
  await expect(designer).toBeVisible();
  await designer.getByTestId('designer-form-name').fill(name);
  if (tableName) {
    await designer.getByTestId('designer-table-name').fill(tableName);
  }
  return designer;
}

async function openRuntimeMenu(page: Page, menuId: number): Promise<Locator> {
  await page.goto('/desktop');
  const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menuId}"]`);
  await expect(menuIcon).toBeVisible();
  await menuIcon.dblclick();
  const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
  await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
  await runtimeWin.getByTestId('window-maximize').click();
  return runtimeWin;
}

test.describe('Pro 复刻（二A）：高级表单、数据表格与弹层组件（Seam B）', () => {
  test('设计器调色板/拖入配置/JSON 导入表格表单族 → 保存重开回显 → 运行时表格/弹窗选择/分步/弹层', async ({
    page,
    request,
  }) => {
    test.setTimeout(360_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 设计器：新组件调色板 + 拖入配置 ----------
    const designer = await openDesignerForNewForm(page, 'Pro 设计单', 'e2e_pro_design');
    const designWin = windowFor(page, 'form-design');
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    for (const label of [
      '提及输入',
      '分段选择',
      '省市区选择',
      '天地图选点',
      '编号生成',
      '展示值',
      '分步表单',
      '数据表格',
      'VXE 数据表格',
      '弹窗选择',
      '弹窗',
      '抽屉',
    ]) {
      expect(paletteLabels).toContain(label);
    }

    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    await clickPaletteExact(designer, '提及输入');
    await fillRight(designer, '字段 ID', 'remark');
    await fillRight(designer, '字段名称', '提醒');
    await clickPaletteExact(designer, '分段选择');
    await fillRight(designer, '字段 ID', 'priority');
    await fillRight(designer, '字段名称', '优先级');
    await clickPaletteExact(designer, '省市区选择');
    await fillRight(designer, '字段 ID', 'region');
    await fillRight(designer, '字段名称', '地区');
    await clickPaletteExact(designer, '天地图选点');
    await fillRight(designer, '字段 ID', 'location');
    await fillRight(designer, '字段名称', '位置');
    await clickPaletteExact(designer, '编号生成');
    await fillRight(designer, '字段 ID', 'biz_no');
    await fillRight(designer, '字段名称', '编号');
    await clickPaletteExact(designer, '展示值');
    await clickPaletteExact(designer, '分步表单');
    await clickPaletteExact(designer, '数据表格');
    await fillRight(designer, '字段 ID', 'products');
    await fillRight(designer, '字段名称', '产品');
    await clickPaletteExact(designer, 'VXE 数据表格');
    await fillRight(designer, '字段 ID', 'vx_products');
    await fillRight(designer, '字段名称', 'VXE产品');
    await clickPaletteExact(designer, '弹窗选择');
    await fillRight(designer, '字段 ID', 'customer');
    await fillRight(designer, '字段名称', '客户');
    await clickPaletteExact(designer, '弹窗');
    await clickPaletteExact(designer, '抽屉');

    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    interface SavedField {
      name: string;
      type: string;
      tableConfig?: Record<string, unknown>;
      rowConfig?: Record<string, unknown>;
      nestedSubFields?: Array<{ name: string }>;
    }
    interface SavedForm {
      id: number;
      name: string;
      fields: SavedField[];
      layout: Array<{ type: string }>;
    }
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const saved = forms.find((form) => form.name === 'Pro 设计单')!;
    expect(saved).toBeTruthy();
    const typeByName = Object.fromEntries(saved.fields.map((field) => [field.name, field.type]));
    expect(typeByName).toMatchObject({
      title: 'input',
      remark: 'mention',
      priority: 'segmented',
      region: 'city',
      location: 'tdtMap',
      biz_no: 'autoId',
      products: 'dataTable',
      vx_products: 'vxeTable',
      customer: 'dataSelect',
    });
    expect(saved.fields.find((field) => field.name === 'products')!.tableConfig).toMatchObject({
      selectable: 'multi',
      rowKey: 'id',
      pageSize: 10,
      columns: [
        { field: 'id', label: '编号' },
        { field: 'name', label: '名称' },
      ],
    });
    const layoutTypes = saved.layout.map((node) => node.type);
    for (const type of ['value', 'steps', 'dialog', 'drawer']) {
      expect(layoutTypes).toContain(type);
    }

    // 重开编辑：画布回显已保存组件
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: 'Pro 设计单' });
    await row.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    await expect(reopened.locator('._fc-m').first()).toContainText('提醒');
    await expect(reopened.locator('._fc-m').first()).toContainText('分步表单');
    await expect(reopened.locator('._fc-m').first()).toContainText('客户');
    await designWin.getByTestId('window-close').click();

    // ---------- 2. 设计器 JSON 导入表格表单族（含嵌套列）→ 保存 ----------
    const designer2 = await openDesignerForNewForm(page, 'Pro 表格运行单', 'e2e_pro_tables');
    const importRowConfig = { minRows: 0, maxRows: null, showRowNumber: true, copyable: false };
    const schema = {
      fields: [
        {
          name: 'title',
          label: '标题',
          type: 'input',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
        },
        {
          name: 'tf_min',
          label: '基础表格',
          type: 'tableForm',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          subFields: [
            { name: 'name', label: '名称', type: 'input', required: true, options: [] },
            { name: 'qty', label: '数量', type: 'number', required: false, options: [] },
          ],
          rowConfig: { minRows: 1, maxRows: null, showRowNumber: true, copyable: false },
        },
        {
          name: 'tf_pro',
          label: '高级表格',
          type: 'tableFormPro',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          subFields: [{ name: 'name', label: '名称', type: 'input', required: false, options: [] }],
          rowConfig: { minRows: 0, maxRows: 2, showRowNumber: true, copyable: true },
        },
        {
          name: 'tf_nested',
          label: '嵌套表格',
          type: 'nestedTableForm',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          subFields: [{ name: 'group_name', label: '分组', type: 'input', required: false, options: [] }],
          nestedSubFields: [{ name: 'item', label: '子项', type: 'input', required: true, options: [] }],
          rowConfig: importRowConfig,
        },
        {
          name: 'tf_card',
          label: '嵌套子表',
          type: 'nestedSubTableForm',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          subFields: [{ name: 'note', label: '说明', type: 'input', required: false, options: [] }],
          nestedSubFields: [{ name: 'amount', label: '金额', type: 'number', required: false, options: [] }],
          rowConfig: importRowConfig,
        },
        {
          name: 'tf_inf',
          label: '无限行表格',
          type: 'infiniteTableForm',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          subFields: [{ name: 'line', label: '行', type: 'input', required: false, options: [] }],
          rowConfig: importRowConfig,
        },
      ],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'tf_min' },
        { type: 'field', name: 'tf_pro' },
        { type: 'field', name: 'tf_nested' },
        { type: 'field', name: 'tf_card' },
        { type: 'field', name: 'tf_inf' },
      ],
    };
    await designer2.getByTestId('designer-import-json').click();
    await expect(page.getByTestId('designer-json-dialog')).toBeVisible();
    await page.getByTestId('designer-json-text').fill(JSON.stringify({ version: 1, schema }));
    await page.getByTestId('designer-json-confirm').click();
    await expect(page.getByTestId('designer-json-dialog')).toBeHidden();
    await expect(designer2.getByTestId('subform-group-tf_min')).toBeVisible();
    await expect(page.getByTestId('nested-sub-tf_nested')).toBeVisible();
    await expect(page.getByTestId('nested-sub-row-tf_card-0')).toBeVisible();
    await designer2.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms2 = await apiGetList<SavedForm>(request, token, '/api/forms');
    const tablesForm = forms2.find((form) => form.name === 'Pro 表格运行单')!;
    expect(tablesForm).toBeTruthy();
    expect(tablesForm.fields.find((field) => field.name === 'tf_min')).toMatchObject({
      type: 'tableForm',
      rowConfig: { minRows: 1, maxRows: null, showRowNumber: true, copyable: false },
    });
    expect(tablesForm.fields.find((field) => field.name === 'tf_nested')!.nestedSubFields).toEqual([
      { name: 'item', label: '子项', type: 'input', required: true, options: [] },
    ]);
    await designWin.getByTestId('window-close').click();

    // ---------- 3. 运行时：表格表单族交互 ----------
    const tablesMenu = (await apiPost(request, token, '/api/menus', {
      name: 'Pro表格运行',
      icon: '🧾',
      sort: 248,
      contentType: 'form',
      target: String(tablesForm.id),
    })) as { id: number };
    const tablesWin = await openRuntimeMenu(page, tablesMenu.id);
    await tablesWin.getByTestId('runtime-field-title').fill('表格单');

    // tableForm：最小 1 行（仅 1 行时删除禁用），行号列，增删行
    await tablesWin.getByTestId('runtime-tableform-tf_min-add').click();
    await expect(tablesWin.getByTestId('runtime-tableform-tf_min-remove-0')).toBeDisabled();
    await tablesWin.getByTestId('runtime-tableform-tf_min-0-name').fill('铅笔');
    await tablesWin.getByTestId('runtime-tableform-tf_min-0-qty').locator('input').fill('10');
    await expect(tablesWin.getByTestId('runtime-tableform-tf_min-table')).toContainText('#');
    await tablesWin.getByTestId('runtime-tableform-tf_min-add').click();
    await expect(tablesWin.getByTestId('runtime-tableform-tf_min-remove-0')).toBeEnabled();
    await tablesWin.getByTestId('runtime-tableform-tf_min-remove-1').click();
    await expect(tablesWin.getByTestId('runtime-tableform-tf_min-remove-1')).toHaveCount(0);

    // tableFormPro：最大 2 行 + 复制行
    await tablesWin.getByTestId('runtime-tableform-tf_pro-add').click();
    await tablesWin.getByTestId('runtime-tableform-tf_pro-0-name').fill('钢笔');
    await tablesWin.getByTestId('runtime-tableform-tf_pro-copy-0').click();
    await expect(tablesWin.getByTestId('runtime-tableform-tf_pro-1-name')).toHaveValue('钢笔');
    await expect(tablesWin.getByTestId('runtime-tableform-tf_pro-add')).toBeDisabled();
    await tablesWin.getByTestId('runtime-tableform-tf_pro-remove-1').click();

    // nestedTableForm：主表行下方逐行内嵌嵌套子表
    await tablesWin.getByTestId('runtime-tableform-tf_nested-add').click();
    await tablesWin.getByTestId('runtime-tableform-tf_nested-0-group_name').fill('第一组');
    await tablesWin.getByTestId('runtime-tableform-tf_nested-nested-0-add').click();
    await tablesWin.getByTestId('runtime-tableform-tf_nested-nested-0-0-item').fill('子件甲');

    // nestedSubTableForm：卡片行内直接编辑嵌套子表
    await tablesWin.getByTestId('runtime-tableform-tf_card-add').click();
    await tablesWin.getByTestId('runtime-tableform-tf_card-0-note').fill('说明甲');
    await tablesWin.getByTestId('runtime-tableform-tf_card-nested-0-add').click();
    await tablesWin.getByTestId('runtime-tableform-tf_card-nested-0-0-amount').locator('input').fill('5');

    // infiniteTableForm：编辑最后一行自动追加新行
    await tablesWin.getByTestId('runtime-tableform-tf_inf-add').click();
    await tablesWin.getByTestId('runtime-tableform-tf_inf-0-line').fill('L1');
    await expect(tablesWin.getByTestId('runtime-tableform-tf_inf-1-line')).toBeVisible();
    await tablesWin.getByTestId('runtime-tableform-tf_inf-1-line').fill('L2');
    await expect(tablesWin.getByTestId('runtime-tableform-tf_inf-2-line')).toBeVisible();

    await tablesWin.getByTestId('runtime-submit').click();
    await expect(tablesWin.getByTestId('runtime-save-success')).toBeVisible();
    const tableRecords = (await apiGet(request, token, `/api/forms/${tablesForm.id}/records?page=1&pageSize=10`)) as {
      list: Array<Record<string, unknown>>;
    };
    expect(tableRecords.list[0]).toMatchObject({
      title: '表格单',
      tf_min: [{ name: '铅笔', qty: 10 }],
      tf_pro: [{ name: '钢笔' }],
      tf_nested: [{ group_name: '第一组', nestedRows: [{ item: '子件甲' }] }],
      tf_card: [{ note: '说明甲', nestedRows: [{ amount: 5 }] }],
      tf_inf: [{ line: 'L1' }, { line: 'L2' }],
    });
  });

  test('运行时：分步表单校验/提交、省市区/无 Key 地图占位、展示值、弹窗/抽屉、数据表格、VXE 表格与弹窗选择', async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    const created = (await apiPost(request, token, '/api/forms', {
      name: 'Pro 高级运行单',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        {
          name: 'remark',
          label: '提醒',
          type: 'mention',
          options: [
            { label: '张三', value: 'zhangsan' },
            { label: '李四', value: 'lisi' },
          ],
        },
        {
          name: 'priority',
          label: '优先级',
          type: 'segmented',
          required: true,
          options: [
            { label: '低', value: 'low' },
            { label: '中', value: 'mid' },
            { label: '高', value: 'high' },
          ],
        },
        { name: 'region', label: '地区', type: 'city' },
        { name: 'location', label: '位置', type: 'tdtMap' },
        { name: 'biz_no', label: '编号', type: 'autoId', serialPrefix: 'NO' },
        { name: 'extra', label: '补充', type: 'input' },
        { name: 'memo', label: '备忘', type: 'input' },
        {
          name: 'products',
          label: '产品',
          type: 'dataTable',
          tableConfig: {
            columns: [
              { field: 'id', label: '编号', width: 80 },
              { field: 'name', label: '名称', sortable: true },
              { field: 'price', label: '单价' },
            ],
            rows: [
              { id: 'p1', name: '铅笔', price: 1.5 },
              { id: 'p2', name: '橡皮', price: 2 },
              { id: 3, name: '钢笔', price: 8 },
            ],
            pageSize: 2,
            selectable: 'multi',
            rowKey: 'id',
            tree: false,
          },
        },
        {
          name: 'vx',
          label: 'VXE产品',
          type: 'vxeTable',
          tableConfig: {
            columns: [
              { field: 'id', label: '编号' },
              { field: 'name', label: '名称', sortable: true },
            ],
            rows: [
              { id: 1, name: '根节点', children: [{ id: 2, name: '子节点' }] },
              { id: 3, name: '另一根' },
            ],
            pageSize: 10,
            selectable: 'multi',
            rowKey: 'id',
            tree: true,
          },
        },
        {
          name: 'customer',
          label: '客户',
          type: 'dataSelect',
          multiple: true,
          options: [
            { label: '甲公司', value: 'c1' },
            { label: '乙公司', value: 'c2' },
            { label: '丙公司', value: 'c3' },
          ],
        },
        {
          name: 'owner',
          label: '负责人',
          type: 'dataSelect',
          options: [
            { label: '张三', value: 'u1' },
            { label: '李四', value: 'u2' },
          ],
        },
      ],
      layout: [
        {
          type: 'steps',
          steps: [
            {
              title: '基本信息',
              children: [
                { type: 'field', name: 'title' },
                { type: 'field', name: 'priority' },
              ],
            },
            {
              title: '补充信息',
              children: [
                { type: 'field', name: 'remark' },
                { type: 'field', name: 'region' },
                { type: 'field', name: 'location' },
                { type: 'field', name: 'biz_no' },
                { type: 'value', label: '优先级展示', target: 'priority' },
              ],
            },
          ],
        },
        { type: 'field', name: 'products' },
        { type: 'field', name: 'vx' },
        { type: 'field', name: 'customer' },
        { type: 'field', name: 'owner' },
        { type: 'dialog', title: '补充信息', children: [{ type: 'field', name: 'extra' }] },
        { type: 'drawer', title: '更多信息', children: [{ type: 'field', name: 'memo' }] },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: 'Pro高级运行',
      icon: '🧩',
      sort: 249,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    // 分步表单：第一步必填校验（标题 + 分段优先级）
    await expect(runtimeWin.getByTestId('runtime-step-body-0')).toBeVisible();
    await runtimeWin.getByTestId('runtime-step-next').click();
    await expect(runtimeWin.getByTestId('runtime-step-body-0')).toBeVisible();
    await expect(runtimeWin.locator('.el-form-item__error').first()).toBeVisible();
    await runtimeWin.getByTestId('runtime-field-title').fill('分步单');
    await runtimeWin
      .getByTestId('runtime-field-priority')
      .locator('.el-segmented__item')
      .filter({ hasText: '高' })
      .click();
    await runtimeWin.getByTestId('runtime-step-next').click();
    await expect(runtimeWin.getByTestId('runtime-step-body-1')).toBeVisible();
    // 展示值（fcValue）随分段选择实时展示选项文本
    await expect(runtimeWin.getByTestId('runtime-value-content')).toHaveText('高');

    // 提及输入（elMention 的 testid 透传到原生 input）
    await runtimeWin.getByTestId('runtime-field-remark').fill('请 @张三 尽快处理');
    // 省市区选择（内置静态数据包：北京市 / 市辖区 / 东城区）
    await runtimeWin.getByTestId('runtime-field-region').locator('input').first().click();
    await page.locator('.el-cascader-node:visible', { hasText: '北京市' }).first().click();
    await page.locator('.el-cascader-node:visible', { hasText: '市辖区' }).first().click();
    await page.locator('.el-cascader-node:visible', { hasText: '东城区' }).first().click();
    // 天地图未配置 Key：显示禁用占位，不阻塞其它组件
    await expect(runtimeWin.getByTestId('tdt-map-disabled')).toBeVisible();
    await expect(runtimeWin.getByTestId('tdt-map-disabled')).toContainText('未配置天地图 Key');
    // 编号生成：自动生成带前缀编号
    const autoId = await runtimeWin.getByTestId('runtime-field-biz_no').inputValue();
    expect(autoId).toMatch(/^NO-/);

    // 数据表格：分页 + 多选跨页保存
    await expect(runtimeWin.getByTestId('runtime-table-products-table')).toContainText('铅笔');
    await runtimeWin.getByTestId('runtime-table-products-check-p1').click();
    await runtimeWin.getByTestId('runtime-table-products-pager').locator('.btn-next').click();
    await expect(runtimeWin.getByTestId('runtime-table-products-table')).toContainText('钢笔');
    await runtimeWin.getByTestId('runtime-table-products-check-3').click();

    // VXE 数据表格：列/树表/选择渲染
    await expect(runtimeWin.getByTestId('runtime-vxetable-vx-table')).toContainText('根节点');
    await expect(runtimeWin.getByTestId('runtime-vxetable-vx-table')).toContainText('编号');
    await runtimeWin.getByTestId('runtime-vxetable-vx-table').locator('.vxe-body--row').first().click();

    // 弹窗选择：多选（搜索过滤）与单选（el-dialog append-to-body，弹窗内容从 page 查询）
    await runtimeWin.getByTestId('runtime-field-customer-trigger').click();
    await expect(page.getByTestId('runtime-field-customer-search')).toBeVisible();
    await page.getByTestId('runtime-field-customer-search').fill('乙');
    await expect(page.getByTestId('runtime-field-customer-option-c2')).toBeVisible();
    await expect(page.getByTestId('runtime-field-customer-option-c1')).toHaveCount(0);
    await page.getByTestId('runtime-field-customer-option-c2').click();
    await page.getByTestId('runtime-field-customer-search').fill('');
    await page.getByTestId('runtime-field-customer-option-c1').click();
    await page.getByTestId('runtime-field-customer-confirm').click();
    await expect(runtimeWin.getByTestId('runtime-field-customer-trigger')).toContainText('甲公司');
    await expect(runtimeWin.getByTestId('runtime-field-customer-trigger')).toContainText('乙公司');

    await runtimeWin.getByTestId('runtime-field-owner-trigger').click();
    await page.getByTestId('runtime-field-owner-option-u2').click();
    await page.getByTestId('runtime-field-owner-confirm').click();
    await expect(runtimeWin.getByTestId('runtime-field-owner-trigger')).toContainText('李四');

    // 弹窗 / 抽屉容器内的字段（append-to-body 渲染在 body 下）
    await runtimeWin.getByTestId('runtime-dialog-open').click();
    await expect(page.getByTestId('runtime-dialog-body')).toBeVisible();
    await page.getByTestId('runtime-field-extra').fill('弹窗补充');
    await page.locator('.el-dialog__headerbtn:visible').click();
    await expect(page.getByTestId('runtime-dialog-body')).toBeHidden();
    await runtimeWin.getByTestId('runtime-drawer-open').click();
    await expect(page.getByTestId('runtime-drawer-body')).toBeVisible();
    await page.getByTestId('runtime-field-memo').fill('抽屉备忘');
    await page.locator('.el-drawer__close-btn:visible').click();
    await expect(page.getByTestId('runtime-drawer-body')).toBeHidden();

    // 分步表单最后一步「提交」→ 保存并校验落库
    await runtimeWin.getByTestId('runtime-step-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const records = (await apiGet(request, token, `/api/forms/${created.id}/records?page=1&pageSize=10`)) as {
      list: Array<Record<string, unknown>>;
    };
    expect(records.list[0]).toMatchObject({
      title: '分步单',
      priority: 'high',
      remark: '请 @张三 尽快处理',
      region: ['110000', '110100', '110101'],
      location: null,
      extra: '弹窗补充',
      memo: '抽屉备忘',
      owner: 'u2',
    });
    expect(records.list[0].biz_no).toBe(autoId);
    const savedProducts = records.list[0].products as Array<string | number>;
    expect(savedProducts).toEqual(expect.arrayContaining(['p1', 3]));
    const savedVx = records.list[0].vx as Array<string | number>;
    expect(savedVx).toContain(1);
    const savedCustomer = records.list[0].customer as string[];
    expect(savedCustomer).toEqual(expect.arrayContaining(['c1', 'c2']));
  });
});
