import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface RecordPageBody {
  list: Array<Record<string, unknown> & { id: number }>;
  total: number;
  page: number;
  pageSize: number;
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

const CUSTOMER_FIELDS = [
  { name: 'customer_name', label: '客户名称', type: 'input', required: true },
  {
    name: 'level',
    label: '客户等级',
    type: 'select',
    options: [
      { label: '重点客户', value: 'vip' },
      { label: '普通客户', value: 'normal' },
    ],
  },
  { name: 'credit', label: '授信额度', type: 'number' },
  { name: 'remark', label: '备注', type: 'textarea', hidden: true },
];

const AGENT_FIELDS = [
  { name: 'agent_name', label: '代理名称', type: 'input', required: true },
  { name: 'region', label: '区域', type: 'input' },
];

function orderFields(customerFormId: number, agentFormId: number) {
  return [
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
    { name: 'customer', label: '客户', type: 'relation', targetFormId: customerFormId },
    { name: 'agent', label: '代理', type: 'relation', targetFormId: agentFormId },
  ];
}

describe('组合多个表单（join）视图数据查询：LEFT JOIN、关联字段搜索/筛选/分页、白名单与参数化（Seam A）', () => {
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
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(name: string, fields: unknown[]): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ name, fields });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createRecord(formId: number, data: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(data);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createView(payload: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/views')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function dataQuery(viewId: number, params: { page?: number; pageSize?: number; filters?: unknown } = {}) {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.pageSize !== undefined) search.set('pageSize', String(params.pageSize));
    if (params.filters !== undefined) {
      search.set('filters', typeof params.filters === 'string' ? params.filters : JSON.stringify(params.filters));
    }
    const qs = search.toString();
    return withAuth(app.httpRequest().get(`/api/views/${viewId}/data${qs ? `?${qs}` : ''}`));
  }

  async function queryOk(
    viewId: number,
    params: { page?: number; pageSize?: number; filters?: unknown } = {},
  ): Promise<RecordPageBody> {
    const res = await dataQuery(viewId, params);
    expect(res.status, JSON.stringify(params)).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RecordPageBody;
  }

  interface Seeded {
    viewId: number;
    formId: number;
    ids: { o1: number; o2: number; o3: number; o4: number; o5: number };
  }

  async function seed(): Promise<Seeded> {
    const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
    const agentFormId = await createForm('代理', AGENT_FIELDS);
    const c1 = await createRecord(customerFormId, { customer_name: '客户甲', level: 'vip', credit: 500 });
    const c2 = await createRecord(customerFormId, { customer_name: '客户乙', level: 'normal', credit: 100 });
    const cDeleted = await createRecord(customerFormId, { customer_name: '已删客户', level: 'vip', credit: 999 });
    const a1 = await createRecord(agentFormId, { agent_name: '代理一', region: '华东' });
    const a2 = await createRecord(agentFormId, { agent_name: '代理二', region: '华北' });

    const formId = await createForm('订单', orderFields(customerFormId, agentFormId));
    const o1 = await createRecord(formId, {
      title: 'Alpha 订单',
      amount: 100,
      status: 'todo',
      customer: c1,
      agent: a1,
    });
    const o2 = await createRecord(formId, {
      title: 'Beta 订单',
      amount: 250,
      status: 'done',
      customer: c2,
      agent: a2,
    });
    const o3 = await createRecord(formId, { title: 'Gamma 订单', amount: 50, status: 'todo' });
    const o4 = await createRecord(formId, {
      title: 'Delta 订单',
      amount: 80,
      status: 'done',
      customer: cDeleted,
      agent: a1,
    });
    const o5 = await createRecord(formId, {
      title: '已删订单',
      amount: 999,
      status: 'done',
      customer: c1,
      agent: a1,
    });
    // 先创建引用 cDeleted 的订单 o4，再软删客户记录（保留历史引用）；o5 软删后应从列表排除
    const delCustomer = await withAuth(app.httpRequest().delete(`/api/forms/${customerFormId}/records/${cDeleted}`));
    expect(delCustomer.status).toBe(200);
    const delOrder = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${o5}`));
    expect(delOrder.status).toBe(200);

    const viewId = await createView({
      name: '订单组合视图',
      sourceType: 'join',
      formId,
      columns: [
        { field: 'title', title: '订单标题' },
        { field: 'customer.customer_name', title: '客户名称' },
        { field: 'customer.level', title: '客户等级', format: 'option' },
        { field: 'customer.credit', title: '授信额度' },
        { field: 'agent.agent_name', title: '代理名称' },
      ],
      searchItems: [
        { field: 'customer.customer_name', operator: 'contains', control: 'input' },
        { field: 'customer.level', operator: 'eq', control: 'select' },
        { field: 'agent.region', operator: 'contains', control: 'input' },
        { field: 'customer.credit', operator: 'gte', control: 'number' },
      ],
      pageSize: 20,
    });
    return { viewId, formId, ids: { o1, o2, o3, o4, o5 } };
  }

  function idsOf(page: RecordPageBody): number[] {
    return page.list.map((record) => record.id);
  }

  test('组合查询：LEFT JOIN 带出被关联表单展示列，未关联/已删关联/已删主记录处理正确，分页与 total 正确', async () => {
    const { viewId, ids } = await seed();

    const page = await queryOk(viewId);
    expect(page).toMatchObject({ total: 4, page: 1, pageSize: 20 });
    // 主表创建时间倒序（同秒按 id 倒序）；已软删主记录排除
    expect(idsOf(page)).toEqual([ids.o4, ids.o3, ids.o2, ids.o1]);

    const byId = new Map(page.list.map((record) => [record.id, record]));
    // 正常关联：主表字段 + 业务组件显示名 + 被关联表单字段（合成键 relation.target）
    expect(byId.get(ids.o1)).toMatchObject({
      title: 'Alpha 订单',
      amount: 100,
      status: 'todo',
      'customer.customer_name': '客户甲',
      'customer.level': 'vip',
      'customer.credit': 500,
      'agent.agent_name': '代理一',
      customerTitle: '客户甲',
      agentTitle: '代理一',
    });
    expect(byId.get(ids.o1)!.createdAt).toBeTruthy();
    expect(byId.get(ids.o1)!.flowStatus).toBe('none');
    expect(byId.get(ids.o2)).toMatchObject({
      title: 'Beta 订单',
      'customer.customer_name': '客户乙',
      'customer.level': 'normal',
      'customer.credit': 100,
      'agent.agent_name': '代理二',
      customerTitle: '客户乙',
    });
    // 未关联任何记录：LEFT JOIN 带出的列为 null
    expect(byId.get(ids.o3)).toMatchObject({
      title: 'Gamma 订单',
      'customer.customer_name': null,
      'customer.level': null,
      'customer.credit': null,
      'agent.agent_name': null,
      customerTitle: null,
      agentTitle: null,
    });
    // 关联记录已软删：被关联列与标题均为 null，但主记录仍保留
    expect(byId.get(ids.o4)).toMatchObject({
      title: 'Delta 订单',
      'customer.customer_name': null,
      'customer.level': null,
      'customer.credit': null,
      'agent.agent_name': '代理一',
      customerTitle: null,
      agentTitle: '代理一',
    });
    expect(page.list.map((record) => record.title)).not.toContain('已删订单');

    // 分页：页码 / pageSize 覆盖；越界页返回空列表
    const first = await queryOk(viewId, { page: 1, pageSize: 2 });
    expect(first).toMatchObject({ total: 4, page: 1, pageSize: 2 });
    expect(idsOf(first)).toEqual([ids.o4, ids.o3]);
    const second = await queryOk(viewId, { page: 2, pageSize: 2 });
    expect(second).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect(idsOf(second)).toEqual([ids.o2, ids.o1]);
    const beyond = await queryOk(viewId, { page: 5 });
    expect(beyond).toMatchObject({ total: 4, page: 5, pageSize: 20 });
    expect(beyond.list).toEqual([]);

    // 非法分页参数被拒
    const tooLarge = await dataQuery(viewId, { pageSize: 101 });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.body.message).toContain('分页参数不合法');
    const zeroPage = await dataQuery(viewId, { page: 0 });
    expect(zeroPage.status).toBe(400);
    expect(zeroPage.body.message).toContain('分页参数不合法');
  });

  test('组合查询：可在被关联字段上筛选（eq/ne/contains/gt/gte/between），多条件 AND，筛选+分页正确', async () => {
    const { viewId, ids } = await seed();

    // 被关联文本字段：contains / eq / ne
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [{ field: 'customer.customer_name', operator: 'contains', value: '客户甲' }],
        }),
      ),
    ).toEqual([ids.o1]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.customer_name', operator: 'eq', value: '客户乙' }] })),
    ).toEqual([ids.o2]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.customer_name', operator: 'ne', value: '客户甲' }] })),
    ).toEqual([ids.o2]);
    // 第二个关联字段
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'agent.region', operator: 'contains', value: '华东' }] })),
    ).toEqual([ids.o4, ids.o1]);

    // 被关联选项字段（eq/ne）
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.level', operator: 'eq', value: 'vip' }] })),
    ).toEqual([ids.o1]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.level', operator: 'ne', value: 'vip' }] })),
    ).toEqual([ids.o2]);

    // 被关联数字字段（gt/gte/lt/lte/between）
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.credit', operator: 'gte', value: 500 }] })),
    ).toEqual([ids.o1]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.credit', operator: 'gt', value: 100 }] })),
    ).toEqual([ids.o1]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.credit', operator: 'lt', value: 500 }] })),
    ).toEqual([ids.o2]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer.credit', operator: 'between', value: [100, 500] }] })),
    ).toEqual([ids.o2, ids.o1]);

    // 主表字段与被关联字段组合（AND），以及多个被关联字段组合
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [
            { field: 'customer.level', operator: 'eq', value: 'vip' },
            { field: 'status', operator: 'eq', value: 'todo' },
          ],
        }),
      ),
    ).toEqual([ids.o1]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [
            { field: 'status', operator: 'eq', value: 'done' },
            { field: 'agent.region', operator: 'contains', value: '华东' },
          ],
        }),
      ),
    ).toEqual([ids.o4]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [
            { field: 'customer.credit', operator: 'gte', value: 50 },
            { field: 'customer.customer_name', operator: 'contains', value: '客户' },
          ],
        }),
      ),
    ).toEqual([ids.o2, ids.o1]);
    // 主表字段筛选照常可用
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'contains', value: '订单' }] })),
    ).toEqual([ids.o4, ids.o3, ids.o2, ids.o1]);

    // 筛选 + 分页
    const filteredSorted = await queryOk(viewId, {
      filters: [{ field: 'customer.credit', operator: 'gte', value: 50 }],
    });
    expect(filteredSorted.total).toBe(2);
    const paged = await queryOk(viewId, {
      page: 2,
      pageSize: 1,
      filters: [{ field: 'customer.credit', operator: 'gte', value: 50 }],
    });
    expect(paged).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(idsOf(paged)).toEqual([ids.o1]);
  });

  test('组合查询：被关联字段筛选仍只接受白名单字段并参数化（注入按字面量、非法字段/运算符/值 400）', async () => {
    const { viewId } = await seed();

    const injection = await queryOk(viewId, {
      filters: [{ field: 'customer.customer_name', operator: 'contains', value: "' OR 1=1 -- " }],
    });
    expect(injection.total).toBe(0);
    expect(injection.list).toEqual([]);
    const quoteInjection = await queryOk(viewId, {
      filters: [{ field: 'agent.region', operator: 'eq', value: "x'; DELETE FROM form_def; --" }],
    });
    expect(quoteInjection.total).toBe(0);
    // 数据未被破坏
    expect((await queryOk(viewId)).total).toBe(4);

    const cases: Array<{ filters: unknown; message: string }> = [
      { filters: [{ field: 'ghost.x', operator: 'eq', value: 'a' }], message: '不支持的筛选字段「ghost.x」' },
      { filters: [{ field: 'title.x', operator: 'eq', value: 'a' }], message: '不支持的筛选字段「title.x」' },
      {
        filters: [{ field: 'customer.nope', operator: 'eq', value: 'a' }],
        message: '不支持的筛选字段「customer.nope」',
      },
      {
        filters: [{ field: 'customer.remark', operator: 'eq', value: 'a' }],
        message: '不支持的筛选字段「customer.remark」',
      },
      {
        filters: [{ field: 'customer.credit', operator: 'contains', value: '5' }],
        message: '字段「客户 / 授信额度」不支持运算符「contains」',
      },
      {
        filters: [{ field: 'customer.level', operator: 'eq', value: 'unknown' }],
        message: '值不在可选项中',
      },
      {
        filters: [{ field: 'customer.credit', operator: 'between', value: [1] }],
        message: '筛选值必须是包含两个值的数组',
      },
      { filters: 'not-json', message: '筛选条件格式错误' },
    ];
    for (const item of cases) {
      const res = await dataQuery(viewId, { filters: item.filters });
      expect(res.status, JSON.stringify(item.filters)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.filters)).toContain(item.message);
    }
  });

  test('单表单视图不自动 join：组合字段只在 join 视图中可用', async () => {
    const { formId } = await seed();
    const singleViewId = await createView({ name: '订单单表视图', formId });
    const res = await dataQuery(singleViewId, {
      filters: [{ field: 'customer.customer_name', operator: 'eq', value: '客户甲' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('不支持的筛选字段「customer.customer_name」');
    const ok = await queryOk(singleViewId);
    expect(ok.total).toBe(4);
    expect(ok.list[0]).not.toHaveProperty('customer.customer_name');
  });
});
