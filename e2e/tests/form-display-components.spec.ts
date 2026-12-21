import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillRight,
  flattenLayout,
  loginAsAdmin,
  openDesignerForNewForm,
  openRuntimeMenu,
  toastOf,
  windowFor,
  type LayoutNode,
} from '../helpers';

/** 展示/布局/模板组件用例后清理测试数据：删除非内置菜单（级联清理按钮）与软删全部表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

interface SavedForm {
  id: number;
  name: string;
  fields: Array<{ name: string }>;
  layout: LayoutNode[];
}

async function fillNumber(trigger: Locator, value: string): Promise<void> {
  const input = trigger.locator('input').first();
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press('Tab');
}

test.describe('Pro 复刻（二C）：展示/辅助/布局/模板组件（Seam B）', () => {
  test('展示/辅助组件：设计器调色板拖入配置 → 保存重开 → 运行时渲染（Markdown 防 XSS、二维码/条码、音视频/iframe、下拉菜单）', async ({
    page,
    request,
  }) => {
    test.setTimeout(360_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const iframeSrc = new URL('/favicon.ico', page.url()).toString();

    // ---------- 1. 设计器：调色板 + 拖入展示组件并配置 ----------
    const designer = await openDesignerForNewForm(page, '展示设计单', 'e2e_pro_display');
    const designWin = windowFor(page, 'form-design');
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    for (const label of [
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
      '弹性布局',
      '等分弹性布局',
      '布局单元',
      '行内表单',
      '中文大写金额',
      '时长',
      '图片',
    ]) {
      expect(paletteLabels).toContain(label);
    }

    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');

    await clickPaletteExact(designer, '统计数值');
    await fillRight(designer, '统计标题', '订单金额');
    await fillRight(designer, '数值', '12800.5');
    await fillRight(designer, '小数位数', '2');
    await fillRight(designer, '前缀', '¥');
    await fillRight(designer, '后缀', '元');

    await clickPaletteExact(designer, '链接');
    await fillRight(designer, '链接文字', '官网链接');
    await fillRight(designer, '链接地址', 'https://example.com/docs');

    await clickPaletteExact(designer, '文字提示');
    await fillRight(designer, '展示文字', '悬停我看提示');
    await fillRight(designer, '提示内容', '这是提示内容');

    await clickPaletteExact(designer, '水印');
    await fillRight(designer, '水印文字', '内部资料');

    await clickPaletteExact(designer, '头像');
    await fillRight(designer, '头像文字', '张三');

    await clickPaletteExact(designer, '描述列表');
    await fillRight(
      designer,
      '描述项 JSON',
      JSON.stringify([
        { label: '姓名', value: '张三' },
        { label: '部门', value: '研发部' },
      ]),
    );

    await clickPaletteExact(designer, '段落');
    await fillRight(designer, '段落内容', '第一行\n第二行');

    const markdownContent =
      '# 标题\n\n**加粗** <img src=x onerror="window.__lcMdXss=1"> <script>window.__lcMdXss=2</script>\n\n[危险](javascript:window.__lcMdXss=3)';
    await clickPaletteExact(designer, 'Markdown');
    await fillRight(designer, 'Markdown 标题', '说明文档');
    await fillRight(designer, 'Markdown 内容', markdownContent);

    await clickPaletteExact(designer, '条形码');
    await fillRight(designer, '条码内容', 'LC-2026-001');

    await clickPaletteExact(designer, '二维码');
    await fillRight(designer, '二维码内容', 'https://example.com/form/42');

    await clickPaletteExact(designer, '音频');
    await fillRight(designer, '音频地址', '/favicon.ico');

    await clickPaletteExact(designer, '视频');
    await fillRight(designer, '视频地址', '/favicon.ico');

    await clickPaletteExact(designer, '内嵌页面');
    await fillRight(designer, '内嵌页面标题', '嵌入示例');
    await fillRight(designer, '内嵌页面地址', iframeSrc);

    const dropdownItems = JSON.stringify([
      { label: '导出', value: 'export', events: { click: "api.message('导出成功');" } },
      { label: '归档', value: 'archive', disabled: true },
    ]);
    await clickPaletteExact(designer, '下拉菜单');
    await fillRight(designer, '按钮文字', '更多操作');
    await fillRight(designer, '菜单项 JSON', dropdownItems);

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    // ---------- 2. 保存结果校验：展示节点不产生业务字段 ----------
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const saved = forms.find((form) => form.name === '展示设计单')!;
    expect(saved).toBeTruthy();
    expect(saved.fields.map((field) => field.name)).toEqual(['title']);
    const nodes = flattenLayout(saved.layout);
    expect(saved.layout.map((node) => node.type)).toEqual([
      'field',
      'statistic',
      'link',
      'tooltip',
      'watermark',
      'avatar',
      'descriptions',
      'paragraph',
      'markdown',
      'barcode',
      'qrcode',
      'audio',
      'video',
      'iframe',
      'dropdown',
    ]);
    expect(nodes.find((node) => node.type === 'statistic')).toMatchObject({
      title: '订单金额',
      value: 12800.5,
      precision: 2,
      prefix: '¥',
      suffix: '元',
    });
    expect(nodes.find((node) => node.type === 'link')).toMatchObject({
      content: '官网链接',
      href: 'https://example.com/docs',
      linkType: 'default',
      underline: true,
    });
    expect(nodes.find((node) => node.type === 'tooltip')).toMatchObject({
      text: '悬停我看提示',
      content: '这是提示内容',
      placement: 'top',
      effect: 'dark',
    });
    expect(nodes.find((node) => node.type === 'watermark')).toMatchObject({
      content: '内部资料',
      fontSize: 16,
      opacity: 0.2,
    });
    expect(nodes.find((node) => node.type === 'avatar')).toMatchObject({
      src: '',
      text: '张三',
      shape: 'circle',
      size: 48,
    });
    expect(nodes.find((node) => node.type === 'descriptions')).toMatchObject({
      title: '基本信息',
      columns: 2,
      border: true,
      items: [
        { label: '姓名', value: '张三' },
        { label: '部门', value: '研发部' },
      ],
    });
    expect(nodes.find((node) => node.type === 'paragraph')).toMatchObject({
      content: '第一行\n第二行',
      align: 'left',
    });
    expect(nodes.find((node) => node.type === 'markdown')).toMatchObject({
      title: '说明文档',
      content: markdownContent,
    });
    expect(nodes.find((node) => node.type === 'barcode')).toMatchObject({
      content: 'LC-2026-001',
      format: 'CODE128',
      width: 2,
      height: 60,
      showText: true,
    });
    expect(nodes.find((node) => node.type === 'qrcode')).toMatchObject({
      content: 'https://example.com/form/42',
      size: 160,
      level: 'M',
    });
    expect(nodes.find((node) => node.type === 'audio')).toMatchObject({
      title: '音频',
      src: '/favicon.ico',
      autoplay: false,
      loop: false,
    });
    expect(nodes.find((node) => node.type === 'video')).toMatchObject({
      title: '视频',
      src: '/favicon.ico',
      poster: '',
      width: 480,
      height: 270,
      controls: true,
      autoplay: false,
      muted: false,
      loop: false,
    });
    expect(nodes.find((node) => node.type === 'iframe')).toMatchObject({
      title: '嵌入示例',
      src: iframeSrc,
      height: 360,
      allowFullscreen: false,
    });
    expect(nodes.find((node) => node.type === 'dropdown')).toMatchObject({
      label: '更多操作',
      trigger: 'click',
      buttonStyle: 'default',
      items: [
        { label: '导出', value: 'export', disabled: false, events: { click: "api.message('导出成功');" } },
        { label: '归档', value: 'archive', disabled: true },
      ],
    });

    // 重开编辑：画布回显已保存展示组件
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '展示设计单' });
    await row.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    const canvas = reopened.locator('._fc-m').first();
    await expect(canvas).toContainText('统计数值');
    await expect(canvas).toContainText('Markdown');
    await expect(canvas).toContainText('下拉菜单');
    await expect(canvas).toContainText('内嵌页面');
    await designWin.getByTestId('window-close').click();

    // ---------- 3. 运行时渲染与交互 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '展示运行',
      icon: '🧩',
      sort: 252,
      contentType: 'form',
      target: String(saved.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    // 统计数值
    const statistic = runtimeWin.getByTestId('runtime-statistic');
    await expect(statistic).toContainText('订单金额');
    await expect(statistic).toContainText('¥');
    await expect(statistic).toContainText('12,800.50');
    await expect(statistic).toContainText('元');

    // 链接（外部地址新窗口打开）
    const link = runtimeWin.getByTestId('runtime-link').locator('a');
    await expect(link).toHaveText('官网链接');
    await expect(link).toHaveAttribute('href', 'https://example.com/docs');
    await expect(link).toHaveAttribute('target', '_blank');

    // 文字提示：悬停显示提示内容
    await runtimeWin.getByTestId('runtime-tooltip').locator('.runtime-tooltip-text').hover();
    await expect(page.locator('.el-popper').filter({ hasText: '这是提示内容' }).first()).toBeVisible();

    // 水印 / 头像 / 描述列表 / 段落
    await expect(runtimeWin.getByTestId('runtime-watermark')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-avatar')).toContainText('张三');
    const descriptions = runtimeWin.getByTestId('runtime-descriptions');
    await expect(descriptions).toContainText('基本信息');
    await expect(descriptions).toContainText('姓名');
    await expect(descriptions).toContainText('研发部');
    const paragraph = runtimeWin.getByTestId('runtime-paragraph');
    await expect(paragraph).toContainText('第一行');
    await expect(paragraph).toContainText('第二行');

    // Markdown 安全渲染：正常标签渲染、脚本/事件属性/javascript: 链接均被清洗
    const markdown = runtimeWin.getByTestId('runtime-markdown');
    await expect(markdown.locator('h1')).toHaveText('标题');
    await expect(markdown.locator('strong')).toContainText('加粗');
    await expect(markdown.locator('script')).toHaveCount(0);
    expect(await markdown.locator('[onerror]').count()).toBe(0);
    const dangerHref = (await markdown.locator('a', { hasText: '危险' }).getAttribute('href')) ?? '';
    expect(dangerHref).not.toContain('javascript');
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__lcMdXss ?? null)).toBeNull();

    // 条形码 / 二维码
    const barcode = runtimeWin.getByTestId('runtime-barcode');
    await expect(barcode).toHaveAttribute('data-barcode-state', 'ready');
    await expect(barcode.locator('svg')).toBeVisible();
    await expect(barcode.locator('svg text')).toContainText('LC-2026-001');
    const qrcode = runtimeWin.getByTestId('runtime-qrcode');
    await expect(qrcode).toHaveAttribute('data-qrcode-state', 'ready');
    const qrSrc = await runtimeWin.getByTestId('runtime-qrcode-image').getAttribute('src');
    expect(qrSrc ?? '').toMatch(/^data:image\/png;base64,/);

    // 音频 / 视频 / iframe
    const audio = runtimeWin.getByTestId('runtime-audio').locator('audio');
    await expect(audio).toHaveAttribute('src', '/favicon.ico');
    await expect(audio).toHaveAttribute('controls', '');
    const video = runtimeWin.getByTestId('runtime-video').locator('video');
    await expect(video).toHaveAttribute('src', '/favicon.ico');
    await expect(video).toHaveAttribute('width', '480');
    const iframe = runtimeWin.getByTestId('runtime-iframe');
    await expect(iframe).toHaveAttribute('src', iframeSrc);
    await expect(iframe).toHaveAttribute('title', '嵌入示例');

    // 下拉菜单：点击触发菜单项；禁用项不可用；点击启用项执行点击脚本
    await runtimeWin.getByTestId('runtime-dropdown-trigger').click();
    const exportItem = page.locator('.el-dropdown-menu__item', { hasText: '导出' }).last();
    await expect(exportItem).toBeVisible();
    await expect(page.locator('.el-dropdown-menu__item', { hasText: '归档' }).last()).toHaveClass(/is-disabled/);
    await exportItem.click();
    await expect(toastOf(page, '导出成功')).toBeVisible();

    // 展示节点不阻塞表单提交：记录仅保存业务字段
    await runtimeWin.getByTestId('runtime-field-title').fill('展示测试');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const records = (await apiGet(request, token, `/api/forms/${saved.id}/records?page=1&pageSize=10`)) as {
      total: number;
      list: Array<Record<string, unknown>>;
    };
    expect(records.total).toBe(1);
    expect(records.list[0].title).toBe('展示测试');
    expect(records.list[0].statistic).toBeUndefined();
    expect(records.list[0].markdown).toBeUndefined();
  });

  test('布局容器与模板：调色板拖入三列/四列/4×3表格/弹性容器与金额时长 → 运行时渲染、字段嵌套与金额/时长格式化', async ({
    page,
    request,
  }) => {
    test.setTimeout(360_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 表单 rule 契约：字段 + 布局容器（fcRow/fcTable 原生布局 + LingCraft 弹性容器/单元格）+ 金额/时长模板节点 ----------
    const colRule = (span: number): Record<string, unknown> => ({
      type: 'col',
      _fc_drag_tag: 'col',
      props: { span },
      children: [],
    });
    const created = (await apiPost(request, token, '/api/forms', {
      name: '布局模板设计单',
      tableName: 'e2e_pro_display_layout',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额' },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'seconds', title: '秒数' },
        {
          type: 'fcRow',
          _fc_drag_tag: 'fcRow',
          children: Array.from({ length: 3 }, () => colRule(8)),
        },
        {
          type: 'fcRow',
          _fc_drag_tag: 'fcRow',
          children: Array.from({ length: 4 }, () => colRule(6)),
        },
        {
          type: 'fcTable',
          _fc_drag_tag: 'fcTable',
          props: { rule: { row: 3, col: 4 } },
          children: Array.from({ length: 12 }, (_, index) => ({
            type: 'lcCell',
            _fc_drag_tag: 'lcCell',
            props: { span: 24 },
            slot: `${Math.floor(index / 4) + 1}:${(index % 4) + 1}`,
            children: [],
          })),
        },
        {
          type: 'lcFlex',
          _fc_drag_tag: 'lcFlex',
          props: { direction: 'row', justify: 'start', align: 'stretch', wrap: true, gap: 12 },
          children: [],
        },
        { type: 'lcFlex2', _fc_drag_tag: 'lcFlex2', props: { cols: 2, gap: 12 }, children: [] },
        { type: 'lcInlineForm', _fc_drag_tag: 'lcInlineForm', props: { gap: 12 }, children: [] },
        { type: 'lcCell', _fc_drag_tag: 'lcCell', props: { span: 12 }, children: [] },
        {
          type: 'lcChineseAmount',
          _fc_drag_tag: 'lcChineseAmount',
          props: { title: '金额大写', source: 'amount', amount: 0 },
        },
        {
          type: 'lcDuration',
          _fc_drag_tag: 'lcDuration',
          props: { title: '办理时长', source: 'seconds', seconds: 0 },
        },
      ],
    })) as { id: number };

    // ---------- 2. 派生布局校验：fcRow/fcTable 归一化为既有布局读模型 ----------
    const saved = (await apiGet(request, token, `/api/forms/${created.id}`)) as SavedForm;
    expect(saved).toBeTruthy();
    expect(saved.fields.map((field) => field.name)).toEqual(['title', 'amount', 'seconds']);
    const nodes = flattenLayout(saved.layout);

    const grids = nodes.filter((node) => node.type === 'grid');
    expect(grids.some((grid) => grid.cols === 3 && (grid.cells as unknown[]).length === 3)).toBe(true);
    expect(grids.some((grid) => grid.cols === 4 && (grid.cells as unknown[]).length === 4)).toBe(true);
    const tableLayout = nodes.find((node) => node.type === 'table');
    expect(tableLayout).toBeTruthy();
    expect(tableLayout!.cols).toBe(4);
    expect((tableLayout!.cells as LayoutNode[]).length).toBe(12);
    expect(nodes.find((node) => node.type === 'flex')).toMatchObject({
      direction: 'row',
      justify: 'start',
      align: 'stretch',
      wrap: true,
      gap: 12,
    });
    expect(nodes.find((node) => node.type === 'flex2')).toMatchObject({ cols: 2, gap: 12 });
    expect(nodes.find((node) => node.type === 'inlineForm')).toMatchObject({ gap: 12 });
    expect(nodes.some((node) => node.type === 'cell' && node.span === 12)).toBe(true);
    expect(nodes.find((node) => node.type === 'chineseAmount')).toMatchObject({
      title: '金额大写',
      source: 'amount',
      amount: 0,
    });
    expect(nodes.find((node) => node.type === 'duration')).toMatchObject({
      title: '办理时长',
      source: 'seconds',
      seconds: 0,
    });

    // ---------- 3. 运行时：容器渲染 + 来源字段换算（输入金额与秒数） ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '布局模板运行',
      icon: '🧱',
      sort: 253,
      contentType: 'form',
      target: String(saved.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    await expect(runtimeWin.getByTestId('runtime-flex')).toBeAttached();
    await expect(runtimeWin.getByTestId('runtime-flex2')).toBeAttached();
    await expect(runtimeWin.getByTestId('runtime-inline-form')).toBeAttached();
    await expect(runtimeWin.getByTestId('runtime-cell').first()).toBeAttached();
    await expect(runtimeWin.getByTestId('runtime-table')).toBeAttached();
    await expect(runtimeWin.getByTestId('runtime-table').locator('td')).toHaveCount(12);

    const amountField = runtimeWin.getByTestId('runtime-field-amount');
    await expect(amountField).toBeVisible();
    await fillNumber(amountField, '1234.56');
    await fillNumber(runtimeWin.getByTestId('runtime-field-seconds'), '90061');

    await expect(runtimeWin.getByTestId('runtime-chinese-amount-text')).toContainText('壹仟贰佰叁拾肆元伍角陆分');
    await expect(runtimeWin.getByTestId('runtime-duration-text')).toContainText('1天1小时1分1秒');

    await runtimeWin.getByTestId('runtime-field-title').fill('布局模板记录');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const records = (await apiGet(request, token, `/api/forms/${saved.id}/records?page=1&pageSize=10`)) as {
      total: number;
      list: Array<Record<string, unknown>>;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ title: '布局模板记录', amount: 1234.56, seconds: 90061 });

    // ---------- 4. API 创建：嵌套字段容器与静态金额/时长换算 ----------
    const staticCells = Array.from({ length: 12 }, () => ({ type: 'cell', span: 24, children: [] }));
    const staticForm = (await apiPost(request, token, '/api/forms', {
      name: '布局静态展示单',
      tableName: 'e2e_pro_display_static',
      fields: [
        { name: 'code', label: '编号', type: 'input' },
        { name: 'price', label: '价格', type: 'number' },
      ],
      layout: [
        {
          type: 'flex',
          direction: 'row',
          justify: 'between',
          align: 'center',
          wrap: true,
          gap: 12,
          children: [
            { type: 'cell', span: 12, children: [{ type: 'field', name: 'code' }] },
            { type: 'cell', span: 12, children: [{ type: 'field', name: 'price' }] },
          ],
        },
        { type: 'flex2', cols: 2, gap: 8, children: [{ type: 'paragraph', content: '等分容器内容' }] },
        {
          type: 'inlineForm',
          gap: 12,
          children: [
            { type: 'text', content: '行内文本' },
            { type: 'paragraph', content: '行内段落' },
          ],
        },
        { type: 'grid', cols: 3, cells: [[], [], []] },
        { type: 'table', cols: 4, cells: staticCells },
        { type: 'chineseAmount', title: '零元', source: '', amount: 0 },
        { type: 'chineseAmount', title: '负数', source: '', amount: -1001.05 },
        { type: 'chineseAmount', title: '角', source: '', amount: 10.5 },
        { type: 'duration', title: '零秒', source: '', seconds: 0 },
        { type: 'duration', title: '小时', source: '', seconds: 3600 },
        { type: 'duration', title: '组合', source: '', seconds: 90000 },
      ],
    })) as SavedForm;
    const staticMenu = (await apiPost(request, token, '/api/menus', {
      name: '布局静态运行',
      icon: '📐',
      sort: 254,
      contentType: 'form',
      target: String(staticForm.id),
    })) as { id: number };
    const staticWin = await openRuntimeMenu(page, staticMenu.id);

    // 嵌套字段位于弹性容器/单元格中
    const flex = staticWin.getByTestId('runtime-flex');
    await expect(flex.getByTestId('runtime-field-code')).toBeVisible();
    await expect(flex.getByTestId('runtime-field-price')).toBeVisible();
    await expect(flex.getByTestId('runtime-cell')).toHaveCount(2);
    await expect(staticWin.getByTestId('runtime-flex2')).toContainText('等分容器内容');
    const inlineForm = staticWin.getByTestId('runtime-inline-form');
    await expect(inlineForm).toContainText('行内文本');
    await expect(inlineForm).toContainText('行内段落');
    await expect(staticWin.getByTestId('runtime-table').locator('td')).toHaveCount(12);

    const amountTexts = staticWin.getByTestId('runtime-chinese-amount-text');
    await expect(amountTexts).toHaveCount(3);
    await expect(amountTexts.nth(0)).toHaveText('零元整');
    await expect(amountTexts.nth(1)).toHaveText('负壹仟零壹元零伍分');
    await expect(amountTexts.nth(2)).toHaveText('壹拾元伍角整');
    const durationTexts = staticWin.getByTestId('runtime-duration-text');
    await expect(durationTexts).toHaveCount(3);
    await expect(durationTexts.nth(0)).toHaveText('0秒');
    await expect(durationTexts.nth(1)).toHaveText('1小时');
    await expect(durationTexts.nth(2)).toHaveText('1天1小时');

    await staticWin.getByTestId('runtime-field-code').fill('A-001');
    await fillNumber(staticWin.getByTestId('runtime-field-price'), '5');
    await staticWin.getByTestId('runtime-submit').click();
    await expect(staticWin.getByTestId('runtime-save-success')).toBeVisible();
    const staticRecords = (await apiGet(request, token, `/api/forms/${staticForm.id}/records?page=1&pageSize=10`)) as {
      total: number;
      list: Array<Record<string, unknown>>;
    };
    expect(staticRecords.total).toBe(1);
    expect(staticRecords.list[0]).toMatchObject({ code: 'A-001', price: 5 });
  });
});
