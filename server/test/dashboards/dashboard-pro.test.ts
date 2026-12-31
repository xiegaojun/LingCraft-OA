import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface DashboardChartRowBody {
  label: string;
  value: number | null;
  x?: number | null;
}

interface DashboardCardMetricDataBody {
  label: string;
  value: number | null;
  rows: DashboardChartRowBody[];
}

interface DashboardChartDataBody {
  chartId: string;
  type: string;
  value: number | null;
  rows: DashboardChartRowBody[];
  card?: { metrics: DashboardCardMetricDataBody[] };
}

interface DashboardDataBody {
  charts: DashboardChartDataBody[];
}

interface DashboardChartBody {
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
  card?: Record<string, unknown>;
  custom?: Record<string, unknown>;
  mermaid?: Record<string, unknown>;
}

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
]);

const ORDER_FIELDS = [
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
  { name: 'done', label: '是否完成', type: 'switch' },
  { name: 'due_date', label: '截止日期', type: 'date' },
  {
    name: 'tags',
    label: '标签',
    type: 'multiSelect',
    options: [
      { label: 'A', value: 'a' },
      { label: 'B', value: 'b' },
    ],
  },
];

/** 手算期望用的订单记录（可见 6 条 + 软删 1 条）：done=已完成 金额 600/数量 6；todo=待处理 金额 500/数量 9 */
const ORDER_RECORDS: Array<Record<string, unknown>> = [
  { title: 'Alpha', amount: 100, qty: 1, status: 'todo', done: false, due_date: '2026-01-10', tags: ['a'] },
  { title: 'Beta', amount: 200, qty: 2, status: 'done', done: true, due_date: '2026-01-10', tags: ['a', 'b'] },
  { title: 'Gamma', amount: 300, qty: 3, status: 'todo', done: true, due_date: '2026-02-15', tags: ['b'] },
  { title: 'Delta', amount: 400, qty: 4, status: 'done', done: false, due_date: '2026-02-15', tags: [] },
  { title: 'Epsilon', amount: 100, qty: 5, status: 'todo', done: false, due_date: '2026-03-01', tags: ['a'] },
  { title: 'Zeta', status: 'todo', done: false, due_date: '2026-03-01', tags: [] },
  { title: 'Deleted', amount: 9999, qty: 9, status: 'done', done: true, due_date: '2026-03-01', tags: ['a'] },
];

const MERMAID_DIAGRAM_TYPES = [
  'flowDiagram',
  'sequenceDiagram',
  'classDiagram',
  'stateDiagram',
  'quadrantDiagram',
  'mindmapDiagram',
  'timelineDiagram',
  'packetDiagram',
  'kanbanDiagram',
];

describe('看板增强（#37）：新图表类型、数据卡片、自定义图表与 Mermaid 的聚合/规范化/校验（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let formId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM sys_menu_button');
    await executeSql('DELETE FROM sys_button');
    await executeSql('DELETE FROM sys_menu WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM dashboard_def');

    const formRes = await withAuth(app.httpRequest().post('/api/forms')).send({ name: '订单', fields: ORDER_FIELDS });
    expect(formRes.status).toBe(200);
    formId = (formRes.body.data as { id: number }).id;
    let lastRecordId = 0;
    for (const record of ORDER_RECORDS) {
      const recordRes = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(record);
      expect(recordRes.status).toBe(200);
      lastRecordId = (recordRes.body.data as { id: number }).id;
    }
    expect((await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${lastRecordId}`))).status).toBe(200);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createDashboard(payload: Record<string, unknown>): Promise<{
    id: number;
    name: string;
    charts: DashboardChartBody[];
  }> {
    const res = await withAuth(app.httpRequest().post('/api/dashboards')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number; name: string; charts: DashboardChartBody[] };
  }

  async function previewChart(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/dashboards/preview')).send(payload);
  }

  async function previewOk(payload: Record<string, unknown>): Promise<DashboardChartDataBody> {
    const res = await previewChart(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DashboardChartDataBody;
  }

  async function dashboardData(dashboardId: number): Promise<DashboardDataBody> {
    const res = await withAuth(app.httpRequest().get(`/api/dashboards/${dashboardId}/data`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DashboardDataBody;
  }

  function dataChart(
    type: string,
    dimension: string | null,
    metric: [string, string?],
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const metricBody: Record<string, unknown> = { agg: metric[0] };
    if (metric[1] !== undefined) {
      metricBody.field = metric[1];
    }
    return { type, formId, dimension, metric: metricBody, ...extra };
  }

  test('新 ECharts 图表类型聚合：面积/横向条形/漏斗/仪表盘/雷达/散点沿用维度+指标+筛选规则', async () => {
    // 面积图 / 横向条形图 / 漏斗图：与柱状图共享分组聚合，type 原样回显
    const groupedRows = [
      { label: '已完成', value: 2 },
      { label: '待处理', value: 4 },
    ];
    expect(await previewOk(dataChart('area', 'status', ['count']))).toEqual({
      chartId: 'preview',
      type: 'area',
      value: null,
      rows: groupedRows,
    });
    const sumRows = [
      { label: '已完成', value: 600 },
      { label: '待处理', value: 500 },
    ];
    expect(await previewOk(dataChart('stripe', 'status', ['sum', 'amount']))).toEqual({
      chartId: 'preview',
      type: 'stripe',
      value: null,
      rows: sumRows,
    });
    expect(await previewOk(dataChart('funnel', 'done', ['count']))).toEqual({
      chartId: 'preview',
      type: 'funnel',
      value: null,
      rows: [
        { label: '否', value: 4 },
        { label: '是', value: 2 },
      ],
    });
    // 面积图带筛选（15 运算符共享）：仅待处理 → 1 组
    expect(
      await previewOk(
        dataChart('area', 'due_date', ['sum', 'amount'], {
          filters: [{ field: 'status', operator: 'in', value: ['todo'] }],
        }),
      ),
    ).toEqual({
      chartId: 'preview',
      type: 'area',
      value: null,
      rows: [
        { label: '2026-01-10', value: 100 },
        { label: '2026-02-15', value: 300 },
        { label: '2026-03-01', value: 100 },
      ],
    });

    // 仪表盘：单值（无维度）+ 筛选 + min/max 配置
    expect(await previewOk(dataChart('gauge', null, ['sum', 'amount'], { gauge: { min: 100, max: 1000 } }))).toEqual({
      chartId: 'preview',
      type: 'gauge',
      value: 1100,
      rows: [],
    });
    expect(
      await previewOk(
        dataChart('gauge', null, ['sum', 'amount'], {
          gauge: { min: 100, max: 1000 },
          filters: [{ field: 'done', operator: 'eq', value: true }],
        }),
      ),
    ).toMatchObject({ value: 500, rows: [] });
    // 仪表盘空集：sum 为 null、count 为 0
    expect(
      await previewOk(
        dataChart('gauge', null, ['sum', 'amount'], {
          filters: [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }],
        }),
      ),
    ).toMatchObject({ value: null });
    expect(
      await previewOk(
        dataChart('gauge', null, ['count'], { filters: [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }] }),
      ),
    ).toMatchObject({ value: 0 });

    // 雷达图：维度分组即各指标项，rows 与分组聚合一致
    expect(await previewOk(dataChart('radar', 'status', ['count'], { radar: { max: 10 } }))).toEqual({
      chartId: 'preview',
      type: 'radar',
      value: null,
      rows: groupedRows,
    });

    // 散点图：维度分组为点，y = metric，x = xMetric（同一筛选与维度下二次聚合合并）
    expect(
      await previewOk(dataChart('scatter', 'status', ['sum', 'amount'], { xMetric: { agg: 'sum', field: 'qty' } })),
    ).toEqual({
      chartId: 'preview',
      type: 'scatter',
      value: null,
      rows: [
        { label: '已完成', value: 600, x: 6 },
        { label: '待处理', value: 500, x: 9 },
      ],
    });
    // 散点图同样应用筛选：done=true → Beta(200,2) + Gamma(300,3)
    expect(
      await previewOk(
        dataChart('scatter', 'status', ['sum', 'amount'], {
          xMetric: { agg: 'sum', field: 'qty' },
          filters: [{ field: 'done', operator: 'eq', value: true }],
        }),
      ),
    ).toEqual({
      chartId: 'preview',
      type: 'scatter',
      value: null,
      rows: [
        { label: '已完成', value: 200, x: 2 },
        { label: '待处理', value: 300, x: 3 },
      ],
    });
    // 散点图：count 指标无需字段
    expect(await previewOk(dataChart('scatter', 'status', ['count'], { xMetric: { agg: 'count' } }))).toEqual({
      chartId: 'preview',
      type: 'scatter',
      value: null,
      rows: [
        { label: '已完成', value: 2, x: 2 },
        { label: '待处理', value: 4, x: 4 },
      ],
    });
  });

  test('数据卡片：最多 4 个指标，每个指标独立聚合/维度/筛选，预览与保存数据一致', async () => {
    const cardConfig = {
      description: '  订单概览说明  ',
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
        { label: '状态分布', agg: 'count', dimension: 'status' },
      ],
    };
    const expectedMetrics: DashboardCardMetricDataBody[] = [
      { label: '订单总数', value: 6, rows: [] },
      { label: '总金额', value: 1100, rows: [] },
      { label: '待处理金额', value: 500, rows: [] },
      {
        label: '状态分布',
        value: null,
        rows: [
          { label: '已完成', value: 2 },
          { label: '待处理', value: 4 },
        ],
      },
    ];
    expect(await previewOk({ type: 'card', formId, card: cardConfig })).toEqual({
      chartId: 'preview',
      type: 'card',
      value: null,
      rows: [],
      card: { metrics: expectedMetrics },
    });

    // 保存后规范化（去首尾空白、默认值补齐）并可回读计算
    const created = await createDashboard({
      name: '卡片看板',
      charts: [
        {
          id: 'card-1',
          type: 'card',
          title: '订单卡片',
          layout: { x: 0, y: 0, w: 4, h: 3 },
          formId,
          card: {
            description: '  订单概览说明  ',
            icon: ' 📊 ',
            unit: ' 元 ',
            metrics: [
              { label: ' 订单总数 ', agg: 'count' },
              { label: '总金额', agg: 'sum', field: 'amount' },
              {
                label: '待处理金额',
                agg: 'sum',
                field: 'amount',
                filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
              },
              { label: '状态分布', agg: 'count', dimension: 'status' },
            ],
          },
        },
      ],
    });
    expect(created.charts[0]).toEqual({
      id: 'card-1',
      type: 'card',
      title: '订单卡片',
      layout: { x: 0, y: 0, w: 4, h: 3 },
      formId,
      dimension: null,
      metric: null,
      filters: [],
      card: {
        description: '订单概览说明',
        icon: '📊',
        unit: '元',
        metrics: [
          { label: '订单总数', agg: 'count', field: null, dimension: null, filters: [] },
          { label: '总金额', agg: 'sum', field: 'amount', dimension: null, filters: [] },
          {
            label: '待处理金额',
            agg: 'sum',
            field: 'amount',
            dimension: null,
            filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
          },
          { label: '状态分布', agg: 'count', field: null, dimension: 'status', filters: [] },
        ],
      },
    });
    expect(await dashboardData(created.id)).toEqual({
      charts: [
        {
          chartId: 'card-1',
          type: 'card',
          value: null,
          rows: [],
          card: { metrics: expectedMetrics },
        },
      ],
    });

    // 空集与默认值：缺省 description/icon/unit/label 规范化为空串；求和空集 null、计数空集 0、分组空集 []
    expect(
      await previewOk({
        type: 'card',
        formId,
        card: {
          metrics: [
            { agg: 'sum', field: 'amount', filters: [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }] },
            { agg: 'count', filters: [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }] },
            { agg: 'count', dimension: 'status', filters: [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }] },
          ],
        },
      }),
    ).toEqual({
      chartId: 'preview',
      type: 'card',
      value: null,
      rows: [],
      card: {
        metrics: [
          { label: '', value: null, rows: [] },
          { label: '', value: 0, rows: [] },
          { label: '', value: null, rows: [] },
        ],
      },
    });
  });

  test('自定义图表与 Mermaid（9 种）：不依赖表单聚合，配置规范化、静态空数据与 9 种图表类型保存回读', async () => {
    const option = {
      tooltip: {},
      xAxis: { type: 'category', data: ['A', 'B', 'C'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [5, 8, 3] }],
    };
    expect(await previewOk({ type: 'custom', custom: { option } })).toEqual({
      chartId: 'preview',
      type: 'custom',
      value: null,
      rows: [],
    });

    // Mermaid 9 种图表种类均可预览，静态数据为空结果
    for (const diagramType of MERMAID_DIAGRAM_TYPES) {
      expect(
        await previewOk({
          type: 'mermaid',
          mermaid: { diagramType, source: 'flowchart TD\n  A --> B' },
        }),
        diagramType,
      ).toEqual({ chartId: 'preview', type: 'mermaid', value: null, rows: [] });
    }

    // 保存：custom + mermaid（主题缺省 auto、安全关键配置键被剔除、源码去首尾空白）+ 9 种全部落库
    const mermaidCharts = MERMAID_DIAGRAM_TYPES.map((diagramType, index) => ({
      id: `mm-${diagramType}`,
      type: 'mermaid',
      title: diagramType,
      layout: { x: 0, y: index * 4, w: 6, h: 4 },
      mermaid: {
        diagramType,
        source: `  flowchart TD\n  A${index} --> B  `,
        ...(index === 0
          ? {
              config: {
                fontFamily: 'monospace',
                securityLevel: 'loose',
                startOnLoad: true,
                suppressErrorRendering: false,
                theme: 'dark',
              },
            }
          : {}),
      },
    }));
    const created = await createDashboard({
      name: '静态图表看板',
      charts: [
        {
          id: 'custom-1',
          type: 'custom',
          title: '自定义图',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          custom: { option },
        },
        ...mermaidCharts,
      ],
    });
    expect(created.charts[0]).toEqual({
      id: 'custom-1',
      type: 'custom',
      title: '自定义图',
      layout: { x: 0, y: 0, w: 6, h: 4 },
      formId: null,
      dimension: null,
      metric: null,
      filters: [],
      custom: { option },
    });
    expect(created.charts).toHaveLength(1 + MERMAID_DIAGRAM_TYPES.length);
    for (let index = 0; index < MERMAID_DIAGRAM_TYPES.length; index += 1) {
      const diagramType = MERMAID_DIAGRAM_TYPES[index];
      const saved = created.charts[index + 1];
      expect(saved, diagramType).toEqual({
        id: `mm-${diagramType}`,
        type: 'mermaid',
        title: diagramType,
        layout: { x: 0, y: index * 4, w: 6, h: 4 },
        formId: null,
        dimension: null,
        metric: null,
        filters: [],
        mermaid: {
          diagramType,
          source: `flowchart TD\n  A${index} --> B`,
          theme: 'auto',
          config: index === 0 ? { fontFamily: 'monospace' } : {},
        },
      });
    }
    // 显式主题主题白名单
    expect(
      await previewOk({
        type: 'mermaid',
        mermaid: { diagramType: 'sequenceDiagram', source: 'sequenceDiagram\n  A->>B: hi', theme: 'forest' },
      }),
    ).toMatchObject({ type: 'mermaid', value: null, rows: [] });
    const themed = await createDashboard({
      name: '主题图看板',
      charts: [
        {
          id: 'mm-theme',
          type: 'mermaid',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          mermaid: { diagramType: 'sequenceDiagram', source: 'sequenceDiagram\n  A->>B: hi', theme: 'dark' },
        },
      ],
    });
    expect(themed.charts[0].mermaid).toMatchObject({ theme: 'dark', config: {} });

    // 静态图表数据接口按顺序返回空结果（无需表单聚合，即使表单后续被软删也可读）
    const data = await dashboardData(created.id);
    expect(data.charts.map((item) => item.chartId)).toEqual(created.charts.map((item) => item.id));
    expect(data.charts[0]).toEqual({ chartId: 'custom-1', type: 'custom', value: null, rows: [] });
    for (const item of data.charts.slice(1)) {
      expect(item).toEqual({ chartId: item.chartId, type: 'mermaid', value: null, rows: [] });
    }
  });

  test('扩展 schema 校验：样式/仪表盘范围/雷达上限/散点第二指标/卡片指标/Mermaid 与自定义配置非法均 400', async () => {
    const barBase = { type: 'bar', formId, dimension: 'status', metric: { agg: 'count' } };
    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      // 图表类型白名单
      { payload: { type: 'heatmap', formId, metric: { agg: 'count' } }, message: '不支持的图表类型「heatmap」' },
      // 需要维度的新图表
      { payload: { type: 'area', formId, metric: { agg: 'count' } }, message: '「面积图」需要选择维度字段' },
      { payload: { type: 'stripe', formId, metric: { agg: 'count' } }, message: '「横向条形图」需要选择维度字段' },
      { payload: { type: 'funnel', formId, metric: { agg: 'count' } }, message: '「漏斗图」需要选择维度字段' },
      { payload: { type: 'radar', formId, metric: { agg: 'count' } }, message: '「雷达图」需要选择维度字段' },
      { payload: { type: 'scatter', formId, metric: { agg: 'count' } }, message: '「散点图」需要选择维度字段' },
      {
        payload: { type: 'scatter', formId, dimension: 'status', metric: { agg: 'count' } },
        message: '「散点图」需要配置第二个指标',
      },
      {
        payload: {
          type: 'scatter',
          formId,
          dimension: 'status',
          metric: { agg: 'count' },
          xMetric: { agg: 'sum', field: 'title' },
        },
        message: '字段「标题」不是数值字段，不支持聚合「求和」',
      },
      {
        payload: {
          type: 'scatter',
          formId,
          dimension: 'status',
          metric: { agg: 'count' },
          xMetric: { agg: 'count', field: 'amount' },
        },
        message: '「计数」指标不能指定字段',
      },
      // 仪表盘：无维度、min/max 校验
      {
        payload: { type: 'gauge', formId, dimension: 'status', metric: { agg: 'count' } },
        message: '「仪表盘」不支持维度字段',
      },
      {
        payload: { type: 'gauge', formId, dimension: null, metric: { agg: 'count' }, gauge: { min: 10, max: 5 } },
        message: '仪表盘最大值必须大于最小值',
      },
      {
        payload: { type: 'gauge', formId, dimension: null, metric: { agg: 'count' }, gauge: { min: 'a', max: 10 } },
        message: '仪表盘最小值必须是数字',
      },
      {
        payload: { type: 'gauge', formId, dimension: null, metric: { agg: 'count' }, gauge: { min: 0, max: 'x' } },
        message: '仪表盘最大值必须是数字',
      },
      // 雷达图 max
      {
        payload: { type: 'radar', formId, dimension: 'status', metric: { agg: 'count' }, radar: { max: 0 } },
        message: '雷达图最大值必须是正数',
      },
      {
        payload: { type: 'radar', formId, dimension: 'status', metric: { agg: 'count' }, radar: { max: '10' } },
        message: '雷达图最大值必须是正数',
      },
      // 样式配置（仅数据驱动 ECharts 图表）：布尔严格校验，缺省补齐默认值
      {
        payload: { ...barBase, style: { showLabel: 'yes' } },
        message: '图表样式项「showLabel」必须是布尔值',
      },
      { payload: { ...barBase, style: 'oops' }, message: '图表样式配置错误' },
      // 数据卡片：指标数量/字段/标签/说明/图标/单位/top-level 字段
      { payload: { type: 'card', formId }, message: '请配置数据卡片指标' },
      { payload: { type: 'card', formId, card: {} }, message: '请配置数据卡片指标' },
      { payload: { type: 'card', formId, card: { metrics: [] } }, message: '请配置数据卡片指标' },
      { payload: { type: 'card', formId, card: { metrics: 'oops' } }, message: '数据卡片指标格式错误' },
      {
        payload: {
          type: 'card',
          formId,
          card: { metrics: [{ agg: 'count' }, { agg: 'count' }, { agg: 'count' }, { agg: 'count' }, { agg: 'count' }] },
        },
        message: '数据卡片最多配置 4 个指标',
      },
      {
        payload: { type: 'card', formId, card: { metrics: [{}] } },
        message: '请选择指标统计方式',
      },
      {
        payload: { type: 'card', formId, card: { metrics: [{ agg: 'sum', field: 'title' }] } },
        message: '字段「标题」不是数值字段，不支持聚合「求和」',
      },
      {
        payload: { type: 'card', formId, card: { metrics: [{ agg: 'count', dimension: 'ghost' }] } },
        message: '维度字段「ghost」不存在',
      },
      {
        payload: { type: 'card', formId, card: { metrics: [{ agg: 'count', dimension: 'tags' }] } },
        message: '字段「标签」不支持作为维度',
      },
      {
        payload: {
          type: 'card',
          formId,
          card: { metrics: [{ agg: 'count', filters: [{ field: 'ghost', operator: 'eq', value: 1 }] }] },
        },
        message: '不支持的筛选字段「ghost」',
      },
      {
        payload: { type: 'card', formId, card: { metrics: [{ label: 'x'.repeat(33), agg: 'count' }] } },
        message: '指标名称不能超过 32 个字符',
      },
      {
        payload: { type: 'card', formId, card: { description: 'x'.repeat(201), metrics: [{ agg: 'count' }] } },
        message: '卡片说明不能超过 200 个字符',
      },
      {
        payload: { type: 'card', formId, card: { description: 1, metrics: [{ agg: 'count' }] } },
        message: '卡片说明必须是字符串',
      },
      {
        payload: { type: 'card', formId, card: { icon: 'x'.repeat(65), metrics: [{ agg: 'count' }] } },
        message: '卡片图标不能超过 64 个字符',
      },
      {
        payload: { type: 'card', formId, card: { unit: 'x'.repeat(17), metrics: [{ agg: 'count' }] } },
        message: '卡片单位不能超过 16 个字符',
      },
      {
        payload: { type: 'card', formId, dimension: 'status', card: { metrics: [{ agg: 'count' }] } },
        message: '「数据卡片」不支持维度字段',
      },
      {
        payload: { type: 'card', formId, metric: { agg: 'count' }, card: { metrics: [{ agg: 'count' }] } },
        message: '「数据卡片」不支持指标配置',
      },
      {
        payload: {
          type: 'card',
          formId,
          filters: [{ field: 'title', operator: 'eq', value: 'a' }],
          card: { metrics: [{ agg: 'count' }] },
        },
        message: '「数据卡片」不支持筛选条件',
      },
      // 自定义图表
      { payload: { type: 'custom' }, message: '请配置自定义图表 option' },
      { payload: { type: 'custom', custom: {} }, message: '请配置自定义图表 option' },
      { payload: { type: 'custom', custom: { option: 'oops' } }, message: '自定义图表 option 必须是 JSON 对象' },
      { payload: { type: 'custom', custom: { option: {} } }, message: '自定义图表 option 不能为空' },
      {
        payload: { type: 'custom', custom: { option: { series: 'x'.repeat(20001) } } },
        message: '自定义图表 option 不能超过 20000 个字符',
      },
      {
        // #65：自定义图表支持绑定单数据源表单，但必须同时勾选数据源字段白名单
        payload: { type: 'custom', custom: { option: { series: [] } }, formId },
        message: '请选择自定义图表的数据源字段',
      },
      {
        payload: { type: 'custom', custom: { option: { series: [] } }, dimension: 'status' },
        message: '「自定义图表」不支持维度字段',
      },
      {
        payload: { type: 'custom', custom: { option: { series: [] } }, metric: { agg: 'count' } },
        message: '「自定义图表」不支持指标配置',
      },
      {
        payload: {
          type: 'custom',
          custom: { option: { series: [] } },
          filters: [{ field: 'title', operator: 'eq', value: 'a' }],
        },
        message: '「自定义图表」配置筛选条件前请先选择数据源表单',
      },
      // Mermaid
      { payload: { type: 'mermaid' }, message: '请配置 Mermaid 图表' },
      {
        payload: { type: 'mermaid', mermaid: { source: 'flowchart TD\n A-->B' } },
        message: '请选择 Mermaid 图表类型',
      },
      {
        payload: { type: 'mermaid', mermaid: { diagramType: 'pie', source: 'pie' } },
        message: '不支持的 Mermaid 图表类型「pie」',
      },
      {
        payload: { type: 'mermaid', mermaid: { diagramType: 'flowDiagram', source: '   ' } },
        message: 'Mermaid 图表的源码不能为空',
      },
      {
        payload: { type: 'mermaid', mermaid: { diagramType: 'flowDiagram', source: 123 } },
        message: 'Mermaid 图表的源码必须为字符串',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n'.padEnd(20001, 'A') },
        },
        message: 'Mermaid 图表的源码不能超过 20000 个字符',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n A-->B', theme: 'neon' },
        },
        message: '不支持的 Mermaid 主题「neon」',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n A-->B', config: 'oops' },
        },
        message: 'Mermaid 图表的配置必须为 JSON 对象',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: {
            diagramType: 'flowDiagram',
            source: 'flowchart TD\n A-->B',
            config: { fontFamily: 'x'.repeat(4001) },
          },
        },
        message: 'Mermaid 图表的配置不能超过 4000 个字符',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n A-->B' },
          formId,
        },
        message: '「Mermaid 图表」不支持数据源表单',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n A-->B' },
          dimension: 'status',
        },
        message: '「Mermaid 图表」不支持维度字段',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n A-->B' },
          metric: { agg: 'count' },
        },
        message: '「Mermaid 图表」不支持指标配置',
      },
      {
        payload: {
          type: 'mermaid',
          mermaid: { diagramType: 'flowDiagram', source: 'flowchart TD\n A-->B' },
          filters: [{ field: 'title', operator: 'eq', value: 'a' }],
        },
        message: '「Mermaid 图表」不支持筛选条件',
      },
    ];

    for (const item of cases) {
      const res = await previewChart(item.payload);
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.code, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
    }
    // 合法仪表盘配置（min/max 生效）
    expect(
      await previewOk({ type: 'gauge', formId, dimension: null, metric: { agg: 'count' }, gauge: { min: 0, max: 10 } }),
    ).toMatchObject({ type: 'gauge', value: 6, rows: [] });

    // 保存路径同样拒绝（以新图表类型缺维度、散点缺第二指标、卡片超限与静态图表带表单为例）
    for (const item of cases.slice(0, 8)) {
      const res = await withAuth(app.httpRequest().post('/api/dashboards')).send({
        name: '非法看板',
        charts: [{ ...item.payload, layout: { x: 0, y: 0, w: 6, h: 4 } }],
      });
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
    }

    // 样式规范化：只给部分键时其余补默认值；旧图表不传 style 时不写入 style 字段
    const styled = await createDashboard({
      name: '样式看板',
      charts: [
        { ...barBase, id: 'styled', style: { showLegend: false, showLabel: true } },
        { ...barBase, id: 'plain' },
      ],
    });
    expect(styled.charts[0].style).toEqual({ showLegend: false, showLabel: true, smooth: true, doughnut: true });
    expect('style' in styled.charts[1]).toBe(false);
    // 仪表盘/雷达缺省配置补齐
    const defaults = await createDashboard({
      name: '默认配置看板',
      charts: [
        {
          id: 'g',
          type: 'gauge',
          formId,
          dimension: null,
          metric: { agg: 'count' },
          layout: { x: 0, y: 0, w: 4, h: 3 },
        },
        {
          id: 'r',
          type: 'radar',
          formId,
          dimension: 'status',
          metric: { agg: 'count' },
          layout: { x: 4, y: 0, w: 6, h: 4 },
        },
      ],
    });
    expect(defaults.charts[0].gauge).toEqual({ min: 0, max: 100 });
    expect(defaults.charts[1].radar).toEqual({ max: null });
  });

  test('查询时按最新表单元数据重新校验：卡片指标字段/散点第二指标字段被隐藏后请求被拒', async () => {
    const card = await createDashboard({
      name: '卡片校验看板',
      charts: [
        {
          id: 'card-qty',
          type: 'card',
          layout: { x: 0, y: 0, w: 4, h: 3 },
          formId,
          card: { metrics: [{ label: '总数量', agg: 'sum', field: 'qty' }] },
        },
      ],
    });
    const scatter = await createDashboard({
      name: '散点校验看板',
      charts: [
        {
          id: 'scatter-1',
          type: 'scatter',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId,
          dimension: 'status',
          metric: { agg: 'sum', field: 'amount' },
          xMetric: { agg: 'sum', field: 'qty' },
        },
      ],
    });
    expect((await dashboardData(card.id)).charts[0].card?.metrics[0]).toMatchObject({ value: 15 });
    expect((await dashboardData(scatter.id)).charts[0].rows).toEqual([
      { label: '已完成', value: 600, x: 6 },
      { label: '待处理', value: 500, x: 9 },
    ]);

    const hiddenFields = ORDER_FIELDS.map((field) => (field.name === 'qty' ? { ...field, hidden: true } : field));
    expect((await withAuth(app.httpRequest().put(`/api/forms/${formId}`)).send({ fields: hiddenFields })).status).toBe(
      200,
    );

    const cardAfter = await withAuth(app.httpRequest().get(`/api/dashboards/${card.id}/data`));
    expect(cardAfter.status).toBe(400);
    expect(cardAfter.body.message).toContain('指标字段「数量」已隐藏');
    const scatterAfter = await withAuth(app.httpRequest().get(`/api/dashboards/${scatter.id}/data`));
    expect(scatterAfter.status).toBe(400);
    expect(scatterAfter.body.message).toContain('指标字段「数量」已隐藏');
  });

  test('混合新旧图表保存后数据接口按图表顺序返回；旧图表（无 style）兼容原行为', async () => {
    const created = await createDashboard({
      name: '混合看板',
      charts: [
        { id: 'old-metric', type: 'metric', formId, metric: { agg: 'count' }, layout: { x: 0, y: 0, w: 4, h: 3 } },
        {
          id: 'new-area',
          type: 'area',
          formId,
          dimension: 'status',
          metric: { agg: 'sum', field: 'amount' },
          filters: [{ field: 'done', operator: 'eq', value: true }],
          layout: { x: 4, y: 0, w: 6, h: 4 },
        },
        {
          id: 'new-gauge',
          type: 'gauge',
          formId,
          dimension: null,
          metric: { agg: 'max', field: 'amount' },
          gauge: { min: 0, max: 1000 },
          layout: { x: 0, y: 4, w: 4, h: 3 },
        },
        {
          id: 'new-scatter',
          type: 'scatter',
          formId,
          dimension: 'due_date',
          metric: { agg: 'count' },
          xMetric: { agg: 'sum', field: 'amount' },
          layout: { x: 4, y: 4, w: 6, h: 4 },
        },
        {
          id: 'new-card',
          type: 'card',
          formId,
          card: { metrics: [{ label: '总数', agg: 'count' }] },
          layout: { x: 0, y: 8, w: 4, h: 3 },
        },
      ],
    });
    expect(await dashboardData(created.id)).toEqual({
      charts: [
        { chartId: 'old-metric', type: 'metric', value: 6, rows: [] },
        {
          chartId: 'new-area',
          type: 'area',
          value: null,
          rows: [
            { label: '已完成', value: 200 },
            { label: '待处理', value: 300 },
          ],
        },
        { chartId: 'new-gauge', type: 'gauge', value: 400, rows: [] },
        {
          chartId: 'new-scatter',
          type: 'scatter',
          value: null,
          rows: [
            { label: '2026-01-10', value: 2, x: 300 },
            { label: '2026-02-15', value: 2, x: 700 },
            { label: '2026-03-01', value: 2, x: 100 },
          ],
        },
        {
          chartId: 'new-card',
          type: 'card',
          value: null,
          rows: [],
          card: { metrics: [{ label: '总数', value: 6, rows: [] }] },
        },
      ],
    });
  });
});
