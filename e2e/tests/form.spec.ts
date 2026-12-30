import { expect, test, type Locator } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  fillControl,
  fillRight,
  loginAsAdmin,
  pickSelectOption,
  rightItem,
  runtimeFormItem,
  selectDesignerOutlineItem,
  windowFor,
} from '../helpers';

const API_TOKEN_KEY = 'lingcraft_oa_token';

/** 表单用例后清理测试数据：删除非内置菜单（级联清理按钮）与软删全部表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

/**
 * 在设计器左侧调色板点击组件添加到画布末尾（设计器 clickMenu 会把组件追加到顶层并自动选中，右侧即显示该组件配置）。
 * 说明：鼠标拖拽的落点取决于画布可视区域高度——窗口变高后拖到画布空白区时 @form-create/designer 不会稳定追加到末尾，
 * 故用点击添加保证每次追加到顶层末尾；按菜单项名称精确匹配，避免「按钮」误命中「普通按钮/按钮组」。
 */
async function clickPaletteItem(designer: Locator, label: string): Promise<void> {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const item = designer
    .locator('._fc-l-item')
    .filter({ hasText: new RegExp(`^${escaped}$`) })
    .first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(designer.locator('._fc-m').first()).toBeVisible();
  await designer.page().waitForTimeout(200);
}

/** 原生工具栏按钮（保存 / 预览 / 清空） */
function toolbarButton(designer: Locator, label: string): Locator {
  return designer.locator('._fc-m-tools').getByRole('button', { name: label, exact: false }).first();
}

/** 切换右侧面板到「表单配置」页签（原生基础 option + LingCraft 表单级配置） */
async function openFormConfigTab(designer: Locator): Promise<void> {
  await designer.locator('._fc-r-tab').filter({ hasText: '表单配置' }).click();
}

/** 点击原生工具栏保存 */
async function clickSave(designer: Locator): Promise<void> {
  await toolbarButton(designer, '保存').click();
}

test.describe('表单设计器、建表与表单运行时（Seam B 冒烟）', () => {
  test('设计器保存表单（建表）→ 菜单选择表单并生成默认按钮 → 窗口录入保存 → 刷新重置 → 编辑记录', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);

    // ---------- 1. 表单设计器：官方原生界面 + LingCraft 组件栏，添加组件并编辑字段属性 ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();

    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('报销申请单');
    await designer.getByTestId('designer-table-name').fill('e2e_expense_claim');

    // 调色板：官方原生 40 项（基础/子表单/辅助/布局）+ LingCraft 业务/高级/数据/布局扩展/图表/Mermaid/弹层/展示/模板
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    expect(paletteLabels).toEqual([
      '单行文本',
      '多行文本',
      '密码框',
      '数字',
      '单选',
      '多选',
      '下拉单选',
      '开关',
      '评分',
      '时间',
      '时间区间',
      '滑块',
      '日期',
      '日期区间',
      '颜色选择',
      '级联选择',
      '上传',
      '穿梭框',
      '树形控件',
      '树选择',
      '富文本',
      '手写签名',
      '子表单',
      '分组',
      '表格表单',
      '提示',
      '普通按钮',
      '按钮组',
      '文字',
      '标题',
      'HTML',
      '分割线',
      '标签',
      '图片',
      '分栏',
      '表格布局',
      '标签页',
      '间距',
      '卡片',
      '折叠面板',
      '用户选择器',
      '部门选择器',
      '角色选择器',
      '关联表单',
      '流水号',
      '隐藏域',
      '审批记录',
      '按钮',
      '提及输入',
      '分段选择',
      '省市区选择',
      '天地图选点',
      '编号生成',
      '展示值',
      '分步表单',
      '嵌套表格表单',
      '嵌套子表表单',
      '无限行表格表单',
      '数据表格',
      'VXE 数据表格',
      '弹窗选择',
      '弹性布局',
      '等分弹性布局',
      '布局单元',
      '行内表单',
      '折线图',
      '面积图',
      '柱状图',
      '条形图',
      '饼图',
      '漏斗图',
      '仪表盘',
      '雷达图',
      '散点图',
      '自定义图表',
      '流程图',
      '时序图',
      '类图',
      '状态图',
      '象限图',
      '思维导图',
      '时间线图',
      '数据包图',
      '看板图',
      '弹窗',
      '抽屉',
      '统计数值',
      '链接',
      '文字提示',
      '水印',
      '头像',
      '描述列表',
      '段落',
      'Markdown',
      '条形码',
      '二维码',
      '音频',
      '视频',
      '内嵌页面',
      '下拉菜单',
      '三列布局',
      '四列布局',
      '4×3 表格布局',
      '中文大写金额',
      '时长',
    ]);

    // 先添加单行文本（添加后自动选中）：编辑中文标签/列名/默认值/占位提示/必填
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '报销标题');
    await fillRight(designer, '默认值', '默认报销');
    await fillRight(designer, '输入框占位文本', '请输入报销标题');
    await rightItem(designer, '是否必填').locator('.el-switch').click();

    // 再添加其余原生组件与 LingCraft 业务组件（流水号配置前缀）
    for (const label of ['多行文本', '数字', '日期', '单选', '多选', '下拉单选', '开关', '评分']) {
      await clickPaletteItem(designer, label);
    }
    await clickPaletteItem(designer, '用户选择器');
    await clickPaletteItem(designer, '流水号');
    await fillRight(designer, '流水号前缀', 'SQ');

    // 3 种官方布局容器（分组 subForm / 标签页 elTabs / 分栏 fcRow）
    for (const label of ['分组', '标签页', '分栏']) {
      await clickPaletteItem(designer, label);
    }
    const canvasText = await designer.locator('._fc-m').innerText();
    for (const text of [
      '报销标题',
      '多行文本',
      '数字',
      '日期',
      '单选',
      '多选',
      '下拉单选',
      '开关',
      '评分',
      '用户选择器',
      '流水号',
      '分组',
      '选项卡',
    ]) {
      expect(canvasText).toContain(text);
    }

    // 右侧「表单配置」页签：原生表单配置 + LingCraft 区块（新建默认开启草稿，无需手动切换）
    await openFormConfigTab(designer);
    await expect(designer.getByTestId('lc-form-config')).toBeVisible();

    // 保存 → 后端按 rule 派生字段/建表 → 回到列表
    await clickSave(designer);
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const formRows = designWin.getByTestId('form-table').locator('.el-table__body tbody tr');
    const savedRow = formRows.filter({ hasText: '报销申请单' });
    await expect(savedRow).toHaveCount(1);
    await expect(savedRow).toContainText('e2e_expense_claim');
    await expect(savedRow).toContainText('11');

    // 校验后端已建表并写入由 rule 派生的字段元数据（业务表存在性由记录写入在下方验证）
    const token = await adminToken(request);
    const forms = await apiGetList<{
      id: number;
      name: string;
      tableName: string;
      draftEnabled: boolean;
      fields: Array<{
        name: string;
        label: string;
        type: string;
        required: boolean;
        defaultValue: unknown;
        placeholder: string;
        serialPrefix?: string;
        options: unknown[];
      }>;
      layout: Array<{ type: string }>;
      rule: Array<{ type: string; field?: string; props?: Record<string, unknown> }>;
    }>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '报销申请单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.tableName).toBe('e2e_expense_claim');
    expect(savedForm!.draftEnabled).toBe(true);
    expect(savedForm!.fields).toHaveLength(11);
    expect(savedForm!.fields.find((field) => field.name === 'title')).toMatchObject({
      label: '报销标题',
      type: 'input',
      required: true,
      defaultValue: '默认报销',
      placeholder: '请输入报销标题',
    });
    expect(savedForm!.fields.find((field) => field.type === 'serial')).toMatchObject({
      serialPrefix: 'SQ',
    });
    expect(savedForm!.fields.map((field) => field.type).sort()).toEqual(
      [
        'checkbox',
        'date',
        'input',
        'number',
        'radio',
        'rate',
        'select',
        'serial',
        'switch',
        'textarea',
        'userPicker',
      ].sort(),
    );
    expect(savedForm!.layout.map((node) => node.type)).toEqual(expect.arrayContaining(['group', 'grid', 'tabs']));
    expect(savedForm!.rule.some((node) => node.type === 'lcUserPicker')).toBe(true);
    expect(savedForm!.rule.some((node) => node.type === 'lcSerial')).toBe(true);
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 应用管理：新建内容类型「表单」菜单并选择目标表单 ----------
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const menuWin = windowFor(page, 'app-manage');
    await expect(menuWin.getByTestId('menu-manage-page')).toBeVisible();
    await menuWin.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('报销申请');
    await page.getByTestId('menu-form-icon').fill('🧾');
    const sortInput = page.getByTestId('menu-form-sort').locator('input');
    await sortInput.fill('15');
    await sortInput.press('Tab');
    await pickSelectOption(page, 'menu-form-content-type', '表单');
    await pickSelectOption(page, 'menu-form-target-form', '报销申请单');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    const menuRow = menuWin
      .getByTestId('menu-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '报销申请' });
    await expect(menuRow).toHaveCount(1);
    await expect(menuRow).toContainText('表单');
    await expect(menuRow).toContainText('表单：报销申请单');

    // 自动生成默认按钮 menu:<menuId>:submit（提交审批）
    const menus = await apiGetList<{
      id: number;
      name: string;
      contentType: string;
      target: string | null;
    }>(request, token, '/api/menus');
    const formMenu = menus.find((menu) => menu.name === '报销申请');
    expect(formMenu).toMatchObject({ contentType: 'form', target: String(savedForm!.id) });
    const catalog = (await apiGet(request, token, '/api/buttons/catalog')) as {
      buttons: Array<{ menuId: number | null; name: string; code: string; isDefault: boolean }>;
    };
    const buttons = catalog.buttons.filter((button) => button.menuId === Number(formMenu!.id));
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ name: '提交审批', code: `menu:${formMenu!.id}:submit`, isDefault: true });
    await menuWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 桌面出现新菜单图标（排序值 15，位于应用管理 10 与用户管理 20 之间）；内置菜单 14 个 + 新建 1 个 = 15
    const labels = page.getByTestId('desktop-icon-label');
    await expect(labels).toHaveCount(15);
    await expect(labels.nth(1)).toHaveText('报销申请');

    // ---------- 3. 双击表单菜单：打开表单运行时窗口并录入保存 ----------
    const formIcon = page.locator('.desktop-icon').filter({ hasText: '报销申请' });
    const menuId = await formIcon.getAttribute('data-menu-id');
    await formIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    await expect(runtimeWin).toBeVisible();
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(runtimeWin.getByTestId('window-titlebar')).toContainText('报销申请');
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('报销申请单');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    // 派生布局：分组、分栏、标签页容器与各字段控件均已渲染
    await expect(runtimeWin.getByTestId('runtime-group')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-grid')).toBeAttached();
    await expect(runtimeWin.getByTestId('runtime-tabs')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'title')).toBeVisible();
    await expect(runtimeWin.locator('.el-form-item').filter({ hasText: '评分' }).first()).toBeVisible();

    // 默认值回填：新建录入时标题带出字段默认值
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认报销');

    // 必填校验：清空标题直接保存被前端拦截并给出提示（不产生记录）
    await runtimeWin.getByTestId('runtime-field-title').fill('');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeFormItem(runtimeWin, 'title').locator('.el-form-item__error')).toContainText('请输入报销标题');
    await expect(runtimeWin.getByTestId('runtime-save-success')).toHaveCount(0);

    // 填写并保存
    await runtimeWin.getByTestId('runtime-field-title').fill('差旅费报销');
    const numberItem = runtimeWin.locator('.el-form-item').filter({ hasText: '数字' }).first();
    await numberItem.locator('input').fill('120.5');
    await numberItem.locator('input').press('Tab');
    const radioItem = runtimeWin.locator('.el-form-item').filter({ hasText: '单选' }).first();
    await radioItem.getByText('选项01').click();
    const selectItem = runtimeWin.locator('.el-form-item').filter({ hasText: '下拉单选' }).first();
    await selectItem.locator('.el-select').click();
    await page.locator('.el-select-dropdown__item:visible', { hasText: '选项02' }).first().click();
    await page.keyboard.press('Escape');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    const recordIdText = await runtimeWin.getByTestId('runtime-record-id').innerText();
    const recordId = Number(/(\d+)/.exec(recordIdText)![1]);
    expect(recordId).toBeGreaterThan(0);

    // 后端已落库：记录值类型正确、系统列由 JWT 用户写入
    interface RecordItem {
      id: number;
      title: string;
      createdBy: number;
      updatedBy: number;
      flowStatus: string;
      flowInstanceId: number | null;
      [field: string]: unknown;
    }
    interface RecordPage {
      list: RecordItem[];
      total: number;
    }
    const numberField = savedForm!.fields.find((field) => field.type === 'number')!;
    const records = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as RecordPage;
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      id: recordId,
      title: '差旅费报销',
      createdBy: 1,
      updatedBy: 1,
      flowStatus: 'none',
      flowInstanceId: null,
    });
    expect(records.list[0][numberField.name]).toBe(120.5);

    // ---------- 4. 窗口刷新按钮重置表单（重新挂载组件，数据回到初始状态/字段默认值） ----------
    await runtimeWin.getByTestId('runtime-field-title').fill('临时修改未保存');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('临时修改未保存');
    await runtimeWin.getByTestId('window-refresh').click();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认报销');
    await expect(runtimeWin.getByTestId('runtime-save-success')).toHaveCount(0);

    // ---------- 5. 编辑模式：路由带 recordId 时加载已有记录并更新 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    await expect(page.locator('.desktop-icon').filter({ hasText: '报销申请' })).toBeVisible();
    // 窗口集合从 localStorage 恢复：原运行时窗口仍在，并按路由 recordId 进入编辑模式
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
    if ((await restoredWin.count()) === 0) {
      await page.locator('.desktop-icon').filter({ hasText: '报销申请' }).dblclick();
    }
    await expect(restoredWin).toBeVisible();
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-record-id')).toContainText(`记录 ID：${recordId}`);
    await expect(restoredWin.getByTestId('runtime-field-title')).toHaveValue('差旅费报销');

    await restoredWin.getByTestId('runtime-field-title').fill('差旅费报销（已修改）');
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText(`记录 ID：${recordId}`);
    const updatedRecord = (await apiGet(
      request,
      token,
      `/api/forms/${savedForm!.id}/records/${recordId}`,
    )) as RecordItem;
    expect(updatedRecord.title).toBe('差旅费报销（已修改）');
    expect((await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as RecordPage).toMatchObject({
      total: 1,
    });
  });

  test('表单设计列表：table 展示、搜索、编辑（旧表单 rule 回填设计器）与删除（仅软删，不删除业务表）', async ({
    page,
    request,
  }) => {
    // 夹具：通过 API 准备两个旧格式表单（fields/layout，服务端自动转换为 rule）
    const token = await adminToken(request);
    const formA = (await apiPost(request, token, '/api/forms', {
      name: '列表测试甲',
      tableName: 'e2e_list_form_a',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
      ],
    })) as { id: number; tableName: string };
    const formB = (await apiPost(request, token, '/api/forms', {
      name: '列表测试乙',
      fields: [{ name: 'remark', label: '备注', type: 'textarea' }],
    })) as { id: number; tableName: string };
    expect(formB.tableName).toBe(`lc_form_${formB.id}`);

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const win = windowFor(page, 'form-design');
    await expect(win.getByTestId('form-manage-page')).toBeVisible();
    const rows = win.getByTestId('form-table').locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(win.getByTestId('form-table')).toContainText('列表测试甲');
    await expect(win.getByTestId('form-table')).toContainText('e2e_list_form_a');
    await expect(win.getByTestId('form-table')).toContainText(`lc_form_${formB.id}`);

    // 搜索：按名称/表名过滤（点击搜索按钮生效），重置清空关键字
    await win.getByTestId('form-search-input').fill('甲');
    await win.getByTestId('form-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('列表测试甲');
    await win.getByTestId('form-search-input').fill('lc_form_');
    await win.getByTestId('form-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('列表测试乙');
    await win.getByTestId('form-reset-btn').click();
    await expect(rows).toHaveCount(2);

    // 编辑：打开原生设计器并回填旧表单转换后的 rule（标题/金额），修改表单名称后保存
    await rows.filter({ hasText: '列表测试甲' }).getByTestId('form-edit-btn').click();
    const designer = win.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('designer-form-name')).toHaveValue('列表测试甲');
    await expect(designer.getByTestId('designer-table-name')).toBeDisabled();
    await expect(designer.locator('._fc-m')).toContainText('标题');
    await expect(designer.locator('._fc-m')).toContainText('金额');
    await designer.getByTestId('designer-form-name').fill('列表测试甲改');
    await clickSave(designer);
    await expect(win.getByTestId('form-table')).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: '列表测试甲改' })).toContainText('e2e_list_form_a');

    // 旧表单编辑保存后字段与布局语义不变（列名/类型/必填保持）
    const edited = (await apiGet(request, token, `/api/forms/${formA.id}`)) as {
      fields: Array<{ name: string; type: string; required: boolean }>;
      rule: Array<{ type: string }>;
    };
    expect(edited.fields.map((field) => `${field.name}:${field.type}:${field.required}`)).toEqual([
      'title:input:true',
      'amount:number:false',
    ]);
    expect(edited.rule.map((node) => node.type)).toEqual(['input', 'inputNumber']);

    // 删除（软删）：列表移除；后端表单定义 404，但物理业务表仍在（重复表名被拒）
    await rows.filter({ hasText: '列表测试甲改' }).getByTestId('form-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows).toHaveCount(1);
    await expect(win.getByTestId('form-table')).not.toContainText('列表测试甲改');

    const detail = await request.get(`/api/forms/${formA.id}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(detail.status()).toBe(404);
    const reuse = await request.post('/api/forms', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: '复用表名',
        tableName: 'e2e_list_form_a',
        fields: [{ name: 'title', label: '标题', type: 'input' }],
      },
    });
    expect(reuse.status()).toBe(400);
    expect((await reuse.json()).message).toBe('表名「e2e_list_form_a」已存在');

    // 页面刷新后的登录令牌键保持不变（供后续扩展测试复用）
    expect(await page.evaluate((key) => Boolean(localStorage.getItem(key)), API_TOKEN_KEY)).toBe(true);
  });

  test('编辑已保存表单：字段演进改类型（风险确认）与 LingCraft 扩展隐藏字段，运行时显示新字段且不显示隐藏字段', async ({
    page,
    request,
  }) => {
    // 夹具：通过 API 准备表单（含旧数据中已隐藏字段）、旧记录与表单菜单
    const token = await adminToken(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '演进测试单',
      tableName: 'e2e_form_evolution',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'note', label: '备注', type: 'input' },
        { name: 'legacy_secret', label: '历史密文', type: 'input', hidden: true },
      ],
    })) as { id: number; tableName: string };
    const oldRecord = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '旧记录',
      amount: 120,
      note: '旧备注',
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '演进测试',
      icon: '🧪',
      sort: 15,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);

    // ---------- 1. 表单设计：编辑已保存表单（字段演进 + LingCraft 扩展隐藏字段） ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '演进测试单' });
    await expect(row).toHaveCount(1);
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await openFormConfigTab(designer);
    const evolution = designer.getByTestId('designer-evolution');
    await expect(evolution).toBeVisible();
    await expect(evolution.getByTestId('evolution-row-title')).toContainText('标题');
    await expect(evolution.getByTestId('evolution-row-amount')).toContainText('金额');
    await expect(evolution.getByTestId('evolution-row-note')).toContainText('备注');
    await expect(evolution.getByTestId('evolution-row-legacy_secret')).toContainText('历史密文');
    // #103：字段演进只保留修改类型，不再有「隐藏/停用」开关
    await expect(evolution.locator('.el-switch')).toHaveCount(0);
    await expect(evolution).not.toContainText('隐藏/停用');
    await expect(evolution).toContainText('修改类型');

    // 改类型：金额 数字 → 单行文本；备注（已隐藏字段）单行文本 → 多行文本（保存前需确认数据转换风险）
    await pickSelectOption(page, 'evolution-type-amount', '单行文本');
    await pickSelectOption(page, 'evolution-type-note', '多行文本');

    // 隐藏字段唯一入口：LingCraft 扩展 › 隐藏字段；原生「属性」面板顶部「隐藏」开关不再出现
    await selectDesignerOutlineItem(designer, '备注');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext).toBeVisible();
    await expect(designer.locator('._fc-r-tab-props > ._fd-config-item')).toBeHidden();
    await ext.getByTestId('lc-ext-hidden').click();
    await expect(ext.getByTestId('lc-ext-hidden')).toHaveClass(/is-checked/);

    // 新增字段：拖入单行文本并设置列名/中文标签
    await designer.locator('._fc-l-tab').filter({ hasText: '组件' }).first().click();
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'extra_note');
    await fillRight(designer, '字段名称', '补充说明');

    // 保存 → 弹出修改字段类型风险确认；同时确认保存载荷不含原生规则级 hidden/display
    const saveRequestPromise = page.waitForRequest(
      (saveRequest) => saveRequest.method() === 'PUT' && saveRequest.url().includes(`/api/forms/${form.id}`),
    );
    await clickSave(designer);
    const confirmBox = page.locator('.el-message-box');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText('修改字段类型');
    await expect(confirmBox).toContainText('数据转换风险');
    await expect(confirmBox).toContainText('金额（数字 → 单行文本）');
    await expect(confirmBox).toContainText('备注（单行文本 → 多行文本）');
    await confirmBox.getByRole('button', { name: '继续保存' }).click();
    const savePayload = (await saveRequestPromise).postDataJSON() as {
      rule: Array<{ field?: string; props?: Record<string, unknown>; hidden?: unknown; display?: unknown }>;
    };
    for (const node of savePayload.rule) {
      expect(node).not.toHaveProperty('hidden');
      expect(node).not.toHaveProperty('display');
    }
    expect(savePayload.rule.find((node) => node.field === 'note')?.props).toMatchObject({ lcHidden: true });

    // 回到列表：字段数变为 5
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '演进测试单' });
    await expect(savedRow).toContainText('5');

    // 后端已受控演进：新列 extra_note、amount/note 改类型、note 新隐藏、旧隐藏字段 legacy_secret 保持隐藏；旧记录按新类型读回且历史数据保留
    const updatedForm = (await apiGet(request, token, `/api/forms/${form.id}`)) as {
      fields: Array<{ name: string; type: string; hidden: boolean }>;
      rule: Array<{ field?: string; props?: Record<string, unknown> }>;
    };
    expect(updatedForm.fields.map((field) => `${field.name}:${field.type}:${field.hidden}`)).toEqual([
      'title:input:false',
      'amount:input:false',
      'note:textarea:true',
      'legacy_secret:input:true',
      'extra_note:input:false',
    ]);
    expect(updatedForm.rule.find((node) => node.field === 'note')?.props).toMatchObject({ lcHidden: true });
    expect(updatedForm.rule.find((node) => node.field === 'legacy_secret')?.props).toMatchObject({ lcHidden: true });
    const oldRecordAfter = (await apiGet(request, token, `/api/forms/${form.id}/records/${oldRecord.id}`)) as Record<
      string,
      unknown
    >;
    expect(oldRecordAfter).toMatchObject({
      title: '旧记录',
      amount: '120.0000',
      note: '旧备注',
      extra_note: null,
    });

    // 保存后重新打开：备注的隐藏状态保持（LingCraft 扩展 › 隐藏字段仍勾选）
    await savedRow.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    await selectDesignerOutlineItem(reopened, '备注');
    await expect(reopened.getByTestId('lc-ext-hidden')).toHaveClass(/is-checked/);

    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 运行时：新字段显示，隐藏字段不显示且不接受输入 ----------
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeFormItem(runtimeWin, 'title')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'extra_note')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'amount')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'note')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'legacy_secret')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('form-runtime-form')).not.toContainText('备注');
    await expect(runtimeWin.getByTestId('form-runtime-form')).not.toContainText('历史密文');

    // 录入保存：新字段可写入；隐藏字段不随提交写入（新记录该列为空），不阻塞保存
    await runtimeWin.getByTestId('runtime-field-title').fill('新记录');
    await runtimeWin.getByTestId('runtime-field-extra_note').fill('补充内容');
    await runtimeWin.getByTestId('runtime-field-amount').fill('88.8');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');

    interface RecordPage {
      list: Array<Record<string, unknown>>;
      total: number;
    }
    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as RecordPage;
    expect(records.total).toBe(2);
    const newest = records.list.find((record) => record.title === '新记录');
    expect(newest).toMatchObject({
      title: '新记录',
      amount: '88.8',
      note: null,
      legacy_secret: null,
      extra_note: '补充内容',
    });

    // 旧记录的隐藏字段历史数据仍在
    const oldRecordFinal = (await apiGet(request, token, `/api/forms/${form.id}/records/${oldRecord.id}`)) as Record<
      string,
      unknown
    >;
    expect(oldRecordFinal.note).toBe('旧备注');
  });

  test('原生设计器：LingCraft 扩展（隐藏/公式/带出）与表单配置保存回显、预览、清空与撤销重做', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);
    const token = await adminToken(request);

    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('原生设计器测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_native_designer');

    // 普通字段：配置字段 ID/名称 + LingCraft 扩展（计算公式）
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext).toBeVisible();
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText('未配置');
    await ext.getByTestId('lc-computed-configure').click();
    const formulaDialog = page.getByTestId('lc-formula-dialog');
    await expect(formulaDialog).toBeVisible();
    await fillControl(formulaDialog.getByTestId('lc-formula-input'), 'ROUND(1)');
    await formulaDialog.getByTestId('lc-formula-confirm').click();
    await expect(formulaDialog).toBeHidden();
    await expect(ext.getByTestId('lc-computed-summary')).toHaveText('ROUND(1)');
    await designer.page().waitForTimeout(150);

    // 按钮业务组件（#62）：默认内联自定义按钮（不再依赖旧按钮目录），右侧配置面板可切换动作类型/编辑按钮键
    await clickPaletteItem(designer, '按钮');
    const buttonConfig = designer.getByTestId('lc-button-config');
    await expect(buttonConfig).toBeVisible();
    await expect(buttonConfig.getByTestId('lc-button-key')).toHaveValue(/^button_/);
    await buttonConfig.getByTestId('lc-button-action').click();
    await page.locator('.el-select-dropdown__item:visible').filter({ hasText: '标准动作：保存' }).first().click();
    await expect(buttonConfig.getByTestId('lc-button-key')).toHaveCount(0);
    await designer.page().waitForTimeout(150);

    // 业务组件：用户选择器（多选 + 带出字段映射 name → title）
    await clickPaletteItem(designer, '用户选择器');
    await fillRight(designer, '字段 ID', 'users');
    await fillRight(designer, '字段名称', '选择用户');
    await rightItem(designer, '多选').locator('.el-switch').click();
    await designer.getByTestId('lc-ext-carry-add').click();
    const carryRow = designer.getByTestId('lc-ext-carry-row-0');
    await expect(carryRow).toBeVisible();
    const carryTarget = carryRow.getByPlaceholder('目标字段列名');
    await carryTarget.fill('title');
    await carryTarget.press('Tab');

    // 表单配置页签：原生标签位置 + LingCraft 启用草稿（新建默认开启；mergeSaveSubmit 已移除）
    await openFormConfigTab(designer);
    await rightItem(designer, '标签的位置').locator('.el-radio', { hasText: '左对齐' }).click();

    // 原生预览：弹窗渲染当前规则
    await toolbarButton(designer, '预览').click();
    const previewDialog = page.locator('._fd-preview-dialog');
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).toContainText('标题');
    await expect(previewDialog).toContainText('选择用户');
    await previewDialog.locator('.el-dialog__headerbtn').click();
    await expect(previewDialog).toBeHidden();

    // 保存 → 回到列表
    await clickSave(designer);
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<{
      id: number;
      name: string;
      tableName: string;
      draftEnabled: boolean;
      option: { form?: Record<string, unknown> };
      settings: { labelPosition: string };
      fields: Array<Record<string, unknown>>;
      rule: Array<{ type: string; field?: string; props?: Record<string, unknown> }>;
    }>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '原生设计器测试单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.tableName).toBe('e2e_native_designer');
    expect(savedForm!.draftEnabled).toBe(true);
    expect('mergeSaveSubmit' in savedForm!).toBe(false);
    expect(savedForm!.option.form).toMatchObject({ labelPosition: 'left' });
    expect(savedForm!.settings.labelPosition).toBe('left');
    expect(savedForm!.fields.find((field) => field.name === 'title')).toMatchObject({
      label: '标题',
      type: 'input',
      computed: 'ROUND(1)',
    });
    expect(savedForm!.fields.find((field) => field.name === 'users')).toMatchObject({
      label: '选择用户',
      type: 'userPicker',
      multiple: true,
      carryOver: [{ source: 'name', target: 'title' }],
    });
    const titleRule = savedForm!.rule.find((node) => node.field === 'title');
    const usersRule = savedForm!.rule.find((node) => node.field === 'users');
    expect(titleRule?.props).toMatchObject({ lcComputed: 'ROUND(1)' });
    expect(usersRule?.type).toBe('lcUserPicker');
    expect(usersRule?.props).toMatchObject({
      multiple: true,
      carryOver: [{ source: 'name', target: 'title' }],
    });

    // 重新打开：rule/option 回填原生设计器，LingCraft 扩展面板回显
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '原生设计器测试单' });
    await row.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    await expect(reopened.locator('._fc-m')).toContainText('标题');
    await expect(reopened.locator('._fc-m')).toContainText('选择用户');
    // 通过左侧「大纲」选中组件，右侧 LingCraft 扩展面板回显带出字段映射
    await selectDesignerOutlineItem(reopened, '选择用户');
    const reopenedExt = reopened.getByTestId('lc-component-ext');
    await expect(reopenedExt).toBeVisible();
    const carryInputs = reopened.getByTestId('lc-ext-carry-row-0').getByPlaceholder('目标字段列名');
    await expect(carryInputs).toHaveValue('title');

    // 新增一个组件后清空再撤销：清空可恢复
    await reopened.locator('._fc-l-tab').filter({ hasText: '组件' }).first().click();
    await clickPaletteItem(reopened, '数字');
    await toolbarButton(reopened, '清空').click();
    await page.locator('.el-popconfirm').getByRole('button', { name: '清空' }).click();
    await expect(reopened.locator('._fc-m')).not.toContainText('选择用户');
    await reopened.locator('._fc-m-tools .icon-pre-step').click();
    await expect(reopened.locator('._fc-m')).toContainText('选择用户');
  });
});
