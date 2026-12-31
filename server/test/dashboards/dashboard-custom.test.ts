import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface DashboardCustomDataBody {
  chartId: string;
  type: string;
  value: number | null;
  rows: Array<Record<string, unknown>>;
  count?: number;
  option?: Record<string, unknown>;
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
  custom?: {
    option: Record<string, unknown>;
    variables?: Record<string, unknown>;
    fields?: string[];
    sort?: { field: string; order: string };
    limit?: number;
  };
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
  { name: 'secret', label: '密文', type: 'input', hidden: true },
];

/** 订单记录（可见 6 条 + 软删 1 条）；id 按插入顺序 1..7，软删记录排除在原始行与计数之外 */
const ORDER_RECORDS: Array<Record<string, unknown>> = [
  { title: 'Alpha', amount: 100, qty: 1, status: 'todo', done: false, due_date: '2026-01-10', tags: ['a'] },
  { title: 'Beta', amount: 200, qty: 2, status: 'done', done: true, due_date: '2026-01-10', tags: ['a', 'b'] },
  { title: 'Gamma', amount: 300, qty: 3, status: 'todo', done: true, due_date: '2026-02-15', tags: ['b'] },
  { title: 'Delta', amount: 400, qty: 4, status: 'done', done: false, due_date: '2026-02-15', tags: [] },
  { title: 'Epsilon', amount: 100, qty: 5, status: 'todo', done: false, due_date: '2026-03-01', tags: ['a'] },
  { title: 'Zeta', status: 'todo', done: false, due_date: '2026-03-01', tags: [] },
  { title: 'Deleted', amount: 9999, qty: 9, status: 'done', done: true, due_date: '2026-03-01', tags: ['a'] },
];

const CUSTOM_OPTION = {
  tooltip: {},
  xAxis: { type: 'category', data: ['A', 'B'] },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: [1, 2] }],
};

describe('看板自定义图表（#65）：单数据源原始行与 JSON 变量求值（Seam A）', () => {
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

  async function previewOk(payload: Record<string, unknown>): Promise<DashboardCustomDataBody> {
    const res = await previewChart(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as DashboardCustomDataBody;
  }

  async function previewError(payload: Record<string, unknown>, message: string): Promise<void> {
    const res = await previewChart(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.message).toBe(message);
  }

  async function dashboardData(dashboardId: number): Promise<{ charts: DashboardCustomDataBody[] }> {
    const res = await withAuth(app.httpRequest().get(`/api/dashboards/${dashboardId}/data`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as { charts: DashboardCustomDataBody[] };
  }

  test('自定义图表配置单数据源：原始行（字段白名单/筛选/排序/条数上限）与 count 正确返回', async () => {
    const fields = ['title', 'amount', 'status', 'done', 'due_date', 'tags'];
    const data = await previewOk({
      type: 'custom',
      formId,
      filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
      custom: {
        option: CUSTOM_OPTION,
        fields,
        sort: { field: 'amount', order: 'desc' },
        limit: 2,
      },
    });
    // 待处理 4 条（金额降序 + 同值按 id 升序 + 空值在后）：Gamma(300), Alpha(100), Epsilon(100), Zeta(空)
    // limit=2 只截断 rows，count 仍为筛选匹配总数 4
    expect(data).toEqual({
      chartId: 'preview',
      type: 'custom',
      value: null,
      rows: [
        { title: 'Gamma', amount: 300, status: 'todo', done: true, due_date: '2026-02-15', tags: ['b'] },
        { title: 'Alpha', amount: 100, status: 'todo', done: false, due_date: '2026-01-10', tags: ['a'] },
      ],
      count: 4,
      option: CUSTOM_OPTION,
    });

    // 不配置排序/条数上限：默认按 id 升序返回全部未删除记录；count 为筛选匹配总数
    expect(
      await previewOk({
        type: 'custom',
        formId,
        custom: { option: CUSTOM_OPTION, fields: ['title', 'amount'] },
      }),
    ).toEqual({
      chartId: 'preview',
      type: 'custom',
      value: null,
      rows: [
        { title: 'Alpha', amount: 100 },
        { title: 'Beta', amount: 200 },
        { title: 'Gamma', amount: 300 },
        { title: 'Delta', amount: 400 },
        { title: 'Epsilon', amount: 100 },
        { title: 'Zeta', amount: null },
      ],
      count: 6,
      option: CUSTOM_OPTION,
    });

    // 升序排序 + 条数上限：按配置字段升序 + id 升序，LIMIT 生效
    expect(
      await previewOk({
        type: 'custom',
        formId,
        custom: {
          option: CUSTOM_OPTION,
          fields: ['title', 'amount'],
          sort: { field: 'title', order: 'asc' },
          limit: 3,
        },
      }),
    ).toMatchObject({
      rows: [
        { title: 'Alpha', amount: 100 },
        { title: 'Beta', amount: 200 },
        { title: 'Delta', amount: 400 },
      ],
      count: 6,
    });

    // 筛选命中 0 条：rows 为空、count 为 0
    expect(
      await previewOk({
        type: 'custom',
        formId,
        filters: [{ field: 'title', operator: 'eq', value: 'NoSuchTitle' }],
        custom: { option: CUSTOM_OPTION, fields: ['title'] },
      }),
    ).toEqual({ chartId: 'preview', type: 'custom', value: null, rows: [], count: 0, option: CUSTOM_OPTION });
  });

  test('保存与数据接口：自定义图表数据源配置规范化落库，按图表顺序返回原始行', async () => {
    const created = await createDashboard({
      name: '自定义数据源看板',
      charts: [
        {
          id: 'custom-source',
          type: 'custom',
          title: '自定义数据源',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId,
          filters: [{ field: 'done', operator: 'eq', value: true }],
          custom: {
            option: CUSTOM_OPTION,
            fields: ['title', 'amount'],
            sort: { field: 'amount', order: 'desc' },
            limit: 10,
          },
        },
        {
          id: 'custom-static',
          type: 'custom',
          title: '静态自定义',
          layout: { x: 6, y: 0, w: 6, h: 4 },
          custom: { option: CUSTOM_OPTION },
        },
      ],
    });
    expect(created.charts[0]).toEqual({
      id: 'custom-source',
      type: 'custom',
      title: '自定义数据源',
      layout: { x: 0, y: 0, w: 6, h: 4 },
      formId,
      dimension: null,
      metric: null,
      filters: [{ field: 'done', operator: 'eq', value: true }],
      custom: {
        option: CUSTOM_OPTION,
        fields: ['title', 'amount'],
        sort: { field: 'amount', order: 'desc' },
        limit: 10,
      },
    });
    // 未绑定数据源/变量的自定义图表保持旧形状（不写入 fields/limit 等字段）
    expect(created.charts[1].formId).toBeNull();
    expect(created.charts[1].custom).toEqual({ option: CUSTOM_OPTION });

    const data = await dashboardData(created.id);
    // done=true 可见记录：Gamma(300), Beta(200)（软删 Deleted 排除）
    expect(data.charts[0]).toEqual({
      chartId: 'custom-source',
      type: 'custom',
      value: null,
      rows: [
        { title: 'Gamma', amount: 300 },
        { title: 'Beta', amount: 200 },
      ],
      count: 2,
      option: CUSTOM_OPTION,
    });
    // 静态自定义图表与旧行为一致
    expect(data.charts[1]).toEqual({ chartId: 'custom-static', type: 'custom', value: null, rows: [] });

    // 保存时省略 limit：规范化补齐默认上限 1000；省略 order 时默认 asc
    const withDefaults = await createDashboard({
      name: '默认值看板',
      charts: [
        {
          id: 'custom-defaults',
          type: 'custom',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId,
          custom: { option: CUSTOM_OPTION, fields: ['title'], sort: { field: 'title' } },
        },
      ],
    });
    expect(withDefaults.charts[0].custom).toEqual({
      option: CUSTOM_OPTION,
      fields: ['title'],
      sort: { field: 'title', order: 'asc' },
      limit: 1000,
    });
  });

  test('自定义图表数据源校验：非法字段/筛选/排序/条数上限/表单均 400', async () => {
    const base = { type: 'custom', custom: { option: CUSTOM_OPTION } };
    await previewError({ ...base, formId, custom: { option: CUSTOM_OPTION } }, '请选择自定义图表的数据源字段');
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: [] } },
      '请选择自定义图表的数据源字段',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: 'title' } },
      '自定义图表的数据源字段格式错误',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: ['nope'] } },
      '数据源字段「nope」不存在',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: ['title', 'title'] } },
      '数据源字段「title」重复',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: ['secret'] } },
      '数据源字段「密文」已隐藏',
    );
    // 未选择数据源表单时不能配置字段/筛选/排序/条数上限
    await previewError(
      { ...base, custom: { option: CUSTOM_OPTION, fields: ['title'] } },
      '「自定义图表」请先选择数据源表单',
    );
    await previewError(
      { ...base, filters: [{ field: 'status', operator: 'eq', value: 'todo' }] },
      '「自定义图表」配置筛选条件前请先选择数据源表单',
    );
    await previewError(
      { ...base, formId: 999999, custom: { option: CUSTOM_OPTION, fields: ['title'] } },
      '图表数据源表单不存在',
    );
    // 非法筛选（字段不存在/隐藏字段/运算符不支持）
    await previewError(
      {
        ...base,
        formId,
        filters: [{ field: 'nope', operator: 'eq', value: 'x' }],
        custom: { option: CUSTOM_OPTION, fields: ['title'] },
      },
      '不支持的筛选字段「nope」',
    );
    await previewError(
      {
        ...base,
        formId,
        filters: [{ field: 'secret', operator: 'eq', value: 'x' }],
        custom: { option: CUSTOM_OPTION, fields: ['title'] },
      },
      '筛选字段「密文」已隐藏',
    );
    await previewError(
      {
        ...base,
        formId,
        filters: [{ field: 'amount', operator: 'contains', value: '1' }],
        custom: { option: CUSTOM_OPTION, fields: ['title'] },
      },
      '字段「金额」不支持运算符「contains」',
    );
    // 排序字段须在数据源字段（白名单）内；排序方向 asc|desc；条数上限 1-1000 整数
    await previewError(
      {
        ...base,
        formId,
        custom: { option: CUSTOM_OPTION, fields: ['title'], sort: { field: 'amount', order: 'desc' } },
      },
      '排序字段「amount」须在数据源字段中',
    );
    await previewError(
      {
        ...base,
        formId,
        custom: { option: CUSTOM_OPTION, fields: ['title'], sort: { field: 'title', order: 'down' } },
      },
      '排序方向不合法',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: ['title'], limit: 0 } },
      '条数上限必须是 1-1000 的整数',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: ['title'], limit: 1001 } },
      '条数上限必须是 1-1000 的整数',
    );
    await previewError(
      { ...base, formId, custom: { option: CUSTOM_OPTION, fields: ['title'], limit: 1.5 } },
      '条数上限必须是 1-1000 的整数',
    );
    // 维度/指标仍不支持
    await previewError(
      { ...base, formId, dimension: 'status', custom: { option: CUSTOM_OPTION, fields: ['title'] } },
      '「自定义图表」不支持维度字段',
    );
    await previewError(
      { ...base, formId, metric: { agg: 'count' }, custom: { option: CUSTOM_OPTION, fields: ['title'] } },
      '「自定义图表」不支持指标配置',
    );
  });

  test('JSON 变量：白名单函数求值 + 占位符整值替换（真实类型）与子串插值，数据接口返回求值后 option', async () => {
    const option = {
      title: { text: '共 ${$count} 条，首行 ${first}' },
      xAxis: { type: 'category', data: '${top2}' },
      yAxis: { type: 'value', max: '${total}' },
      meta: {
        titles: '${titles}',
        statuses: '${statuses}',
        pick: '${pick}',
        firstRow: '${row0}',
        rows: '${$rows}',
        count: '${itemCount}',
        aliasRows: '${rows}',
        aliasCount: '${count}',
        avg: '${avg}',
        max: '${max}',
        min: '${min}',
        rowCount: '${rowCount}',
        avgText: '平均 ${avg} 分',
      },
      series: [{ type: 'bar', data: '${amounts}' }],
    };
    const variables = {
      titles: 'PLUCK($rows, "title")',
      amounts: 'PLUCK($rows, "amount")',
      statuses: 'DISTINCT(PLUCK($rows, "status"))',
      first: 'GET(PLUCK($rows, "title"), 0)',
      row0: 'GET($rows, 0)',
      top2: 'LIMIT($titles, 2)',
      pick: 'LIMIT(SORT(PLUCK($rows, "title"), desc), 2)',
      total: 'SUM(PLUCK($rows, "amount"))',
      avg: 'AVG(PLUCK($rows, "amount"))',
      max: 'MAX(PLUCK($rows, "amount"))',
      min: 'MIN(PLUCK($rows, "amount"))',
      itemCount: 'COUNT($rows)',
      rowCount: 'COUNT($rows)',
    };
    const payload = {
      type: 'custom',
      formId,
      custom: { option, variables, fields: ['title', 'amount', 'status'] },
    };
    const resolvedOption = {
      title: { text: '共 6 条，首行 Alpha' },
      xAxis: { type: 'category', data: ['Alpha', 'Beta'] },
      yAxis: { type: 'value', max: 1100 },
      meta: {
        titles: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'],
        statuses: ['todo', 'done'],
        pick: ['Zeta', 'Gamma'],
        firstRow: { title: 'Alpha', amount: 100, status: 'todo' },
        rows: [
          { title: 'Alpha', amount: 100, status: 'todo' },
          { title: 'Beta', amount: 200, status: 'done' },
          { title: 'Gamma', amount: 300, status: 'todo' },
          { title: 'Delta', amount: 400, status: 'done' },
          { title: 'Epsilon', amount: 100, status: 'todo' },
          { title: 'Zeta', amount: null, status: 'todo' },
        ],
        count: 6,
        aliasRows: [
          { title: 'Alpha', amount: 100, status: 'todo' },
          { title: 'Beta', amount: 200, status: 'done' },
          { title: 'Gamma', amount: 300, status: 'todo' },
          { title: 'Delta', amount: 400, status: 'done' },
          { title: 'Epsilon', amount: 100, status: 'todo' },
          { title: 'Zeta', amount: null, status: 'todo' },
        ],
        aliasCount: 6,
        avg: 220,
        max: 400,
        min: 100,
        rowCount: 6,
        avgText: '平均 220 分',
      },
      series: [{ type: 'bar', data: [100, 200, 300, 400, 100, null] }],
    };
    expect(await previewOk(payload)).toEqual({
      chartId: 'preview',
      type: 'custom',
      value: null,
      rows: resolvedOption.meta.rows,
      count: 6,
      option: resolvedOption,
    });

    // 保存后数据接口返回同样的求值结果（原始行 + count + 求值后 option），落库仍保存原始未求值配置
    const created = await createDashboard({
      name: '变量看板',
      charts: [
        {
          id: 'custom-vars',
          type: 'custom',
          title: '变量图',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId,
          custom: { option, variables, fields: ['title', 'amount', 'status'] },
        },
      ],
    });
    expect(created.charts[0].custom).toEqual({
      option,
      variables,
      fields: ['title', 'amount', 'status'],
      limit: 1000,
    });
    const data = await dashboardData(created.id);
    expect(data.charts[0]).toEqual({
      chartId: 'custom-vars',
      type: 'custom',
      value: null,
      rows: resolvedOption.meta.rows,
      count: 6,
      option: resolvedOption,
    });
  });

  test('JSON 变量：无数据源时的常量/内置变量（数字/对象/数组/字符串）与过滤后 $count/$rows', async () => {
    // 无数据源：仅内置 $rows(空)/$count(0) 与常量变量可用
    expect(
      await previewOk({
        type: 'custom',
        custom: {
          option: {
            title: { text: '${hello} ${$count}' },
            n: '${n}',
            obj: '${obj}',
            arr: '${arr}',
            ref: '${ref}',
            raw: '${$rows}',
            alias: '${count}',
          },
          variables: {
            hello: '你好',
            n: 42,
            obj: { a: 1 },
            arr: [1, 2],
            ref: '$count',
          },
        },
      }),
    ).toEqual({
      chartId: 'preview',
      type: 'custom',
      value: null,
      rows: [],
      count: 0,
      option: {
        title: { text: '你好 0' },
        n: 42,
        obj: { a: 1 },
        arr: [1, 2],
        ref: 0,
        raw: [],
        alias: 0,
      },
    });

    // 有筛选/条数上限：变量基于截断后的 $rows 求值，$count 为筛选匹配总数
    const filtered = await previewOk({
      type: 'custom',
      formId,
      filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
      custom: {
        option: { text: '${total} / ${$count}' },
        variables: { total: 'COUNT($rows)', names: 'PLUCK($rows, "title")' },
        fields: ['title', 'amount'],
        sort: { field: 'amount', order: 'desc' },
        limit: 2,
      },
    });
    expect(filtered.count).toBe(4);
    expect(filtered.rows).toHaveLength(2);
    expect(filtered.option).toEqual({ text: '2 / 4' });
  });

  test('JSON 变量保存校验：非法变量名/保留名/未知函数/参数错误/字段白名单/未定义变量/占位符/循环引用均 400', async () => {
    const withVars = (
      variables: unknown,
      option: unknown = { series: [] },
      fields: string[] | null = ['title', 'amount'],
    ) => ({
      type: 'custom',
      ...(fields ? { formId } : {}),
      custom: { option, variables, ...(fields ? { fields } : {}) },
    });
    await previewError(
      { type: 'custom', custom: { option: { series: [] }, variables: 'x' } },
      '自定义图表 variables 必须是 JSON 对象',
    );
    await previewError(withVars({ '1bad': 'PLUCK($rows, "title")' }), '变量名「1bad」不合法');
    await previewError(withVars({ rows: 'COUNT($rows)' }), '变量名「rows」为系统保留');
    await previewError(withVars({ count: 'COUNT($rows)' }), '变量名「count」为系统保留');
    await previewError(withVars({ a: 'FOO($rows)' }), '不支持的变量函数「FOO」');
    await previewError(withVars({ a: 'PLUCK($rows)' }), '函数「PLUCK」需要 2 个参数');
    await previewError(withVars({ a: 'SUM($rows, 1)' }), '函数「SUM」需要 1 个参数');
    await previewError(
      withVars({ a: 'PLUCK($rows, "secret")' }),
      '函数「PLUCK」引用的字段「secret」须在数据源字段白名单内',
    );
    await previewError(
      withVars({ a: 'PLUCK($rows, "nope")' }),
      '函数「PLUCK」引用的字段「nope」须在数据源字段白名单内',
    );
    await previewError(
      withVars({ a: 'PLUCK($rows, "title")' }, { series: [] }, null),
      '函数「PLUCK」引用的字段「title」须在数据源字段白名单内',
    );
    await previewError(withVars({ a: 'PLUCK($rows, $titles)' }), '函数「PLUCK」的字段参数必须是字段名字符串');
    await previewError(withVars({ a: 'LIMIT(PLUCK($rows, "title"), -1)' }), '函数「LIMIT」的第二个参数必须是非负整数');
    await previewError(withVars({ a: 'SORT(PLUCK($rows, "title"), up)' }), '函数「SORT」的排序方向必须是 asc 或 desc');
    await previewError(
      withVars({ a: 'GET(PLUCK($rows, "title"), "x")' }),
      '变量「a」求值失败：函数「GET」的下标必须是非负整数',
    );
    await previewError(withVars({ a: '$missing' }), '未定义变量「missing」');
    await previewError(withVars({ a: 'SUM(' }), '变量表达式语法错误');
    await previewError(withVars({ a: '$b', b: '$a' }), '变量「a」循环引用');
    // 占位符校验：未定义/非法变量名
    await previewError(withVars({}, { title: { text: '${missing}' } }), '未定义变量「missing」');
    await previewError(withVars({}, { title: { text: '${1bad}' } }), '变量名「1bad」不合法');
    await previewError(withVars({}, { title: { text: '${}' } }), '占位符变量名不能为空');
    // 运行时求值错误（保存/预览）→ 400 并指明变量名
    await previewError(
      withVars({ a: 'SUM(1)' }, { title: { text: '${a}' } }),
      '变量「a」求值失败：函数「SUM」的第一个参数必须是数组',
    );
  });

  test('查询时按最新表单元数据重新校验：已选字段被隐藏后数据接口 400', async () => {
    const created = await createDashboard({
      name: '隐藏字段看板',
      charts: [
        {
          id: 'custom-hide',
          type: 'custom',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          formId,
          custom: { option: CUSTOM_OPTION, fields: ['title', 'amount'] },
        },
      ],
    });
    // 保存后隐藏 amount 字段：直接通过 SQL 模拟表单定义字段演进不便，改走表单保存接口回写 hidden: true
    const detail = await withAuth(app.httpRequest().get(`/api/forms/${formId}`));
    expect(detail.status).toBe(200);
    const formDetail = detail.body.data as { name: string; fields: Array<Record<string, unknown>> };
    const nextFields = formDetail.fields.map((field) => (field.name === 'amount' ? { ...field, hidden: true } : field));
    const updateRes = await withAuth(app.httpRequest().put(`/api/forms/${formId}`)).send({
      name: formDetail.name,
      fields: nextFields,
    });
    expect(updateRes.status, JSON.stringify(updateRes.body)).toBe(200);

    const dataRes = await withAuth(app.httpRequest().get(`/api/dashboards/${created.id}/data`));
    expect(dataRes.status).toBe(400);
    expect(dataRes.body.message).toBe('数据源字段「金额」已隐藏');
  });
});
