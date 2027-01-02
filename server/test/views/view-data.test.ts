import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface ViewItemBody {
  id: number;
  name: string;
}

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

const CUSTOMER_FIELDS = [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }];

function orderFields(targetFormId: number) {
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
    { name: 'done', label: '是否完成', type: 'switch' },
    { name: 'due_date', label: '截止日期', type: 'date' },
    { name: 'submit_at', label: '提交时间', type: 'datetime' },
    {
      name: 'tags',
      label: '标签',
      type: 'multiSelect',
      options: [
        { label: 'A', value: 'a' },
        { label: 'B', value: 'b' },
      ],
    },
    { name: 'customer', label: '客户', type: 'relation', targetFormId },
  ];
}

describe('视图数据查询 API：分页、结构化筛选运算符、字段白名单与参数化 SQL（Seam A）', () => {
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
    expect(res.status).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createRecord(formId: number, data: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(data);
    expect(res.status).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createView(payload: Record<string, unknown>): Promise<ViewItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/views')).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as ViewItemBody;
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
    ids: { alpha: number; beta: number; gamma: number; special: number; deleted: number };
    customerIds: { c1: number; c2: number };
  }

  async function seed(): Promise<Seeded> {
    const customerFormId = await createForm('客户', CUSTOMER_FIELDS);
    const c1 = await createRecord(customerFormId, { customer_name: '客户甲' });
    const c2 = await createRecord(customerFormId, { customer_name: '客户乙' });
    const formId = await createForm('订单', orderFields(customerFormId));

    const alpha = await createRecord(formId, {
      title: 'Alpha 订单',
      amount: 100,
      status: 'todo',
      done: false,
      due_date: '2026-01-10',
      submit_at: '2026-01-05 09:00:00',
      tags: ['a'],
      customer: c1,
    });
    const beta = await createRecord(formId, {
      title: 'Beta 订单',
      amount: 250.5,
      status: 'done',
      done: true,
      due_date: '2026-02-15',
      submit_at: '2026-02-01 10:30:00',
      tags: ['a', 'b'],
      customer: c2,
    });
    const gamma = await createRecord(formId, {
      title: 'Gamma 订单',
      amount: 50,
      status: 'todo',
      done: true,
      due_date: '2026-03-20',
      submit_at: '2026-03-01 08:15:00',
      tags: ['b'],
    });
    const special = await createRecord(formId, {
      title: '100% 完成_订单',
      amount: 100,
      status: 'todo',
      done: false,
      due_date: '2026-01-20',
      submit_at: '2026-01-15 00:00:00',
      tags: ['a', 'b'],
    });
    const deleted = await createRecord(formId, {
      title: '已删除 订单',
      amount: 999,
      status: 'done',
      done: true,
      due_date: '2026-02-01',
      submit_at: '2026-02-02 00:00:00',
      tags: ['a'],
    });
    const delRes = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${deleted}`));
    expect(delRes.status).toBe(200);

    const view = await createView({ name: '订单列表', formId, pageSize: 20 });
    return { viewId: view.id, formId, ids: { alpha, beta, gamma, special, deleted }, customerIds: { c1, c2 } };
  }

  function idsOf(page: RecordPageBody): number[] {
    return page.list.map((record) => record.id);
  }

  test('分页返回 { list, total, page, pageSize }：默认排序按主表创建时间倒序、排除软删、分页大小可覆盖且受校验', async () => {
    const { viewId, ids, customerIds } = await seed();

    const page = await queryOk(viewId);
    expect(page).toMatchObject({ total: 4, page: 1, pageSize: 20 });
    // 创建时间倒序（同秒按 id 倒序）；已软删记录被排除
    expect(idsOf(page)).toEqual([ids.special, ids.gamma, ids.beta, ids.alpha]);
    expect(idsOf(page)).not.toContain(ids.deleted);

    // 记录响应与表单记录接口一致：系统字段 + 业务组件显示名称（关联字段 <列名>Title）
    const alphaRecord = page.list.find((record) => record.id === ids.alpha)!;
    expect(alphaRecord).toMatchObject({
      title: 'Alpha 订单',
      amount: 100,
      status: 'todo',
      done: false,
      due_date: '2026-01-10',
      submit_at: '2026-01-05 09:00:00',
      tags: ['a'],
      customer: customerIds.c1,
      customerTitle: '客户甲',
    });
    expect(typeof alphaRecord.createdAt).toBe('string');
    expect(alphaRecord.flowStatus).toBe('none');

    // 页码与 pageSize 覆盖
    const firstPage = await queryOk(viewId, { page: 1, pageSize: 2 });
    expect(firstPage).toMatchObject({ total: 4, page: 1, pageSize: 2 });
    expect(idsOf(firstPage)).toEqual([ids.special, ids.gamma]);
    const secondPage = await queryOk(viewId, { page: 2, pageSize: 2 });
    expect(secondPage).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect(idsOf(secondPage)).toEqual([ids.beta, ids.alpha]);
    const beyond = await queryOk(viewId, { page: 3, pageSize: 2 });
    expect(beyond).toMatchObject({ total: 4, page: 3, pageSize: 2 });
    expect(beyond.list).toEqual([]);

    // 非法分页参数被拒
    const tooLarge = await dataQuery(viewId, { pageSize: 101 });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.body.message).toContain('分页参数不合法');
    const zeroPage = await dataQuery(viewId, { page: 0 });
    expect(zeroPage.status).toBe(400);
    expect(zeroPage.body.message).toContain('分页参数不合法');
  });

  test('视图配置的 pageSize 作为默认分页大小；列表查询返回的 total/list 跨页正确', async () => {
    const formId = await createForm('编号单', [{ name: 'title', label: '标题', type: 'input', required: true }]);
    for (let i = 1; i <= 12; i += 1) {
      await createRecord(formId, { title: `记录 ${i}` });
    }
    const view = await createView({ name: '编号单视图', formId, pageSize: 10 });

    const first = await queryOk(view.id);
    expect(first).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(first.list).toHaveLength(10);
    const second = await queryOk(view.id, { page: 2 });
    expect(second).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(second.list).toHaveLength(2);
    // 两页记录互不重叠且覆盖全部记录
    const allIds = [...first.list, ...second.list].map((record) => record.id);
    expect(new Set(allIds).size).toBe(12);

    const overridden = await queryOk(view.id, { pageSize: 50 });
    expect(overridden).toMatchObject({ total: 12, page: 1, pageSize: 50 });
    expect(overridden.list).toHaveLength(12);
  });

  test('结构化筛选：eq/ne/contains/gt/gte/lt/lte/between 按字段类型生效，多条件 AND 组合', async () => {
    const { viewId, ids, customerIds } = await seed();

    // 文本：eq / ne / contains（大小写不敏感、字面量通配符转义）
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'eq', value: 'Alpha 订单' }] })),
    ).toEqual([ids.alpha]);
    const neTitle = await queryOk(viewId, {
      filters: [{ field: 'title', operator: 'ne', value: 'Alpha 订单' }],
    });
    expect(idsOf(neTitle)).toEqual([ids.special, ids.gamma, ids.beta]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'contains', value: 'beta' }] })),
    ).toEqual([ids.beta]);
    // LIKE 通配符按字面量处理：只有标题含字面量 % 的记录命中，且 `_` 不匹配任意字符
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'contains', value: '%' }] }))).toEqual([
      ids.special,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'contains', value: '_' }] }))).toEqual([
      ids.special,
    ]);

    // 数字：gt / gte / lt / lte / between（闭区间）
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'gt', value: 100 }] }))).toEqual([
      ids.beta,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'gte', value: 100 }] }))).toEqual([
      ids.special,
      ids.beta,
      ids.alpha,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'lt', value: 100 }] }))).toEqual([
      ids.gamma,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'lte', value: 100 }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.alpha,
    ]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'between', value: [50, 100] }] })),
    ).toEqual([ids.special, ids.gamma, ids.alpha]);

    // 日期 / 日期时间
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'due_date', operator: 'gte', value: '2026-02-01' }] })),
    ).toEqual([ids.gamma, ids.beta]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'due_date', operator: 'eq', value: '2026-01-20' }] })),
    ).toEqual([ids.special]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [{ field: 'due_date', operator: 'between', value: ['2026-01-01', '2026-02-15'] }],
        }),
      ),
    ).toEqual([ids.special, ids.beta, ids.alpha]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'submit_at', operator: 'gt', value: '2026-02-01 00:00:00' }] })),
    ).toEqual([ids.gamma, ids.beta]);

    // 选项 / 开关 / 多选 / 关联
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'status', operator: 'eq', value: 'done' }] }))).toEqual([
      ids.beta,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'status', operator: 'ne', value: 'done' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.alpha,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'done', operator: 'eq', value: true }] }))).toEqual([
      ids.gamma,
      ids.beta,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'done', operator: 'ne', value: true }] }))).toEqual([
      ids.special,
      ids.alpha,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'tags', operator: 'contains', value: 'b' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
    ]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer', operator: 'eq', value: customerIds.c1 }] })),
    ).toEqual([ids.alpha]);

    // 多条件 AND
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [
            { field: 'status', operator: 'eq', value: 'todo' },
            { field: 'amount', operator: 'gte', value: 100 },
          ],
        }),
      ),
    ).toEqual([ids.special, ids.alpha]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [
            { field: 'done', operator: 'eq', value: true },
            { field: 'title', operator: 'contains', value: '订单' },
          ],
        }),
      ),
    ).toEqual([ids.gamma, ids.beta]);

    // 筛选与分页组合
    const paged = await queryOk(viewId, {
      page: 2,
      pageSize: 1,
      filters: [{ field: 'status', operator: 'eq', value: 'todo' }],
    });
    expect(paged).toMatchObject({ total: 3, page: 2, pageSize: 1 });
    expect(idsOf(paged)).toEqual([ids.gamma]);
  });

  test('筛选值按参数化 SQL 绑定：注入字符串按字面量匹配，不改变查询语义', async () => {
    const { viewId } = await seed();
    const injection = await queryOk(viewId, {
      filters: [{ field: 'title', operator: 'contains', value: "' OR 1=1 -- " }],
    });
    expect(injection.total).toBe(0);
    expect(injection.list).toEqual([]);

    const quoteInjection = await queryOk(viewId, {
      filters: [{ field: 'title', operator: 'eq', value: "x'; DELETE FROM form_def; --" }],
    });
    expect(quoteInjection.total).toBe(0);
    // 表数据未被破坏
    const stillThere = await queryOk(viewId);
    expect(stillThere.total).toBe(4);
  });

  test('非法字段/运算符/筛选值被拒（400），格式错误被拒', async () => {
    const { viewId } = await seed();
    const cases: Array<{ query: unknown; message: string }> = [
      { query: [{ field: 'ghost', operator: 'eq', value: 'x' }], message: '不支持的筛选字段「ghost」' },
      { query: [{ field: 'title', operator: 'like', value: 'x' }], message: '不支持的筛选运算符「like」' },
      {
        query: [{ field: 'amount', operator: 'contains', value: '1' }],
        message: '字段「金额」不支持运算符「contains」',
      },
      {
        query: [{ field: 'done', operator: 'between', value: [true, false] }],
        message: '字段「是否完成」不支持运算符「between」',
      },
      { query: [{ field: 'amount', operator: 'between', value: [1] }], message: '筛选值必须是包含两个值的数组' },
      { query: [{ field: 'amount', operator: 'between', value: [1, null] }], message: '筛选值不能为空' },
      { query: [{ field: 'amount', operator: 'gt', value: '' }], message: '筛选值不能为空' },
      { query: [{ field: 'amount', operator: 'gt', value: 'abc' }], message: '必须是数字' },
      { query: [{ field: 'due_date', operator: 'gt', value: '2026/01/01' }], message: '日期格式不正确' },
      { query: [{ field: 'status', operator: 'eq', value: 'unknown' }], message: '值不在可选项中' },
      { query: [{ field: 'tags', operator: 'contains', value: 'z' }], message: '值不在可选项中' },
      { query: [{ field: 'title', operator: 'contains', value: '' }], message: '筛选值不能为空' },
      { query: [{ field: 'title', operator: 'contains' }], message: '筛选值不能为空' },
      { query: 'not-json', message: '筛选条件格式错误' },
      { query: '{"field":"title"}', message: '筛选条件格式错误' },
      { query: ['bad'], message: '筛选条件格式错误' },
    ];
    for (const item of cases) {
      const res = await dataQuery(viewId, { filters: item.query });
      expect(res.status, JSON.stringify(item.query)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.query)).toContain(item.message);
    }

    // 空筛选（字符串空/空数组）等同不过滤
    expect((await queryOk(viewId, { filters: [] })).total).toBe(4);
    const emptyFilters = await withAuth(app.httpRequest().get(`/api/views/${viewId}/data?filters=`));
    expect(emptyFilters.status).toBe(200);
    expect((emptyFilters.body.data as RecordPageBody).total).toBe(4);
  });

  test('扩展运算符：notContains/startsWith/endsWith/in/notIn/isNull/notNull 按字段类型生效', async () => {
    const { viewId, formId, ids, customerIds } = await seed();
    // 追加一条仅填标题且多选为空数组的记录：金额/日期/开关/选项/关联字段均为空
    const zetaId = await createRecord(formId, { title: 'Zeta 订单', tags: [] });

    // 文本：notContains / startsWith / endsWith / in / notIn（通配符按字面量转义）
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'notContains', value: 'Beta' }] })),
    ).toEqual([zetaId, ids.special, ids.gamma, ids.alpha]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'startsWith', value: 'Alpha' }] })),
    ).toEqual([ids.alpha]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'startsWith', value: '100%' }] })),
    ).toEqual([ids.special]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'endsWith', value: '_订单' }] })),
    ).toEqual([ids.special]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [{ field: 'title', operator: 'in', value: ['Alpha 订单', 'Gamma 订单'] }],
        }),
      ),
    ).toEqual([ids.gamma, ids.alpha]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [{ field: 'title', operator: 'notIn', value: ['Alpha 订单', 'Gamma 订单'] }],
        }),
      ),
    ).toEqual([zetaId, ids.special, ids.beta]);

    // 数字 / 日期 / 日期时间：isNull / notNull
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'isNull' }] }))).toEqual([zetaId]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'amount', operator: 'notNull' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
      ids.alpha,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'due_date', operator: 'isNull' }] }))).toEqual([zetaId]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'submit_at', operator: 'notNull' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
      ids.alpha,
    ]);

    // 单选 / 关联：in / notIn / isNull / notNull
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'status', operator: 'in', value: ['done'] }] }))).toEqual([
      ids.beta,
    ]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'status', operator: 'notIn', value: ['done'] }] })),
    ).toEqual([ids.special, ids.gamma, ids.alpha]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'status', operator: 'isNull' }] }))).toEqual([zetaId]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'status', operator: 'notNull' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
      ids.alpha,
    ]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [{ field: 'customer', operator: 'in', value: [customerIds.c1, customerIds.c2] }],
        }),
      ),
    ).toEqual([ids.beta, ids.alpha]);
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'customer', operator: 'notIn', value: [customerIds.c1] }] })),
    ).toEqual([ids.beta]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'customer', operator: 'isNull' }] }))).toEqual([
      zetaId,
      ids.special,
      ids.gamma,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'customer', operator: 'notNull' }] }))).toEqual([
      ids.beta,
      ids.alpha,
    ]);

    // 开关：isNull / notNull（及 eq）
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'done', operator: 'isNull' }] }))).toEqual([zetaId]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'done', operator: 'notNull' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
      ids.alpha,
    ]);

    // 多选：contains / notContains / in / notIn / isNull / notNull
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'tags', operator: 'notContains', value: 'a' }] }))).toEqual(
      [zetaId, ids.gamma],
    );
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'tags', operator: 'in', value: ['b'] }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'tags', operator: 'notIn', value: ['a'] }] }))).toEqual([
      zetaId,
      ids.gamma,
    ]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'tags', operator: 'isNull' }] }))).toEqual([zetaId]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'tags', operator: 'notNull' }] }))).toEqual([
      ids.special,
      ids.gamma,
      ids.beta,
      ids.alpha,
    ]);

    // in 值同样参数化绑定：注入字符串按字面量匹配
    const injection = await queryOk(viewId, {
      filters: [{ field: 'title', operator: 'in', value: ["' OR 1=1 -- "] }],
    });
    expect(injection.total).toBe(0);
  });

  test('扩展运算符非法组合与非法值被拒（400）', async () => {
    const { viewId } = await seed();
    const cases: Array<{ query: unknown; message: string }> = [
      {
        query: [{ field: 'amount', operator: 'startsWith', value: '1' }],
        message: '字段「金额」不支持运算符「startsWith」',
      },
      { query: [{ field: 'amount', operator: 'in', value: [1] }], message: '字段「金额」不支持运算符「in」' },
      { query: [{ field: 'done', operator: 'in', value: [true] }], message: '字段「是否完成」不支持运算符「in」' },
      {
        query: [{ field: 'status', operator: 'contains', value: 'todo' }],
        message: '字段「状态」不支持运算符「contains」',
      },
      {
        query: [{ field: 'due_date', operator: 'notContains', value: '2026' }],
        message: '字段「截止日期」不支持运算符「notContains」',
      },
      { query: [{ field: 'status', operator: 'in', value: [] }], message: '筛选值不能为空' },
      { query: [{ field: 'status', operator: 'in', value: 'todo' }], message: '筛选值必须是数组' },
      {
        query: [{ field: 'status', operator: 'in', value: ['todo', 'ghost'] }],
        message: '值不在可选项中',
      },
      { query: [{ field: 'tags', operator: 'notContains', value: 'z' }], message: '值不在可选项中' },
      { query: [{ field: 'tags', operator: 'in', value: [] }], message: '筛选值不能为空' },
      { query: [{ field: 'title', operator: 'startsWith', value: '' }], message: '筛选值不能为空' },
      {
        query: [{ field: 'title', operator: 'notIn', value: ['x', null] }],
        message: '筛选值不能为空',
      },
    ];
    for (const item of cases) {
      const res = await dataQuery(viewId, { filters: item.query });
      expect(res.status, JSON.stringify(item.query)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.query)).toContain(item.message);
    }
    // isNull/notNull 无值：携带多余值也不影响（规范化为无值）
    const isNullWithValue = await dataQuery(viewId, {
      filters: [{ field: 'title', operator: 'isNull', value: 'x' }],
    });
    expect(isNullWithValue.status).toBe(200);
  });

  test('筛选值不套用字段业务规则：带 email 规则字段可做部分文本筛选，类型/选项校验仍严格', async () => {
    const formId = await createForm('邮箱规则表单', [
      { name: 'email', label: '邮箱', type: 'input', required: true, rules: [{ type: 'email', value: true }] },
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
    ]);
    const qaId = await createRecord(formId, { email: 'qa@example.com', amount: 10, status: 'todo' });
    await createRecord(formId, { email: 'other@example.com', amount: 20, status: 'done' });
    const view = await createView({ name: '邮箱规则筛选视图', formId, pageSize: 20 });

    expect(idsOf(await queryOk(view.id, { filters: [{ field: 'email', operator: 'contains', value: 'qa' }] }))).toEqual(
      [qaId],
    );
    expect(
      idsOf(await queryOk(view.id, { filters: [{ field: 'email', operator: 'eq', value: 'qa@example.com' }] })),
    ).toEqual([qaId]);
    const badNumber = await dataQuery(view.id, { filters: [{ field: 'amount', operator: 'gte', value: 'abc' }] });
    expect(badNumber.status).toBe(400);
    const badOption = await dataQuery(view.id, { filters: [{ field: 'status', operator: 'eq', value: 'ghost' }] });
    expect(badOption.status).toBe(400);
    const invalidEmailRecord = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send({
      email: 'not-an-email',
    });
    expect(invalidEmailRecord.status).toBe(400);
  });

  test('旧配置兼容：文本类比较运算符 gt/gte/lt/lte/between 仍被接受且 SQL 语义正确', async () => {
    const { viewId, ids, formId } = await seed();
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'gt', value: 'Beta 订单' }] }))).toEqual(
      [ids.gamma],
    );
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'gte', value: 'Beta 订单' }] })),
    ).toEqual([ids.gamma, ids.beta]);
    expect(idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'lt', value: 'Beta 订单' }] }))).toEqual(
      [ids.special, ids.alpha],
    );
    expect(
      idsOf(await queryOk(viewId, { filters: [{ field: 'title', operator: 'lte', value: 'Beta 订单' }] })),
    ).toEqual([ids.special, ids.beta, ids.alpha]);
    expect(
      idsOf(
        await queryOk(viewId, {
          filters: [{ field: 'title', operator: 'between', value: ['Beta 订单', 'Gamma 订单'] }],
        }),
      ),
    ).toEqual([ids.gamma, ids.beta]);
    // 旧配置保存的搜索项（文本 + gt/between）重新保存仍被接受
    const titleView = await createView({
      name: '旧搜索项视图',
      formId,
      searchItems: [
        { field: 'title', operator: 'gt', control: 'input' },
        { field: 'title', operator: 'between', control: 'input' },
      ],
    });
    expect(titleView.id).toBeGreaterThan(0);
  });
});
