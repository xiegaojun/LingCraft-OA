import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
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
    await expect(designWin.getByTestId('window-tabs')).toHaveCount(0);
    await expect(designWin.getByTestId('window-titlebar')).toContainText('看板设计');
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
    await menuWin.getByTestId('menu-search-input').fill('E2E 看板菜单');
    await menuWin.getByTestId('menu-search-btn').click();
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

  test('看板增强：新建/编辑自动最大化，数据卡片多指标与面积/横向条形/漏斗/仪表盘/雷达/散点/自定义/Mermaid 配置预览并保存回显，列表搜索与重置', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    // 夹具：增强订单表单 + 3 条记录（总数 3；金额合计 600；状态：已完成 1 条/待处理 2 条且待处理金额 400；日期 2 组）
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '增强订单',
      tableName: 'e2e_dashboard_pro',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'qty', label: '数量', type: 'number' },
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
      qty: 1,
      status: 'todo',
      due_date: '2026-01-10',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单乙',
      amount: 200,
      qty: 2,
      status: 'done',
      due_date: '2026-01-10',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单丙',
      amount: 300,
      qty: 3,
      status: 'todo',
      due_date: '2026-02-15',
    });

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-dashboard-design').dblclick();
    const designWin = windowFor(page, 'dashboard-design');
    await expect(designWin).toBeVisible();
    await expect(designWin.getByTestId('dashboard-manage-page')).toBeVisible();
    // 不手动点最大化：从列表点击「新增看板」进入设计器时窗口自动最大化
    await expect(designWin).toHaveAttribute('data-maximized', 'false');
    await designWin.getByTestId('dashboard-create-btn').click();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
    const designer = designWin.getByTestId('dashboard-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('dashboard-designer-name').fill('增强看板');

    // 数据卡片：说明/图标/单位 + 3 个指标（计数；求和金额；按状态分组趋势）
    await designer.getByTestId('dashboard-add-card').click();
    const cardCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="card"]');
    await expect(cardCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '订单数据卡片');
    await pickSelectOption(page, 'chart-config-form', '增强订单');
    await fillControl(designer.getByTestId('chart-config-card-description'), '订单概览说明');
    await fillControl(designer.getByTestId('chart-config-card-icon'), '📊');
    await fillControl(designer.getByTestId('chart-config-card-unit'), '元');
    await fillControl(designer.getByTestId('card-metric-label').nth(0), '订单总数');
    await designer.getByTestId('card-metric-add').click();
    await fillControl(designer.getByTestId('card-metric-label').nth(1), '总金额');
    await pickFrom(page, designer.getByTestId('card-metric-agg').nth(1), '求和');
    await pickFrom(page, designer.getByTestId('card-metric-field').nth(1), '金额（amount）');
    await designer.getByTestId('card-metric-add').click();
    await fillControl(designer.getByTestId('card-metric-label').nth(2), '状态趋势');
    await pickFrom(page, designer.getByTestId('card-metric-dimension').nth(2), '状态（status）');
    await designer.getByTestId('chart-config-preview').click();
    await expect(cardCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(cardCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '3');
    await expect(cardCard.getByTestId('dashboard-card-metric')).toHaveCount(3);
    await expect(cardCard.getByTestId('dashboard-card-metric-value').nth(0)).toHaveText('3');
    await expect(cardCard.getByTestId('dashboard-card-metric-value').nth(1)).toHaveText('600');
    await expect(cardCard.getByTestId('dashboard-card-metric-value').nth(2)).toHaveText('2');
    await expect(cardCard.getByTestId('dashboard-card-metric-unit').first()).toHaveText('元');
    await expect(cardCard.getByTestId('dashboard-card-icon')).toHaveText('📊');
    await expect(cardCard.getByTestId('dashboard-card-description')).toHaveText('订单概览说明');
    await expect(cardCard.getByTestId('dashboard-card-trend')).toHaveCount(1);
    await expect(cardCard.getByTestId('dashboard-card-sparkline')).toHaveCount(1);

    // 面积图：日期维度 + 计数 + 勾选「显示数值标签」→ 2 组
    await designer.getByTestId('dashboard-add-area').click();
    const areaCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="area"]');
    await expect(areaCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '每日订单');
    await pickSelectOption(page, 'chart-config-dimension', '截止日期（due_date）');
    await designer.getByTestId('chart-style-show-label').click();
    await designer.getByTestId('chart-config-preview').click();
    await expect(areaCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(areaCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(areaCard.locator('canvas')).toHaveCount(1);

    // 横向条形图：状态维度 + 求和金额 → 2 组
    await designer.getByTestId('dashboard-add-stripe').click();
    const stripeCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="stripe"]');
    await expect(stripeCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '状态金额条形');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await pickSelectOption(page, 'chart-config-agg', '求和');
    await pickSelectOption(page, 'chart-config-metric-field', '金额（amount）');
    await designer.getByTestId('chart-config-preview').click();
    await expect(stripeCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(stripeCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(stripeCard.locator('canvas')).toHaveCount(1);

    // 漏斗图：状态维度 + 计数 → 2 组
    await designer.getByTestId('dashboard-add-funnel').click();
    const funnelCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="funnel"]');
    await expect(funnelCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '状态漏斗');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await designer.getByTestId('chart-config-preview').click();
    await expect(funnelCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(funnelCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(funnelCard.locator('canvas')).toHaveCount(1);

    // 仪表盘：单值（求和金额）+ 最大值 1000
    await designer.getByTestId('dashboard-add-gauge').click();
    const gaugeCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="gauge"]');
    await expect(gaugeCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '总金额仪表');
    await pickSelectOption(page, 'chart-config-agg', '求和');
    await pickSelectOption(page, 'chart-config-metric-field', '金额（amount）');
    await fillControl(designer.getByTestId('chart-config-gauge-max'), '1000');
    await designer.getByTestId('chart-config-preview').click();
    await expect(gaugeCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(gaugeCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '1');
    await expect(gaugeCard.locator('canvas')).toHaveCount(1);

    // 雷达图：状态维度 + 计数 + 上限 10
    await designer.getByTestId('dashboard-add-radar').click();
    const radarCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="radar"]');
    await expect(radarCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '状态雷达');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await fillControl(designer.getByTestId('chart-config-radar-max'), '10');
    await designer.getByTestId('chart-config-preview').click();
    await expect(radarCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(radarCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(radarCard.locator('canvas')).toHaveCount(1);

    // 散点图：状态维度 + Y 求和金额 + X 求和数量 → 2 个点
    await designer.getByTestId('dashboard-add-scatter').click();
    const scatterCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="scatter"]');
    await expect(scatterCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '金额数量散点');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await pickSelectOption(page, 'chart-config-agg', '求和');
    await pickSelectOption(page, 'chart-config-metric-field', '金额（amount）');
    await pickFrom(page, designer.getByTestId('chart-config-x-agg'), '求和');
    await pickFrom(page, designer.getByTestId('chart-config-x-field'), '数量（qty）');
    await designer.getByTestId('chart-config-preview').click();
    await expect(scatterCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(scatterCard.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
    await expect(scatterCard.locator('canvas')).toHaveCount(1);

    // 自定义图表：默认 option 实时渲染；非法 JSON 显示错误提示，修正后按新 option 渲染
    await designer.getByTestId('dashboard-add-custom').click();
    const customCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="custom"]');
    await expect(customCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '自定义折线');
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(customCard.locator('canvas')).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-custom-option'), '{oops');
    await expect(designer.getByTestId('chart-config-custom-error')).toBeVisible();
    await fillControl(
      designer.getByTestId('chart-config-custom-option'),
      '{"xAxis":{"type":"category","data":["X","Y"]},"yAxis":{"type":"value"},"series":[{"type":"line","data":[1,4]}]}',
    );
    await expect(designer.getByTestId('chart-config-custom-error')).toHaveCount(0);
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(customCard.locator('canvas')).toHaveCount(1);

    // Mermaid：默认流程图渲染；切换时序图 + 自定义源码渲染；非法源码显示错误态不崩溃，修正后恢复
    await designer.getByTestId('dashboard-add-mermaid').click();
    const mermaidCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="mermaid"]');
    await expect(mermaidCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '时序图');
    await expect(mermaidCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(mermaidCard.getByTestId('mermaid-svg')).toBeVisible({ timeout: 15_000 });
    await pickSelectOption(page, 'chart-config-mermaid-diagram', '时序图');
    await fillControl(designer.getByTestId('chart-config-mermaid-source'), 'sequenceDiagram\n  A->>B: 看板时序测试');
    await expect(mermaidCard.locator('.mermaid-chart')).toHaveAttribute('data-mermaid-state', 'ready');
    await expect(mermaidCard.getByTestId('mermaid-svg')).toContainText('看板时序测试');
    await fillControl(designer.getByTestId('chart-config-mermaid-source'), '这不是合法的 Mermaid 源码');
    await expect(mermaidCard.locator('.mermaid-chart')).toHaveAttribute('data-mermaid-state', 'error');
    await expect(mermaidCard.getByTestId('mermaid-error')).toBeVisible();
    await expect(designer).toBeVisible();
    await expect(mermaidCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await fillControl(designer.getByTestId('chart-config-mermaid-source'), 'sequenceDiagram\n  A->>B: 恢复渲染');
    await expect(mermaidCard.locator('.mermaid-chart')).toHaveAttribute('data-mermaid-state', 'ready');
    await expect(mermaidCard.getByTestId('mermaid-svg')).toBeVisible();

    // 保存 → 回到列表，名称/图表标题回显
    await designer.getByTestId('dashboard-designer-save').click();
    await expect(designWin.getByTestId('dashboard-designer')).toHaveCount(0);
    const dashboardRow = designWin
      .getByTestId('dashboard-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '增强看板' });
    await expect(dashboardRow).toHaveCount(1);
    await expect(dashboardRow).toContainText('订单数据卡片');
    await expect(dashboardRow).toContainText('每日订单');

    // API 校验保存结果：9 类新增图表配置、样式/范围/第二指标/卡片指标/自定义 option/Mermaid 配置
    interface SavedChart {
      id: string;
      type: string;
      title: string;
      layout: { x: number; y: number; w: number; h: number };
      formId: number | null;
      dimension: string | null;
      metric: { agg: string; field: string | null } | null;
      filters: Array<{ field: string; operator: string; value: unknown }>;
      style?: Record<string, boolean>;
      gauge?: { min: number; max: number };
      radar?: { max: number | null };
      xMetric?: { agg: string; field: string | null };
      card?: {
        description: string;
        icon: string;
        unit: string;
        metrics: Array<{
          label: string;
          agg: string;
          field: string | null;
          dimension: string | null;
          filters: Array<{ field: string; operator: string; value: unknown }>;
        }>;
      };
      custom?: { option: { series: Array<{ type: string; data: number[] }> } };
      mermaid?: { diagramType: string; source: string; theme: string; config: Record<string, unknown> };
    }
    const savedList = await apiGetList<{ id: number; name: string; charts: SavedChart[] }>(
      request,
      token,
      '/api/dashboards',
    );
    const saved = savedList.find((item) => item.name === '增强看板')!;
    expect(saved.charts.map((chart) => chart.type)).toEqual([
      'card',
      'area',
      'stripe',
      'funnel',
      'gauge',
      'radar',
      'scatter',
      'custom',
      'mermaid',
    ]);
    const savedCard = saved.charts[0];
    expect(savedCard).toMatchObject({
      title: '订单数据卡片',
      formId: form.id,
      dimension: null,
      metric: null,
      filters: [],
    });
    expect(savedCard.card?.description).toBe('订单概览说明');
    expect(savedCard.card?.icon).toBe('📊');
    expect(savedCard.card?.unit).toBe('元');
    expect(savedCard.card?.metrics).toEqual([
      { label: '订单总数', agg: 'count', field: null, dimension: null, filters: [] },
      { label: '总金额', agg: 'sum', field: 'amount', dimension: null, filters: [] },
      { label: '状态趋势', agg: 'count', field: null, dimension: 'status', filters: [] },
    ]);
    expect(saved.charts[1]).toMatchObject({
      title: '每日订单',
      dimension: 'due_date',
      metric: { agg: 'count', field: null },
      style: { showLegend: true, showLabel: true, smooth: true, doughnut: true },
    });
    expect(saved.charts[2]).toMatchObject({
      title: '状态金额条形',
      dimension: 'status',
      metric: { agg: 'sum', field: 'amount' },
    });
    expect(saved.charts[3]).toMatchObject({
      title: '状态漏斗',
      dimension: 'status',
      metric: { agg: 'count', field: null },
    });
    expect(saved.charts[4]).toMatchObject({
      title: '总金额仪表',
      dimension: null,
      metric: { agg: 'sum', field: 'amount' },
      gauge: { min: 0, max: 1000 },
    });
    expect(saved.charts[5]).toMatchObject({
      title: '状态雷达',
      dimension: 'status',
      metric: { agg: 'count', field: null },
      radar: { max: 10 },
    });
    expect(saved.charts[6]).toMatchObject({
      title: '金额数量散点',
      dimension: 'status',
      metric: { agg: 'sum', field: 'amount' },
      xMetric: { agg: 'sum', field: 'qty' },
    });
    expect(saved.charts[7]).toMatchObject({ title: '自定义折线', formId: null, dimension: null, metric: null });
    expect(saved.charts[7].custom?.option.series[0]).toMatchObject({ type: 'line', data: [1, 4] });
    expect(saved.charts[8]).toMatchObject({ title: '时序图', formId: null, dimension: null, metric: null });
    expect(saved.charts[8].mermaid).toMatchObject({
      diagramType: 'sequenceDiagram',
      source: 'sequenceDiagram\n  A->>B: 恢复渲染',
      theme: 'auto',
      config: {},
    });

    // 编辑：窗口保持最大化，恢复 9 个卡片与配置（数据卡片 / Mermaid 源码）
    await dashboardRow.getByTestId('dashboard-edit-btn').click();
    await expect(designWin.getByTestId('dashboard-designer')).toBeVisible();
    await expect(designWin).toHaveAttribute('data-maximized', 'true');
    await expect(designWin.getByTestId('dashboard-designer-name')).toHaveValue('增强看板');
    await expect(designWin.getByTestId('dashboard-chart-card')).toHaveCount(9);
    await designWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="card"]').click();
    await expect(designWin.getByTestId('chart-config-card-description')).toHaveValue('订单概览说明');
    await expect(designWin.getByTestId('card-metric-item')).toHaveCount(3);
    await expect(designWin.getByTestId('card-metric-label').nth(1)).toHaveValue('总金额');
    await designWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="mermaid"]').click();
    await expect(designWin.getByTestId('chart-config-mermaid-source')).toHaveValue(
      'sequenceDiagram\n  A->>B: 恢复渲染',
    );
    await designWin.getByTestId('dashboard-designer-cancel').click();
    await expect(designWin.getByTestId('dashboard-table')).toBeVisible();

    // 列表搜索/重置可用
    const listRow = designWin.getByTestId('dashboard-table').locator('.el-table__body tbody tr');
    await fillControl(designWin.getByTestId('dashboard-search-input'), '增强');
    await designWin.getByTestId('dashboard-search-btn').click();
    await expect(listRow.filter({ hasText: '增强看板' })).toHaveCount(1);
    await expect(listRow).toHaveCount(1);
    await fillControl(designWin.getByTestId('dashboard-search-input'), '不存在的看板zzz');
    await designWin.getByTestId('dashboard-search-btn').click();
    await expect(listRow).toHaveCount(0);
    await designWin.getByTestId('dashboard-reset-btn').click();
    await expect(listRow.filter({ hasText: '增强看板' })).toHaveCount(1);
  });

  test('看板运行时：新图表/数据卡片/Mermaid 9 种与非法源码错误态渲染（Seam B）', async ({ page, request }) => {
    test.setTimeout(150_000);
    // 夹具：表单 + 3 条记录（同上一用例手算期望）
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '增强运行时订单',
      tableName: 'e2e_dashboard_pro_runtime',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'qty', label: '数量', type: 'number' },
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
      qty: 1,
      status: 'todo',
      due_date: '2026-01-10',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单乙',
      amount: 200,
      qty: 2,
      status: 'done',
      due_date: '2026-01-10',
    });
    await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '单丙',
      amount: 300,
      qty: 3,
      status: 'todo',
      due_date: '2026-02-15',
    });

    const mermaidSources: Array<{ diagramType: string; source: string }> = [
      { diagramType: 'flowDiagram', source: 'flowchart TD\n  A[开始] --> B[结束]' },
      {
        diagramType: 'sequenceDiagram',
        source: 'sequenceDiagram\n  participant U as 用户\n  participant S as 系统\n  U->>S: 提交申请',
      },
      { diagramType: 'classDiagram', source: 'classDiagram\n  class 表单 {\n    +String name\n  }' },
      { diagramType: 'stateDiagram', source: 'stateDiagram-v2\n  [*] --> 草稿\n  草稿 --> [*]' },
      {
        diagramType: 'quadrantDiagram',
        source:
          'quadrantChart\n  title 任务优先级\n  x-axis 低影响 --> 高影响\n  y-axis 低成本 --> 高成本\n  quadrant-1 立即做\n  任务A: [0.8, 0.7]',
      },
      { diagramType: 'mindmapDiagram', source: 'mindmap\n  root((项目计划))\n    需求分析\n    方案设计' },
      { diagramType: 'timelineDiagram', source: 'timeline\n  title 项目里程碑\n  2024 : 立项\n  2025 : 上线' },
      { diagramType: 'packetDiagram', source: 'packet-beta\n  0-15: "源端口"\n  16-31: "目的端口"' },
      {
        diagramType: 'kanbanDiagram',
        source: 'kanban\n  todo[待办]\n    task1[需求评审]\n  doing[进行中]\n    task2[接口开发]',
      },
    ];
    const customOption = {
      tooltip: {},
      xAxis: { type: 'category', data: ['A', 'B'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [2, 4] }],
    };
    const charts: Array<Record<string, unknown>> = [
      {
        id: 'area-1',
        type: 'area',
        title: '每日订单',
        layout: { x: 0, y: 0, w: 6, h: 4 },
        formId: form.id,
        dimension: 'due_date',
        metric: { agg: 'count' },
      },
      {
        id: 'stripe-1',
        type: 'stripe',
        title: '状态金额',
        layout: { x: 6, y: 0, w: 6, h: 4 },
        formId: form.id,
        dimension: 'status',
        metric: { agg: 'sum', field: 'amount' },
      },
      {
        id: 'funnel-1',
        type: 'funnel',
        title: '状态漏斗',
        layout: { x: 0, y: 4, w: 6, h: 4 },
        formId: form.id,
        dimension: 'status',
        metric: { agg: 'count' },
      },
      {
        id: 'gauge-1',
        type: 'gauge',
        title: '总金额仪表',
        layout: { x: 6, y: 4, w: 6, h: 4 },
        formId: form.id,
        dimension: null,
        metric: { agg: 'sum', field: 'amount' },
        gauge: { min: 0, max: 1000 },
      },
      {
        id: 'radar-1',
        type: 'radar',
        title: '状态雷达',
        layout: { x: 0, y: 8, w: 6, h: 4 },
        formId: form.id,
        dimension: 'status',
        metric: { agg: 'count' },
        radar: { max: 10 },
      },
      {
        id: 'scatter-1',
        type: 'scatter',
        title: '金额数量散点',
        layout: { x: 6, y: 8, w: 6, h: 4 },
        formId: form.id,
        dimension: 'status',
        metric: { agg: 'sum', field: 'amount' },
        xMetric: { agg: 'sum', field: 'qty' },
      },
      {
        id: 'custom-1',
        type: 'custom',
        title: '自定义图',
        layout: { x: 0, y: 12, w: 4, h: 4 },
        custom: { option: customOption },
      },
      {
        id: 'card-1',
        type: 'card',
        title: '订单卡片',
        layout: { x: 4, y: 12, w: 8, h: 4 },
        formId: form.id,
        card: {
          description: '卡片说明',
          icon: '📊',
          unit: '元',
          metrics: [
            { label: '订单总数', agg: 'count' },
            { label: '总金额', agg: 'sum', field: 'amount' },
            {
              label: '待处理金额',
              agg: 'sum',
              field: 'amount',
              filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
            },
            { label: '状态趋势', agg: 'count', dimension: 'status' },
          ],
        },
      },
      ...mermaidSources.map((entry, index) => ({
        id: `mermaid-${entry.diagramType}`,
        type: 'mermaid',
        title: `Mermaid ${index + 1}`,
        layout: { x: (index % 3) * 4, y: 16 + Math.floor(index / 3) * 4, w: 4, h: 4 },
        mermaid: { diagramType: entry.diagramType, source: entry.source, theme: 'auto', config: {} },
      })),
      {
        id: 'mermaid-bad',
        type: 'mermaid',
        title: '非法源码',
        layout: { x: 0, y: 28, w: 6, h: 4 },
        mermaid: {
          diagramType: 'flowDiagram',
          source: '这不是合法的 Mermaid 源码',
          theme: 'auto',
          config: {},
        },
      },
    ];
    const dashboard = (await apiPost(request, token, '/api/dashboards', {
      name: 'E2E 运行时增强看板',
      charts,
    })) as { id: number };
    await apiPost(request, token, '/api/menus', {
      name: 'E2E 增强菜单',
      icon: '📊',
      sort: 500,
      contentType: 'dashboard',
      target: dashboard.id,
    });

    await loginAsAdmin(page);
    const dashboardIcon = page.locator('.desktop-icon').filter({ hasText: 'E2E 增强菜单' });
    await expect(dashboardIcon).toBeVisible();
    await dashboardIcon.dblclick();
    const dashWin = page.locator('[data-testid="window"]').filter({ hasText: 'E2E 增强菜单' });
    await expect(dashWin).toBeVisible();
    await dashWin.getByTestId('window-maximize').click();
    await expect(dashWin.getByTestId('dashboard-runtime')).toBeVisible();
    await expect(dashWin.getByTestId('dashboard-chart-card')).toHaveCount(charts.length);

    const runtimeCard = (type: string) =>
      dashWin.locator(`[data-testid="dashboard-chart-card"][data-chart-type="${type}"]`);

    // ECharts 新图表：面积/横向条形/漏斗/雷达/散点各 2 组，仪表盘单值，自定义图表直接渲染
    for (const type of ['area', 'stripe', 'funnel', 'radar', 'scatter']) {
      const card = runtimeCard(type);
      await expect(card.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
      await expect(card.locator('.dash-chart')).toHaveAttribute('data-series-count', '2');
      await expect(card.locator('canvas')).toHaveCount(1);
    }
    const runtimeGauge = runtimeCard('gauge');
    await expect(runtimeGauge.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimeGauge.locator('.dash-chart')).toHaveAttribute('data-series-count', '1');
    await expect(runtimeGauge.locator('canvas')).toHaveCount(1);
    const runtimeCustom = runtimeCard('custom');
    await expect(runtimeCustom.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimeCustom.locator('canvas')).toHaveCount(1);

    // 数据卡片：4 个指标各自聚合/筛选/维度（总数 3、总金额 600、待处理金额 400、状态趋势最新一组 2）
    const runtimeCardEl = runtimeCard('card');
    await expect(runtimeCardEl.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimeCardEl.locator('.dash-chart')).toHaveAttribute('data-series-count', '4');
    await expect(runtimeCardEl.getByTestId('dashboard-card-metric')).toHaveCount(4);
    const metricValues = runtimeCardEl.getByTestId('dashboard-card-metric-value');
    await expect(metricValues.nth(0)).toHaveText('3');
    await expect(metricValues.nth(1)).toHaveText('600');
    await expect(metricValues.nth(2)).toHaveText('400');
    await expect(metricValues.nth(3)).toHaveText('2');
    await expect(runtimeCardEl.getByTestId('dashboard-card-metric-unit').first()).toHaveText('元');
    await expect(runtimeCardEl.getByTestId('dashboard-card-icon')).toHaveText('📊');
    await expect(runtimeCardEl.getByTestId('dashboard-card-description')).toHaveText('卡片说明');
    await expect(runtimeCardEl.getByTestId('dashboard-card-trend')).toHaveCount(1);
    await expect(runtimeCardEl.getByTestId('dashboard-card-sparkline')).toHaveCount(1);

    // Mermaid：9 种有效源码均渲染出 SVG，非法源码显示错误态，整页不崩
    await expect(runtimeCard('mermaid')).toHaveCount(10);
    await expect(dashWin.locator('[data-testid="mermaid-svg"]')).toHaveCount(9, { timeout: 30_000 });
    await expect(dashWin.locator('[data-testid="mermaid-error"]')).toHaveCount(1, { timeout: 30_000 });
    await expect(dashWin.locator('[data-testid="mermaid-error"]')).toContainText('Mermaid 渲染失败');
    await expect(dashWin.locator('[data-testid="dashboard-chart-error"]')).toHaveCount(0);
  });

  test('看板自定义图表（#65）：单数据源 + 变量 JSON 配置预览、保存与运行时服务端求值渲染', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    // 夹具：自定义表单 + 3 条记录；筛选「待处理」+ 金额降序 + 上限 2 → 单丙(300)、单甲(100)，count=2，合计 400
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '自定义表单',
      tableName: 'e2e_dashboard_custom',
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
      ],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '单甲', amount: 100, status: 'todo' });
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '单乙', amount: 200, status: 'done' });
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '单丙', amount: 300, status: 'todo' });

    const customVariables = {
      titles: 'PLUCK($rows, "title")',
      amounts: 'PLUCK($rows, "amount")',
      total: 'SUM(PLUCK($rows, "amount"))',
    };
    const customOption = {
      title: { text: '合计 ${total} 元（共 ${$count} 条）' },
      tooltip: {},
      xAxis: { type: 'category', data: '${titles}' },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', name: '金额', data: '${amounts}' }],
    };

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-dashboard-design').dblclick();
    const designWin = windowFor(page, 'dashboard-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('dashboard-manage-page')).toBeVisible();
    await designWin.getByTestId('dashboard-create-btn').click();
    const designer = designWin.getByTestId('dashboard-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('dashboard-designer-name').fill('E2E 自定义数据源看板');

    // 自定义图表：默认 option 立即可用；绑定数据源表单并勾选字段白名单（标题/金额/状态）
    await designer.getByTestId('dashboard-add-custom').click();
    const customCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="custom"]');
    await expect(customCard).toHaveCount(1);
    await fillControl(designer.getByTestId('chart-config-title'), '自定义变量图');
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await pickSelectOption(page, 'chart-config-custom-form', '自定义表单');
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'idle');
    await designer.getByTestId('chart-config-custom-fields').click();
    const fieldsDropdown = page.locator('.el-select-dropdown:visible');
    await fieldsDropdown.locator('.el-select-dropdown__item', { hasText: '标题（title）' }).click();
    await fieldsDropdown.locator('.el-select-dropdown__item', { hasText: '金额（amount）' }).click();
    await fieldsDropdown.locator('.el-select-dropdown__item', { hasText: '状态（status）' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);

    // 排序（金额降序）、条数上限 2、筛选（状态 等于 待处理）
    await pickSelectOption(page, 'chart-config-custom-sort-field', '金额（amount）');
    await pickSelectOption(page, 'chart-config-custom-sort-order', '降序');
    await fillControl(designer.getByTestId('chart-config-custom-limit'), '2');
    await designer.getByTestId('custom-filter-add').click();
    const filterRow = designer.getByTestId('custom-filter-row').first();
    await pickFrom(page, filterRow.getByTestId('custom-filter-field'), '状态（status）');
    await pickFrom(page, filterRow.getByTestId('custom-filter-value'), '待处理');

    // 变量 JSON 非法函数 → 预览被服务端拒绝并显示错误；修正后服务端求值渲染（整值数组替换 + 子串插值）
    await fillControl(designer.getByTestId('chart-config-custom-variables'), JSON.stringify({ bad: 'FOO($rows)' }));
    await fillControl(designer.getByTestId('chart-config-custom-option'), JSON.stringify(customOption));
    await designer.getByTestId('chart-config-preview').click();
    await expect(designer.getByTestId('chart-preview-error')).toContainText('不支持的变量函数「FOO」');
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'error');

    await fillControl(designer.getByTestId('chart-config-custom-variables'), JSON.stringify(customVariables));
    await designer.getByTestId('chart-config-preview').click();
    await expect(designer.getByTestId('chart-preview-error')).toHaveCount(0);
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-option-resolved', 'true');
    await expect(customCard.locator('.dash-chart')).toHaveAttribute('data-chart-count', '2');
    await expect(customCard.locator('canvas')).toHaveCount(1);

    // 保存 → 列表回显
    await designer.getByTestId('dashboard-designer-save').click();
    await expect(designWin.getByTestId('dashboard-designer')).toHaveCount(0);
    const dashboardRow = designWin
      .getByTestId('dashboard-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: 'E2E 自定义数据源看板' });
    await expect(dashboardRow).toHaveCount(1);

    // API 校验保存结果：原始 option/variables 未求值落库，数据源配置规范化
    const savedList = await apiGetList<{
      id: number;
      name: string;
      charts: Array<{
        id: string;
        type: string;
        title: string;
        formId: number | null;
        filters: Array<{ field: string; operator: string; value: unknown }>;
        custom?: {
          option: Record<string, unknown>;
          variables?: Record<string, unknown>;
          fields?: string[];
          sort?: { field: string; order: string };
          limit?: number;
        };
      }>;
    }>(request, token, '/api/dashboards');
    const saved = savedList.find((item) => item.name === 'E2E 自定义数据源看板')!;
    expect(saved.charts).toHaveLength(1);
    expect(saved.charts[0]).toMatchObject({
      type: 'custom',
      title: '自定义变量图',
      formId: form.id,
      filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
    });
    expect(saved.charts[0].custom).toEqual({
      option: customOption,
      variables: customVariables,
      fields: ['title', 'amount', 'status'],
      sort: { field: 'amount', order: 'desc' },
      limit: 2,
    });

    // 数据接口返回原始行 + count + 服务端求值后的 option（整值替换数组/数字，子串插值）
    const chartData = (await apiGet(request, token, `/api/dashboards/${saved.id}/data`)) as {
      charts: Array<{
        chartId: string;
        type: string;
        rows: Array<Record<string, unknown>>;
        count?: number;
        option?: Record<string, unknown>;
      }>;
    };
    expect(chartData.charts[0]).toEqual({
      chartId: saved.charts[0].id,
      type: 'custom',
      value: null,
      rows: [
        { title: '单丙', amount: 300, status: 'todo' },
        { title: '单甲', amount: 100, status: 'todo' },
      ],
      count: 2,
      option: {
        title: { text: '合计 400 元（共 2 条）' },
        tooltip: {},
        xAxis: { type: 'category', data: ['单丙', '单甲'] },
        yAxis: { type: 'value' },
        series: [{ type: 'bar', name: '金额', data: [300, 100] }],
      },
    });

    // 配置为看板菜单并在看板运行时渲染（使用数据接口返回的求值后 option）
    await apiPost(request, token, '/api/menus', {
      name: 'E2E 自定义看板菜单',
      icon: '📊',
      sort: 500,
      contentType: 'dashboard',
      target: saved.id,
    });
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await page.goto('/desktop');
    const dashboardIcon = page.locator('.desktop-icon').filter({ hasText: 'E2E 自定义看板菜单' });
    await expect(dashboardIcon).toBeVisible();
    await dashboardIcon.dblclick();
    const dashWin = page.locator('[data-testid="window"]').filter({ hasText: 'E2E 自定义看板菜单' });
    await expect(dashWin).toBeVisible();
    await dashWin.getByTestId('window-maximize').click();
    await expect(dashWin.getByTestId('dashboard-runtime')).toBeVisible();
    const runtimeCustom = dashWin.locator('[data-testid="dashboard-chart-card"][data-chart-type="custom"]');
    await expect(runtimeCustom).toHaveCount(1);
    await expect(runtimeCustom.locator('.dash-chart')).toHaveAttribute('data-chart-state', 'ready');
    await expect(runtimeCustom.locator('.dash-chart')).toHaveAttribute('data-option-resolved', 'true');
    await expect(runtimeCustom.locator('.dash-chart')).toHaveAttribute('data-chart-count', '2');
    await expect(runtimeCustom.locator('canvas')).toHaveCount(1);
    await expect(dashWin.getByTestId('dashboard-chart-error')).toHaveCount(0);
  });
});
