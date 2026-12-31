import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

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
  buttons: Array<{
    action: string | null;
    buttonId: number;
    label: string;
    icon: string;
    position: string;
    visible: boolean;
    sort: number;
    templateUrl: string;
  }>;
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
    await executeSql('DELETE FROM sys_role_button');
    await executeSql('DELETE FROM sys_role_menu');
    await executeSql('DELETE FROM sys_user_role');
    await executeSql('DELETE FROM sys_role');
    await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
    await executeSql('DELETE FROM sys_button WHERE builtin = 0');
    await executeSql('DELETE FROM sys_button WHERE is_default = 1 AND menu_id IS NOT NULL');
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
    expect((await withAuth(app.httpRequest().delete(`/api/forms/${customerFormId}/records/${cDeleted}`))).status).toBe(
      200,
    );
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
        idsOf(
          await queryOk(view.id, { filters: [{ field: 'cust.customer_name', operator: 'contains', value: '客户甲' }] }),
        ),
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
        columns: [{ field: 'title' }, { field: 'cust.ownerName' }, { field: 'cust.createdAt' }, { field: 'buyerName' }],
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
      expect(idsOf(await queryOk(view.id, { filters: [{ field: 'cust.id', operator: 'gte', value: 1 }] }))).toEqual([
        ids.o2,
        ids.o1,
      ]);

      // 主表派生字段 buyerName / 系统字段 flowStatus 也可筛选
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'buyerName', operator: 'eq', value: adminName }] })),
      ).toEqual([ids.o2, ids.o1]);
      expect(
        idsOf(await queryOk(view.id, { filters: [{ field: 'flowStatus', operator: 'eq', value: 'none' }] })),
      ).toEqual([ids.o4, ids.o3, ids.o2, ids.o1]);
      expect(
        idsOf(
          await queryOk(view.id, { filters: [{ field: 'createdAt', operator: 'gte', value: '2000-01-01 00:00:00' }] }),
        ),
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
          payload: {
            name: 'j',
            sourceType: 'single',
            formId: orderFormId,
            joins: explicitJoins(customerFormId, agentFormId),
          },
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
        idsOf(
          await queryOk(view.id, { filters: [{ field: 'createdAt', operator: 'gte', value: '2000-01-01 00:00:00' }] }),
        ),
      ).toEqual([r2, r1]);
      expect(idsOf(await queryOk(view.id, { filters: [{ field: 'id', operator: 'eq', value: r1 }] }))).toEqual([r1]);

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
        columns: [{ field: 'title' }, { field: 'customer.ownerName' }, { field: 'customer.createdAt' }],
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

  describe('搜索项控件随表单组件映射、运算符与筛选值校验', () => {
    test('默认控件按字段组件类型映射（含票 #33 新字段类型），可手动覆盖，非法控件 400', async () => {
      const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
      const choices = [
        { label: '甲', value: 'a' },
        { label: '乙', value: 'b' },
      ];
      const tagOptions = [
        { label: '红', value: 'r' },
        { label: '蓝', value: 'b' },
      ];
      const formId = await createForm('控件映射表单', [
        { name: 'text', label: '文本', type: 'input', required: true },
        { name: 'notes', label: '备注', type: 'textarea' },
        { name: 'price', label: '价格', type: 'number' },
        { name: 'rate', label: '评分', type: 'rate' },
        { name: 'scale', label: '滑块', type: 'slider' },
        { name: 'day', label: '日期', type: 'date' },
        { name: 'at', label: '时间点', type: 'datetime' },
        { name: 'moment', label: '时刻', type: 'time' },
        { name: 'enabled', label: '启用', type: 'switch' },
        { name: 'choice', label: '单选', type: 'radio', options: choices },
        {
          name: 'level',
          label: '下拉',
          type: 'select',
          options: [
            { label: '重点', value: 'vip' },
            { label: '普通', value: 'normal' },
          ],
        },
        { name: 'tags', label: '多选', type: 'multiSelect', options: tagOptions },
        { name: 'checks', label: '复选', type: 'checkbox', options: choices },
        { name: 'owner', label: '负责人', type: 'userSelect' },
        { name: 'dept', label: '部门', type: 'deptSelect' },
        { name: 'rel', label: '关联', type: 'relation', targetFormId: customerFormId },
        { name: 'code', label: '编号', type: 'serial' },
        { name: 'color', label: '颜色', type: 'colorPicker' },
      ]);
      const res = await createView({
        name: '控件映射视图',
        formId,
        searchItems: [
          { field: 'text', operator: 'contains' },
          { field: 'notes', operator: 'contains' },
          { field: 'price', operator: 'gte' },
          { field: 'rate', operator: 'gte' },
          { field: 'scale', operator: 'gte' },
          { field: 'day', operator: 'gte' },
          { field: 'at', operator: 'gte' },
          { field: 'moment', operator: 'between' },
          { field: 'enabled', operator: 'eq' },
          { field: 'choice', operator: 'eq' },
          { field: 'level', operator: 'in' },
          { field: 'tags', operator: 'in' },
          { field: 'checks', operator: 'contains' },
          { field: 'owner', operator: 'eq' },
          { field: 'dept', operator: 'eq' },
          { field: 'rel', operator: 'eq' },
          { field: 'code', operator: 'contains' },
          { field: 'color', operator: 'contains' },
          // 手动覆盖为输入框
          { field: 'price', operator: 'lte', control: 'input' },
          { field: 'level', operator: 'eq', control: 'input' },
        ],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const view = res.body.data as ViewBody;
      expect(view.searchItems.map((item) => item.control)).toEqual([
        'input',
        'input',
        'number',
        'number',
        'number',
        'date',
        'datetime',
        'input',
        'switch',
        'select',
        'select',
        'multiSelect',
        'multiSelect',
        'user',
        'dept',
        'relation',
        'input',
        'input',
        'input',
        'input',
      ]);

      const invalid = await createView({
        name: '非法控件视图',
        formId,
        searchItems: [{ field: 'text', operator: 'contains', control: 'slider' }],
      });
      expect(invalid.status).toBe(400);
      expect(invalid.body.message).toContain('搜索项字段「文本」的控件「slider」不支持');
      const invalidUser = await createView({
        name: '非法控件视图2',
        formId,
        searchItems: [{ field: 'owner', operator: 'eq', control: 'userPicker' }],
      });
      expect(invalidUser.status).toBe(400);
      expect(invalidUser.body.message).toContain('控件「userPicker」不支持');
    });

    test('筛选值按字段类型/控件语义规范化校验（布尔/日期/选项/用户/部门/关联/时间/多选），非法值 400', async () => {
      const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
      const c1 = await createRecord(customerFormId, { customer_name: '客户甲', code: 'C1' });
      const formId = await createForm('筛选值校验表单', [
        { name: 'text', label: '文本', type: 'input', required: true },
        { name: 'price', label: '价格', type: 'number' },
        { name: 'rate', label: '评分', type: 'rate' },
        { name: 'scale', label: '滑块', type: 'slider' },
        { name: 'day', label: '日期', type: 'date' },
        { name: 'at', label: '时间点', type: 'datetime' },
        { name: 'moment', label: '时刻', type: 'time' },
        { name: 'enabled', label: '启用', type: 'switch' },
        {
          name: 'choice',
          label: '单选',
          type: 'radio',
          options: [
            { label: '甲', value: 'a' },
            { label: '乙', value: 'b' },
          ],
        },
        {
          name: 'level',
          label: '下拉',
          type: 'select',
          options: [
            { label: '重点', value: 'vip' },
            { label: '普通', value: 'normal' },
          ],
        },
        {
          name: 'tags',
          label: '多选',
          type: 'multiSelect',
          options: [
            { label: '红', value: 'r' },
            { label: '蓝', value: 'b' },
          ],
        },
        {
          name: 'checks',
          label: '复选',
          type: 'checkbox',
          options: [
            { label: '甲', value: 'a' },
            { label: '乙', value: 'b' },
          ],
        },
        { name: 'owner', label: '负责人', type: 'userSelect' },
        { name: 'dept', label: '部门', type: 'deptSelect' },
        { name: 'rel', label: '关联', type: 'relation', targetFormId: customerFormId },
        { name: 'color', label: '颜色', type: 'colorPicker' },
      ]);
      const r1 = await createRecord(formId, {
        text: 'Alpha',
        price: 100,
        rate: 8,
        scale: 5,
        day: '2026-03-15',
        at: '2026-03-15 10:20:30',
        moment: '09:30:00',
        enabled: true,
        choice: 'a',
        level: 'vip',
        tags: ['r'],
        checks: ['a'],
        owner: adminId,
        dept: 1,
        rel: c1,
        color: '#ff0000',
      });
      const r2 = await createRecord(formId, {
        text: 'Beta',
        price: 200,
        rate: 6,
        scale: 8,
        day: '2026-04-01',
        at: '2026-04-01 08:00:00',
        moment: '18:00:00',
        enabled: false,
        choice: 'b',
        level: 'normal',
        tags: ['r', 'b'],
        checks: ['b'],
        owner: adminId,
        dept: 1,
        color: '#00ff00',
      });
      const view = await createViewOk({
        name: '筛选校验视图',
        formId,
        searchItems: [
          { field: 'enabled', operator: 'eq' },
          { field: 'day', operator: 'gte' },
          { field: 'choice', operator: 'in' },
          { field: 'level', operator: 'in' },
          { field: 'tags', operator: 'contains' },
          { field: 'checks', operator: 'in' },
          { field: 'owner', operator: 'eq' },
          { field: 'dept', operator: 'eq' },
          { field: 'rel', operator: 'eq' },
          { field: 'moment', operator: 'between' },
          { field: 'color', operator: 'eq' },
        ],
      });

      const expectIds = async (filters: unknown[], expected: number[]): Promise<void> => {
        expect(idsOf(await queryOk(view.id, { filters })), JSON.stringify(filters)).toEqual(expected);
      };
      await expectIds([{ field: 'text', operator: 'contains', value: 'Alpha' }], [r1]);
      await expectIds([{ field: 'enabled', operator: 'eq', value: true }], [r1]);
      await expectIds([{ field: 'enabled', operator: 'eq', value: false }], [r2]);
      await expectIds([{ field: 'day', operator: 'gte', value: '2026-04-01' }], [r2]);
      await expectIds([{ field: 'at', operator: 'gte', value: '2026-04-01 00:00:00' }], [r2]);
      await expectIds([{ field: 'choice', operator: 'in', value: ['a'] }], [r1]);
      await expectIds([{ field: 'level', operator: 'in', value: ['normal'] }], [r2]);
      await expectIds([{ field: 'tags', operator: 'contains', value: 'b' }], [r2]);
      await expectIds([{ field: 'checks', operator: 'in', value: ['b'] }], [r2]);
      await expectIds([{ field: 'owner', operator: 'eq', value: adminId }], [r2, r1]);
      // 控件传数字字符串也按字段类型规范化为 ID
      await expectIds([{ field: 'owner', operator: 'eq', value: String(adminId) }], [r2, r1]);
      await expectIds([{ field: 'dept', operator: 'eq', value: 1 }], [r2, r1]);
      await expectIds([{ field: 'rel', operator: 'eq', value: c1 }], [r1]);
      // time 归入数字/日期类运算符：gt/gte/lt/lte/between 按时间字符串比较
      await expectIds([{ field: 'moment', operator: 'gte', value: '12:00:00' }], [r2]);
      await expectIds([{ field: 'moment', operator: 'lt', value: '12:00:00' }], [r1]);
      await expectIds([{ field: 'moment', operator: 'between', value: ['08:00:00', '10:00:00'] }], [r1]);
      await expectIds([{ field: 'color', operator: 'eq', value: '#ff0000' }], [r1]);
      await expectIds([{ field: 'price', operator: 'between', value: [50, 150] }], [r1]);
      await expectIds([{ field: 'scale', operator: 'gt', value: 6 }], [r2]);
      await expectIds([{ field: 'rate', operator: 'gte', value: 8 }], [r1]);

      const invalidCases: Array<{ filters: unknown[]; message: string }> = [
        { filters: [{ field: 'enabled', operator: 'eq', value: 'yes' }], message: '必须为布尔值' },
        { filters: [{ field: 'day', operator: 'gte', value: '2026/04/01' }], message: '日期格式不正确' },
        { filters: [{ field: 'at', operator: 'gte', value: '2026-04-01' }], message: '日期时间格式不正确' },
        { filters: [{ field: 'choice', operator: 'in', value: ['zzz'] }], message: '值不在可选项中' },
        { filters: [{ field: 'owner', operator: 'eq', value: 'abc' }], message: '必须是用户 ID' },
        { filters: [{ field: 'rel', operator: 'eq', value: 0 }], message: '必须是关联记录 ID' },
        // time 不支持标量引用类运算符 in/notIn；非法时间值仍 400
        { filters: [{ field: 'moment', operator: 'in', value: ['09:30:00'] }], message: '不支持运算符「in」' },
        { filters: [{ field: 'moment', operator: 'gte', value: '25:00:00' }], message: '时间格式不正确' },
      ];
      for (const item of invalidCases) {
        const bad = await dataQuery(view.id, { filters: item.filters });
        expect(bad.status, JSON.stringify(item.filters)).toBe(400);
        expect(bad.body.message, JSON.stringify(item.filters)).toContain(item.message);
      }
    });
  });

  describe('勾选模式与视图按钮配置', () => {
    interface ButtonDefBody {
      id: number;
      name: string;
      code: string;
      icon: string;
      position: string;
      type: string;
      script: string | null;
    }

    interface RuntimeButtonBody {
      configId: number;
      buttonId: number;
      label: string;
      icon: string;
      code: string;
      type: string;
      action: string | null;
      script: string | null;
      position: string;
      sort: number;
      source: string;
    }

    async function catalogButtons(): Promise<Map<string, ButtonDefBody>> {
      const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
      expect(res.status).toBe(200);
      const list = (res.body.data as { buttons: ButtonDefBody[] }).buttons;
      return new Map(list.map((button) => [button.code, button]));
    }

    async function createCustomButton(payload: Record<string, unknown>): Promise<ButtonDefBody> {
      const input = {
        type: 'custom',
        category: 'view',
        visible: true,
        sort: 0,
        ...payload,
      } as {
        name: string;
        code: string;
        icon?: string;
        category?: 'form' | 'view' | 'flow' | 'menu';
        position?: 'toolbar' | 'row' | 'formFooter' | 'formInline' | 'flowAction';
        visible?: boolean;
        type?: string;
        script?: string | null;
        sort?: number;
      };
      const id = await insertLegacyButton({
        menuId: null,
        name: input.name,
        code: input.code,
        icon: input.icon ?? '',
        category: input.category ?? 'view',
        position: input.position ?? 'toolbar',
        visible: input.visible !== false,
        type: input.type === 'standard' ? 'standard' : 'custom',
        script: input.script ?? null,
        sort: input.sort ?? 0,
      });
      return {
        id,
        name: input.name,
        code: input.code,
        icon: input.icon ?? '',
        position: input.position ?? 'toolbar',
        type: input.type ?? 'custom',
        script: input.script ?? null,
      };
    }

    async function createMenu(payload: Record<string, unknown>) {
      return withAuth(app.httpRequest().post('/api/menus')).send(payload);
    }

    async function runtimeButtons(viewId: number, menuId?: number): Promise<RuntimeButtonBody[]> {
      const qs = menuId === undefined ? '' : `?menuId=${menuId}`;
      const res = await withAuth(app.httpRequest().get(`/api/views/${viewId}/buttons${qs}`));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.data as { buttons: RuntimeButtonBody[] }).buttons;
    }

    test('选择模式：缺省多选，可保存 none/single/multi，非法值 400', async () => {
      const form = await createForm('模式表单', [{ name: 'title', label: '标题', type: 'input', required: true }]);
      const defaultView = await createViewOk({ name: '默认模式视图', formId: form });
      expect(defaultView.selectionMode).toBe('multi');

      const singleView = await createViewOk({ name: '单选视图', formId: form, selectionMode: 'single' });
      expect(singleView.selectionMode).toBe('single');

      const updated = await withAuth(app.httpRequest().put(`/api/views/${singleView.id}`)).send({
        selectionMode: 'none',
      });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect((updated.body.data as ViewBody).selectionMode).toBe('none');
      const reloaded = await withAuth(app.httpRequest().get(`/api/views/${singleView.id}`));
      expect((reloaded.body.data as ViewBody).selectionMode).toBe('none');

      // 更新其他字段不会重置选择模式
      const renamed = await withAuth(app.httpRequest().put(`/api/views/${singleView.id}`)).send({ name: '改名视图' });
      expect(renamed.status).toBe(200);
      expect((renamed.body.data as ViewBody).selectionMode).toBe('none');

      const bad = await createView({ name: '坏模式视图', formId: form, selectionMode: 'checkbox' });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain('选择模式不支持「checkbox」');
      const badUpdate = await withAuth(app.httpRequest().put(`/api/views/${defaultView.id}`)).send({
        selectionMode: 'radio',
      });
      expect(badUpdate.status).toBe(400);
      expect(badUpdate.body.message).toContain('选择模式不支持「radio」');
    });

    test('视图按钮配置：默认带入新增/编辑/删除/查看，可配置本地改名/图标/位置/显隐/排序并校验非法配置', async () => {
      const form = await createForm('按钮表单', [{ name: 'title', label: '标题', type: 'input', required: true }]);
      const catalog = await catalogButtons();
      const addDef = catalog.get('action:add')!;
      const editDef = catalog.get('action:edit')!;
      const deleteDef = catalog.get('action:delete')!;
      const viewDef = catalog.get('action:view')!;
      expect(addDef && editDef && deleteDef && viewDef).toBeTruthy();

      // 默认按钮：新增（工具栏）/ 编辑 / 删除 / 查看（行操作）
      const view = await createViewOk({ name: '默认按钮视图', formId: form });
      expect(view.selectionMode).toBe('multi');
      expect(view.buttons).toEqual([
        {
          action: 'add',
          buttonId: addDef.id,
          label: '',
          icon: '',
          position: 'toolbar',
          visible: true,
          sort: 10,
          templateUrl: '',
        },
        {
          action: 'edit',
          buttonId: editDef.id,
          label: '',
          icon: '',
          position: 'row',
          visible: true,
          sort: 20,
          templateUrl: '',
        },
        {
          action: 'delete',
          buttonId: deleteDef.id,
          label: '',
          icon: '',
          position: 'row',
          visible: true,
          sort: 30,
          templateUrl: '',
        },
        {
          action: 'view',
          buttonId: viewDef.id,
          label: '',
          icon: '',
          position: 'row',
          visible: true,
          sort: 40,
          templateUrl: '',
        },
      ]);

      const batchRun = await createCustomButton({
        name: '批量处理',
        code: 'view:batchRun',
        position: 'toolbar',
        icon: 'Cpu',
        script: 'api.refresh();',
      });
      const rowRun = await createCustomButton({
        name: '行处理',
        code: 'view:rowRun',
        position: 'row',
        icon: 'Operation',
        script: 'api.message("row");',
      });

      const configured = await createViewOk({
        name: '自定义按钮视图',
        formId: form,
        selectionMode: 'multi',
        buttons: [
          { buttonId: addDef.id, label: '新建单据', icon: 'Plus', position: 'toolbar', visible: true, sort: 5 },
          { buttonId: batchRun.id, label: '批量处理', icon: 'Cpu', position: 'toolbar', visible: true, sort: 15 },
          { buttonId: deleteDef.id, label: '', icon: '', position: 'row', visible: false, sort: 25 },
          { buttonId: viewDef.id, visible: true, sort: 35 },
          { buttonId: rowRun.id, label: '行处理', icon: '', position: 'row', visible: true, sort: 45 },
        ],
      });
      expect(configured.buttons).toEqual([
        {
          action: 'add',
          buttonId: addDef.id,
          label: '新建单据',
          icon: 'Plus',
          position: 'toolbar',
          visible: true,
          sort: 5,
          templateUrl: '',
        },
        {
          action: null,
          buttonId: batchRun.id,
          label: '批量处理',
          icon: 'Cpu',
          position: 'toolbar',
          visible: true,
          sort: 15,
          templateUrl: '',
        },
        {
          action: 'delete',
          buttonId: deleteDef.id,
          label: '',
          icon: '',
          position: 'row',
          visible: false,
          sort: 25,
          templateUrl: '',
        },
        {
          action: 'view',
          buttonId: viewDef.id,
          label: '',
          icon: '',
          position: 'row',
          visible: true,
          sort: 35,
          templateUrl: '',
        },
        {
          action: null,
          buttonId: rowRun.id,
          label: '行处理',
          icon: '',
          position: 'row',
          visible: true,
          sort: 45,
          templateUrl: '',
        },
      ]);
      // 详情与列表保持一致
      const detail = await withAuth(app.httpRequest().get(`/api/views/${configured.id}`));
      expect((detail.body.data as ViewBody).buttons).toEqual(configured.buttons);
      const listed = await withAuth(app.httpRequest().get('/api/views?pageSize=100'));
      const listedView = (listed.body.data as { list: ViewBody[] }).list.find((item) => item.id === configured.id)!;
      expect(listedView.buttons).toEqual(configured.buttons);

      // 编辑：仅提交 buttons 时整体替换；未提交 buttons 时保持不变；提交 null 恢复默认按钮
      const replaced = await withAuth(app.httpRequest().put(`/api/views/${configured.id}`)).send({
        buttons: [{ buttonId: editDef.id, label: '编辑订单', icon: 'Edit', position: 'row', visible: true, sort: 1 }],
      });
      expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
      expect((replaced.body.data as ViewBody).buttons).toEqual([
        {
          action: 'edit',
          buttonId: editDef.id,
          label: '编辑订单',
          icon: 'Edit',
          position: 'row',
          visible: true,
          sort: 1,
          templateUrl: '',
        },
      ]);
      const renamed = await withAuth(app.httpRequest().put(`/api/views/${configured.id}`)).send({
        name: '改名按钮视图',
      });
      expect(renamed.status).toBe(200);
      expect((renamed.body.data as ViewBody).buttons).toHaveLength(1);
      const reset = await withAuth(app.httpRequest().put(`/api/views/${configured.id}`)).send({ buttons: null });
      expect(reset.status).toBe(200);
      expect((reset.body.data as ViewBody).buttons.map((item) => item.buttonId)).toEqual([
        addDef.id,
        editDef.id,
        deleteDef.id,
        viewDef.id,
      ]);

      // 非法配置 400
      const invalidCases: Array<{ buttons: unknown; message: string }> = [
        { buttons: 'x', message: '视图按钮配置格式错误，应为数组' },
        { buttons: [{}], message: '视图按钮配置缺少有效的按钮 ID' },
        { buttons: [{ buttonId: 999999 }], message: '视图按钮配置引用了不存在的按钮（ID：999999）' },
        {
          buttons: [{ buttonId: addDef.id }, { buttonId: addDef.id }],
          message: `视图按钮配置「${addDef.name}」重复`,
        },
        {
          buttons: [{ buttonId: addDef.id, position: 'formFooter' }],
          message: `视图按钮配置「${addDef.name}」的位置不支持`,
        },
        {
          buttons: [{ buttonId: addDef.id, label: 123 }],
          message: `视图按钮配置「${addDef.name}」的按钮名称必须为字符串`,
        },
        {
          buttons: [{ buttonId: addDef.id, label: 'x'.repeat(65) }],
          message: `视图按钮配置「${addDef.name}」的按钮名称不能超过 64 个字符`,
        },
        {
          buttons: [{ buttonId: addDef.id, icon: 1 }],
          message: `视图按钮配置「${addDef.name}」的按钮图标必须为字符串`,
        },
        {
          buttons: [{ buttonId: addDef.id, visible: 'yes' }],
          message: `视图按钮配置「${addDef.name}」的显隐必须为布尔值`,
        },
        {
          buttons: [{ buttonId: addDef.id, sort: 1.5 }],
          message: `视图按钮配置「${addDef.name}」的排序必须为整数`,
        },
      ];
      for (const item of invalidCases) {
        const res = await createView({ name: '坏按钮视图', formId: form, buttons: item.buttons });
        expect(res.status, JSON.stringify(item.buttons)).toBe(400);
        expect(res.body.message, JSON.stringify(item.buttons)).toContain(item.message);
      }
    });

    test('运行时按钮列表：视图配置（改名/图标/位置/显隐/排序）+ 菜单按钮配置旧兼容 + 标准自定义有效权限码', async () => {
      const form = await createForm('运行时按钮表单', [
        { name: 'title', label: '标题', type: 'input', required: true },
      ]);
      const catalog = await catalogButtons();
      const addDef = catalog.get('action:add')!;
      const editDef = catalog.get('action:edit')!;
      const deleteDef = catalog.get('action:delete')!;
      const batchRun = await createCustomButton({
        name: '批量处理',
        code: 'view:batchRun',
        position: 'toolbar',
        icon: 'Cpu',
        script: 'api.refresh();',
      });
      const rowRun = await createCustomButton({
        name: '行处理',
        code: 'view:rowRun',
        position: 'row',
        icon: 'Operation',
        script: 'api.message("row");',
      });
      const menuOnly = await createCustomButton({
        name: '菜单专属',
        code: 'view:menuOnly',
        position: 'toolbar',
        icon: 'Star',
        script: 'api.message("menu");',
      });
      const menuHidden = await createCustomButton({
        name: '隐藏按钮',
        code: 'view:menuHidden',
        position: 'toolbar',
        script: 'api.message("hidden");',
      });

      const view = await createViewOk({
        name: '运行时按钮视图',
        formId: form,
        buttons: [
          { buttonId: batchRun.id, label: '批量执行', icon: '', position: 'toolbar', visible: true, sort: 10 },
          { buttonId: addDef.id, label: '新建单据', icon: 'Plus', position: 'toolbar', visible: true, sort: 20 },
          { buttonId: editDef.id, label: '', icon: '', position: 'row', visible: true, sort: 30 },
          { buttonId: deleteDef.id, label: '', icon: '', position: 'row', visible: false, sort: 40 },
          { buttonId: rowRun.id, label: '行处理', icon: '', position: 'row', visible: true, sort: 50 },
        ],
      });
      const menuRes = await createMenu({
        name: '按钮台账',
        icon: '📋',
        sort: 90,
        contentType: 'view',
        target: view.id,
      });
      expect(menuRes.status, JSON.stringify(menuRes.body)).toBe(200);
      const menuId = (menuRes.body.data as { id: number }).id;
      // 旧菜单按钮配置（历史数据只读兼容）：自定义按钮 + 隐藏按钮
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: menuOnly.id,
        label: '菜单按钮',
        icon: 'Star',
        position: 'toolbar',
        visible: true,
        sort: 60,
      });
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: menuHidden.id,
        label: '隐藏按钮',
        position: 'toolbar',
        visible: false,
        sort: 70,
      });

      const buttons = await runtimeButtons(view.id, menuId);
      expect(buttons.map((button) => [button.label, button.type, button.action, button.position, button.code])).toEqual(
        [
          ['批量执行', 'custom', null, 'toolbar', 'view:batchRun'],
          ['新建单据', 'standard', 'add', 'toolbar', `menu:${menuId}:add`],
          ['编辑', 'standard', 'edit', 'row', `menu:${menuId}:edit`],
          ['行处理', 'custom', null, 'row', 'view:rowRun'],
          ['菜单按钮', 'custom', null, 'toolbar', 'view:menuOnly'],
        ],
      );
      expect(buttons[0]).toMatchObject({
        // 视图侧按钮配置 icon 为空串 = 真无图标，不回退按钮目录默认图标（#81）
        icon: '',
        script: 'api.refresh();',
        buttonId: batchRun.id,
        source: 'view',
      });
      expect(buttons[1]).toMatchObject({ icon: 'Plus', buttonId: addDef.id });
      expect(buttons[4]).toMatchObject({ icon: 'Star', script: 'api.message("menu");', source: 'menu' });
      // 隐藏按钮不返回；未配置的查看按钮不出现
      expect(buttons.some((button) => button.code === 'view:menuHidden')).toBe(false);
      expect(buttons.some((button) => button.action === 'view')).toBe(false);

      // 旧兼容：视图未配置 buttons（默认 新增/编辑/删除/查看）+ 菜单仅配自定义按钮
      const legacyView = await createViewOk({ name: '默认按钮兼容视图', formId: form });
      const menuBRes = await createMenu({
        name: '兼容台账',
        icon: '📋',
        sort: 91,
        contentType: 'view',
        target: legacyView.id,
      });
      expect(menuBRes.status, JSON.stringify(menuBRes.body)).toBe(200);
      const menuBId = (menuBRes.body.data as { id: number }).id;
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuBId,
        buttonId: batchRun.id,
        label: '菜单批量',
        position: 'toolbar',
        visible: true,
        sort: 10,
      });
      const legacyButtons = await runtimeButtons(legacyView.id, menuBId);
      expect(legacyButtons.map((button) => button.action ?? button.code)).toEqual([
        'add',
        'edit',
        'delete',
        'view',
        'view:batchRun',
      ]);
      expect(legacyButtons[3]).toMatchObject({ label: '查看', position: 'row', code: `menu:${menuBId}:view` });

      const badMenu = await withAuth(app.httpRequest().get(`/api/views/${view.id}/buttons?menuId=abc`));
      expect(badMenu.status).toBe(400);
      expect(badMenu.body.message).toContain('菜单 ID 不合法');
    });

    test('视图按钮空图标=真无图标（不回退按钮目录默认图标）；菜单侧配置行仍取目录值', async () => {
      const form = await createForm('无图标表单', [{ name: 'title', label: '标题', type: 'input', required: true }]);
      const catalog = await catalogButtons();
      const addDef = catalog.get('action:add')!;
      const exportDef = catalog.get('action:export')!;
      const importDef = catalog.get('action:import')!;
      // 前置：按钮目录本身带默认图标，回退逻辑若存在会被观察到
      expect(addDef.icon).not.toBe('');
      expect(exportDef.icon).not.toBe('');

      const view = await createViewOk({
        name: '无图标视图',
        formId: form,
        buttons: [
          { action: 'add', label: '', icon: '', position: 'toolbar', visible: true, sort: 10 },
          { action: 'edit', label: '', icon: 'EditPen', position: 'row', visible: true, sort: 20 },
          { action: 'view', label: '', icon: '', position: 'row', visible: true, sort: 30 },
        ],
      });
      const menuRes = await createMenu({
        name: '无图标台账',
        icon: '📋',
        sort: 92,
        contentType: 'view',
        target: view.id,
      });
      expect(menuRes.status, JSON.stringify(menuRes.body)).toBe(200);
      const menuId = (menuRes.body.data as { id: number }).id;

      // 视图级配置行（ownerType=view）同属视图侧：未配置图标同样为真无图标
      await insertLegacyButtonConfig({
        ownerType: 'view',
        ownerId: view.id,
        buttonId: importDef.id,
        label: '导入',
        position: 'toolbar',
        visible: true,
        sort: 40,
      });
      // 菜单侧配置行（ownerType=menu）不在本票范围：未配置图标仍取按钮目录值
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: exportDef.id,
        label: '导出',
        position: 'toolbar',
        visible: true,
        sort: 50,
      });

      const buttons = await runtimeButtons(view.id, menuId);
      expect(buttons.map((button) => [button.action, button.source, button.icon])).toEqual([
        ['add', 'view', ''],
        ['edit', 'view', 'EditPen'],
        ['view', 'view', ''],
        ['import', 'view', ''],
        ['export', 'menu', exportDef.icon],
      ]);
    });

    test('运行时按钮按当前用户权限过滤：标准按钮 menu:<menuId>:<动作>、自定义按钮 code（含不可见与无权限过滤）', async () => {
      const { orderFormId } = await seedForms();
      const catalog = await catalogButtons();
      const addDef = catalog.get('action:add')!;
      const editDef = catalog.get('action:edit')!;
      const deleteDef = catalog.get('action:delete')!;
      const batchRun = await createCustomButton({
        name: '批量处理',
        code: 'view:batchRun',
        position: 'toolbar',
        icon: 'Cpu',
        script: 'api.refresh();',
      });
      const view = await createViewOk({
        name: '权限按钮视图',
        sourceType: 'join',
        formId: orderFormId,
        joins: [],
        buttons: [
          { buttonId: addDef.id, label: '新建单据', position: 'toolbar', visible: true, sort: 10 },
          { buttonId: editDef.id, label: '编辑', position: 'row', visible: true, sort: 20 },
          { buttonId: deleteDef.id, label: '删除', position: 'row', visible: true, sort: 30 },
          { buttonId: batchRun.id, label: '批量执行', position: 'toolbar', visible: true, sort: 40 },
        ],
        columns: [{ field: 'title' }],
      });
      const menuRes = await createMenu({
        name: '权限台账',
        icon: '📋',
        sort: 92,
        contentType: 'view',
        target: view.id,
      });
      expect(menuRes.status, JSON.stringify(menuRes.body)).toBe(200);
      const menuId = (menuRes.body.data as { id: number }).id;
      // 旧菜单按钮配置（历史数据只读兼容）：新增/编辑/批量执行
      const addConfigId = await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: addDef.id,
        label: '新增',
        visible: true,
        sort: 10,
      });
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: editDef.id,
        label: '编辑',
        visible: true,
        sort: 20,
      });
      const batchConfigId = await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: batchRun.id,
        label: '批量执行',
        visible: true,
        sort: 30,
      });

      // 角色：拥有菜单权限 + 仅授予「新增」与「批量处理」两个按钮配置
      const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
        name: '视图新增与批量',
        menuIds: [menuId],
        buttonConfigIds: [addConfigId, batchConfigId],
      });
      expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(200);
      const roleId = (roleRes.body.data as { id: number }).id;
      const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
        username: 'view-btn-runner',
        name: 'view-btn-runner',
        password: 'view-btn-runner-pass',
        roleIds: [roleId],
      });
      expect(userRes.status, JSON.stringify(userRes.body)).toBe(200);

      const loginRes = await app.httpRequest().post('/api/auth/login').send({
        username: 'view-btn-runner',
        password: 'view-btn-runner-pass',
      });
      expect(loginRes.status).toBe(200);
      const userToken = loginRes.body.data.token as string;

      const res = await withAuth(app.httpRequest().get(`/api/views/${view.id}/buttons?menuId=${menuId}`), userToken);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const buttons = (res.body.data as { buttons: RuntimeButtonBody[] }).buttons;
      expect(buttons.map((button) => [button.label, button.code])).toEqual([
        ['新建单据', `menu:${menuId}:add`],
        ['批量执行', 'view:batchRun'],
      ]);
      // 无权限的编辑/删除按钮被过滤（即使视图配置可见）
      expect(buttons.some((button) => button.action === 'edit' || button.action === 'delete')).toBe(false);

      // 用户可读取视图数据（视图菜单权限）
      const dataRes = await withAuth(app.httpRequest().get(`/api/views/${view.id}/data`), userToken);
      expect(dataRes.status).toBe(200);
    });
  });
});
