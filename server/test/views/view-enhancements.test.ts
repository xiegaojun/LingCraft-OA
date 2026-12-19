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

interface ViewJoinBody {
  alias: string;
  formId: number;
  leftField: string;
  rightField: string;
}

interface ViewBody {
  id: number;
  name: string;
  sourceType: string;
  filters?: unknown;
  joins: ViewJoinBody[];
  selectionMode: string;
  columns: Array<{ field: string; title: string; order: number }>;
  searchItems: Array<{ field: string; operator: string; control: string }>;
  joinedFields: Array<{ name: string; label: string; type: string }>;
  buttons: Array<{ buttonId: number; label: string; icon: string; position: string; visible: boolean; sort: number }>;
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
  { name: 'code', label: '客户编码', type: 'input' },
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
  { name: 'owner', label: '负责人', type: 'userSelect' },
  { name: 'remark', label: '备注', type: 'input', hidden: true },
];

const AGENT_FIELDS = [
  { name: 'agent_name', label: '代理名称', type: 'input', required: true },
  { name: 'code', label: '代理编码', type: 'input' },
  { name: 'region', label: '区域', type: 'input' },
];

describe('视图增强：显式 JOIN 配置、全量字段、搜索控件与按钮（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminName: string;
  let adminId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminName = login.body.data.user.name;
    adminId = login.body.data.user.id;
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

  async function createView(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/views')).send(payload);
  }

  async function createViewOk(payload: Record<string, unknown>): Promise<ViewBody> {
    const res = await createView(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as ViewBody;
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
    customerFormId: number;
    agentFormId: number;
    orderFormId: number;
    ids: { o1: number; o2: number; o3: number; o4: number; o5: number };
  }

  async function seedForms(): Promise<{ customerFormId: number; agentFormId: number; orderFormId: number }> {
    const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
    const agentFormId = await createForm('代理', AGENT_FIELDS);
    const orderFormId = await createForm('订单', [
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
      { name: 'agent_code', label: '代理编码', type: 'input' },
      { name: 'buyer', label: '采购员', type: 'userSelect' },
    ]);
    return { customerFormId, agentFormId, orderFormId };
  }

  async function seed(): Promise<Seeded> {
    const { customerFormId, agentFormId, orderFormId } = await seedForms();
    const c1 = await createRecord(customerFormId, {
      customer_name: '客户甲',
      code: 'C1',
      level: 'vip',
      credit: 500,
      owner: 1,
    });
    const c2 = await createRecord(customerFormId, {
      customer_name: '客户乙',
      code: 'C2',
      level: 'normal',
      credit: 100,
      owner: 1,
    });
    const cDeleted = await createRecord(customerFormId, {
      customer_name: '已删客户',
      code: 'C3',
      level: 'vip',
      credit: 999,
    });
    await createRecord(agentFormId, { agent_name: '代理一', code: 'A1', region: '华东' });
    await createRecord(agentFormId, { agent_name: '代理二', code: 'A2', region: '华北' });

    const o1 = await createRecord(orderFormId, {
      title: 'Alpha 订单',
      amount: 100,
      status: 'todo',
      customer: c1,
      agent_code: 'A1',
      buyer: 1,
    });
    const o2 = await createRecord(orderFormId, {
      title: 'Beta 订单',
      amount: 250,
      status: 'done',
      customer: c2,
      agent_code: 'A2',
      buyer: 1,
    });
    const o3 = await createRecord(orderFormId, { title: 'Gamma 订单', amount: 50, status: 'todo', agent_code: 'A9' });
    const o4 = await createRecord(orderFormId, {
      title: 'Delta 订单',
      amount: 80,
      status: 'done',
      customer: cDeleted,
      agent_code: 'A1',
    });
    const o5 = await createRecord(orderFormId, {
      title: '已删订单',
      amount: 999,
      status: 'done',
      customer: c1,
      agent_code: 'A1',
      buyer: 1,
    });
    expect(
      (await withAuth(app.httpRequest().delete(`/api/forms/${customerFormId}/records/${cDeleted}`))).status,
    ).toBe(200);
    expect((await withAuth(app.httpRequest().delete(`/api/forms/${orderFormId}/records/${o5}`))).status).toBe(200);
    return {
      customerFormId,
      agentFormId,
      orderFormId,
      ids: { o1, o2, o3, o4, o5 },
    };
  }

  const explicitJoins = (customerFormId: number, agentFormId: number) => [
    { alias: 'cust', formId: customerFormId, leftField: 'customer', rightField: 'id' },
    { alias: 'agt', formId: agentFormId, leftField: 'agent_code', rightField: 'code' },
  ];

  function idsOf(page: RecordPageBody): number[] {
    return page.list.map((record) => record.id);
  }

  describe('显式 JOIN（多表单关联关系）', () => {
    test('显式关联配置可保存并返回 joins/别名分组字段；运行时 LEFT JOIN 带出被关联表字段', async () => {
      const { customerFormId, agentFormId, orderFormId, ids } = await seed();
      const view = await createViewOk({
        name: '订单显式关联',
        sourceType: 'join',
        formId: orderFormId,
        joins: explicitJoins(customerFormId, agentFormId),
        columns: [
          { field: 'title', title: '订单标题' },
          { field: 'cust.customer_name', title: '客户名称' },
          { field: 'cust.level', title: '客户等级', format: 'option' },
          { field: 'cust.credit', title: '授信额度' },
          { field: 'cust.ownerName', title: '客户负责人' },
          { field: 'cust.createdAt', title: '客户创建时间' },
          { field: 'cust.id', title: '客户ID' },
          { field: 'agt.agent_name', title: '代理名称' },
          { field: 'agt.region', title: '代理区域' },
        ],
        searchItems: [
          { field: 'cust.customer_name', operator: 'contains', control: 'input' },
          { field: 'agt.region', operator: 'contains', control: 'input' },
          { field: 'cust.credit', operator: 'gte', control: 'number' },
        ],
        pageSize: 20,
      });
      expect(view.joins).toEqual(explicitJoins(customerFormId, agentFormId));
      expect(view.sourceType).toBe('join');
      expect(view.columns.map((col) => col.field)).toEqual([
        'title',
        'cust.customer_name',
        'cust.level',
        'cust.credit',
        'cust.ownerName',
        'cust.createdAt',
        'cust.id',
        'agt.agent_name',
        'agt.region',
      ]);
      // 显式关联的被关联字段按别名寻址（含系统字段与派生显示字段）
      const joinedNames = view.joinedFields.map((field) => field.name);
      expect(joinedNames).toContain('cust.customer_name');
      expect(joinedNames).toContain('cust.level');
      expect(joinedNames).toContain('cust.credit');
      expect(joinedNames).toContain('cust.ownerName');
      expect(joinedNames).toContain('cust.createdAt');
      expect(joinedNames).toContain('cust.id');
      expect(joinedNames).toContain('agt.agent_name');
      expect(joinedNames).toContain('agt.code');
      expect(joinedNames).not.toContain('cust.remark');
      expect(view.joinedFields.find((field) => field.name === 'cust.customer_name')).toMatchObject({
        label: 'cust / 客户名称',
        type: 'input',
      });

      const page = await queryOk(view.id);
      expect(page).toMatchObject({ total: 4, page: 1, pageSize: 20 });
      expect(idsOf(page)).toEqual([ids.o4, ids.o3, ids.o2, ids.o1]);
      const byId = new Map(page.list.map((record) => [record.id, record]));

      // 两条显式关联分别按 relation=id 与 agent_code=code 等值 LEFT JOIN
      expect(byId.get(ids.o1)).toMatchObject({
        title: 'Alpha 订单',
        'cust.customer_name': '客户甲',
        'cust.level': 'vip',
        'cust.credit': 500,
        'cust.ownerName': adminName,
        'agt.agent_name': '代理一',
        'agt.region': '华东',
      });
      expect(byId.get(ids.o1)!['cust.createdAt']).toBeTruthy();
      expect(typeof byId.get(ids.o1)!['cust.id']).toBe('number');
      expect(byId.get(ids.o2)).toMatchObject({
        'cust.customer_name': '客户乙',
        'cust.level': 'normal',
        'agt.agent_name': '代理二',
        'agt.region': '华北',
      });
      // 未匹配：全部被关联列为 null
      expect(byId.get(ids.o3)).toMatchObject({
        'cust.customer_name': null,
        'cust.level': null,
        'cust.credit': null,
        'agt.agent_name': null,
        'agt.region': null,
      });
      // 被关联客户记录已软删：cust 列为 null，但按编码等值的 agt 仍带出
      expect(byId.get(ids.o4)).toMatchObject({
        'cust.customer_name': null,
        'cust.credit': null,
        'agt.agent_name': '代理一',
        'agt.region': '华东',
      });

      // 被关联字段筛选：contains / eq / gte 多条件 AND
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'cust.customer_name', operator: 'contains', value: '客户甲' }] })),
      ).toEqual([ids.o1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'agt.region', operator: 'contains', value: '华东' }] })),
      ).toEqual([ids.o4, ids.o1]);
      expect(
        idsOf(
          await queryOk(view.id, {
            filters: [
              { field: 'cust.credit', operator: 'gte', value: 100 },
              { field: 'agt.region', operator: 'contains', value: '华' },
            ],
          }),
        ),
      ).toEqual([ids.o2, ids.o1]);
      expect(
        idsOf(
          await queryOk(view.id, {
            filters: [{ field: 'cust.customer_name', operator: 'contains', value: "' OR 1=1 -- " }],
          }),
        ),
      ).toEqual([]);
      // 筛选 + 分页
      const paged = await queryOk(view.id, {
        page: 2,
        pageSize: 1,
        filters: [{ field: 'cust.credit', operator: 'gte', value: 50 }],
      });
      expect(paged).toMatchObject({ total: 2, page: 2, pageSize: 1 });
      expect(idsOf(paged)).toEqual([ids.o1]);
    });

    test('显式关联支持任意字段等值并可用被关联表派生字段/系统字段筛选', async () => {
      const { customerFormId, agentFormId, orderFormId, ids } = await seed();
      const view = await createViewOk({
        name: '显式关联派生筛选',
        sourceType: 'join',
        formId: orderFormId,
        joins: explicitJoins(customerFormId, agentFormId),
        columns: [
          { field: 'title' },
          { field: 'cust.ownerName' },
          { field: 'cust.createdAt' },
          { field: 'buyerName' },
        ],
      });
      // 被关联派生字段 ownerName：委托后台按关联表业务组件显示名筛选
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'cust.ownerName', operator: 'eq', value: adminName }] })),
      ).toEqual([ids.o2, ids.o1]);
      // 被关联系统字段 createdAt：存在性筛选
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'cust.createdAt', operator: 'notNull', value: null }] })),
      ).toEqual([ids.o2, ids.o1]);
      // 被关联系统字段 id（number 类型运算符）
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'cust.id', operator: 'gte', value: 1 }] })),
      ).toEqual([ids.o2, ids.o1]);

      // 主表派生字段 buyerName / 系统字段 flowStatus 也可筛选
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'buyerName', operator: 'eq', value: adminName }] })),
      ).toEqual([ids.o2, ids.o1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'flowStatus', operator: 'eq', value: 'none' }] })),
      ).toEqual([ids.o4, ids.o3, ids.o2, ids.o1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'createdAt', operator: 'gte', value: '2000-01-01 00:00:00' }] })),
      ).toEqual([ids.o4, ids.o3, ids.o2, ids.o1]);
    });

    test('非法显式关联配置被 400 拒绝（别名/表单/字段/重复/非 join 数据源/列引用）', async () => {
      const { customerFormId, agentFormId, orderFormId } = await seedForms();
      const formWithSubform = await createForm('子表主单', [
        { name: 'title', label: '标题', type: 'input', required: true },
        {
          name: 'items',
          label: '明细',
          type: 'subform',
          subFields: [{ name: 'item_name', label: '品名', type: 'input' }],
        },
      ]);
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        {
          payload: { name: 'j', sourceType: 'join', formId: orderFormId, joins: 'x' },
          message: '关联关系配置格式错误',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: '', formId: customerFormId, leftField: 'customer', rightField: 'id' }],
          },
          message: '第 1 个关联关系的别名不能为空',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: '1bad', formId: customerFormId, leftField: 'customer', rightField: 'id' }],
          },
          message: '关联关系「1bad」的别名不合法',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'a-b', formId: customerFormId, leftField: 'customer', rightField: 'id' }],
          },
          message: '关联关系「a-b」的别名不合法',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [
              { alias: 'cust', formId: customerFormId, leftField: 'customer', rightField: 'id' },
              { alias: 'cust', formId: agentFormId, leftField: 'agent_code', rightField: 'code' },
            ],
          },
          message: '关联关系别名「cust」重复',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', leftField: 'customer', rightField: 'id' }],
          },
          message: '关联关系「cust」未指定被关联表单',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', formId: 999999, leftField: 'customer', rightField: 'id' }],
          },
          message: '关联关系「cust」的被关联表单不存在',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', formId: customerFormId, leftField: '', rightField: 'id' }],
          },
          message: '关联关系「cust」未指定主表字段',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', formId: customerFormId, leftField: 'customer', rightField: '' }],
          },
          message: '关联关系「cust」未指定被关联表字段',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', formId: customerFormId, leftField: 'ghost', rightField: 'id' }],
          },
          message: '关联关系「cust」的主表字段「ghost」不存在',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', formId: customerFormId, leftField: 'customer', rightField: 'ghost' }],
          },
          message: '关联关系「cust」的被关联表字段「ghost」不存在',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: [{ alias: 'cust', formId: customerFormId, leftField: 'customer', rightField: 'remark' }],
          },
          message: '关联关系「cust」的被关联表字段「remark」已隐藏',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: formWithSubform,
            joins: [{ alias: 'cust', formId: customerFormId, leftField: 'items', rightField: 'id' }],
          },
          message: '关联关系「cust」的主表字段「items」不支持子表单',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: explicitJoins(customerFormId, agentFormId),
            columns: [{ field: 'customer.customer_name' }],
          },
          message: '列字段「customer.customer_name」不存在：关联关系「customer」未配置',
        },
        {
          payload: {
            name: 'j',
            sourceType: 'join',
            formId: orderFormId,
            joins: explicitJoins(customerFormId, agentFormId),
            columns: [{ field: 'cust.nope' }],
          },
          message: '列字段「cust.nope」不存在：被关联表单「客户」中不存在字段「nope」',
        },
        {
          payload: { name: 'j', sourceType: 'single', formId: orderFormId, joins: explicitJoins(customerFormId, agentFormId) },
          message: '仅组合多个表单数据源支持关联关系',
        },
      ];
      for (const item of cases) {
        const res = await createView(item.payload);
        expect(res.status, JSON.stringify(item.payload)).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.message, JSON.stringify(item.payload)).toContain(item.message);
      }
    });

    test('编辑视图可修改显式关联并按新配置重新校验既有列；清空关联后回退旧的自动 JOIN 兼容', async () => {
      const { customerFormId, agentFormId, orderFormId } = await seedForms();
      const view = await createViewOk({
        name: '可改关联视图',
        sourceType: 'join',
        formId: orderFormId,
        joins: explicitJoins(customerFormId, agentFormId),
        columns: [{ field: 'title' }, { field: 'cust.customer_name' }],
      });

      // 改别名为 buyer 后旧列 cust.customer_name 失效 → 400 且原配置不变
      const bad = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
        joins: [{ alias: 'buyer', formId: customerFormId, leftField: 'customer', rightField: 'id' }],
      });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain('关联关系「cust」未配置');
      const afterBad = await withAuth(app.httpRequest().get(`/api/views/${view.id}`));
      expect((afterBad.body.data as ViewBody).joins).toEqual(explicitJoins(customerFormId, agentFormId));

      // 同时改关联与列 → 成功
      const ok = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
        joins: [{ alias: 'buyer', formId: customerFormId, leftField: 'customer', rightField: 'id' }],
        columns: [{ field: 'title' }, { field: 'buyer.customer_name' }],
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((ok.body.data as ViewBody).joins).toEqual([
        { alias: 'buyer', formId: customerFormId, leftField: 'customer', rightField: 'id' },
      ]);
      expect((ok.body.data as ViewBody).joinedFields.map((field) => field.name)).toContain('buyer.customer_name');

      // 清空显式关联 → 回退旧的经关联表单字段自动 JOIN（customer.customer_name 重新可用）
      const fallback = await withAuth(app.httpRequest().put(`/api/views/${view.id}`)).send({
        joins: [],
        columns: [{ field: 'title' }, { field: 'customer.customer_name' }],
      });
      expect(fallback.status, JSON.stringify(fallback.body)).toBe(200);
      expect((fallback.body.data as ViewBody).joins).toEqual([]);
      expect((fallback.body.data as ViewBody).columns.map((col) => col.field)).toEqual([
        'title',
        'customer.customer_name',
      ]);
    });

    test('旧组合视图（未配置显式关联）沿用经关联表单字段自动 JOIN，返回 joins 为空数组', async () => {
      const { orderFormId, ids } = await seed();
      const view = await createViewOk({
        name: '旧组合视图',
        sourceType: 'join',
        formId: orderFormId,
        columns: [{ field: 'title' }, { field: 'customer.customer_name' }],
        searchItems: [{ field: 'customer.customer_name', operator: 'contains', control: 'input' }],
      });
      expect(view.joins).toEqual([]);
      expect(view.joinedFields.map((field) => field.name)).toEqual([
        'customer.customer_name',
        'customer.code',
        'customer.level',
        'customer.credit',
        'customer.owner',
      ]);
      const page = await queryOk(view.id, {
        filters: [{ field: 'customer.customer_name', operator: 'contains', value: '客户甲' }],
      });
      expect(idsOf(page)).toEqual([ids.o1]);
      expect(page.list[0]).toMatchObject({ 'customer.customer_name': '客户甲' });
    });
  });

  describe('列字段全量：业务组件派生显示字段与系统字段', () => {
    test('单表单视图列/搜索项可选派生字段（Name/Names/Title）与系统字段，运行时带出、筛选与非法校验', async () => {
      const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
      const c1 = await createRecord(customerFormId, {
        customer_name: '客户甲',
        code: 'C1',
        level: 'vip',
        credit: 300,
      });
      const formId = await createForm('全量字段订单', [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'owner', label: '负责人', type: 'userSelect' },
        { name: 'dept', label: '归属部门', type: 'deptSelect' },
        { name: 'members', label: '成员', type: 'userPicker', multiple: true },
        { name: 'customer', label: '客户', type: 'relation', targetFormId: customerFormId },
      ]);
      const r1 = await createRecord(formId, {
        title: '全量甲',
        owner: adminId,
        dept: 1,
        members: [adminId],
        customer: c1,
      });
      const r2 = await createRecord(formId, { title: '全量乙' });

      const view = await createViewOk({
        name: '全量字段视图',
        formId,
        columns: [
          { field: 'title' },
          { field: 'ownerName', title: '负责人姓名' },
          { field: 'deptName' },
          { field: 'membersNames' },
          { field: 'customerTitle' },
          { field: 'id' },
          { field: 'createdAt' },
          { field: 'flowStatus' },
        ],
        searchItems: [
          { field: 'ownerName', operator: 'eq' },
          { field: 'customerTitle', operator: 'contains', control: 'input' },
          { field: 'flowStatus', operator: 'eq', control: 'input' },
        ],
      });
      expect(view.columns.map((col) => col.field)).toEqual([
        'title',
        'ownerName',
        'deptName',
        'membersNames',
        'customerTitle',
        'id',
        'createdAt',
        'flowStatus',
      ]);
      expect(view.columns.find((col) => col.field === 'ownerName')).toMatchObject({ title: '负责人姓名' });
      expect(view.columns.find((col) => col.field === 'deptName')).toMatchObject({ title: '归属部门名称' });
      expect(view.searchItems.map((item) => item.control)).toEqual(['input', 'input', 'input']);

      const page = await queryOk(view.id);
      expect(page.total).toBe(2);
      const byId = new Map(page.list.map((record) => [record.id, record]));
      expect(byId.get(r1)).toMatchObject({
        ownerName: adminName,
        deptName: '总部',
        membersNames: [adminName],
        customerTitle: '客户甲',
        id: r1,
        flowStatus: 'none',
      });
      expect(byId.get(r1)!.createdAt).toBeTruthy();
      expect(byId.get(r2)).toMatchObject({
        ownerName: null,
        deptName: null,
        membersNames: [],
        customerTitle: null,
        flowStatus: 'none',
      });

      // 派生字段与系统字段筛选（Name/Names/Title 文本语义、系统时间/枚举）
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'ownerName', operator: 'eq', value: adminName }] })),
      ).toEqual([r1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'deptName', operator: 'contains', value: '总' }] })),
      ).toEqual([r1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'membersNames', operator: 'contains', value: adminName }] })),
      ).toEqual([r1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'customerTitle', operator: 'eq', value: '客户甲' }] })),
      ).toEqual([r1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'flowStatus', operator: 'eq', value: 'none' }] })),
      ).toEqual([r2, r1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'createdAt', operator: 'gte', value: '2000-01-01 00:00:00' }] })),
      ).toEqual([r2, r1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'id', operator: 'eq', value: r1 }] })),
      ).toEqual([r1]);

      // 非法字段 / 运算符 / 值仍 400
      const invalidCases: Array<{ filters: unknown; message: string }> = [
        { filters: [{ field: 'ghostName', operator: 'eq', value: 'x' }], message: '不支持的筛选字段「ghostName」' },
        {
          filters: [{ field: 'createdAt', operator: 'contains', value: '2026' }],
          message: '字段「创建时间」不支持运算符「contains」',
        },
        { filters: [{ field: 'ownerName', operator: 'eq', value: '' }], message: '字段「负责人名称」的筛选值不能为空' },
      ];
      for (const item of invalidCases) {
        const res = await dataQuery(view.id, { filters: item.filters });
        expect(res.status, JSON.stringify(item.filters)).toBe(400);
        expect(res.body.message, JSON.stringify(item.filters)).toContain(item.message);
      }

      // 非法列字段（派生键不存在）仍 400
      const badColumn = await createView({
        name: '坏派生列视图',
        formId,
        columns: [{ field: 'ownerNameX' }],
      });
      expect(badColumn.status).toBe(400);
      expect(badColumn.body.message).toContain('列字段「ownerNameX」不存在');
    });

    test('旧组合视图同样允许被关联表的派生显示字段与系统字段作为列与筛选条件', async () => {
      const { orderFormId, ids } = await seed();
      const view = await createViewOk({
        name: '旧组合派生列视图',
        sourceType: 'join',
        formId: orderFormId,
        columns: [
          { field: 'title' },
          { field: 'customer.ownerName' },
          { field: 'customer.createdAt' },
        ],
      });
      // 旧组合视图 joinedFields 保持仅被关联业务字段；派生/系统字段仍在白名单内
      expect(view.joinedFields.map((field) => field.name)).not.toContain('customer.ownerName');
      const page = await queryOk(view.id);
      const byId = new Map(page.list.map((record) => [record.id, record]));
      expect(byId.get(ids.o1)).toMatchObject({
        'customer.ownerName': adminName,
      });
      expect(byId.get(ids.o1)!['customer.createdAt']).toBeTruthy();
      expect(byId.get(ids.o3)).toMatchObject({ 'customer.ownerName': null, 'customer.createdAt': null });
      expect(
        idsOf(
          await queryOk(view.id, {
            filters: [{ field: 'customer.ownerName', operator: 'eq', value: adminName }],
          }),
        ),
      ).toEqual([ids.o2, ids.o1]);
    });
  });
});
