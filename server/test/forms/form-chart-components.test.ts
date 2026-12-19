import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface LayoutNodeBody {
  type: string;
  [key: string]: unknown;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  layout: LayoutNodeBody[];
  fields: Array<{ name: string; type: string }>;
}

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
]);

async function dropBusinessTables(): Promise<void> {
  const tables = await queryRows<Record<string, string>>('SHOW TABLES');
  for (const row of tables) {
    const name = String(Object.values(row)[0]);
    if (!METADATA_TABLES.has(name)) {
      await queryRows(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
    }
  }
}

describe('图表组件（ECharts 10 种与 Mermaid 9 种）布局节点（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await dropBusinessTables();
    await resetOrgFixtures();
    await queryRows('DELETE FROM form_def');
    await queryRows('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  async function createFormOk(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await createForm(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  function recordRequest(method: 'post' | 'put', url: string) {
    return withAuth(app.httpRequest()[method](url)).set('X-Menu-Id', '1');
  }

  test('10 种 ECharts 布局节点：配置规范化保存、重开回显、默认值补齐且不建业务列', async () => {
    const chartNodes: LayoutNodeBody[] = [
      {
        type: 'chart',
        chartType: 'line',
        title: '访问趋势',
        height: 320,
        data: {
          categories: ['周一', '周二', '周三'],
          series: [{ name: '访问量', data: [120, 200, 150] }],
        },
      },
      {
        type: 'chart',
        chartType: 'area',
        title: '面积图',
        showLabel: true,
        data: {
          categories: ['一月', '二月'],
          series: [{ data: [10, 20] }],
        },
      },
      {
        type: 'chart',
        chartType: 'bar',
        title: '柱状图',
        showLegend: false,
        data: {
          categories: ['A', 'B'],
          series: [{ name: '销量', data: [3, 5] }],
        },
      },
      {
        type: 'chart',
        chartType: 'stripe',
        title: '条形图',
        data: {
          categories: ['甲', '乙'],
          series: [{ name: '数量', data: [8, 6] }],
        },
      },
      {
        type: 'chart',
        chartType: 'pie',
        title: '饼图',
        doughnut: true,
        data: {
          items: [
            { name: '搜索', value: 1048 },
            { name: '直达', value: 735 },
          ],
        },
      },
      {
        type: 'chart',
        chartType: 'funnel',
        title: '漏斗图',
        showLabel: true,
        data: {
          items: [
            { name: '访问', value: 100 },
            { name: '下单', value: 30 },
          ],
        },
      },
      {
        type: 'chart',
        chartType: 'gauge',
        title: '仪表盘',
        data: { value: 72, name: '完成率', max: 100 },
      },
      {
        type: 'chart',
        chartType: 'radar',
        title: '雷达图',
        data: {
          indicators: [
            { name: '质量', max: 100 },
            { name: '效率', max: 100 },
          ],
          series: [{ name: '本季度', data: [85, 90] }],
        },
      },
      {
        type: 'chart',
        chartType: 'scatter',
        title: '散点图',
        data: {
          series: [
            { name: '样本', data: [[10, 25], [20, 42]] },
          ],
        },
      },
      {
        type: 'chart',
        chartType: 'custom',
        title: '自定义图表',
        data: {
          option: {
            tooltip: { trigger: 'axis' },
            xAxis: { type: 'category', data: ['A', 'B'] },
            yAxis: { type: 'value' },
            series: [{ type: 'bar', data: [5, 20] }],
          },
        },
      },
      {
        type: 'chart',
        chartType: 'line',
        title: '空数据图',
        data: { categories: [], series: [] },
      },
    ];

    const form = await createFormOk({
      name: '图表单',
      tableName: 'e2e_chart_form',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      layout: [{ type: 'field', name: 'title' }, ...chartNodes],
    });

    // 默认值补齐 + 规范化
    expect(form.layout[1]).toEqual({
      type: 'chart',
      chartType: 'line',
      title: '访问趋势',
      height: 320,
      showLegend: true,
      showLabel: false,
      smooth: true,
      doughnut: false,
      data: {
        categories: ['周一', '周二', '周三'],
        series: [{ name: '访问量', data: [120, 200, 150] }],
      },
    });
    expect(form.layout[2]).toMatchObject({
      type: 'chart',
      chartType: 'area',
      title: '面积图',
      height: 300,
      showLegend: true,
      showLabel: true,
      smooth: true,
      doughnut: false,
      data: { categories: ['一月', '二月'], series: [{ name: '系列1', data: [10, 20] }] },
    });
    expect(form.layout[3]).toMatchObject({ chartType: 'bar', showLegend: false });
    expect(form.layout[4]).toMatchObject({
      chartType: 'stripe',
      data: { categories: ['甲', '乙'], series: [{ name: '数量', data: [8, 6] }] },
    });
    expect(form.layout[5]).toMatchObject({
      chartType: 'pie',
      doughnut: true,
      data: { items: [{ name: '搜索', value: 1048 }, { name: '直达', value: 735 }] },
    });
    expect(form.layout[6]).toMatchObject({ chartType: 'funnel', showLabel: true });
    expect(form.layout[7]).toMatchObject({
      chartType: 'gauge',
      data: { value: 72, name: '完成率', max: 100 },
    });
    expect(form.layout[8]).toMatchObject({
      chartType: 'radar',
      data: {
        indicators: [{ name: '质量', max: 100 }, { name: '效率', max: 100 }],
        series: [{ name: '本季度', data: [85, 90] }],
      },
    });
    expect(form.layout[9]).toMatchObject({
      chartType: 'scatter',
      data: { series: [{ name: '样本', data: [[10, 25], [20, 42]] }] },
    });
    expect(form.layout[10]).toMatchObject({
      chartType: 'custom',
      data: {
        option: {
          xAxis: { type: 'category', data: ['A', 'B'] },
          series: [{ type: 'bar', data: [5, 20] }],
        },
      },
    });
    expect(form.layout[11]).toMatchObject({
      chartType: 'line',
      title: '空数据图',
      data: { categories: [], series: [] },
    });
    expect(form.layout.map((node) => node.type)).toEqual([
      'field',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
      'chart',
    ]);

    // 重开回显：GET /api/forms/:id 读取到同样的规范化布局
    const reopened = await getForm(form.id);
    expect(reopened.layout).toEqual(form.layout);

    // 不建业务列：业务表仅含 title 与系统列
    const columns = await queryRows<Record<string, string>>('SHOW COLUMNS FROM `e2e_chart_form`');
    const columnNames = columns.map((column) => String(column.Field));
    expect(columnNames).toContain('title');
    expect(columnNames.filter((name) => !name.startsWith('flow_') && name !== 'is_deleted')).toEqual(
      expect.arrayContaining(['id', 'created_by', 'created_at', 'updated_by', 'updated_at', 'title']),
    );
    expect(columnNames.length).toBeLessThanOrEqual(10);

    // 图表节点不参与记录写入：只提交字段值即可新增
    const created = await recordRequest('post', `/api/forms/${form.id}/records`).send({ title: '图表记录' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
  });

  test('图表配置结构校验：非法类型/高度/数据/自定义 option 均 400 拒绝', async () => {
    const base = {
      name: '图表校验单',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
    };
    const withChart = (node: Record<string, unknown>) => ({
      ...base,
      layout: [{ type: 'field', name: 'title' }, { type: 'chart', ...node }],
    });
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['chartType', { chartType: 'heatmap', data: { categories: [], series: [] } }, '不支持的图表类型'],
      [
        'height-low',
        { chartType: 'line', height: 50, data: { categories: ['A'], series: [{ name: 's', data: [1] }] } },
        '高度',
      ],
      [
        'height-type',
        { chartType: 'line', height: '300', data: { categories: ['A'], series: [{ name: 's', data: [1] }] } },
        '高度',
      ],
      ['data-missing', { chartType: 'line' }, '数据配置'],
      ['data-scalar', { chartType: 'bar', data: 'not-object' }, '数据配置'],
      [
        'categories-not-array',
        { chartType: 'line', data: { categories: 'A', series: [{ name: 's', data: [1] }] } },
        'categories',
      ],
      [
        'series-not-array',
        { chartType: 'bar', data: { categories: ['A'], series: 'x' } },
        'series',
      ],
      [
        'series-data-not-number',
        { chartType: 'bar', data: { categories: ['A'], series: [{ name: 's', data: ['x'] }] } },
        'data',
      ],
      ['pie-items-not-array', { chartType: 'pie', data: { items: 'x' } }, 'items'],
      ['pie-item-value', { chartType: 'pie', data: { items: [{ name: 'A', value: 'x' }] } }, 'value'],
      ['gauge-value', { chartType: 'gauge', data: { value: 'x' } }, 'value'],
      ['gauge-max', { chartType: 'gauge', data: { value: 10, max: 0 } }, 'max'],
      ['radar-indicators', { chartType: 'radar', data: { indicators: 'x', series: [] } }, 'indicators'],
      ['scatter-points', { chartType: 'scatter', data: { series: [{ name: 's', data: [[1]] }] } }, 'data'],
      ['custom-option-missing', { chartType: 'custom', data: {} }, 'option'],
      ['custom-option-array', { chartType: 'custom', data: { option: [] } }, 'option'],
      [
        'custom-option-oversized',
        { chartType: 'custom', data: { option: { series: [{ type: 'bar', data: Array.from({ length: 5000 }, () => 12345) }] } } },
        '不能超过',
      ],
      [
        'custom-option-proto',
        {
          chartType: 'custom',
          data: { option: JSON.parse('{"prototype":{"polluted":true},"series":[]}') },
        },
        '属性',
      ],
      ['title-type', { chartType: 'line', title: 123, data: { categories: [], series: [] } }, '标题'],
      ['showLegend-type', { chartType: 'line', showLegend: 'yes', data: { categories: [], series: [] } }, '图例'],
    ];
    for (const [label, node, message] of badCases) {
      const res = await createForm(withChart(node));
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }

    // 合法最小配置（省略标题/高度等使用默认值；gauge 缺省 value 视为空数据）
    const ok = await createFormOk(
      withChart({ chartType: 'gauge', title: '进度', data: {} }),
    );
    expect(ok.layout[1]).toMatchObject({
      type: 'chart',
      chartType: 'gauge',
      title: '进度',
      height: 300,
      data: { value: null, name: '', max: 100 },
    });
  });
});
