import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';

interface DashboardChartBody {
  id: string;
  type: string;
  title: string;
  layout: { x: number; y: number; w: number; h: number };
  formId: number;
  dimension: string | null;
  metric: { agg: string; field: string | null };
  filters: Array<{ field: string; operator: string; value: unknown }>;
}

interface DashboardItemBody {
  id: number;
  name: string;
  charts: DashboardChartBody[];
  createdAt: string | null;
  updatedAt: string | null;
}

interface DashboardListBody {
  list: DashboardItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface FormItemBody {
  id: number;
  name: string;
  fields: Array<{ name: string; label: string; type: string }>;
}

interface RoleItemBody {
  id: number;
  name: string;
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

const FORM_PAYLOAD = {
  name: '订单',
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
    { name: 'secret', label: '机密', type: 'input', hidden: true },
    { name: 'secret_amount', label: '机密金额', type: 'number', hidden: true },
  ],
};

describe('看板定义：CRUD、图表配置校验与权限（Seam A）', () => {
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
    await resetRbacFixtures();
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM dashboard_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(name = '订单'): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ ...FORM_PAYLOAD, name });
    expect(res.status).toBe(200);
    return res.body.data as FormItemBody;
  }

  async function createDashboard(payload: Record<string, unknown>, token = adminToken) {
    return withAuth(app.httpRequest().post('/api/dashboards'), token).send(payload);
  }

  async function listDashboardsPage(query = '?pageSize=100', token = adminToken): Promise<DashboardListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/dashboards${query}`), token);
    expect(res.status).toBe(200);
    return res.body.data as DashboardListBody;
  }

  async function listDashboards(keyword?: string, token = adminToken): Promise<DashboardItemBody[]> {
    const sep = keyword === undefined ? '' : `&keyword=${encodeURIComponent(keyword)}`;
    return (await listDashboardsPage(`?pageSize=100${sep}`, token)).list;
  }

  async function batchDeleteDashboards(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/dashboards/batch-delete')).send({ ids });
  }

  async function getDashboard(id: number, token = adminToken) {
    return withAuth(app.httpRequest().get(`/api/dashboards/${id}`), token);
  }

  async function createRole(name: string, payload: Record<string, unknown> = {}): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, ...payload });
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  /** 内置应用固定按钮配置 id（角色权限树） */
  async function fixedButtonConfigIds(menuCode: string): Promise<number[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status).toBe(200);
    const tree = (res.body.data as { tree: Array<{ code: string | null; children: Array<{ configId: number }> }> })
      .tree;
    return (tree.find((node) => node.code === menuCode)?.children ?? []).map((child) => child.configId);
  }

  async function createUser(username: string, roleIds: number[]): Promise<void> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds,
    });
    expect(res.status).toBe(200);
  }

  async function menuIdByCode(code: string): Promise<number> {
    const res = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(res.status).toBe(200);
    const menu = (res.body.data as { list: Array<{ id: number; code: string | null }> }).list.find(
      (item) => item.code === code,
    );
    expect(menu, `builtin menu ${code}`).toBeTruthy();
    return menu!.id;
  }

  test('新建看板：四类图表（指标卡/柱状图/折线图/饼图）配置与布局规范化，列表/搜索/详情/编辑/软删闭环', async () => {
    const form = await createForm();
    const res = await createDashboard({
      name: '销售看板',
      charts: [
        // 指标卡：无维度、无布局（默认布局）、无标题（默认空串）；count 不需要字段
        { type: 'metric', formId: form.id, metric: { agg: 'count' } },
        // 柱状图：显式 id 保留；formId 允许数字字符串；筛选值按字段类型规范化
        {
          id: 'bar-status',
          type: 'bar',
          title: '各状态金额',
          layout: { x: 0, y: 4, w: 8, h: 4 },
          formId: String(form.id),
          dimension: 'status',
          metric: { agg: 'sum', field: 'amount' },
          filters: [
            { field: 'status', operator: 'eq', value: 'todo' },
            { field: 'amount', operator: 'gte', value: '10' },
          ],
        },
        // 折线图：按日期维度求平均
        {
          type: 'line',
          title: '日均金额',
          layout: { x: 0, y: 8, w: 12, h: 5 },
          formId: form.id,
          dimension: 'due_date',
          metric: { agg: 'avg', field: 'amount' },
        },
        // 饼图：按开关字段分组求最大值
        {
          type: 'pie',
          title: '是否完成占比',
          layout: { x: 8, y: 4, w: 4, h: 4 },
          formId: form.id,
          dimension: 'done',
          metric: { agg: 'max', field: 'amount' },
          filters: [{ field: 'done', operator: 'eq', value: true }],
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const created = res.body.data as DashboardItemBody;
    expect(created.id).toBeGreaterThan(0);
    expect(created.name).toBe('销售看板');
    expect(typeof created.createdAt).toBe('string');
    expect(typeof created.updatedAt).toBe('string');
    expect(created.charts).toEqual([
      {
        id: 'chart-1',
        type: 'metric',
        title: '',
        layout: { x: 0, y: 0, w: 6, h: 4 },
        formId: form.id,
        dimension: null,
        metric: { agg: 'count', field: null },
        filters: [],
      },
      {
        id: 'bar-status',
        type: 'bar',
        title: '各状态金额',
        layout: { x: 0, y: 4, w: 8, h: 4 },
        formId: form.id,
        dimension: 'status',
        metric: { agg: 'sum', field: 'amount' },
        filters: [
          { field: 'status', operator: 'eq', value: 'todo' },
          { field: 'amount', operator: 'gte', value: 10 },
        ],
      },
      {
        id: 'chart-3',
        type: 'line',
        title: '日均金额',
        layout: { x: 0, y: 8, w: 12, h: 5 },
        formId: form.id,
        dimension: 'due_date',
        metric: { agg: 'avg', field: 'amount' },
        filters: [],
      },
      {
        id: 'chart-4',
        type: 'pie',
        title: '是否完成占比',
        layout: { x: 8, y: 4, w: 4, h: 4 },
        formId: form.id,
        dimension: 'done',
        metric: { agg: 'max', field: 'amount' },
        filters: [{ field: 'done', operator: 'eq', value: true }],
      },
    ]);

    // 列表与搜索
    expect(await listDashboards()).toEqual([created]);
    expect((await listDashboards('销售')).map((item) => item.id)).toEqual([created.id]);
    expect(await listDashboards('客户')).toEqual([]);

    // 详情恢复布局与配置（保存后重新打开）
    const detailRes = await getDashboard(created.id);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data).toEqual(created);

    // 第二个看板：用于验证列表顺序与软删
    const secondRes = await createDashboard({ name: '客户看板', charts: [] });
    expect(secondRes.status).toBe(200);
    const second = secondRes.body.data as DashboardItemBody;
    expect(second.charts).toEqual([]);
    expect((await listDashboards()).map((item) => item.id)).toEqual([created.id, second.id]);

    // 编辑：改名 + 修改图表配置与布局（重排/移动/调整大小），保存后重新拉取恢复
    const movedChartA: Record<string, unknown> = {
      id: 'chart-1',
      type: 'metric',
      title: '订单总数',
      layout: { x: 6, y: 0, w: 6, h: 3 },
      formId: form.id,
      metric: { agg: 'count' },
    };
    const movedChartD: Record<string, unknown> = {
      id: 'chart-4',
      type: 'pie',
      title: '是否完成占比（新）',
      layout: { x: 0, y: 3, w: 6, h: 5 },
      formId: form.id,
      dimension: 'done',
      metric: { agg: 'min', field: 'qty' },
      filters: [{ field: 'qty', operator: 'between', value: [1, 9] }],
    };
    const updateRes = await withAuth(app.httpRequest().put(`/api/dashboards/${created.id}`)).send({
      name: '销售看板（改）',
      charts: [movedChartA, movedChartD],
    });
    expect(updateRes.status).toBe(200);
    const updated = updateRes.body.data as DashboardItemBody;
    expect(updated.name).toBe('销售看板（改）');
    expect(updated.charts).toEqual([
      {
        id: 'chart-1',
        type: 'metric',
        title: '订单总数',
        layout: { x: 6, y: 0, w: 6, h: 3 },
        formId: form.id,
        dimension: null,
        metric: { agg: 'count', field: null },
        filters: [],
      },
      {
        id: 'chart-4',
        type: 'pie',
        title: '是否完成占比（新）',
        layout: { x: 0, y: 3, w: 6, h: 5 },
        formId: form.id,
        dimension: 'done',
        metric: { agg: 'min', field: 'qty' },
        filters: [{ field: 'qty', operator: 'between', value: [1, 9] }],
      },
    ]);
    const reopened = await getDashboard(created.id);
    expect(reopened.status).toBe(200);
    expect((reopened.body.data as DashboardItemBody).charts).toEqual(updated.charts);

    // 仅改名：图表配置保持不变
    const renameRes = await withAuth(app.httpRequest().put(`/api/dashboards/${second.id}`)).send({
      name: '客户看板（改）',
    });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data).toMatchObject({ id: second.id, name: '客户看板（改）', charts: [] });

    // 更新时非法图表配置被拒，原配置保持不变
    const badUpdate = await withAuth(app.httpRequest().put(`/api/dashboards/${created.id}`)).send({
      name: '不应生效',
      charts: [{ type: 'bar', formId: form.id, dimension: 'status', metric: { agg: 'sum', field: 'status' } }],
    });
    expect(badUpdate.status).toBe(400);
    expect(badUpdate.body.message).toContain('字段「状态」不是数值字段，不支持聚合「求和」');
    const afterBad = await getDashboard(created.id);
    expect(afterBad.status).toBe(200);
    expect(afterBad.body.data).toMatchObject({ name: '销售看板（改）' });
    expect((afterBad.body.data as DashboardItemBody).charts.map((chart) => chart.id)).toEqual(['chart-1', 'chart-4']);

    // 软删：列表排除，详情/更新/再次删除 404
    const deleteRes = await withAuth(app.httpRequest().delete(`/api/dashboards/${created.id}`));
    expect(deleteRes.status).toBe(200);
    expect((await listDashboards()).map((item) => item.id)).toEqual([second.id]);
    expect((await getDashboard(created.id)).status).toBe(404);
    expect((await withAuth(app.httpRequest().put(`/api/dashboards/${created.id}`)).send({ name: 'x' })).status).toBe(
      404,
    );
    expect((await withAuth(app.httpRequest().delete(`/api/dashboards/${created.id}`))).status).toBe(404);
  });

  test('非法看板/图表配置被拒（白名单校验）：名称/类型/标题/布局/表单/维度/指标/筛选/标识', async () => {
    const form = await createForm();
    const removedForm = await createForm('已删除表单');
    expect((await withAuth(app.httpRequest().delete(`/api/forms/${removedForm.id}`))).status).toBe(200);

    const baseChart = { type: 'metric', formId: form.id, metric: { agg: 'count' } };
    const barBase = { type: 'bar', formId: form.id, dimension: 'status', metric: { agg: 'count' } };
    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      { payload: {}, message: '请输入看板名称' },
      { payload: { name: '   ' }, message: '请输入看板名称' },
      { payload: { name: 'x'.repeat(65) }, message: '看板名称不能超过 64 个字符' },
      { payload: { name: '看板', charts: 'oops' }, message: '图表配置格式错误' },
      { payload: { name: '看板', charts: ['oops'] }, message: '图表配置格式错误' },
      { payload: { name: '看板', charts: [{ formId: form.id, metric: { agg: 'count' } }] }, message: '请选择图表类型' },
      {
        payload: { name: '看板', charts: [{ ...baseChart, type: 'heatmap' }] },
        message: '不支持的图表类型「heatmap」',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, title: 'x'.repeat(65) }] },
        message: '图表标题不能超过 64 个字符',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, layout: { x: -1, y: 0, w: 2, h: 2 } }] },
        message: '第 1 个图表布局不合法',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, layout: { x: 10, y: 0, w: 4, h: 2 } }] },
        message: '第 1 个图表布局不合法',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, layout: { x: 0, y: 0, w: 0, h: 2 } }] },
        message: '第 1 个图表布局不合法',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, layout: { x: 0, y: 0, w: 2 } }] },
        message: '第 1 个图表布局不合法',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, layout: { x: 0, y: 0, w: 2.5, h: 2 } }] },
        message: '第 1 个图表布局不合法',
      },
      {
        payload: { name: '看板', charts: [{ type: 'metric', metric: { agg: 'count' } }] },
        message: '请选择图表数据源表单',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, formId: 999999 }] },
        message: '图表数据源表单不存在',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, formId: removedForm.id }] },
        message: '图表数据源表单不存在',
      },
      {
        payload: { name: '看板', charts: [{ type: 'bar', formId: form.id, metric: { agg: 'count' } }] },
        message: '「柱状图」需要选择维度字段',
      },
      {
        payload: { name: '看板', charts: [{ type: 'line', formId: form.id, metric: { agg: 'count' } }] },
        message: '「折线图」需要选择维度字段',
      },
      {
        payload: { name: '看板', charts: [{ type: 'pie', formId: form.id, metric: { agg: 'count' } }] },
        message: '「饼图」需要选择维度字段',
      },
      {
        payload: { name: '看板', charts: [{ ...barBase, dimension: 'ghost' }] },
        message: '维度字段「ghost」不存在',
      },
      {
        payload: { name: '看板', charts: [{ ...barBase, dimension: 'secret' }] },
        message: '维度字段「机密」已隐藏',
      },
      {
        payload: { name: '看板', charts: [{ ...barBase, dimension: 'tags' }] },
        message: '字段「标签」不支持作为维度',
      },
      { payload: { name: '看板', charts: [{ type: 'metric', formId: form.id }] }, message: '请配置指标' },
      {
        payload: { name: '看板', charts: [{ type: 'metric', formId: form.id, metric: {} }] },
        message: '请选择指标统计方式',
      },
      {
        payload: {
          name: '看板',
          charts: [{ type: 'metric', formId: form.id, metric: { agg: 'median', field: 'amount' } }],
        },
        message: '不支持的指标统计方式「median」',
      },
      {
        payload: {
          name: '看板',
          charts: [{ type: 'metric', formId: form.id, metric: { agg: 'count', field: 'amount' } }],
        },
        message: '「计数」指标不能指定字段',
      },
      {
        payload: { name: '看板', charts: [{ type: 'metric', formId: form.id, metric: { agg: 'sum' } }] },
        message: '请选择指标字段',
      },
      {
        payload: {
          name: '看板',
          charts: [{ type: 'metric', formId: form.id, metric: { agg: 'sum', field: 'ghost' } }],
        },
        message: '指标字段「ghost」不存在',
      },
      {
        payload: {
          name: '看板',
          charts: [{ type: 'metric', formId: form.id, metric: { agg: 'sum', field: 'title' } }],
        },
        message: '字段「标题」不是数值字段，不支持聚合「求和」',
      },
      {
        payload: {
          name: '看板',
          charts: [{ type: 'metric', formId: form.id, metric: { agg: 'avg', field: 'status' } }],
        },
        message: '字段「状态」不是数值字段，不支持聚合「平均值」',
      },
      {
        payload: {
          name: '看板',
          charts: [{ type: 'metric', formId: form.id, metric: { agg: 'max', field: 'secret_amount' } }],
        },
        message: '指标字段「机密金额」已隐藏',
      },
      {
        payload: { name: '看板', charts: [{ ...baseChart, filters: 'oops' }] },
        message: '筛选条件格式错误',
      },
      {
        payload: {
          name: '看板',
          charts: [{ ...baseChart, filters: [{ field: 'ghost', operator: 'eq', value: 'a' }] }],
        },
        message: '不支持的筛选字段「ghost」',
      },
      {
        payload: {
          name: '看板',
          charts: [{ ...baseChart, filters: [{ field: 'secret', operator: 'eq', value: 'a' }] }],
        },
        message: '筛选字段「机密」已隐藏',
      },
      {
        payload: {
          name: '看板',
          charts: [{ ...baseChart, filters: [{ field: 'title', operator: 'like', value: 'a' }] }],
        },
        message: '不支持的筛选运算符「like」',
      },
      {
        payload: {
          name: '看板',
          charts: [{ ...baseChart, filters: [{ field: 'amount', operator: 'contains', value: '1' }] }],
        },
        message: '字段「金额」不支持运算符「contains」',
      },
      {
        payload: {
          name: '看板',
          charts: [{ ...baseChart, filters: [{ field: 'amount', operator: 'between', value: [1] }] }],
        },
        message: '字段「金额」的筛选值必须是包含两个值的数组',
      },
      {
        payload: {
          name: '看板',
          charts: [{ ...baseChart, filters: [{ field: 'status', operator: 'eq', value: 'blocked' }] }],
        },
        message: '字段「状态」的值不在可选项中',
      },
      {
        payload: {
          name: '看板',
          charts: [
            { ...baseChart, id: 'c1' },
            { ...baseChart, id: 'c1' },
          ],
        },
        message: '图表标识「c1」重复',
      },
      { payload: { name: '看板', charts: [{ ...baseChart, id: 'bad id!' }] }, message: '图表标识不合法' },
    ];

    for (const item of cases) {
      const res = await createDashboard(item.payload);
      expect(res.status, JSON.stringify(item.payload)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
    }
    expect(await listDashboards()).toEqual([]);
  });

  test('字段白名单拒绝注入尝试（维度/指标/筛选/图表标识），业务表不受影响', async () => {
    const form = await createForm();
    // 建一条记录并确认业务表存在，便于注入尝试后校验数据未被破坏
    const recordRes = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '正常记录',
      amount: 100,
    });
    expect(recordRes.status).toBe(200);

    const injectionCases: Array<{ chart: Record<string, unknown>; message: string }> = [
      {
        chart: {
          type: 'bar',
          formId: form.id,
          dimension: 'amount`; DROP TABLE lc_form_1; --',
          metric: { agg: 'count' },
        },
        message: '维度字段',
      },
      {
        chart: {
          type: 'metric',
          formId: form.id,
          metric: { agg: 'sum', field: 'amount) FROM lc_form_1; --' },
        },
        message: '指标字段',
      },
      {
        chart: {
          type: 'metric',
          formId: form.id,
          metric: { agg: 'count' },
          filters: [{ field: '1=1 OR id', operator: 'eq', value: 1 }],
        },
        message: '不支持的筛选字段「1=1 OR id」',
      },
      {
        chart: {
          type: 'metric',
          formId: form.id,
          metric: { agg: 'count' },
          filters: [{ field: 'title', operator: 'eq; DROP TABLE lc_form_1', value: 'x' }],
        },
        message: '不支持的筛选运算符',
      },
      {
        chart: {
          id: 'c1; DROP TABLE lc_form_1',
          type: 'metric',
          formId: form.id,
          metric: { agg: 'count' },
        },
        message: '图表标识不合法',
      },
    ];
    for (const item of injectionCases) {
      const res = await createDashboard({ name: '注入测试', charts: [item.chart] });
      expect(res.status, JSON.stringify(item.chart)).toBe(400);
      expect(res.body.message, JSON.stringify(item.chart)).toContain(item.message);
    }
    // 筛选值中的注入字符串只会作为参数比较（合法保存，但查询时按字面值匹配）
    const literalRes = await createDashboard({
      name: '字面值筛选',
      charts: [
        {
          type: 'metric',
          formId: form.id,
          metric: { agg: 'count' },
          filters: [{ field: 'title', operator: 'eq', value: "' OR '1'='1" }],
        },
      ],
    });
    expect(literalRes.status).toBe(200);
    expect(await listDashboards()).toHaveLength(1);

    // 业务表与记录仍然完好
    const tableName = `lc_form_${form.id}`;
    const rows = await queryRows<{ total: number }>(
      `SELECT COUNT(*) AS total FROM \`${tableName}\` WHERE is_deleted = 0`,
    );
    expect(Number(rows[0].total)).toBe(1);
  });

  test('权限：看板管理接口需 dashboard-design 菜单权限；拥有该权限可读写并可获取设计器表单候选项', async () => {
    const form = await createForm();
    const created = await createDashboard({ name: '销售看板', charts: [] });
    expect(created.status).toBe(200);
    const dashboard = created.body.data as DashboardItemBody;

    // 无任何权限的普通用户：全部拒绝 403
    const nobodyRole = await createRole('nobody-role', { menuIds: [] });
    await createUser('nobody', [nobodyRole.id]);
    const nobodyToken = (await loginAs(app, 'nobody', 'nobody-pass')).token;
    const deniedChecks: Array<{
      method: 'get' | 'post' | 'put' | 'delete';
      url: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'get', url: '/api/dashboards' },
      { method: 'get', url: '/api/dashboards/options' },
      { method: 'get', url: `/api/dashboards/${dashboard.id}` },
      { method: 'get', url: `/api/dashboards/${dashboard.id}/data` },
      { method: 'post', url: '/api/dashboards', body: { name: 'x', charts: [] } },
      {
        method: 'post',
        url: '/api/dashboards/preview',
        body: { type: 'metric', formId: form.id, metric: { agg: 'count' } },
      },
      { method: 'put', url: `/api/dashboards/${dashboard.id}`, body: { name: 'x' } },
      { method: 'delete', url: `/api/dashboards/${dashboard.id}` },
      { method: 'post', url: '/api/dashboards/batch-delete', body: { ids: [dashboard.id] } },
    ];
    for (const check of deniedChecks) {
      const res = await withAuth(app.httpRequest()[check.method](check.url), nobodyToken).send(check.body ?? {});
      expect(res.status, `${check.method.toUpperCase()} ${check.url}`).toBe(403);
      expect(res.body.code).toBe(403);
      expect(res.body.data).toBeNull();
      expect(res.body.message).toContain('无权限访问');
    }

    // 拥有 dashboard-design 菜单及其固定按钮：看板 CRUD 与设计器候选项可用，但跨模块（表单/菜单/角色）仍 403
    const dashboardDesignId = await menuIdByCode('dashboard-design');
    const designerRole = await createRole('dashboard-designer-role', {
      menuIds: [dashboardDesignId],
      buttonConfigIds: await fixedButtonConfigIds('dashboard-design'),
    });
    await createUser('dashboard-designer', [designerRole.id]);
    const designerToken = (await loginAs(app, 'dashboard-designer', 'dashboard-designer-pass')).token;

    const optionsRes = await withAuth(app.httpRequest().get('/api/dashboards/options'), designerToken);
    expect(optionsRes.status).toBe(200);
    const forms = optionsRes.body.data.forms as Array<{ id: number; name: string; fields: Array<{ name: string }> }>;
    expect(forms.map((item) => item.id)).toEqual([form.id]);
    expect(forms[0].name).toBe('订单');
    expect(forms[0].fields.map((field) => field.name)).toContain('amount');

    const createdByDesigner = await createDashboard(
      {
        name: '设计器看板',
        charts: [{ type: 'metric', formId: form.id, metric: { agg: 'count' } }],
      },
      designerToken,
    );
    expect(createdByDesigner.status).toBe(200);
    const designerDashboard = createdByDesigner.body.data as DashboardItemBody;
    const list = await listDashboards(undefined, designerToken);
    expect(list.map((item) => item.id)).toEqual([dashboard.id, designerDashboard.id]);
    const detail = await getDashboard(designerDashboard.id, designerToken);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ name: '设计器看板' });
    const updated = await withAuth(
      app.httpRequest().put(`/api/dashboards/${designerDashboard.id}`),
      designerToken,
    ).send({
      name: '设计器看板（改）',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ name: '设计器看板（改）' });
    const removed = await withAuth(app.httpRequest().delete(`/api/dashboards/${designerDashboard.id}`), designerToken);
    expect(removed.status).toBe(200);

    for (const url of ['/api/forms', '/api/menus', '/api/views', '/api/roles']) {
      const denied = await withAuth(app.httpRequest().get(url), designerToken);
      expect(denied.status, url).toBe(403);
    }
  });

  describe('看板列表分页搜索与批量删除', () => {
    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片并与 keyword 组合', async () => {
      expect(await listDashboardsPage('')).toEqual({ list: [], total: 0, page: 1, pageSize: 20 });

      for (let index = 1; index <= 11; index += 1) {
        const res = await createDashboard({ name: `批量看板${String(index).padStart(2, '0')}`, charts: [] });
        expect(res.status).toBe(200);
      }
      const all = await listDashboardsPage();
      expect(all.total).toBe(11);
      const first = await listDashboardsPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 11, page: 1, pageSize: 10 });
      expect(first.list.map((item) => item.id)).toEqual(all.list.slice(0, 10).map((item) => item.id));
      const second = await listDashboardsPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(second.list.map((item) => item.name)).toEqual(['批量看板11']);

      const filtered = await listDashboardsPage(`?keyword=${encodeURIComponent('批量看板')}&page=2&pageSize=10`);
      expect(filtered).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(filtered.list.map((item) => item.name)).toEqual(['批量看板11']);

      expect(await listDashboardsPage('?page=5&pageSize=10')).toMatchObject({
        total: 11,
        page: 5,
        pageSize: 10,
        list: [],
      });
      for (const size of [10, 20, 50, 100]) {
        expect((await listDashboardsPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('分页参数非法返回 400 明确提示', async () => {
      for (const query of ['?pageSize=15', '?pageSize=0', '?pageSize=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/dashboards${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '每页条数只能是 10/20/50/100', data: null });
      }
      for (const query of ['?page=0', '?page=-1', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/dashboards${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '页码参数不正确', data: null });
      }
    });

    test('批量删除看板：整批软删，返回 data: null；列表与详情不再可见', async () => {
      const first = (await createDashboard({ name: '待删看板一', charts: [] })).body.data as DashboardItemBody;
      const second = (await createDashboard({ name: '待删看板二', charts: [] })).body.data as DashboardItemBody;

      const res = await batchDeleteDashboards([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect(await listDashboards()).toEqual([]);
      expect((await getDashboard(first.id)).status).toBe(404);
      expect((await getDashboard(second.id)).status).toBe(404);
    });

    test('整批原子：包含不存在或已软删的看板时整批失败并指出具体 ID，其他看板不被删除', async () => {
      const active = (await createDashboard({ name: '保留看板', charts: [] })).body.data as DashboardItemBody;
      const removed = (await createDashboard({ name: '已删看板', charts: [] })).body.data as DashboardItemBody;
      expect((await withAuth(app.httpRequest().delete(`/api/dashboards/${removed.id}`))).status).toBe(200);

      const missing = await batchDeleteDashboards([active.id, 999999]);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '看板不存在（ID：999999）', data: null });

      const deleted = await batchDeleteDashboards([active.id, removed.id]);
      expect(deleted.status).toBe(404);
      expect(deleted.body).toEqual({ code: 404, message: `看板不存在（ID：${removed.id}）`, data: null });

      expect((await listDashboards()).map((item) => item.id)).toEqual([active.id]);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/dashboards/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/dashboards/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
    });
  });
});
