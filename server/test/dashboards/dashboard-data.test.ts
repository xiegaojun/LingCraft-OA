import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface DashboardChartDataBody {
  chartId: string;
  type: string;
  value: number | null;
  rows: Array<{ label: string; value: number | null }>;
}

interface DashboardDataBody {
  charts: DashboardChartDataBody[];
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

/** 手算期望用的订单记录（可见 6 条 + 软删 1 条） */
const ORDER_RECORDS: Array<Record<string, unknown>> = [
  { title: 'Alpha', amount: 100, qty: 1, status: 'todo', done: false, due_date: '2026-01-10', tags: ['a'] },
  { title: 'Beta', amount: 200, qty: 2, status: 'done', done: true, due_date: '2026-01-10', tags: ['a', 'b'] },
  { title: 'Gamma', amount: 300, qty: 3, status: 'todo', done: true, due_date: '2026-02-15', tags: ['b'] },
  { title: 'Delta', amount: 400, qty: 4, status: 'done', done: false, due_date: '2026-02-15', tags: [] },
  { title: 'Epsilon', amount: 100, qty: 5, status: 'todo', done: false, due_date: '2026-03-01', tags: ['a'] },
  // 缺省 amount/qty：聚合时被 SUM/AVG/MAX/MIN 忽略，但 COUNT(*) 计入
  { title: 'Zeta', status: 'todo', done: false, due_date: '2026-03-01', tags: [] },
  { title: 'Deleted', amount: 9999, qty: 9, status: 'done', done: true, due_date: '2026-03-01', tags: ['a'] },
];

describe('看板聚合数据 API：维度 + 指标 + 筛选的正确性、白名单校验与 SQL 安全（Seam A）', () => {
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

    // 夹具：订单表单 + 7 条记录（最后一条软删）
    const formRes = await withAuth(app.httpRequest().post('/api/forms')).send({ name: '订单', fields: ORDER_FIELDS });
    expect(formRes.status).toBe(200);
    formId = (formRes.body.data as { id: number }).id;
    let lastRecordId = 0;
    for (const record of ORDER_RECORDS) {
      const recordRes = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(record);
      expect(recordRes.status).toBe(200);
      lastRecordId = (recordRes.body.data as { id: number }).id;
    }
    const deleteRes = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${lastRecordId}`));
    expect(deleteRes.status).toBe(200);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createDashboard(payload: Record<string, unknown>): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/dashboards')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function previewChart(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/dashboards/preview')).send(payload);
  }

  async function previewOk(payload: Record<string, unknown>): Promise<DashboardChartDataBody> {
    const res = await previewChart(payload);
    expect(res.status, JSON.stringify(payload)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DashboardChartDataBody;
  }

  async function dashboardData(dashboardId: number): Promise<DashboardDataBody> {
    const res = await withAuth(app.httpRequest().get(`/api/dashboards/${dashboardId}/data`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DashboardDataBody;
  }

  /** 构造单图表请求体：dimension 省略表示无维度；metric 为 [agg, field?] */
  function chart(
    type: string,
    dimension: string | null,
    metric: [string, string?],
    filters: Array<Record<string, unknown>> = [],
  ): Record<string, unknown> {
    const metricBody: Record<string, unknown> = { agg: metric[0] };
    if (metric[1] !== undefined) {
      metricBody.field = metric[1];
    }
    return { type, formId, dimension, metric: metricBody, filters };
  }

  test('指标卡（无维度）：count/sum/avg/max/min 返回单值，软删记录不计入，空集语义正确', async () => {
    const expected: Array<{ metric: [string, string?]; value: number | null }> = [
      { metric: ['count'], value: 6 },
      { metric: ['sum', 'amount'], value: 1100 },
      { metric: ['avg', 'amount'], value: 220 },
      { metric: ['max', 'amount'], value: 400 },
      { metric: ['min', 'amount'], value: 100 },
      { metric: ['sum', 'qty'], value: 15 },
      { metric: ['avg', 'qty'], value: 3 },
      { metric: ['max', 'qty'], value: 5 },
      { metric: ['min', 'qty'], value: 1 },
    ];
    for (const item of expected) {
      const data = await previewOk(chart('metric', null, item.metric));
      expect(data, JSON.stringify(item.metric)).toEqual({
        chartId: 'preview',
        type: 'metric',
        value: item.value,
        rows: [],
      });
    }

    // 空结果集：count = 0；sum/avg/max/min = null
    const emptyFilter = [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }];
    expect(await previewOk(chart('metric', null, ['count'], emptyFilter))).toMatchObject({ value: 0, rows: [] });
    for (const metric of [
      ['sum', 'amount'],
      ['avg', 'amount'],
      ['max', 'amount'],
      ['min', 'amount'],
    ] as Array<[string, string]>) {
      expect((await previewOk(chart('metric', null, metric, emptyFilter))).value, metric.join(':')).toBeNull();
    }

    // 指标卡（无维度）带筛选：仅统计「待处理」
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'status', operator: 'eq', value: 'todo' }])),
    ).toMatchObject({
      value: 4,
      rows: [],
    });
    expect(
      await previewOk(chart('metric', null, ['sum', 'amount'], [{ field: 'status', operator: 'eq', value: 'todo' }])),
    ).toMatchObject({ value: 500, rows: [] });
  });

  test('按维度分组：选项字段显示选项标签、日期/开关维度规范化标签，按维度升序返回', async () => {
    // 选项字段：按存储值升序（done < todo），标签取选项文本
    expect(await previewOk(chart('bar', 'status', ['count']))).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [
        { label: '已完成', value: 2 },
        { label: '待处理', value: 4 },
      ],
    });
    expect(await previewOk(chart('bar', 'status', ['sum', 'amount']))).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [
        { label: '已完成', value: 600 },
        { label: '待处理', value: 500 },
      ],
    });
    // AVG 忽略 NULL（todo 组非空 amount 为 100/300/100）
    const avgByStatus = await previewOk(chart('bar', 'status', ['avg', 'amount']));
    expect(avgByStatus.rows.map((row) => row.label)).toEqual(['已完成', '待处理']);
    expect(avgByStatus.rows[0].value).toBe(300);
    expect(avgByStatus.rows[1].value).toBeCloseTo(500 / 3, 2);
    expect(await previewOk(chart('bar', 'status', ['max', 'amount']))).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [
        { label: '已完成', value: 400 },
        { label: '待处理', value: 300 },
      ],
    });
    expect(await previewOk(chart('bar', 'status', ['min', 'amount']))).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [
        { label: '已完成', value: 200 },
        { label: '待处理', value: 100 },
      ],
    });
    expect(await previewOk(chart('pie', 'status', ['sum', 'qty']))).toEqual({
      chartId: 'preview',
      type: 'pie',
      value: null,
      rows: [
        { label: '已完成', value: 6 },
        { label: '待处理', value: 9 },
      ],
    });

    // 日期维度：标签为 YYYY-MM-DD，按日期升序
    expect(await previewOk(chart('line', 'due_date', ['count']))).toEqual({
      chartId: 'preview',
      type: 'line',
      value: null,
      rows: [
        { label: '2026-01-10', value: 2 },
        { label: '2026-02-15', value: 2 },
        { label: '2026-03-01', value: 2 },
      ],
    });
    expect(await previewOk(chart('line', 'due_date', ['sum', 'amount']))).toEqual({
      chartId: 'preview',
      type: 'line',
      value: null,
      rows: [
        { label: '2026-01-10', value: 300 },
        { label: '2026-02-15', value: 700 },
        { label: '2026-03-01', value: 100 },
      ],
    });

    // 开关维度：0 → 否，1 → 是，按存储值升序
    expect(await previewOk(chart('pie', 'done', ['count']))).toEqual({
      chartId: 'preview',
      type: 'pie',
      value: null,
      rows: [
        { label: '否', value: 4 },
        { label: '是', value: 2 },
      ],
    });
    expect(await previewOk(chart('pie', 'done', ['sum', 'amount']))).toEqual({
      chartId: 'preview',
      type: 'pie',
      value: null,
      rows: [
        { label: '否', value: 600 },
        { label: '是', value: 500 },
      ],
    });

    // 文本维度：按维度值升序；该组所有指标值为 NULL 时返回 null
    expect(await previewOk(chart('bar', 'title', ['sum', 'qty']))).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [
        { label: 'Alpha', value: 1 },
        { label: 'Beta', value: 2 },
        { label: 'Delta', value: 4 },
        { label: 'Epsilon', value: 5 },
        { label: 'Gamma', value: 3 },
        { label: 'Zeta', value: null },
      ],
    });
  });

  test('筛选条件（AND）：eq/ne/contains/gt/gte/lt/lte/between 与维度组合，与手算期望一致', async () => {
    // eq（选项）
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'status', operator: 'eq', value: 'todo' }])),
    ).toMatchObject({
      value: 4,
    });
    // eq（开关）
    expect(
      await previewOk(chart('metric', null, ['sum', 'amount'], [{ field: 'done', operator: 'eq', value: true }])),
    ).toMatchObject({
      value: 500,
    });
    // ne（选项）
    expect(
      await previewOk(chart('pie', 'status', ['count'], [{ field: 'due_date', operator: 'ne', value: '2026-01-10' }])),
    ).toEqual({
      chartId: 'preview',
      type: 'pie',
      value: null,
      rows: [
        { label: '已完成', value: 1 },
        { label: '待处理', value: 3 },
      ],
    });
    // contains（文本，LIKE 参数化）
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'contains', value: 'a' }])),
    ).toMatchObject({
      value: 5,
    });
    // contains（多选，JSON_CONTAINS）
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'tags', operator: 'contains', value: 'a' }])),
    ).toMatchObject({
      value: 3,
    });
    // gt / gte / lt / lte / between（数字）
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'amount', operator: 'gt', value: 100 }])),
    ).toMatchObject({
      value: 3,
    });
    expect(
      await previewOk(chart('metric', null, ['sum', 'amount'], [{ field: 'amount', operator: 'gte', value: 200 }])),
    ).toMatchObject({
      value: 900,
    });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'amount', operator: 'lt', value: 300 }])),
    ).toMatchObject({
      value: 3,
    });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'amount', operator: 'lte', value: 300 }])),
    ).toMatchObject({
      value: 4,
    });
    expect(
      await previewOk(
        chart('metric', null, ['sum', 'amount'], [{ field: 'amount', operator: 'between', value: [100, 300] }]),
      ),
    ).toMatchObject({ value: 700 });
    // between（日期）
    expect(
      await previewOk(
        chart(
          'metric',
          null,
          ['count'],
          [{ field: 'due_date', operator: 'between', value: ['2026-01-15', '2026-02-20'] }],
        ),
      ),
    ).toMatchObject({ value: 2 });

    // 多条件 AND + 维度分组
    const filtered = await previewOk(
      chart(
        'bar',
        'status',
        ['sum', 'amount'],
        [
          { field: 'amount', operator: 'gt', value: 100 },
          { field: 'done', operator: 'eq', value: true },
        ],
      ),
    );
    expect(filtered).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [
        { label: '已完成', value: 200 },
        { label: '待处理', value: 300 },
      ],
    });

    // 筛选值按字段规范化：数字字符串 '200' 等同于 200
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'amount', operator: 'gte', value: '200' }])),
    ).toMatchObject({
      value: 3,
    });

    // 无匹配的维度查询：rows 为空数组
    expect(
      await previewOk(chart('bar', 'status', ['count'], [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }])),
    ).toEqual({
      chartId: 'preview',
      type: 'bar',
      value: null,
      rows: [],
    });
  });

  test('扩展运算符筛选：startsWith/endsWith/notContains/in/notIn/isNull/notNull 与多选、空值语义', async () => {
    // 文本
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'startsWith', value: 'A' }])),
    ).toMatchObject({ value: 1 });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'endsWith', value: 'on' }])),
    ).toMatchObject({ value: 1 });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'notContains', value: 'a' }])),
    ).toMatchObject({ value: 1 });
    expect(
      await previewOk(
        chart('metric', null, ['count'], [{ field: 'title', operator: 'in', value: ['Alpha', 'Delta'] }]),
      ),
    ).toMatchObject({ value: 2 });
    expect(
      await previewOk(
        chart('metric', null, ['count'], [{ field: 'title', operator: 'notIn', value: ['Alpha', 'Delta'] }]),
      ),
    ).toMatchObject({ value: 4 });
    // 旧配置兼容：文本类比较运算符仍被接受并生效
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'gt', value: 'Delta' }])),
    ).toMatchObject({ value: 3 });
    expect(
      await previewOk(
        chart('metric', null, ['count'], [{ field: 'title', operator: 'between', value: ['Beta', 'Delta'] }]),
      ),
    ).toMatchObject({ value: 2 });
    // 数字 / 日期 / 开关空值（Zeta 缺省 amount）
    expect(await previewOk(chart('metric', null, ['count'], [{ field: 'amount', operator: 'isNull' }]))).toMatchObject({
      value: 1,
    });
    expect(await previewOk(chart('metric', null, ['count'], [{ field: 'amount', operator: 'notNull' }]))).toMatchObject(
      { value: 5 },
    );
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'due_date', operator: 'isNull' }])),
    ).toMatchObject({ value: 0 });
    expect(await previewOk(chart('metric', null, ['count'], [{ field: 'done', operator: 'isNull' }]))).toMatchObject({
      value: 0,
    });
    // 单选 / 多选
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'status', operator: 'in', value: ['done'] }])),
    ).toMatchObject({ value: 2 });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'status', operator: 'notIn', value: ['done'] }])),
    ).toMatchObject({ value: 4 });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'tags', operator: 'notContains', value: 'a' }])),
    ).toMatchObject({ value: 3 });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'tags', operator: 'in', value: ['b'] }])),
    ).toMatchObject({ value: 2 });
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'tags', operator: 'notIn', value: ['a'] }])),
    ).toMatchObject({ value: 3 });
    expect(await previewOk(chart('metric', null, ['count'], [{ field: 'tags', operator: 'isNull' }]))).toMatchObject({
      value: 2,
    });
    expect(await previewOk(chart('metric', null, ['count'], [{ field: 'tags', operator: 'notNull' }]))).toMatchObject({
      value: 4,
    });

    // 保存后的看板筛选回读并按新运算符计算
    const dashboard = await createDashboard({
      name: '扩展筛选看板',
      charts: [
        {
          id: 'ext',
          type: 'metric',
          title: '扩展筛选',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId,
          dimension: null,
          metric: { agg: 'count' },
          filters: [{ field: 'title', operator: 'in', value: ['Alpha', 'Beta'] }],
        },
      ],
    });
    expect((await dashboardData(dashboard.id)).charts[0]).toMatchObject({ value: 2 });
  });

  test('筛选值中的注入字符串只作为参数比较（不改变查询语义、不破坏数据表）', async () => {
    const injection = "' OR '1'='1";
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'eq', value: injection }])),
    ).toMatchObject({
      value: 0,
    });
    expect(
      (
        await previewOk(
          chart('metric', null, ['sum', 'amount'], [{ field: 'title', operator: 'eq', value: injection }]),
        )
      ).value,
    ).toBeNull();
    // 含通配符的 contains 值被转义为字面量匹配
    expect(
      await previewOk(chart('metric', null, ['count'], [{ field: 'title', operator: 'contains', value: '%' }])),
    ).toMatchObject({ value: 0 });

    const rows = await queryRows<{ total: number }>(
      `SELECT COUNT(*) AS total FROM \`lc_form_${formId}\` WHERE is_deleted = 0`,
    );
    expect(Number(rows[0].total)).toBe(6);
  });

  test('已保存看板数据接口：按图表顺序返回所有图表数据（保存后重新打开可恢复配置）', async () => {
    const dashboard = await createDashboard({
      name: '销售看板',
      charts: [
        {
          id: 'total-count',
          type: 'metric',
          title: '订单总数',
          layout: { x: 0, y: 0, w: 4, h: 3 },
          formId,
          dimension: null,
          metric: { agg: 'count' },
        },
        {
          id: 'status-sum',
          type: 'bar',
          title: '各状态金额',
          layout: { x: 4, y: 0, w: 8, h: 3 },
          formId,
          dimension: 'status',
          metric: { agg: 'sum', field: 'amount' },
          filters: [{ field: 'done', operator: 'eq', value: true }],
        },
        {
          id: 'date-line',
          type: 'line',
          title: '每日金额',
          layout: { x: 0, y: 3, w: 8, h: 4 },
          formId,
          dimension: 'due_date',
          metric: { agg: 'avg', field: 'amount' },
        },
        {
          id: 'done-pie',
          type: 'pie',
          title: '完成占比',
          layout: { x: 8, y: 3, w: 4, h: 4 },
          formId,
          dimension: 'done',
          metric: { agg: 'count' },
        },
      ],
    });

    const data = await dashboardData(dashboard.id);
    expect(data).toEqual({
      charts: [
        { chartId: 'total-count', type: 'metric', value: 6, rows: [] },
        {
          chartId: 'status-sum',
          type: 'bar',
          value: null,
          rows: [
            { label: '已完成', value: 200 },
            { label: '待处理', value: 300 },
          ],
        },
        {
          chartId: 'date-line',
          type: 'line',
          value: null,
          rows: [
            { label: '2026-01-10', value: 150 },
            { label: '2026-02-15', value: 350 },
            { label: '2026-03-01', value: 100 },
          ],
        },
        {
          chartId: 'done-pie',
          type: 'pie',
          value: null,
          rows: [
            { label: '否', value: 4 },
            { label: '是', value: 2 },
          ],
        },
      ],
    });

    // 空看板：返回空图表数据数组
    const empty = await createDashboard({ name: '空看板', charts: [] });
    expect(await dashboardData(empty.id)).toEqual({ charts: [] });

    // 已软删看板的数据接口 404
    expect((await withAuth(app.httpRequest().delete(`/api/dashboards/${dashboard.id}`))).status).toBe(200);
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}/data`))).status).toBe(404);
  });

  test('预览与查询的白名单校验：非法维度/指标/筛选/聚合被拒绝（与保存时一致）', async () => {
    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      {
        payload: { type: 'bar', formId, dimension: 'ghost', metric: { agg: 'count' } },
        message: '维度字段「ghost」不存在',
      },
      { payload: { type: 'bar', formId, metric: { agg: 'count' } }, message: '「柱状图」需要选择维度字段' },
      {
        payload: { type: 'metric', formId, metric: { agg: 'average', field: 'amount' } },
        message: '不支持的指标统计方式「average」',
      },
      {
        payload: { type: 'metric', formId, metric: { agg: 'sum', field: 'title' } },
        message: '字段「标题」不是数值字段，不支持聚合「求和」',
      },
      {
        payload: { type: 'metric', formId, metric: { agg: 'count', field: 'amount' } },
        message: '「计数」指标不能指定字段',
      },
      {
        payload: {
          type: 'metric',
          formId,
          metric: { agg: 'count' },
          filters: [{ field: 'ghost', operator: 'eq', value: 1 }],
        },
        message: '不支持的筛选字段「ghost」',
      },
      {
        payload: {
          type: 'metric',
          formId,
          metric: { agg: 'count' },
          filters: [{ field: 'title', operator: 'like', value: 'x' }],
        },
        message: '不支持的筛选运算符「like」',
      },
      {
        payload: {
          type: 'metric',
          formId,
          metric: { agg: 'count' },
          filters: [{ field: 'amount', operator: 'contains', value: '1' }],
        },
        message: '字段「金额」不支持运算符「contains」',
      },
      {
        payload: {
          type: 'metric',
          formId,
          metric: { agg: 'count' },
          filters: [{ field: 'amount', operator: 'in', value: [1] }],
        },
        message: '字段「金额」不支持运算符「in」',
      },
      {
        payload: {
          type: 'metric',
          formId,
          metric: { agg: 'count' },
          filters: [{ field: 'status', operator: 'in', value: [] }],
        },
        message: '筛选值不能为空',
      },
      {
        payload: {
          type: 'metric',
          formId,
          dimension: 'amount`; DROP TABLE lc_form_1; --',
          metric: { agg: 'count' },
        },
        message: '维度字段',
      },
      {
        payload: {
          type: 'metric',
          formId,
          metric: { agg: 'sum', field: 'amount) FROM lc_form_1 --' },
        },
        message: '指标字段',
      },
      { payload: { type: 'metric', formId: 999999, metric: { agg: 'count' } }, message: '图表数据源表单不存在' },
    ];
    for (const item of cases) {
      const res = await previewChart(item.payload);
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
    }
  });

  test('查询时按最新表单元数据重新校验：字段被隐藏后，引用该字段的图表请求被拒绝', async () => {
    const dashboard = await createDashboard({
      name: '数量看板',
      charts: [
        {
          id: 'qty-sum',
          type: 'metric',
          title: '总数量',
          layout: { x: 0, y: 0, w: 4, h: 3 },
          formId,
          dimension: null,
          metric: { agg: 'sum', field: 'qty' },
        },
      ],
    });
    const before = await dashboardData(dashboard.id);
    expect(before.charts[0]).toMatchObject({ value: 15 });

    // 隐藏数量字段（受控演进：不删列，仅停用）
    const hiddenFields = ORDER_FIELDS.map((field) => (field.name === 'qty' ? { ...field, hidden: true } : field));
    const updateRes = await withAuth(app.httpRequest().put(`/api/forms/${formId}`)).send({ fields: hiddenFields });
    expect(updateRes.status).toBe(200);

    const after = await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}/data`));
    expect(after.status).toBe(400);
    expect(after.body.message).toContain('指标字段「数量」已隐藏');

    const previewRes = await previewChart(chart('metric', null, ['sum', 'qty']));
    expect(previewRes.status).toBe(400);
    expect(previewRes.body.message).toContain('指标字段「数量」已隐藏');
  });

  test('筛选值不套用字段业务规则：带 email 规则字段可做部分文本筛选，类型/选项仍严格（ADR-0032）', async () => {
    const formRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '邮箱规则看板表单',
      fields: [
        { name: 'email', label: '邮箱', type: 'input', required: true, rules: [{ type: 'email', value: true }] },
        { name: 'amount', label: '金额', type: 'number' },
      ],
    });
    expect(formRes.status).toBe(200);
    const emailFormId = (formRes.body.data as { id: number }).id;
    for (const record of [
      { email: 'qa@example.com', amount: 10 },
      { email: 'other@example.com', amount: 20 },
    ]) {
      const recRes = await withAuth(app.httpRequest().post(`/api/forms/${emailFormId}/records`)).send(record);
      expect(recRes.status).toBe(200);
    }

    const filtered = await previewChart({
      type: 'metric',
      formId: emailFormId,
      dimension: null,
      metric: { agg: 'count' },
      filters: [{ field: 'email', operator: 'contains', value: 'qa' }],
    });
    expect(filtered.status).toBe(200);
    expect((filtered.body.data as DashboardChartDataBody).value).toBe(1);

    const badType = await previewChart({
      type: 'metric',
      formId: emailFormId,
      dimension: null,
      metric: { agg: 'count' },
      filters: [{ field: 'amount', operator: 'gte', value: 'abc' }],
    });
    expect(badType.status).toBe(400);
  });
});
