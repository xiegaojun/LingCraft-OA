import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminSession, apiGetList, apiPost, cleanupTestData, fillRight, loginAsAdmin, windowFor } from '../helpers';

/** 图表组件用例后清理测试数据：删除非内置菜单（级联清理按钮）与软删全部表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

/** 按精确文案点击调色板项（避免包含关系误点） */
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
  // dispatchEvent 绕过重载后恢复的已打开窗口对桌面图标的遮挡
  await menuIcon.dispatchEvent('dblclick');
  const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
  await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
  await runtimeWin.getByTestId('window-maximize').click();
  return runtimeWin;
}

function hasHtmlClass(page: Page, className: string): Promise<boolean> {
  return page.evaluate((cls) => document.documentElement.classList.contains(cls), className);
}

/** 打开设置窗口（dispatchEvent 绕过最大化窗口对桌面图标的遮挡） */
async function openSettingsWindow(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-settings').dispatchEvent('dblclick');
  const win = windowFor(page, 'settings');
  await expect(win).toBeVisible();
  return win;
}

interface SavedForm {
  id: number;
  name: string;
  fields: Array<{ name: string }>;
  layout: Array<Record<string, unknown>>;
}

test.describe('Pro 复刻（二B）：图表组件（ECharts 10 种与 Mermaid 9 种）（Seam B）', () => {
  test('ECharts 图表：调色板拖入/配置 → 保存重开 → 运行时渲染、空数据占位与双主题重绘', async ({ page, request }) => {
    test.setTimeout(360_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 设计器：调色板 + 拖入配置 ----------
    const designer = await openDesignerForNewForm(page, '图表设计单', 'e2e_pro_charts');
    const designWin = windowFor(page, 'form-design');
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    for (const label of [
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
    ]) {
      expect(paletteLabels).toContain(label);
    }

    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');

    await clickPaletteExact(designer, '面积图');
    await fillRight(designer, '图表标题', '销售面积图');
    await fillRight(
      designer,
      '图表数据 JSON',
      JSON.stringify({ categories: ['一月', '二月', '三月'], series: [{ name: '销售额', data: [10, 20, 30] }] }),
    );
    await clickPaletteExact(designer, '漏斗图');
    await fillRight(designer, '图表标题', '转化漏斗');
    await clickPaletteExact(designer, '仪表盘');
    await fillRight(designer, '图表标题', '完成率');
    await fillRight(designer, '图表数据 JSON', JSON.stringify({ value: 66, name: '进度', max: 100 }));
    await clickPaletteExact(designer, '雷达图');
    await fillRight(designer, '图表标题', '能力雷达');
    await clickPaletteExact(designer, '散点图');
    await fillRight(designer, '图表标题', '散点分布');
    await clickPaletteExact(designer, '折线图');
    await fillRight(designer, '图表标题', '空数据折线');
    await fillRight(designer, '图表数据 JSON', JSON.stringify({ categories: [], series: [] }));
    await clickPaletteExact(designer, '饼图');
    await fillRight(designer, '图表标题', '占比饼图');

    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const saved = forms.find((form) => form.name === '图表设计单')!;
    expect(saved).toBeTruthy();
    // 图表组件为展示类布局节点：不产生业务字段（只保留手工拖入的 title 字段）
    expect(saved.fields.map((field) => field.name)).toEqual(['title']);
    const charts = saved.layout.filter((node) => node.type === 'chart');
    expect(charts.map((node) => node.chartType).sort()).toEqual(
      ['area', 'funnel', 'gauge', 'line', 'pie', 'radar', 'scatter'].sort(),
    );
    expect(charts.find((node) => node.chartType === 'area')).toMatchObject({
      title: '销售面积图',
      height: 300,
      showLegend: true,
      showLabel: false,
      smooth: true,
      doughnut: false,
      data: { categories: ['一月', '二月', '三月'], series: [{ name: '销售额', data: [10, 20, 30] }] },
    });
    expect(charts.find((node) => node.chartType === 'gauge')).toMatchObject({
      title: '完成率',
      data: { value: 66, name: '进度', max: 100 },
    });
    expect(charts.find((node) => node.chartType === 'line')).toMatchObject({
      title: '空数据折线',
      data: { categories: [], series: [] },
    });

    // 重开编辑：画布回显已保存图表组件
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '图表设计单' });
    await row.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    await expect(reopened.locator('._fc-m').first()).toContainText('面积图');
    await expect(reopened.locator('._fc-m').first()).toContainText('仪表盘');
    await designWin.getByTestId('window-close').click();

    // ---------- 2. 运行时：图表渲染 / 空数据占位 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '图表运行',
      icon: '📊',
      sort: 249,
      contentType: 'form',
      target: String(saved.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    for (const chartType of ['area', 'funnel', 'gauge', 'radar', 'scatter', 'pie']) {
      const node = runtimeWin.getByTestId(`runtime-chart-${chartType}`);
      await expect(node).toHaveAttribute('data-chart-state', 'ready');
      await expect(node.locator('canvas')).toHaveCount(1);
    }
    await expect(runtimeWin.getByText('销售面积图')).toBeVisible();
    await expect(runtimeWin.getByText('转化漏斗')).toBeVisible();

    const emptyNode = runtimeWin.getByTestId('runtime-chart-line');
    await expect(emptyNode).toHaveAttribute('data-chart-state', 'empty');
    await expect(runtimeWin.getByTestId('runtime-chart-empty-line')).toContainText('暂无数据');
    await expect(emptyNode.locator('canvas')).toHaveCount(0);

    // ---------- 3. 双主题：切换主题后图表按新调色板重绘 ----------
    const chartSnapshot = () =>
      page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="runtime-chart-area"] canvas') as HTMLCanvasElement | null;
        return canvas ? canvas.toDataURL() : '';
      });
    const darkImage = await chartSnapshot();
    expect(darkImage.length).toBeGreaterThan(100);

    const settingsWin = await openSettingsWindow(page);
    await settingsWin.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasHtmlClass(page, 'light')).toBe(true);
    await expect.poll(chartSnapshot).not.toBe(darkImage);
    const lightImage = await chartSnapshot();

    await settingsWin.getByTestId('settings-theme-dark').click();
    await expect.poll(() => hasHtmlClass(page, 'dark')).toBe(true);
    await expect.poll(chartSnapshot).not.toBe(lightImage);
  });

  test('Mermaid 图表：设计器拖入配置 → 保存重开 → 9 种运行时渲染、非法源码错误态与防 XSS', async ({
    page,
    request,
  }) => {
    test.setTimeout(360_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 设计器：拖入流程图与时序图并配置源码/标题 ----------
    const designer = await openDesignerForNewForm(page, 'Mermaid 设计单', 'e2e_pro_mermaid');
    const designWin = windowFor(page, 'form-design');
    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');

    await clickPaletteExact(designer, '流程图');
    await fillRight(designer, '图表标题', '审批流程');
    await fillRight(designer, '源码', 'flowchart LR\n  A[提交] --> B[审批]\n  B --> C[归档]');
    await clickPaletteExact(designer, '时序图');
    await fillRight(designer, '图表标题', '交互时序');

    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const saved = forms.find((form) => form.name === 'Mermaid 设计单')!;
    expect(saved).toBeTruthy();
    expect(saved.fields.map((field) => field.name)).toEqual(['title']);
    const diagrams = saved.layout.filter((node) => node.type === 'mermaid');
    expect(diagrams).toHaveLength(2);
    expect(diagrams[0]).toMatchObject({
      diagramType: 'flowDiagram',
      title: '审批流程',
      content: 'flowchart LR\n  A[提交] --> B[审批]\n  B --> C[归档]',
      config: {},
      theme: 'auto',
    });
    expect(diagrams[1]).toMatchObject({
      diagramType: 'sequenceDiagram',
      title: '交互时序',
      theme: 'auto',
    });

    // 重开回显
    const row = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: 'Mermaid 设计单' });
    await row.getByTestId('form-edit-btn').click();
    const reopened = designWin.getByTestId('form-designer');
    await expect(reopened).toBeVisible();
    await expect(reopened.locator('._fc-m').first()).toContainText('流程图');
    await expect(reopened.locator('._fc-m').first()).toContainText('时序图');
    await designWin.getByTestId('window-close').click();

    // 运行时：设计器创建的流程图/时序图渲染
    const menu = (await apiPost(request, token, '/api/menus', {
      name: 'Mermaid运行',
      icon: '🧜',
      sort: 250,
      contentType: 'form',
      target: String(saved.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(
      runtimeWin.getByTestId('runtime-mermaid-flowDiagram').locator('[data-testid="mermaid-svg"] svg'),
    ).toBeVisible({ timeout: 25_000 });
    await expect(
      runtimeWin.getByTestId('runtime-mermaid-sequenceDiagram').locator('[data-testid="mermaid-svg"] svg'),
    ).toBeVisible({ timeout: 25_000 });

    // ---------- 2. 全量 9 种 + 非法源码 + XSS 探测（API 创建表单） ----------
    const apiLayout = [
      { type: 'field', name: 'title' },
      {
        type: 'mermaid',
        diagramType: 'flowDiagram',
        title: 'XSS 探测',
        content: 'flowchart TD\n  A["<img src=x onerror=window.__mermaidXss=1>"] --> B[完成]',
      },
      {
        type: 'mermaid',
        diagramType: 'sequenceDiagram',
        title: '非法图表',
        content: 'this is not a valid mermaid diagram {{',
      },
      {
        type: 'mermaid',
        diagramType: 'classDiagram',
        content: 'classDiagram\n  class 表单 {\n    +String name\n    +save()\n  }',
      },
      {
        type: 'mermaid',
        diagramType: 'stateDiagram',
        content: 'stateDiagram-v2\n  [*] --> 草稿\n  草稿 --> 审批中: 提交\n  审批中 --> [*]: 通过',
      },
      {
        type: 'mermaid',
        diagramType: 'quadrantDiagram',
        content:
          'quadrantChart\n  title 任务优先级\n  x-axis 低影响 --> 高影响\n  y-axis 低成本 --> 高成本\n  quadrant-1 立即做\n  quadrant-2 计划做\n  quadrant-3 暂缓\n  quadrant-4 避免\n  任务A: [0.8, 0.7]',
      },
      {
        type: 'mermaid',
        diagramType: 'mindmapDiagram',
        content: 'mindmap\n  root((项目计划))\n    需求分析\n    方案设计\n    开发测试',
      },
      {
        type: 'mermaid',
        diagramType: 'timelineDiagram',
        content: 'timeline\n  title 项目里程碑\n  2024 : 立项\n  2025 : 上线',
      },
      {
        type: 'mermaid',
        diagramType: 'packetDiagram',
        content: 'packet-beta\n  0-15: "源端口"\n  16-31: "目的端口"\n  32-63: "序号"',
      },
      {
        type: 'mermaid',
        diagramType: 'kanbanDiagram',
        content:
          'kanban\n  todo[待办]\n    task1[需求评审]\n  doing[进行中]\n    task2[接口开发]\n  done[已完成]\n    task3[上线]',
      },
    ];
    const allForm = (await apiPost(request, token, '/api/forms', {
      name: 'Mermaid 全量单',
      tableName: 'e2e_mermaid_all',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      layout: apiLayout,
    })) as SavedForm;
    const allMenu = (await apiPost(request, token, '/api/menus', {
      name: 'Mermaid全量',
      icon: '🧜',
      sort: 251,
      contentType: 'form',
      target: String(allForm.id),
    })) as { id: number };
    const allWin = await openRuntimeMenu(page, allMenu.id);

    for (const diagramType of [
      'classDiagram',
      'stateDiagram',
      'quadrantDiagram',
      'mindmapDiagram',
      'timelineDiagram',
      'packetDiagram',
      'kanbanDiagram',
    ]) {
      await expect(
        allWin.getByTestId(`runtime-mermaid-${diagramType}`).locator('[data-testid="mermaid-svg"] svg'),
        diagramType,
      ).toBeVisible({ timeout: 25_000 });
    }

    const flowNode = allWin.getByTestId('runtime-mermaid-flowDiagram');
    await expect(flowNode.locator('[data-testid="mermaid-svg"] svg')).toBeVisible({ timeout: 25_000 });
    await expect(flowNode).toContainText('XSS 探测');

    // 非法源码：显示错误态，页面不崩溃
    const invalidNode = allWin.getByTestId('runtime-mermaid-sequenceDiagram');
    await expect(invalidNode.locator('[data-testid="mermaid-error"]')).toBeVisible({ timeout: 25_000 });
    await expect(invalidNode.locator('[data-testid="mermaid-error"]')).toContainText('Mermaid 渲染失败');

    // 防 XSS：脚本未执行、渲染结果不含 script 标签
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__mermaidXss ?? null)).toBeNull();
    expect(await allWin.locator('[data-testid="mermaid-svg"] script').count()).toBe(0);

    // ---------- 3. 双主题：auto 主题随应用主题切换重绘 Mermaid SVG ----------
    const flowSvgHtml = () => flowNode.locator('[data-testid="mermaid-svg"]').evaluate((el) => el.innerHTML);
    const darkSvg = await flowSvgHtml();
    expect(darkSvg.length).toBeGreaterThan(200);

    const settingsWin = await openSettingsWindow(page);
    await settingsWin.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasHtmlClass(page, 'light')).toBe(true);
    await expect.poll(flowSvgHtml, { timeout: 25_000 }).not.toBe(darkSvg);

    await settingsWin.getByTestId('settings-theme-dark').click();
    await expect.poll(() => hasHtmlClass(page, 'dark')).toBe(true);
  });
});
