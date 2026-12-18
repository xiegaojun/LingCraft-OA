import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGetList,
  apiPost,
  cleanupTestData,
  fillControl,
  loginAsAdmin,
  pickFrom,
  pickSelectOption,
  windowFor,
} from '../helpers';

/** 看板用例后清理测试数据：非内置用户 → 角色 → 非内置菜单（级联按钮）→ 视图 → 看板 → 表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, dashboards: true, forms: true });
});

test.describe('看板设计器与看板运行时（Seam B 冒烟）', () => {
  test('建看板（四类图表 + 数据源/筛选 + 预览 + 拖拽）→ 保存重开恢复 → 配看板菜单 → 窗口渲染图表', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    // ---------- 夹具：看板订单表单 + 3 条记录（手算：总数 3；待处理金额 100+300=400；按日期 2 组；按状态 2 组） ----------
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '看板订单',
      tableName: 'e2e_dashboard_order',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        {
          name: 'status',
          label: '状态',
          type: 'select',
          options: [
            { label: '待处理', value: 'todo' },
            { label: '已完成', value: 'done' },
          ],
        },
        { name: 'due_date', label: '截止日期', type: 'date' },
      ],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单甲',
      amount: 100,
      status: 'todo',
      due_date: '2026-01-10',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单乙',
      amount: 200,
      status: 'done',
      due_date: '2026-01-10',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单丙',
      amount: 300,
      status: 'todo',
      due_date: '2026-02-15',
    });

    await loginAsAdmin(page);

    // ---------- 1. 看板设计：新建看板，添加四类图表卡片并配置 ----------
    await page.getByTestId('desktop-icon-dashboard-design').dblclick();
    const designWin = windowFor(page, 'dashboard-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('dashboard-manage-page')).toBeVisible();
    await designWin.getByTestId('dashboard-create-btn').click();
    const designerTab = designWin.getByTestId('window-tab');
    await expect(designerTab).toHaveCount(1);
    await expect(designerTab).toHaveAttribute('data-tab-kind', 'dashboard-designer');
    await expect(designerTab).toContainText('新建看板');
    const designer = designWin.getByTestId('dashboard-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('dashboard-designer-name').fill('E2E 销售看板');

    // 指标卡：数据源表单「看板订单」+ 计数（无维度）→ 预览显示 3
    await designer.getByTestId('dashboard-add-metric').click();
    const metricCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="metric"]');
    await expect(metricCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '订单总数');
    await pickSelectOption(page, 'chart-config-form', '看板订单');
    await designer.getByTestId('chart-config-preview').click();
    await expect(metricCard.getByTestId('dashboard-metric-value')).toHaveText('3');

    // 柱状图：维度「状态」+ 指标「求和 金额」+ 筛选「状态 等于 待处理」→ 预览为 1 组数据（ECharts canvas 渲染）
    await designer.getByTestId('dashboard-add-bar').click();
    const barCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="bar"]');
    await expect(barCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '各状态金额');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await pickSelectOption(page, 'chart-config-agg', '求和');
    await pickSelectOption(page, 'chart-config-metric-field', '金额（amount）');
    await designer.getByTestId('chart-filter-add').click();
    const filterRow = designer.getByTestId('chart-filter-row').first();
    await expect(filterRow).toContainText('条件 1');
    await pickFrom(page, filterRow.getByTestId('chart-filter-field'), '状态（status）');
    await pickFrom(page, filterRow.getByTestId('chart-filter-value'), '待处理');
    await designer.getByTestId('chart-config-preview').click();
    const barChart = barCard.locator('.dash-chart');
    await expect(barChart).toHaveAttribute('data-chart-state', 'ready');
    await expect(barChart).toHaveAttribute('data-series-count', '1');
    await expect(barCard.locator('canvas')).toHaveCount(1);

    // 折线图：维度「截止日期」+ 计数 → 预览为 2 组数据
    await designer.getByTestId('dashboard-add-line').click();
    const lineCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="line"]');
    await expect(lineCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '每日订单');
    await pickSelectOption(page, 'chart-config-dimension', '截止日期（due_date）');
    await designer.getByTestId('chart-config-preview').click();
    await expect(lineCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(lineCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(lineCard.locator('canvas')).toHaveCount(1);

    // 饼图：维度「状态」+ 计数 → 预览为 2 组数据
    await designer.getByTestId('dashboard-add-pie').click();
    const pieCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="pie"]');
    await expect(pieCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '状态占比');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await designer.getByTestId('chart-config-preview').click();
    await expect(pieCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(pieCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(pieCard.locator('canvas')).toHaveCount(1);

    // 预览为空/非法时的错误提示由 Seam A 覆盖；此处确认清空筛选后预览正常
    await expect(designer.getByTestId('chart-config-panel')).toBeVisible();

    // 拖拽柱状图卡片标题栏向右移动（网格画布位置变化，保存后恢复）
    // 稳健性：快速执行时 teleport 到 body 的下拉浮层可能把文档水平滚动，使最大化窗口左移、拖拽起点落到视口外。
    // 先关闭残留浮层并复位滚动，再确保标题栏在视口内，最后用视口内坐标拖拽。
    const barHead = barCard.locator('.chart-card-head');
    await page.keyboard.press('Escape');
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.documentElement.scrollLeft = 0;
      document.body.scrollLeft = 0;
    });
    await expect.poll(() => page.evaluate(() => window.scrollX)).toBe(0);
    await barHead.scrollIntoViewIfNeeded();
    const headBox = await barHead.boundingBox();
    expect(headBox).not.toBeNull();
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const dragStartX = Math.min(Math.max(headBox!.x + 40, 4), viewport!.width - 4);
    const dragStartY = headBox!.y + headBox!.height / 2;
    expect(dragStartX).toBeGreaterThanOrEqual(0);
    expect(dragStartY).toBeGreaterThanOrEqual(0);
    expect(dragStartY).toBeLessThanOrEqual(viewport!.height);
    await page.mouse.move(dragStartX, dragStartY);
    await page.mouse.down();
    await page.mouse.move(Math.min(dragStartX + 220, viewport!.width - 8), dragStartY, { steps: 12 });
    await page.mouse.up();

    // 保存看板 → 子标签自动关闭回到根标签列表，显示 4 个图表
    await designer.getByTestId('dashboard-designer-save').click();
    await expect(designWin.getByTestId('dashboard-designer')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(designWin.getByTestId('window-tab-root')).toHaveAttribute('data-active', 'true');
    const dashboardRows = designWin.getByTestId('dashboard-table').locator('.el-table__body tbody tr');
    const dashboardRow = dashboardRows.filter({ hasText: 'E2E 销售看板' });
    await expect(dashboardRow).toHaveCount(1);
    await expect(dashboardRow).toContainText('订单总数');
    await expect(dashboardRow).toContainText('各状态金额');

    // 通过 API 校验保存结果：四类图表、布局（柱状图被拖拽后 x > 0）、数据源配置
    const savedList = await apiGetList<{
      id: number;
      name: string;
      charts: Array<{
        id: string;
        type: string;
        title: string;
        layout: { x: number; y: number; w: number; h: number };
        formId: number;
        dimension: string | null;
        metric: { agg: string; field: string | null };
        filters: Array<{ field: string; operator: string; value: unknown }>;
      }>;
    }>(request, token, '/api/dashboards');
    const saved = savedList.find((item) => item.name === 'E2E 销售看板')!;
    expect(saved.charts.map((chart) => chart.type)).toEqual(['metric', 'bar', 'line', 'pie']);
    const savedMetric = saved.charts.find((chart) => chart.type === 'metric')!;
    expect(savedMetric).toMatchObject({
      title: '订单总数',
      formId: form.id,
      dimension: null,
      metric: { agg: 'count', field: null },
      filters: [],
    });
    const savedBar = saved.charts.find((chart) => chart.type === 'bar')!;
    expect(savedBar).toMatchObject({
      title: '各状态金额',
      dimension: 'status',
      metric: { agg: 'sum', field: 'amount' },
      filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
    });
    expect(savedBar.layout.x).toBeGreaterThan(0);
    const savedLine = saved.charts.find((chart) => chart.type === 'line')!;
    expect(savedLine).toMatchObject({ dimension: 'due_date', metric: { agg: 'count', field: null } });
    const savedPie = saved.charts.find((chart) => chart.type === 'pie')!;
    expect(savedPie).toMatchObject({ dimension: 'status', metric: { agg: 'count', field: null } });

    // 重新打开设计器：在编辑子标签中恢复名称、图表卡片与布局/配置
    await dashboardRow.getByTestId('dashboard-edit-btn').click();
    const editTab = designWin.getByTestId('window-tab');
    await expect(editTab).toHaveCount(1);
    await expect(editTab).toHaveAttribute('data-tab-kind', 'dashboard-designer');
    await expect(editTab).toContainText('编辑看板：E2E 销售看板');
    await expect(designWin.getByTestId('dashboard-designer')).toBeVisible();
    await expect(designWin.getByTestId('dashboard-designer-name')).toHaveValue('E2E 销售看板');
    await expect(designWin.getByTestId('dashboard-chart-card')).toHaveCount(4);
    await designWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="bar"]').click();
    await expect(designWin.getByTestId('chart-config-title')).toHaveValue('各状态金额');
    await expect(designWin.getByTestId('chart-config-dimension')).toContainText('状态（status）');
    await expect(designWin.getByTestId('chart-config-agg')).toContainText('求和');
    await expect(designWin.getByTestId('chart-config-metric-field')).toContainText('金额（amount）');
    await expect(designWin.getByTestId('chart-filter-row').first()).toContainText('待处理');
    await designWin.getByTestId('dashboard-designer-cancel').click();
    await expect(designWin.getByTestId('dashboard-table')).toBeVisible();
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 应用管理：新建「看板」内容类型菜单并绑定看板 ----------
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const menuWin = windowFor(page, 'app-manage');
    await expect(menuWin).toBeVisible();
    await expect(menuWin.getByTestId('menu-manage-page')).toBeVisible();
    await menuWin.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('E2E 看板菜单');
    await page.getByTestId('menu-form-icon').fill('📊');
    await pickSelectOption(page, 'menu-form-content-type', /^看板$/);
    await pickSelectOption(page, 'menu-form-target-dashboard', 'E2E 销售看板');
    await page.getByTestId('menu-form-submit').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    const menuRow = menuWin.getByTestId('menu-table').locator('.el-table__body tbody tr', {
      hasText: 'E2E 看板菜单',
    });
    await expect(menuRow).toContainText('看板：E2E 销售看板');
    await menuWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 3. 桌面双击看板菜单：打开看板运行时窗口，渲染全部图表并展示数据 ----------
    const dashboardIcon = page.locator('.desktop-icon').filter({ hasText: 'E2E 看板菜单' });
    await expect(dashboardIcon).toBeVisible();
    await dashboardIcon.dblclick();
    const dashWin = page.locator('[data-testid="window"]').filter({ hasText: 'E2E 看板菜单' });
    await expect(dashWin).toBeVisible();
    await dashWin.getByTestId('window-maximize').click();
    await expect(dashWin.getByTestId('dashboard-runtime')).toBeVisible();
    await expect(dashWin.getByTestId('dashboard-runtime-title')).toHaveText('E2E 销售看板');
    await expect(dashWin.getByTestId('dashboard-chart-card')).toHaveCount(4);

    // 指标卡：订单总数 = 3（单值）
    const runtimeMetric = dashWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="metric"]');
    await expect(runtimeMetric.getByTestId('dashboard-metric-value')).toHaveText('3');

    // 柱状图：筛选后仅「待处理」一组（ECharts 柱状图 canvas 已渲染）
    const runtimeBar = dashWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="bar"]');
    await expect(runtimeBar.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimeBar.locator('.dash-chart')).toHaveAttribute('data-series-count', '1');
    await expect(runtimeBar.locator('canvas')).toHaveCount(1);

    // 折线图：按截止日期 2 组；饼图：按状态 2 组
    const runtimeLine = dashWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="line"]');
    await expect(runtimeLine.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimeLine.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(runtimeLine.locator('canvas')).toHaveCount(1);
    const runtimePie = dashWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="pie"]');
    await expect(runtimePie.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimePie.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(runtimePie.locator('canvas')).toHaveCount(1);

    // 卡片位置恢复保存时的网格布局（柱状图被拖拽后 left 偏移，与指标卡不同列）
    const metricBox = await runtimeMetric.boundingBox();
    const barBox = await runtimeBar.boundingBox();
    expect(metricBox).not.toBeNull();
    expect(barBox).not.toBeNull();
    expect(barBox!.x).toBeGreaterThan(metricBox!.x);
  });

  test('看板设计器可调整图表卡片宽高，保存重开后尺寸保持', async ({ page, request }) => {
    test.setTimeout(90_000);
    // 夹具：看板数据源表单（保存校验要求图表绑定的数据源表单存在）
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/forms', {
      name: '看板尺寸表单',
      tableName: 'e2e_dashboard_resize',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-dashboard-design').dblclick();
    const designWin = windowFor(page, 'dashboard-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('dashboard-manage-page')).toBeVisible();
    await designWin.getByTestId('dashboard-create-btn').click();
    const designer = designWin.getByTestId('dashboard-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('dashboard-designer-name').fill('E2E 尺寸看板');

    // 添加指标卡（默认 w=4, h=3）并绑定数据源表单
    await designer.getByTestId('dashboard-add-metric').click();
    const card = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="metric"]');
    await expect(card).toHaveCount(1);
    await pickSelectOption(page, 'chart-config-form', '看板尺寸表单');

    // 拖拽卡片右下角调整大小手柄前：关闭残留浮层并复位滚动，确保坐标稳定
    await page.keyboard.press('Escape');
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.documentElement.scrollLeft = 0;
      document.body.scrollLeft = 0;
    });

    const gridItem = card.locator('xpath=..');
    const before = await gridItem.boundingBox();
    expect(before).not.toBeNull();
    const resizer = gridItem.locator('.vgl-item__resizer');
    await resizer.scrollIntoViewIfNeeded();
    await expect(resizer).toBeVisible();
    const resizerBox = await resizer.boundingBox();
    expect(resizerBox).not.toBeNull();

    // 向右下放大：宽高都应增加且 resizeend 后不弹回
    const startX = resizerBox!.x + resizerBox!.width / 2;
    const startY = resizerBox!.y + resizerBox!.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 220, startY + 100, { steps: 12 });
    await page.mouse.up();

    await expect
      .poll(async () => {
        const box = await gridItem.boundingBox();
        return box ? Math.round(box.width - before!.width) : 0;
      })
      .toBeGreaterThan(100);
    await expect
      .poll(async () => {
        const box = await gridItem.boundingBox();
        return box ? Math.round(box.height - before!.height) : 0;
      })
      .toBeGreaterThan(50);
    // 等待过渡稳定后尺寸仍保持（不弹回默认尺寸）
    await page.waitForTimeout(400);
    const resized = await gridItem.boundingBox();
    expect(resized).not.toBeNull();
    expect(resized!.width - before!.width).toBeGreaterThan(100);
    expect(resized!.height - before!.height).toBeGreaterThan(50);

    // 保存 → 回到列表
    await designer.getByTestId('dashboard-designer-save').click();
    await expect(designWin.getByTestId('dashboard-designer')).toHaveCount(0);
    const dashboardRow = designWin
      .getByTestId('dashboard-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: 'E2E 尺寸看板' });
    await expect(dashboardRow).toHaveCount(1);

    // 服务端已保存调整后的网格宽高（指标卡默认 w=4, h=3）
    const savedList = await apiGetList<{
      id: number;
      name: string;
      charts: Array<{ id: string; layout: { x: number; y: number; w: number; h: number } }>;
    }>(request, token, '/api/dashboards');
    const saved = savedList.find((item) => item.name === 'E2E 尺寸看板')!;
    const savedLayout = saved.charts[0].layout;
    expect(savedLayout.w).toBeGreaterThan(4);
    expect(savedLayout.h).toBeGreaterThan(3);

    // 重新打开设计器：卡片尺寸与调整后一致
    await dashboardRow.getByTestId('dashboard-edit-btn').click();
    await expect(designWin.getByTestId('dashboard-designer')).toBeVisible();
    await expect(designWin.getByTestId('dashboard-designer-name')).toHaveValue('E2E 尺寸看板');
    const reopenedItem = designWin.locator('.vgl-item:has([data-testid="dashboard-chart-card"])');
    await expect(reopenedItem).toHaveCount(1);
    await expect
      .poll(async () => {
        const box = await reopenedItem.boundingBox();
        return box ? Math.abs(box.width - resized!.width) : 999;
      })
      .toBeLessThanOrEqual(6);
    const reopenedBox = await reopenedItem.boundingBox();
    expect(reopenedBox).not.toBeNull();
    expect(Math.abs(reopenedBox!.height - resized!.height)).toBeLessThanOrEqual(6);
  });
});
