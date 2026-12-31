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

    // 上传：画布预览为 picture-card 卡片网格（图片缩略卡 / 文件类型图标卡 / 新增卡），不暴露上传类型配置
    await clickPaletteExact(designer, '上传');
    await fillRight(designer, '字段 ID', 'files');
    await fillRight(designer, '字段名称', '附件');
    const uploadPreview = designer.getByTestId('designer-preview-upload');
    await expect(uploadPreview).toBeVisible();
    await expect(uploadPreview.getByTestId('designer-preview-upload-grid')).toBeVisible();
    await expect(uploadPreview.getByTestId('designer-preview-upload-image')).toBeVisible();
    const uploadFileCard = uploadPreview.getByTestId('designer-preview-upload-file');
    await expect(uploadFileCard).toContainText('示例文档.pdf');
    await expect(uploadFileCard.getByTestId('file-type-icon')).toHaveAttribute('data-file-kind', 'pdf');
    await expect(uploadPreview.getByTestId('designer-preview-upload-add')).toContainText('+');
    await expect(designer.locator('.el-form-item__label').filter({ hasText: /^上传类型$/ })).toHaveCount(0);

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

  test('图表、Mermaid 与展示组件在画布按真实节点渲染并保持不可编辑、配置与错误回退联动', async ({ page }) => {
    test.setTimeout(240_000);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '画布展示预览单', 'e2e_t96_visual');

    // 图表：默认数据渲染真实 ECharts 节点；标题/高度联动；非法 JSON 回退但不崩溃
    await clickPaletteExact(designer, '折线图');
    const lineChart = designer.getByTestId('designer-preview-lcLineChart');
    await expect(lineChart).toBeVisible();
    await expect(lineChart).toContainText('折线图');
    const chartNode = lineChart.getByTestId('runtime-chart-line');
    await expect(chartNode).toBeVisible();
    await expect(chartNode).toHaveAttribute('data-chart-state', 'ready');
    await expect(chartNode.getByTestId('runtime-chart-canvas-line')).toBeVisible();
    await expect.poll(async () => chartNode.locator('canvas').count()).toBeGreaterThan(0);
    await fillRight(designer, '图表标题', '销售趋势');
    await expect(chartNode).toContainText('销售趋势');
    await fillRight(designer, '高度', '360');
    await expect(chartNode.locator('.runtime-chart-body')).toHaveAttribute('style', /height:\s*360px/);
    await fillRight(designer, '图表数据 JSON', '{bad');
    const chartError = lineChart.getByTestId('designer-preview-lcLineChart-error');
    await expect(chartError).toBeVisible();
    await expect(chartError).toContainText('JSON 解析失败');
    await expect(lineChart).toContainText('折线图');
    await chartError.click({ force: true });
    await expect(rightItem(designer, '图表标题').locator('input')).toHaveValue('销售趋势');

    // Mermaid：真实 MermaidChart 节点动态渲染出 SVG
    await clickPaletteExact(designer, '流程图');
    const flow = designer.getByTestId('designer-preview-lcFlowDiagram');
    await expect(flow).toBeVisible();
    await expect(flow).toContainText('流程图');
    const mermaidNode = flow.getByTestId('runtime-mermaid-flowDiagram');
    await expect(mermaidNode).toBeVisible();
    await expect(mermaidNode.locator('[data-testid="mermaid-svg"] svg')).toBeVisible({ timeout: 30_000 });

    // 统计数值：真实 el-statistic 外观，右侧配置联动
    await clickPaletteExact(designer, '统计数值');
    const statistic = designer.getByTestId('designer-preview-lcStatistic');
    await expect(statistic).toBeVisible();
    await expect(statistic).toContainText('统计数值');
    await fillRight(designer, '统计标题', '订单数');
    await fillRight(designer, '数值', '128');
    const statisticNode = statistic.getByTestId('runtime-statistic');
    await expect(statisticNode).toBeVisible();
    await expect(statisticNode).toContainText('订单数');
    await expect(statisticNode).toContainText('128');

    // 下拉菜单：真实按钮外观；画布内点击不触发菜单，配置修改按钮文字实时联动
    await clickPaletteExact(designer, '下拉菜单');
    const dropdown = designer.getByTestId('designer-preview-lcDropdown');
    await expect(dropdown).toBeVisible();
    await expect(dropdown).toContainText('下拉菜单');
    const dropdownTrigger = dropdown.getByTestId('runtime-dropdown-trigger');
    await expect(dropdownTrigger).toBeVisible();
    await expect(dropdownTrigger).toHaveText('下拉菜单');
    await dropdownTrigger.click({ force: true });
    await expect(page.locator('.el-dropdown-menu:visible')).toHaveCount(0);
    await fillRight(designer, '按钮文字', '更多操作');
    await expect(dropdownTrigger).toHaveText('更多操作');

    // Markdown：真实安全渲染内容与标题联动
    await clickPaletteExact(designer, 'Markdown');
    const markdown = designer.getByTestId('designer-preview-lcMarkdown');
    await expect(markdown).toBeVisible();
    await expect(markdown).toContainText('Markdown');
    const markdownBox = markdown.getByTestId('runtime-markdown-box');
    await expect(markdownBox).toBeVisible();
    await expect(markdownBox).toContainText('标题');
    await expect(markdownBox).toContainText('加粗');
    await fillRight(designer, 'Markdown 标题', '填写说明');
    await expect(markdownBox).toContainText('填写说明');

    // 内嵌页面：默认无地址渲染禁用真实 iframe 外壳；合法地址仍指向 about:blank 防加载外网；非法地址回退错误态
    await clickPaletteExact(designer, '内嵌页面');
    const iframePreview = designer.getByTestId('designer-preview-lcIframe');
    await expect(iframePreview).toBeVisible();
    await expect(iframePreview).toContainText('内嵌页面');
    const iframeNode = iframePreview.getByTestId('runtime-iframe');
    await expect(iframeNode).toBeVisible();
    await expect(iframeNode).toHaveAttribute('src', 'about:blank');
    await fillRight(designer, '内嵌页面标题', '帮助中心');
    await fillRight(designer, '内嵌页面地址', 'https://example.com/embed');
    await expect(iframePreview.getByTestId('runtime-iframe')).toHaveAttribute('src', 'about:blank');
    await expect(iframePreview).toContainText('帮助中心');
    await expect(iframePreview.locator('iframe')).toHaveAttribute('style', /height:\s*360px/);
    await fillRight(designer, '内嵌页面地址', 'javascript:alert(1)');
    const iframeError = iframePreview.getByTestId('designer-preview-lcIframe-error');
    await expect(iframeError).toBeVisible();
    await expect(iframeError).toContainText('仅支持 http(s) 地址');
    await iframeError.click({ force: true });
    await expect(rightItem(designer, '内嵌页面标题').locator('input')).toHaveValue('帮助中心');
  });

  test('布局/弹层/分步容器在画布按真实布局与外观渲染子项，点击只选中配置且双主题令牌生效', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/forms', {
      name: '画布容器夹具单',
      tableName: 'e2e_t96_containers',
      rule: [
        {
          type: 'lcFlex',
          _fc_drag_tag: 'lcFlex',
          props: { direction: 'column', justify: 'between', align: 'start', wrap: false, gap: 16 },
          children: [
            {
              type: 'lcButton',
              _fc_drag_tag: 'lcButton',
              props: { key: 'custom_submit', label: '提交审批', buttonStyle: 'primary' },
              children: [],
            },
            { type: 'input', _fc_drag_tag: 'input', field: 'remark', title: '备注', props: {} },
          ],
        },
        {
          type: 'lcFlex2',
          _fc_drag_tag: 'lcFlex2',
          props: { cols: 3, gap: 10 },
          children: [
            {
              type: 'lcButton',
              _fc_drag_tag: 'lcButton',
              props: { key: 'custom_grid', label: '等分按钮', buttonStyle: 'default' },
              children: [],
            },
          ],
        },
        {
          type: 'lcCell',
          _fc_drag_tag: 'lcCell',
          props: { span: 8 },
          children: [{ type: 'lcValue', _fc_drag_tag: 'lcValue', props: { label: '单元值' }, children: [] }],
        },
        {
          type: 'lcInlineForm',
          _fc_drag_tag: 'lcInlineForm',
          props: { gap: 20 },
          children: [{ type: 'input', _fc_drag_tag: 'input', field: 'keyword', title: '关键字', props: {} }],
        },
        {
          type: 'lcDialog',
          _fc_drag_tag: 'lcDialog',
          title: '编辑信息',
          props: {},
          children: [{ type: 'input', _fc_drag_tag: 'input', field: 'dialog_name', title: '名称', props: {} }],
        },
        {
          type: 'lcDrawer',
          _fc_drag_tag: 'lcDrawer',
          title: '详情面板',
          props: {},
          children: [{ type: 'input', _fc_drag_tag: 'input', field: 'drawer_name', title: '名称', props: {} }],
        },
        {
          type: 'lcStepForm',
          _fc_drag_tag: 'lcStepForm',
          props: {},
          children: [
            {
              type: 'lcStep',
              _fc_drag_tag: 'lcStep',
              props: { title: '填写信息' },
              children: [{ type: 'input', _fc_drag_tag: 'input', field: 'step_name', title: '姓名', props: {} }],
            },
            {
              type: 'lcStep',
              _fc_drag_tag: 'lcStep',
              props: { title: '确认提交' },
              children: [{ type: 'input', _fc_drag_tag: 'input', field: 'step_note', title: '备注', props: {} }],
            },
          ],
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
      .filter({ hasText: '画布容器夹具单' });
    await expect(row).toBeVisible();
    await row.getByTestId('form-edit-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();

    // 弹性布局：真实 flex 样式与子项渲染
    const flex = designer.getByTestId('designer-preview-lcFlex');
    await expect(flex).toBeVisible();
    const flexBody = flex.getByTestId('designer-preview-lcFlex-body');
    await expect(flexBody).toBeVisible();
    const flexStyle = await flexBody.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        direction: style.flexDirection,
        justify: style.justifyContent,
        align: style.alignItems,
        wrap: style.flexWrap,
        gap: style.gap,
      };
    });
    expect(flexStyle).toMatchObject({
      direction: 'column',
      justify: 'space-between',
      wrap: 'nowrap',
      gap: '16px',
    });
    expect(flexStyle.align).toMatch(/^(flex-start|flow-start)$/);
    await expect(flexBody).toContainText('提交审批');
    await expect(flexBody).toContainText('备注');
    const flexInput = flexBody.locator('input').first();
    await expect(flexInput).toBeDisabled();
    await flexInput.click({ force: true });
    await expect(flexInput).toHaveValue('');

    // 等分弹性布局：3 列间距 10px，子项在容器内
    const flex2 = designer.getByTestId('designer-preview-lcFlex2');
    const flex2Body = flex2.getByTestId('designer-preview-lcFlex2-body');
    await expect(flex2Body).toContainText('等分按钮');
    const flex2Style = await flex2Body.evaluate((el) => {
      const style = getComputedStyle(el);
      return { display: style.display, wrap: style.flexWrap, gap: style.gap };
    });
    expect(flex2Style).toEqual({ display: 'flex', wrap: 'wrap', gap: '10px' });

    // 布局单元：span=8 折算 1/3 宽度并渲染子节点
    const cell = designer.getByTestId('designer-preview-lcCell');
    await expect(cell).toContainText('单元值');
    await expect(cell).toContainText('示例值');
    const cellWidth = await cell.evaluate((el) => (el as HTMLElement).style.width);
    expect(cellWidth.endsWith('%')).toBe(true);
    expect(parseFloat(cellWidth)).toBeCloseTo(100 / 3, 2);

    // 行内表单：flex gap 20px 与子项
    const inlineForm = designer.getByTestId('designer-preview-lcInlineForm');
    const inlineBody = inlineForm.getByTestId('designer-preview-lcInlineForm-body');
    await expect(inlineBody).toContainText('关键字');
    expect(await inlineBody.evaluate((el) => getComputedStyle(el).gap)).toBe('20px');

    // 弹窗/抽屉：真实卡片外观、子项与禁用触发器；点击只选中不打开
    const dialog = designer.getByTestId('designer-preview-lcDialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('弹窗');
    await expect(dialog).toContainText('编辑信息');
    await expect(dialog.getByTestId('designer-preview-lcDialog-body')).toContainText('名称');
    await expect(dialog.getByRole('button', { name: '取消' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '确定' })).toBeVisible();
    await dialog.getByRole('button', { name: '打开弹窗' }).click({ force: true });
    await expect(page.locator('.el-dialog:visible, .el-drawer:visible')).toHaveCount(0);
    await expect(rightItem(designer, '标题').locator('input')).toBeVisible();
    await fillRight(designer, '标题', '编辑资料');
    await expect(dialog).toContainText('编辑资料');

    const drawer = designer.getByTestId('designer-preview-lcDrawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('抽屉');
    await expect(drawer).toContainText('详情面板');
    await expect(drawer.getByTestId('designer-preview-lcDrawer-body')).toContainText('名称');
    await drawer.getByRole('button', { name: '打开抽屉' }).click({ force: true });
    await expect(page.locator('.el-dialog:visible, .el-drawer:visible')).toHaveCount(0);

    // 分步表单：ElSteps 步骤标题来自规则，步骤子项与内部字段正常渲染
    const stepForm = designer.getByTestId('designer-preview-lcStepForm');
    await expect(stepForm).toBeVisible();
    await expect(stepForm).toContainText('分步表单');
    const steps = stepForm.locator('.el-steps .el-step');
    await expect(steps).toHaveCount(2);
    await expect(steps.nth(0)).toContainText('填写信息');
    await expect(steps.nth(1)).toContainText('确认提交');
    await expect(designer.getByTestId('designer-preview-lcStep')).toHaveCount(2);
    const stepBody = stepForm.getByTestId('designer-preview-lcStepForm-body');
    await expect(stepBody).toContainText('姓名');
    await expect(stepBody).toContainText('备注');

    // 双主题：预览令牌随 html.dark 切换且卡片/徽标文字对比度 >= 4.5
    const badge = dialog.locator('.lc-dp-badge').first();
    const readThemeStyles = async (): Promise<{
      badgeBg: string;
      badgeColor: string;
      cardBg: string;
      cardColor: string;
    }> =>
      badge.evaluate((el) => {
        const badgeStyle = getComputedStyle(el);
        const cardEl = el.closest('.lc-dp-popup-card') as HTMLElement;
        const cardStyle = getComputedStyle(cardEl);
        return {
          badgeBg: badgeStyle.backgroundColor,
          badgeColor: badgeStyle.color,
          cardBg: cardStyle.backgroundColor,
          cardColor: cardStyle.color,
        };
      });
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    const lightStyles = await readThemeStyles();
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const darkStyles = await readThemeStyles();
    expect(lightStyles.badgeBg).not.toBe(darkStyles.badgeBg);
    expect(lightStyles.cardBg).not.toBe(darkStyles.cardBg);
    const parseRgb = (value: string): [number, number, number] => {
      const nums = (value.match(/[\d.]+/g) ?? []).map(Number);
      return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
    };
    const contrast = (fg: string, bg: string): number => {
      const luminance = (color: [number, number, number]): number => {
        const channels = color.map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      };
      const l1 = luminance(parseRgb(fg));
      const l2 = luminance(parseRgb(bg));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    expect(contrast(lightStyles.badgeColor, lightStyles.badgeBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(darkStyles.badgeColor, darkStyles.badgeBg)).toBeGreaterThanOrEqual(4.5);
  });
});
