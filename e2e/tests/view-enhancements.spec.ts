import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  fillControl,
  loginAsAdmin,
  orderFields,
  pickFrom,
  pickSelectOption,
  toastOf,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, buttons: true, menus: true, views: true, forms: true });
});

const CUSTOMER_FIELDS = [
  { name: 'customer_name', label: '客户名称', type: 'input', required: true },
  { name: 'owner', label: '负责人', type: 'userSelect' },
  { name: 'remark', label: '备注', type: 'input', hidden: true },
];

const AGENT_FIELDS = [
  { name: 'agent_name', label: '代理名称', type: 'input', required: true },
  { name: 'code', label: '代理编码', type: 'input' },
];

interface CatalogButton {
  id: number;
  code: string;
  name: string;
  position: string;
}

async function catalog(request: Parameters<typeof apiGetList>[0], token: string): Promise<Map<string, CatalogButton>> {
  const data = (await apiGet(request, token, '/api/buttons/catalog')) as { buttons: CatalogButton[] };
  return new Map(data.buttons.map((item) => [item.code, item]));
}

interface ViewBody {
  id: number;
  name: string;
  sourceType: string;
  selectionMode: string;
  joins: Array<{ alias: string; formId: number; leftField: string; rightField: string }>;
  columns: Array<{ field: string; title: string }>;
  searchItems: Array<{ field: string; operator: string; control: string }>;
  buttons: Array<{
    action: string | null;
    buttonId: number;
    key?: string;
    label: string;
    icon: string;
    position: string;
    visible: boolean;
    sort: number;
    templateUrl?: string;
    events?: Record<string, string>;
  }>;
}

test.describe('视图增强（Seam B）：设计器显式关联/字段全量/搜索控件/选择模式/按钮配置与运行时', () => {
  test('设计器：显式关联、列字段全量分组、搜索项控件映射与覆盖、选择模式、按钮配置回显与保存', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const customer = (await apiPost(request, token, '/api/forms', {
      name: '客户档案',
      tableName: 'e2e_ve_customer',
      fields: CUSTOMER_FIELDS,
    })) as { id: number };
    const agent = (await apiPost(request, token, '/api/forms', {
      name: '代理档案',
      tableName: 'e2e_ve_agent',
      fields: AGENT_FIELDS,
    })) as { id: number };
    await apiPost(request, token, '/api/forms', {
      name: '增强订单',
      tableName: 'e2e_ve_order',
      fields: orderFields(customer.id, { withEnhancedFields: true }),
    });

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const designWin = page.locator('[data-testid="window"][data-menu-code="view-design"]');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('view-manage-page')).toBeVisible();
    await designWin.getByTestId('view-create-btn').click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();

    await designer.getByTestId('view-designer-name').fill('E2E 增强视图');
    await pickSelectOption(page, 'view-designer-source-type', '组合多个表单');
    await pickSelectOption(page, 'view-designer-form', '增强订单');

    // 选择模式：默认多选 → 改为单选
    const selectionSelect = designer.getByTestId('view-designer-selection-mode');
    await expect(selectionSelect).toContainText('多选');
    await pickFrom(page, selectionSelect, '单选');
    await expect(selectionSelect).toContainText('单选');

    // 显式关联关系：cust（customer = id）+ agt（agent_code = code）
    await designer.getByTestId('join-add-btn').click();
    const joinRows = designer.getByTestId('join-row');
    await expect(joinRows).toHaveCount(1);
    await fillControl(joinRows.nth(0).getByTestId('join-alias'), 'cust');
    await pickFrom(page, joinRows.nth(0).getByTestId('join-form'), '客户档案');
    await pickFrom(page, joinRows.nth(0).getByTestId('join-left-field'), '客户（customer）');
    await pickFrom(page, joinRows.nth(0).getByTestId('join-right-field'), 'ID（id）');
    await designer.getByTestId('join-add-btn').click();
    await expect(joinRows).toHaveCount(2);
    await fillControl(joinRows.nth(1).getByTestId('join-alias'), 'agt');
    await pickFrom(page, joinRows.nth(1).getByTestId('join-form'), '代理档案');
    await pickFrom(page, joinRows.nth(1).getByTestId('join-left-field'), '代理编码（agent_code）');
    await pickFrom(page, joinRows.nth(1).getByTestId('join-right-field'), '代理编码（code）');

    // 列字段全量：按表（主表 / 被关联表别名）分组，含派生显示字段与系统字段
    const columnTable = designer.getByTestId('designer-column-table');
    const columnRows = columnTable.locator('.el-table__body tbody tr');
    const defaultColumnCount = await columnRows.count();
    await designer.getByTestId('column-add-field').click();
    const dropdown = page.locator('.el-select-dropdown:visible').last();
    await expect(dropdown.locator('.el-select-group__title')).toContainText([
      '主表：增强订单',
      '被关联表：cust（客户档案）',
      '被关联表：agt（代理档案）',
    ]);
    await expect(dropdown.getByText('采购员名称（buyerName）')).toBeVisible();
    await expect(dropdown.getByText('创建时间（createdAt）')).toBeVisible();
    await expect(dropdown.getByText('负责人名称（cust.ownerName）')).toBeVisible();
    await expect(dropdown.getByText('代理名称（agt.agent_name）')).toBeVisible();
    await dropdown.locator('.el-select-dropdown__item').filter({ hasText: '客户名称（cust.customer_name）' }).click();
    await designer.getByTestId('column-add-btn').click();
    await expect(columnRows).toHaveCount(defaultColumnCount + 1);
    await expect(columnRows.last()).toContainText('客户名称');
    await pickSelectOption(page, 'column-add-field', '负责人名称（cust.ownerName）');
    await designer.getByTestId('column-add-btn').click();
    await expect(columnRows).toHaveCount(defaultColumnCount + 2);
    await pickSelectOption(page, 'column-add-field', '采购员名称（buyerName）');
    await designer.getByTestId('column-add-btn').click();
    await expect(columnRows).toHaveCount(defaultColumnCount + 3);

    // 搜索项：控件默认按字段组件类型映射（文本/多选/日期时间/关联表单），可手动覆盖为文本框
    await designer.getByTestId('search-item-add-btn').click();
    const searchRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(searchRows).toHaveCount(1);
    await pickFrom(page, searchRows.nth(0).getByTestId('search-item-field'), '客户名称（cust.customer_name）');
    await expect(searchRows.nth(0).getByTestId('search-item-control')).toContainText('文本框');
    await pickFrom(page, searchRows.nth(0).getByTestId('search-item-operator'), '包含');
    await designer.getByTestId('search-item-add-btn').click();
    await pickFrom(page, searchRows.nth(1).getByTestId('search-item-field'), '标签（tags）');
    await expect(searchRows.nth(1).getByTestId('search-item-control')).toContainText('多选下拉');
    await expect(searchRows.nth(1).getByTestId('search-item-operator')).toContainText('包含');
    await designer.getByTestId('search-item-add-btn').click();
    await pickFrom(page, searchRows.nth(2).getByTestId('search-item-field'), '创建时间（createdAt）');
    await expect(searchRows.nth(2).getByTestId('search-item-control')).toContainText('日期时间选择');
    await pickFrom(page, searchRows.nth(2).getByTestId('search-item-control'), '文本框');
    await expect(searchRows.nth(2).getByTestId('search-item-control')).toContainText('文本框');
    await designer.getByTestId('search-item-add-btn').click();
    await pickFrom(page, searchRows.nth(3).getByTestId('search-item-field'), '客户（customer）');
    await expect(searchRows.nth(3).getByTestId('search-item-control')).toContainText('关联表单');

    // 按钮配置：默认带入新增/编辑/删除/查看；本地改名/图标/显隐/排序 + 内联自定义按钮（事件配置弹窗）
    const customScript = 'function onClick($inject) {\n  $inject.api.message("custom ok");\n}';
    const buttonTable = designer.getByTestId('designer-button-table');
    const buttonRows = buttonTable.locator('.el-table__body tbody tr');
    await expect(buttonRows).toHaveCount(4);
    await expect(buttonRows.nth(0)).toContainText('新增');
    await expect(buttonRows.nth(3)).toContainText('查看');
    await fillControl(buttonRows.nth(0).getByTestId('view-button-label'), '新建订单');
    await fillControl(buttonRows.nth(0).getByTestId('view-button-icon'), 'Plus');
    await buttonRows.nth(2).getByTestId('view-button-visible').click();
    await designer.getByTestId('view-custom-button-add-btn').click();
    await expect(buttonRows).toHaveCount(5);
    await expect(buttonRows.nth(4)).toContainText('自定义按钮（custom1）');
    await fillControl(buttonRows.nth(4).getByTestId('view-button-label'), '汇总选中');
    await fillControl(buttonRows.nth(4).getByTestId('view-button-icon'), 'Cpu');
    await buttonRows.nth(4).getByTestId('view-button-events-btn').click();
    const eventDialog = page.getByTestId('event-config-dialog');
    await expect(eventDialog).toBeVisible();
    await expect(eventDialog.getByTestId('event-config-item-click')).toContainText('点击事件');
    await fillControl(eventDialog.getByTestId('event-config-editor'), customScript);
    await eventDialog.getByTestId('event-config-save').click();
    await expect(eventDialog).toBeHidden();
    await pickFrom(page, buttonRows.nth(4).getByTestId('view-button-position'), '行操作');
    await buttonRows.nth(4).getByTestId('view-button-move-up').click();
    await expect(buttonRows.nth(3)).toContainText('汇总选中');
    await expect(buttonRows.nth(4)).toContainText('查看');

    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();

    // 保存结果核对
    const views = await apiGetList<ViewBody>(request, token, '/api/views');
    const saved = views.find((item) => item.name === 'E2E 增强视图')!;
    expect(saved).toBeTruthy();
    expect(saved.sourceType).toBe('join');
    expect(saved.selectionMode).toBe('single');
    expect(saved.joins).toEqual([
      { alias: 'cust', formId: customer.id, leftField: 'customer', rightField: 'id' },
      { alias: 'agt', formId: agent.id, leftField: 'agent_code', rightField: 'code' },
    ]);
    const columnFields = saved.columns.map((column) => column.field);
    expect(columnFields).toContain('cust.customer_name');
    expect(columnFields).toContain('cust.ownerName');
    expect(columnFields).toContain('buyerName');
    expect(saved.searchItems).toEqual([
      { field: 'cust.customer_name', operator: 'contains', control: 'input' },
      { field: 'tags', operator: 'contains', control: 'multiSelect' },
      { field: 'createdAt', operator: 'eq', control: 'input' },
      { field: 'customer', operator: 'eq', control: 'relation' },
    ]);
    const catalogMap = await catalog(request, token);
    const addDef = catalogMap.get('action:add')!;
    const editDef = catalogMap.get('action:edit')!;
    const deleteDef = catalogMap.get('action:delete')!;
    const viewDef = catalogMap.get('action:view')!;
    expect(saved.buttons).toEqual([
      {
        action: 'add',
        buttonId: addDef.id,
        label: '新建订单',
        icon: 'Plus',
        position: 'toolbar',
        visible: true,
        sort: 10,
        templateUrl: '',
      },
      {
        action: 'edit',
        buttonId: editDef.id,
        label: '',
        icon: '',
        position: 'row',
        visible: true,
        sort: 20,
        templateUrl: '',
      },
      {
        action: 'delete',
        buttonId: deleteDef.id,
        label: '',
        icon: '',
        position: 'row',
        visible: false,
        sort: 30,
        templateUrl: '',
      },
      {
        action: null,
        buttonId: 0,
        key: 'custom1',
        label: '汇总选中',
        icon: 'Cpu',
        position: 'row',
        visible: true,
        sort: 40,
        templateUrl: '',
        events: { click: customScript },
      },
      {
        action: 'view',
        buttonId: viewDef.id,
        label: '',
        icon: '',
        position: 'row',
        visible: true,
        sort: 50,
        templateUrl: '',
      },
    ]);

    // 重新打开编辑：关联关系 / 选择模式 / 列 / 搜索项控件 / 按钮配置正确回显
    const viewTableRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    await viewTableRows.filter({ hasText: 'E2E 增强视图' }).getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('join-row')).toHaveCount(2);
    await expect(designer.getByTestId('join-row').nth(0).getByTestId('join-alias')).toHaveValue('cust');
    await expect(designer.getByTestId('join-row').nth(1).getByTestId('join-alias')).toHaveValue('agt');
    await expect(designer.getByTestId('join-row').nth(0).getByTestId('join-left-field')).toContainText('客户');
    await expect(designer.getByTestId('join-row').nth(1).getByTestId('join-right-field')).toContainText('代理编码');
    await expect(selectionSelect).toContainText('单选');
    const editColumnRows = designer.getByTestId('designer-column-table').locator('.el-table__body tbody tr');
    await expect(editColumnRows.filter({ hasText: '客户名称' })).toHaveCount(1);
    const editSearchRows = designer.getByTestId('designer-search-table').locator('.el-table__body tbody tr');
    await expect(editSearchRows).toHaveCount(4);
    await expect(editSearchRows.nth(0).getByTestId('search-item-control')).toContainText('文本框');
    await expect(editSearchRows.nth(1).getByTestId('search-item-control')).toContainText('多选下拉');
    await expect(editSearchRows.nth(2).getByTestId('search-item-control')).toContainText('文本框');
    await expect(editSearchRows.nth(3).getByTestId('search-item-control')).toContainText('关联表单');
    const editButtonRows = designer.getByTestId('designer-button-table').locator('.el-table__body tbody tr');
    await expect(editButtonRows).toHaveCount(5);
    await expect(editButtonRows.nth(0).getByTestId('view-button-label')).toHaveValue('新建订单');
    await expect(editButtonRows.nth(0).getByTestId('view-button-icon')).toHaveValue('Plus');
    await expect(editButtonRows.nth(2).getByTestId('view-button-visible')).not.toHaveClass(/is-checked/);
    await expect(editButtonRows.nth(3)).toContainText('汇总选中');
    await expect(editButtonRows.nth(3).getByTestId('view-button-position')).toContainText('行操作');
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('运行时：多选勾选/已选数量/清除勾选、自定义按钮 getSelectedRows、批量删除、只读查看行操作', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const customer = (await apiPost(request, token, '/api/forms', {
      name: '运行时客户',
      tableName: 'e2e_ve_rt_customer',
      fields: CUSTOMER_FIELDS,
    })) as { id: number };
    const c1 = (await apiPost(request, token, `/api/forms/${customer.id}/records`, {
      customer_name: '客户甲',
    })) as { id: number };
    const c2 = (await apiPost(request, token, `/api/forms/${customer.id}/records`, {
      customer_name: '客户乙',
    })) as { id: number };
    const order = (await apiPost(request, token, '/api/forms', {
      name: '运行时订单',
      tableName: 'e2e_ve_rt_order',
      fields: orderFields(customer.id, { withEnhancedFields: true }),
    })) as { id: number };
    const titles = ['运行甲', '运行乙', '运行丙', '运行丁', '运行戊'];
    for (let index = 0; index < titles.length; index += 1) {
      await apiPost(request, token, `/api/forms/${order.id}/records`, {
        title: titles[index],
        amount: (index + 1) * 100,
        status: index % 2 === 0 ? 'todo' : 'done',
        customer: index < 2 ? c1.id : c2.id,
      });
    }
    const catalogMap = await catalog(request, token);
    const addDef = catalogMap.get('action:add')!;
    const editDef = catalogMap.get('action:edit')!;
    const deleteDef = catalogMap.get('action:delete')!;
    const viewDef = catalogMap.get('action:view')!;
    const batchDeleteDef = catalogMap.get('action:batchDelete')!;
    const summaryScript = [
      'function onClick($inject) {',
      '  const rows = $inject.api.getSelectedRows();',
      "  $inject.api.message('已选 ' + rows.length + ' 行: ' + rows.map((row) => row.title).join(','));",
      '}',
    ].join('\n');

    const view = (await apiPost(request, token, '/api/views', {
      name: '运行时增强视图',
      sourceType: 'join',
      formId: order.id,
      joins: [{ alias: 'cust', formId: customer.id, leftField: 'customer', rightField: 'id' }],
      selectionMode: 'multi',
      columns: [
        { field: 'title', title: '标题' },
        { field: 'amount', title: '金额' },
        { field: 'cust.customer_name', title: '客户名称' },
        { field: 'cust.ownerName', title: '客户负责人' },
      ],
      searchItems: [
        { field: 'cust.customer_name', operator: 'contains', control: 'input' },
        { field: 'status', operator: 'in', control: 'select' },
      ],
      buttons: [
        { buttonId: addDef.id, label: '新建订单', icon: 'Plus', position: 'toolbar', visible: true, sort: 10 },
        {
          action: null,
          key: 'summary',
          label: '汇总选中',
          icon: 'Printer',
          position: 'toolbar',
          visible: true,
          sort: 20,
          events: { click: summaryScript },
        },
        { buttonId: batchDeleteDef.id, label: '批量删除', position: 'toolbar', visible: true, sort: 30 },
        { buttonId: editDef.id, label: '编辑', position: 'row', visible: true, sort: 40 },
        { buttonId: viewDef.id, label: '查看', position: 'row', visible: true, sort: 50 },
        { buttonId: deleteDef.id, label: '删除', position: 'row', visible: true, sort: 60 },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '运行时增强台账',
      icon: '🧪',
      sort: 96,
      contentType: 'view',
      target: view.id,
    })) as { id: number };

    await loginAsAdmin(page);
    const icon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(icon).toBeVisible();
    await icon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('运行时增强视图');

    // 工具栏按钮按配置（改名/图标/自定义/批量删除）渲染
    await expect(viewWin.getByTestId('view-add-btn')).toContainText('新建订单');
    await expect(viewWin.getByTestId('view-custom-button-summary')).toContainText('汇总选中');
    await expect(viewWin.getByTestId('view-toolbar-btn-batchDelete')).toContainText('批量删除');

    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(5);
    // 显式关联带出被关联表字段与派生显示字段
    const firstRow = rows.filter({ hasText: '运行甲' });
    await expect(firstRow.getByTestId('view-cell-cust.customer_name')).toHaveText('客户甲');
    // 搜索项（被关联字段筛选）
    await fillControl(viewWin.getByTestId('view-search-input-cust.customer_name'), '客户甲');
    await viewWin.getByTestId('view-search-btn').click();
    await expect(rows).toHaveCount(2);
    await viewWin.getByTestId('view-search-reset').click();
    await expect(rows).toHaveCount(5);

    // 多选勾选：左下已选数量；自定义按钮通过 api.getSelectedRows() 读取所选行
    const summary = viewWin.getByTestId('view-selection-summary');
    await expect(summary).toContainText('已选 0 项');
    await rows.nth(0).locator('.el-checkbox').click();
    await rows.nth(1).locator('.el-checkbox').click();
    await expect(summary).toContainText('已选 2 项');
    const firstTitle = (await rows.nth(0).getByTestId('view-cell-title').innerText()).trim();
    const secondTitle = (await rows.nth(1).getByTestId('view-cell-title').innerText()).trim();
    await viewWin.getByTestId('view-custom-button-summary').click();
    const summaryToast = toastOf(page, '已选 2 行');
    await expect(summaryToast).toBeVisible();
    await expect(summaryToast).toContainText(`${firstTitle},${secondTitle}`);
    // 清除勾选
    await viewWin.getByTestId('view-selection-clear').click();
    await expect(summary).toContainText('已选 0 项');

    // 内置批量删除：作用于所选记录（二次确认后删除）
    await rows.filter({ hasText: '运行丙' }).locator('.el-checkbox').click();
    await rows.filter({ hasText: '运行丁' }).locator('.el-checkbox').click();
    await expect(summary).toContainText('已选 2 项');
    await viewWin.getByTestId('view-toolbar-btn-batchDelete').click();
    const confirmBox = page.locator('.el-message-box');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText('确定删除选中的 2 条记录吗');
    await confirmBox.locator('.el-button--primary').click();
    await expect(toastOf(page, '已删除 2 条记录')).toBeVisible();
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: '运行丙' })).toHaveCount(0);
    await expect(summary).toContainText('已选 0 项');

    // 查看行操作：只读打开表单标签页（禁用输入、隐藏保存按钮、只读提示）
    await rows.filter({ hasText: '运行甲' }).getByTestId('view-row-view-btn').click();
    const formPane = viewWin.getByTestId('form-runtime-view');
    await expect(formPane).toBeVisible();
    await expect(formPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(formPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();
    await expect(formPane.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(formPane.getByTestId('runtime-field-title')).toHaveValue('运行甲');
    await expect(formPane.getByTestId('runtime-submit')).toHaveCount(0);
    // 行内编辑按钮仍可用（存在）
    await expect(viewWin.getByTestId('window-tab-root')).toBeVisible();
    await viewWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('运行时与管理列表：操作列宽度按可见行按钮自适应，长中文自定义行按钮不被裁切', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '行宽自适应表单',
      tableName: 'e2e_ve_row_width',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '行宽样本' });
    const catalogMap = await catalog(request, token);
    const editDef = catalogMap.get('action:edit')!;
    const deleteDef = catalogMap.get('action:delete')!;
    const viewDef = catalogMap.get('action:view')!;
    const customScript = 'function onClick($inject) { $inject.api.message("ok"); }';

    const view = (await apiPost(request, token, '/api/views', {
      name: '行宽自适应视图',
      formId: form.id,
      columns: [{ field: 'title' }],
      buttons: [
        { buttonId: editDef.id, label: '编辑', position: 'row', visible: true, sort: 10 },
        { buttonId: viewDef.id, label: '查看', position: 'row', visible: true, sort: 20 },
        { buttonId: deleteDef.id, label: '删除', position: 'row', visible: true, sort: 30 },
        {
          action: null,
          key: 'exportDetail',
          label: '批量导出所选数据明细表',
          icon: 'Printer',
          position: 'row',
          visible: true,
          sort: 40,
          events: { click: customScript },
        },
        {
          action: null,
          key: 'markFollow',
          label: '标记为重点跟进客户',
          icon: '',
          position: 'row',
          visible: true,
          sort: 50,
          events: { click: customScript },
        },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '行宽自适应台账',
      icon: '📐',
      sort: 95,
      contentType: 'view',
      target: view.id,
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();

    const firstRow = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr').first();
    await expect(firstRow.locator('.row-actions .el-button')).toHaveCount(5);
    const fit = await firstRow.evaluate((row) => {
      const actions = row.querySelector('.row-actions')!;
      const cell = actions.parentElement!;
      const td = cell.parentElement as HTMLTableCellElement;
      const cellBox = cell.getBoundingClientRect();
      const tdBox = td.getBoundingClientRect();
      const buttons = Array.from(actions.querySelectorAll<HTMLElement>('.el-button'));
      return {
        cellWidth: tdBox.width,
        cellScrollOverflow: cell.scrollWidth - cell.clientWidth,
        actionsRightDelta: actions.getBoundingClientRect().right - cellBox.right,
        buttons: buttons.map((btn) => ({
          rightDelta: btn.getBoundingClientRect().right - cellBox.right,
          marginLeft: getComputedStyle(btn).marginLeft,
        })),
      };
    });
    expect(fit.cellWidth).toBeGreaterThan(180);
    expect(fit.cellScrollOverflow).toBeLessThanOrEqual(2);
    expect(fit.actionsRightDelta).toBeLessThanOrEqual(2);
    for (const [index, button] of fit.buttons.entries()) {
      expect(button.rightDelta).toBeLessThanOrEqual(2);
      if (index > 0) {
        expect(button.marginLeft).toBe('0px');
      }
    }

    // 视图管理列表：操作列不再写死 130 导致相邻 margin 叠加裁切
    await viewWin.getByTestId('window-close').click();
    await expect(viewWin).toHaveCount(0);
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const manageWin = page.locator('[data-testid="window"][data-menu-code="view-design"]');
    await expect(manageWin.getByTestId('view-manage-page')).toBeVisible();
    const manageRow = manageWin
      .getByTestId('view-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '行宽自适应视图' })
      .first();
    await expect(manageRow.getByTestId('view-edit-btn')).toBeVisible();
    const manageFit = await manageRow.getByTestId('view-edit-btn').evaluate((editBtn) => {
      const actions = editBtn.closest('.row-actions')!;
      const cell = actions.parentElement!;
      const td = cell.parentElement as HTMLTableCellElement;
      const cellBox = cell.getBoundingClientRect();
      return {
        cellWidth: td.getBoundingClientRect().width,
        cellScrollOverflow: cell.scrollWidth - cell.clientWidth,
        maxRightDelta: Math.max(
          ...Array.from(actions.querySelectorAll<HTMLElement>('.el-button')).map(
            (btn) => btn.getBoundingClientRect().right - cellBox.right,
          ),
        ),
      };
    });
    expect(manageFit.cellWidth).toBeGreaterThanOrEqual(110);
    expect(manageFit.cellScrollOverflow).toBeLessThanOrEqual(2);
    expect(manageFit.maxRightDelta).toBeLessThanOrEqual(2);
    await manageWin.getByTestId('window-close').click();
  });

  test('运行时选择模式：单选显示单选列且仅能选一行；无模式不显示选择列与已选统计', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '选择模式表单',
      tableName: 'e2e_ve_sel_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    for (const title of ['模式甲', '模式乙', '模式丙']) {
      await apiPost(request, token, `/api/forms/${form.id}/records`, { title });
    }
    const singleView = (await apiPost(request, token, '/api/views', {
      name: '单选模式视图',
      formId: form.id,
      selectionMode: 'single',
      columns: [{ field: 'title' }],
    })) as { id: number };
    const noneView = (await apiPost(request, token, '/api/views', {
      name: '无选择视图',
      formId: form.id,
      selectionMode: 'none',
      columns: [{ field: 'title' }],
    })) as { id: number };
    const singleMenu = (await apiPost(request, token, '/api/menus', {
      name: '单选模式台账',
      icon: '🧪',
      sort: 97,
      contentType: 'view',
      target: singleView.id,
    })) as { id: number };
    const noneMenu = (await apiPost(request, token, '/api/menus', {
      name: '无选择台账',
      icon: '🧪',
      sort: 98,
      contentType: 'view',
      target: noneView.id,
    })) as { id: number };

    await loginAsAdmin(page);
    // 单选模式：选择列为单选按钮，选中第二行后仅一行选中；清除勾选生效
    await page.locator(`.desktop-icon[data-menu-id="${singleMenu.id}"]`).dblclick();
    const singleWin = page.locator(`[data-testid="window"][data-menu-id="${singleMenu.id}"]`);
    await expect(singleWin.getByTestId('view-runtime-view')).toBeVisible();
    await singleWin.getByTestId('window-maximize').click();
    const singleRows = singleWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(singleRows).toHaveCount(3);
    await expect(singleRows.first().locator('.el-checkbox')).toHaveCount(0);
    await expect(singleRows.locator('.el-radio')).toHaveCount(3);
    const singleSummary = singleWin.getByTestId('view-selection-summary');
    await expect(singleSummary).toContainText('已选 0 项');
    await singleRows.nth(1).locator('.el-radio').click();
    await expect(singleSummary).toContainText('已选 1 项');
    await expect(singleRows.locator('.el-radio.is-checked')).toHaveCount(1);
    await singleRows.nth(2).locator('.el-radio').click();
    await expect(singleSummary).toContainText('已选 1 项');
    await expect(singleRows.locator('.el-radio.is-checked')).toHaveCount(1);
    await singleWin.getByTestId('view-selection-clear').click();
    await expect(singleSummary).toContainText('已选 0 项');
    await expect(singleRows.locator('.el-radio.is-checked')).toHaveCount(0);
    await singleWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 无选择模式：不显示选择列、不显示已选统计与清除勾选
    await page.locator(`.desktop-icon[data-menu-id="${noneMenu.id}"]`).dblclick();
    const noneWin = page.locator(`[data-testid="window"][data-menu-id="${noneMenu.id}"]`);
    await expect(noneWin.getByTestId('view-runtime-view')).toBeVisible();
    await noneWin.getByTestId('window-maximize').click();
    const noneRows = noneWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(noneRows).toHaveCount(3);
    await expect(noneWin.getByTestId('view-selection-summary')).toHaveCount(0);
    await expect(noneWin.getByTestId('view-selection-clear')).toHaveCount(0);
    await expect(noneRows.first().locator('.el-checkbox')).toHaveCount(0);
    await expect(noneRows.locator('.el-radio')).toHaveCount(0);
    await noneWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });
});
