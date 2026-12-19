import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FormFieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  options: Array<{ label: string; value: string }>;
  serialPrefix?: string;
  tableConfig?: Record<string, unknown>;
  rowConfig?: Record<string, unknown>;
  multiple?: boolean;
  subFields?: Array<{ name: string; label: string; type: string; required: boolean; options?: unknown }>;
  nestedSubFields?: Array<{ name: string; label: string; type: string; required: boolean; options?: unknown }>;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: FormFieldBody[];
  layout: Array<Record<string, unknown>>;
}

interface RecordBody {
  id: number;
  [field: string]: unknown;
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

describe('Pro 复刻（二A）：高级字段与布局节点（Seam A）', () => {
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

  function recordRequest(method: 'post' | 'put', url: string) {
    return withAuth(app.httpRequest()[method](url)).set('X-Menu-Id', '1');
  }

  async function createRecord(formId: number, payload: Record<string, unknown>) {
    return recordRequest('post', `/api/forms/${formId}/records`).send(payload);
  }

  async function getRecord(formId: number, recordId: number) {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${recordId}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecordBody;
  }

  test('高级字段元数据：elMention/elSegmented/fcId/fcCity/FcTdtMapPicker 保存规范化 + fcValue 展示布局节点', async () => {
    const form = await createFormOk({
      name: '高级字段单',
      fields: [
        {
          name: 'remark',
          label: '提醒',
          type: 'mention',
          options: [
            { label: '张三', value: 'zhangsan' },
            { label: '李四', value: 'lisi' },
          ],
        },
        {
          name: 'priority',
          label: '优先级',
          type: 'segmented',
          required: true,
          options: [
            { label: '低', value: 'low' },
            { label: '中', value: 'mid' },
            { label: '高', value: 'high' },
          ],
        },
        { name: 'biz_no', label: '业务编号', type: 'autoId', serialPrefix: 'NO' },
        { name: 'region', label: '所在地区', type: 'city' },
        { name: 'location', label: '地图选点', type: 'tdtMap' },
        { name: 'note', label: '说明', type: 'input' },
      ],
      layout: [
        { type: 'field', name: 'remark' },
        { type: 'field', name: 'priority' },
        { type: 'field', name: 'biz_no' },
        { type: 'field', name: 'region' },
        { type: 'field', name: 'location' },
        { type: 'field', name: 'note' },
        { type: 'value', label: '优先级展示', target: 'priority' },
        { type: 'value', label: '空展示' },
      ],
    });
    const fieldOf = (name: string): FormFieldBody => form.fields.find((field) => field.name === name)!;
    expect(fieldOf('remark')).toMatchObject({
      type: 'mention',
      options: [
        { label: '张三', value: 'zhangsan' },
        { label: '李四', value: 'lisi' },
      ],
    });
    expect(fieldOf('priority')).toMatchObject({
      type: 'segmented',
      required: true,
      options: [
        { label: '低', value: 'low' },
        { label: '中', value: 'mid' },
        { label: '高', value: 'high' },
      ],
    });
    expect(fieldOf('biz_no')).toMatchObject({ type: 'autoId', serialPrefix: 'NO' });
    expect(fieldOf('region')).toMatchObject({ type: 'city', options: [] });
    expect(fieldOf('location')).toMatchObject({ type: 'tdtMap', options: [] });
    expect(form.layout.slice(-2)).toEqual([
      { type: 'value', label: '优先级展示', target: 'priority' },
      { type: 'value', label: '空展示', target: '' },
    ]);

    // 合法记录：值规范化并回显
    const created = await createRecord(form.id, {
      remark: '@张三 请尽快处理',
      priority: 'high',
      biz_no: 'NO-20261220-0001',
      region: ['110000', '110100', '110101'],
      location: { lng: 116.397, lat: 39.909, address: '北京市东城区' },
      note: '备注',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const saved = created.body.data as RecordBody;
    expect(saved).toMatchObject({
      remark: '@张三 请尽快处理',
      priority: 'high',
      biz_no: 'NO-20261220-0001',
      region: ['110000', '110100', '110101'],
      location: { lng: 116.397, lat: 39.909, address: '北京市东城区' },
    });
    const fetched = await getRecord(form.id, saved.id);
    expect(fetched).toMatchObject({
      remark: '@张三 请尽快处理',
      priority: 'high',
      biz_no: 'NO-20261220-0001',
      region: ['110000', '110100', '110101'],
      location: { lng: 116.397, lat: 39.909, address: '北京市东城区' },
    });

    // 校验失败：分段值不在选项 / 地区格式 / 选点坐标越界 / 编号超长 / mention 非字符串
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['segmented', { priority: 'urgent' }, '不在可选项'],
      ['city', { priority: 'low', region: ['110000', '1101'] }, '省市区'],
      ['city-level', { priority: 'low', region: ['110000', '110100', '110101', '110102'] }, '省市区'],
      ['tdtMap', { priority: 'low', location: { lng: 200, lat: 30 } }, '经纬度'],
      ['tdtMap-shape', { priority: 'low', location: [116, 39] }, '经纬度'],
      ['autoId', { priority: 'low', biz_no: 'X'.repeat(65) }, '不能超过'],
      ['mention', { priority: 'low', remark: 123 }, '必须是字符串'],
      ['required', { priority: '', remark: 'hi' }, '必填'],
    ];
    for (const [label, payload, message] of badCases) {
      const res = await createRecord(form.id, payload);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('dataTable 与 fcDataSelect：表格配置规范化、选中键数组与弹窗选择值存储校验', async () => {
    const form = await createFormOk({
      name: '表格与弹窗选择单',
      fields: [
        {
          name: 'products',
          label: '产品清单',
          type: 'dataTable',
          tableConfig: {
            columns: [
              { field: 'id', label: '编号', width: 80 },
              { field: 'name', label: '名称', sortable: true },
              { field: 'price', label: '单价' },
            ],
            rows: [
              { id: 'p1', name: '铅笔', price: 1.5 },
              { id: 'p2', name: '橡皮', price: 2, children: [{ id: 'p2-1', name: '小号橡皮' }] },
              { id: 3, name: '钢笔', price: null, extra: '忽略' },
            ],
            pageSize: 2,
            selectable: 'multi',
            rowKey: 'id',
            tree: true,
          },
        },
        {
          name: 'customer',
          label: '客户',
          type: 'dataSelect',
          multiple: true,
          options: [
            { label: '甲公司', value: 'c1' },
            { label: '乙公司', value: 'c2' },
          ],
        },
        {
          name: 'owner',
          label: '负责人',
          type: 'dataSelect',
          options: [
            { label: '张三', value: 'u1' },
            { label: '李四', value: 'u2' },
          ],
        },
      ],
    });
    const tableField = form.fields.find((field) => field.name === 'products')!;
    const tableConfig = tableField.tableConfig as Record<string, unknown>;
    expect(tableConfig).toMatchObject({
      pageSize: 2,
      selectable: 'multi',
      rowKey: 'id',
      tree: true,
      fetchUrl: '',
    });
    expect(tableConfig.columns).toEqual([
      { field: 'id', label: '编号', width: 80, sortable: false },
      { field: 'name', label: '名称', width: null, sortable: true },
      { field: 'price', label: '单价', width: null, sortable: false },
    ]);
    expect(tableConfig.rows).toEqual([
      { id: 'p1', name: '铅笔', price: 1.5 },
      { id: 'p2', name: '橡皮', price: 2, children: [{ id: 'p2-1', name: '小号橡皮' }] },
      { id: 3, name: '钢笔', price: null },
    ]);
    const customer = form.fields.find((field) => field.name === 'customer')!;
    expect(customer).toMatchObject({ type: 'dataSelect', multiple: true });
    expect(customer.options).toEqual([
      { label: '甲公司', value: 'c1' },
      { label: '乙公司', value: 'c2' },
    ]);
    expect(form.fields.find((field) => field.name === 'owner')).toMatchObject({ type: 'dataSelect', multiple: false });

    const created = await createRecord(form.id, { products: ['p1', 3], customer: ['c1', 'c2'], owner: 'u2' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const saved = created.body.data as RecordBody;
    expect(saved).toMatchObject({ products: ['p1', 3], customer: ['c1', 'c2'], owner: 'u2' });
    const fetched = await getRecord(form.id, saved.id);
    expect(fetched).toMatchObject({ products: ['p1', 3], customer: ['c1', 'c2'], owner: 'u2' });

    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['dataTable-not-array', { products: 'p1', owner: 'u1' }, '必须是数组'],
      ['dataTable-item', { products: [{ id: 'p1' }], owner: 'u1' }, '选中键'],
      ['dataSelect-value', { owner: 'u9' }, '不在可选项中'],
      ['dataSelect-multi', { customer: ['c1', 'c9'], owner: 'u1' }, '不在可选项中'],
      ['dataSelect-not-array', { customer: 'c1', owner: 'u1' }, '必须是数组'],
    ];
    for (const [label, payload, message] of badCases) {
      const res = await createRecord(form.id, payload);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('dataTable 配置非法：缺列/重复列/行值非标量/接口地址非法返回 400', async () => {
    const invalidConfigs: Array<[string, Record<string, unknown>, string]> = [
      ['no-columns', { columns: [] }, '至少需要配置一列'],
      [
        'dup-columns',
        {
          columns: [
            { field: 'id', label: '编号' },
            { field: 'id', label: '重复' },
          ],
        },
        '重复',
      ],
      ['bad-row', { columns: [{ field: 'id', label: '编号' }], rows: [{ id: { nested: true } }] }, '标量'],
      ['bad-fetch', { columns: [{ field: 'id', label: '编号' }], fetchUrl: 'ftp://example.com/data' }, '接口地址'],
      ['bad-pageSize', { columns: [{ field: 'id', label: '编号' }], pageSize: 999 }, '每页条数'],
    ];
    for (const [label, tableConfig, message] of invalidConfigs) {
      const res = await createForm({
        name: `非法表格-${label}`,
        fields: [{ name: 'grid', label: '表格', type: 'dataTable', tableConfig }],
      });
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('表格表单族：tableForm/tableFormPro/嵌套/无限行 JSON 行存储、最小最大行数与嵌套子表校验', async () => {
    const columns = [
      { name: 'name', label: '名称', type: 'input', required: true },
      { name: 'qty', label: '数量', type: 'number' },
      {
        name: 'kind',
        label: '类型',
        type: 'select',
        options: [
          { label: '甲类', value: 'a' },
          { label: '乙类', value: 'b' },
        ],
      },
    ];
    const form = await createFormOk({
      name: '表格表单族',
      fields: [
        {
          name: 'tf_min',
          label: '基础表格',
          type: 'tableForm',
          subFields: columns,
          rowConfig: { minRows: 2, showRowNumber: true },
        },
        {
          name: 'tf_pro',
          label: '高级表格',
          type: 'tableFormPro',
          subFields: columns,
          rowConfig: { maxRows: 2, copyable: true },
        },
        {
          name: 'tf_nested',
          label: '嵌套表格',
          type: 'nestedTableForm',
          subFields: [{ name: 'title', label: '分组', type: 'input' }],
          nestedSubFields: [{ name: 'item', label: '子项', type: 'input', required: true }],
        },
        {
          name: 'tf_nested_sub',
          label: '嵌套子表',
          type: 'nestedSubTableForm',
          subFields: [{ name: 'note', label: '说明', type: 'input' }],
          nestedSubFields: [{ name: 'amount', label: '金额', type: 'number' }],
        },
        {
          name: 'tf_infinite',
          label: '无限行表格',
          type: 'infiniteTableForm',
          subFields: [{ name: 'line', label: '行内容', type: 'input' }],
        },
      ],
    });
    const fieldOf = (name: string): FormFieldBody => form.fields.find((field) => field.name === name)!;
    expect(fieldOf('tf_min')).toMatchObject({
      type: 'tableForm',
      rowConfig: { minRows: 2, maxRows: null, showRowNumber: true, copyable: false },
    });
    expect(fieldOf('tf_min').subFields).toEqual([
      { name: 'name', label: '名称', type: 'input', required: true, options: [] },
      { name: 'qty', label: '数量', type: 'number', required: false, options: [] },
      {
        name: 'kind',
        label: '类型',
        type: 'select',
        required: false,
        options: [
          { label: '甲类', value: 'a' },
          { label: '乙类', value: 'b' },
        ],
      },
    ]);
    expect(fieldOf('tf_pro')).toMatchObject({
      type: 'tableFormPro',
      rowConfig: { minRows: 0, maxRows: 2, showRowNumber: true, copyable: true },
    });
    expect(fieldOf('tf_nested')).toMatchObject({
      type: 'nestedTableForm',
      rowConfig: { minRows: 0, maxRows: null, showRowNumber: true, copyable: false },
      nestedSubFields: [{ name: 'item', label: '子项', type: 'input', required: true, options: [] }],
    });
    expect(fieldOf('tf_nested_sub')).toMatchObject({ type: 'nestedSubTableForm' });
    expect(fieldOf('tf_nested_sub').nestedSubFields).toEqual([
      { name: 'amount', label: '金额', type: 'number', required: false, options: [] },
    ]);
    expect(fieldOf('tf_infinite')).toMatchObject({ type: 'infiniteTableForm' });

    const payload = {
      tf_min: [
        { name: '铅笔', qty: 10, kind: 'a' },
        { name: '橡皮', qty: 2 },
      ],
      tf_pro: [{ name: '钢笔', qty: 1, kind: 'b' }],
      tf_nested: [
        { title: '第一组', nestedRows: [{ item: '子项甲' }, { item: '子项乙' }] },
        { title: '第二组', nestedRows: [] },
      ],
      tf_nested_sub: [{ note: '备注', nestedRows: [{ amount: 12.5 }] }],
      tf_infinite: [{ line: 'L1' }, { line: 'L2' }, { line: 'L3' }],
    };
    const created = await createRecord(form.id, payload);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const saved = created.body.data as RecordBody;
    expect(saved).toMatchObject(payload);
    const fetched = await getRecord(form.id, saved.id);
    expect(fetched).toMatchObject(payload);

    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['minRows', { ...payload, tf_min: [{ name: '铅笔' }] }, '至少需要 2 行'],
      ['maxRows', { ...payload, tf_pro: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }, '最多 2 行'],
      ['sub-option', { ...payload, tf_min: [{ name: '铅笔', kind: 'z' }, { name: '橡皮' }] }, '不在可选项中'],
      ['sub-required', { ...payload, tf_min: [{ name: '铅笔' }, { qty: 1 }] }, '必填'],
      ['nested-shape', { ...payload, tf_nested: [{ title: '第一组', nestedRows: { item: 'x' } }] }, '嵌套子表'],
      ['nested-required', { ...payload, tf_nested: [{ title: '第一组', nestedRows: [{ item: '' }] }] }, '嵌套子表'],
    ];
    for (const [label, badPayload, message] of badCases) {
      const res = await createRecord(form.id, badPayload);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }

    const invalidForms: Array<[string, Record<string, unknown>, string]> = [
      [
        'no-subfields',
        { name: 't1', fields: [{ name: 'tf', label: '表格', type: 'tableForm' }] },
        '至少需要一个子字段',
      ],
      [
        'nested-no-subfields',
        {
          name: 't2',
          fields: [
            {
              name: 'tf',
              label: '表格',
              type: 'nestedTableForm',
              subFields: [{ name: 'a', label: 'A', type: 'input' }],
            },
          ],
        },
        '嵌套子表',
      ],
      [
        'bad-minRows',
        {
          name: 't3',
          fields: [
            {
              name: 'tf',
              label: '表格',
              type: 'tableForm',
              subFields: [{ name: 'a', label: 'A', type: 'input' }],
              rowConfig: { minRows: -1 },
            },
          ],
        },
        '最小行数',
      ],
      [
        'max-less-min',
        {
          name: 't4',
          fields: [
            {
              name: 'tf',
              label: '表格',
              type: 'tableFormPro',
              subFields: [{ name: 'a', label: 'A', type: 'input' }],
              rowConfig: { minRows: 3, maxRows: 2 },
            },
          ],
        },
        '不能小于最小行数',
      ],
    ];
    for (const [label, payload2, message] of invalidForms) {
      const res = await createForm(payload2);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('fcVxeDataTable（vxeTable）：表格配置规范化、树表行与选中键存储校验', async () => {
    const form = await createFormOk({
      name: 'VXE 表格单',
      fields: [
        {
          name: 'vx_grid',
          label: 'VXE 表格',
          type: 'vxeTable',
          tableConfig: {
            columns: [
              { field: 'id', label: '编号' },
              { field: 'name', label: '名称', sortable: true },
            ],
            rows: [
              { id: 1, name: '根节点', children: [{ id: 2, name: '子节点' }] },
              { id: 3, name: '另一根' },
            ],
            pageSize: 5,
            selectable: 'multi',
            tree: true,
          },
        },
        { name: 'title', label: '标题', type: 'input' },
      ],
    });
    const grid = form.fields.find((field) => field.name === 'vx_grid')!;
    expect(grid.type).toBe('vxeTable');
    expect(grid.tableConfig).toMatchObject({
      columns: [
        { field: 'id', label: '编号', width: null, sortable: false },
        { field: 'name', label: '名称', width: null, sortable: true },
      ],
      rows: [
        { id: 1, name: '根节点', children: [{ id: 2, name: '子节点' }] },
        { id: 3, name: '另一根' },
      ],
      pageSize: 5,
      selectable: 'multi',
      rowKey: 'id',
      tree: true,
      fetchUrl: '',
    });

    const created = await createRecord(form.id, { vx_grid: [1, 3], title: '表格' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const saved = created.body.data as RecordBody;
    expect(saved).toMatchObject({ vx_grid: [1, 3] });
    const fetched = await getRecord(form.id, saved.id);
    expect(fetched).toMatchObject({ vx_grid: [1, 3] });

    for (const [label, value, message] of [
      ['not-array', '1', '必须是数组'],
      ['bad-item', [{ id: 1 }], '选中键'],
    ] as Array<[string, unknown, string]>) {
      const res = await createRecord(form.id, { vx_grid: value, title: 'x' });
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
    const badForm = await createForm({
      name: '非法 VXE 表格',
      fields: [{ name: 'vx', label: 'VXE', type: 'vxeTable', tableConfig: { columns: [] } }],
    });
    expect(badForm.status).toBe(400);
    expect(String(badForm.body.message)).toContain('至少需要配置一列');
  });

  test('高级字段配置非法与布局节点校验：选项缺失/展示节点引用不存在字段/分步与弹层节点结构', async () => {
    const baseFields = [{ name: 'title', label: '标题', type: 'input' }];
    const invalidPayloads: Array<[string, Record<string, unknown>, string]> = [
      [
        'segmented 无选项',
        {
          name: 's1',
          fields: [{ name: 'seg', label: '分段', type: 'segmented' }],
          layout: [{ type: 'field', name: 'seg' }],
        },
        '至少需要一个选项',
      ],
      [
        'value 引用不存在字段',
        {
          name: 's2',
          fields: baseFields,
          layout: [
            { type: 'field', name: 'title' },
            { type: 'value', label: '展示', target: 'missing' },
          ],
        },
        '不存在的字段',
      ],
      [
        'steps 空步骤',
        {
          name: 's3',
          fields: baseFields,
          layout: [
            { type: 'field', name: 'title' },
            { type: 'steps', steps: [] },
          ],
        },
        '至少需要一个步骤',
      ],
      [
        'steps 缺字段引用',
        { name: 's4', fields: baseFields, layout: [{ type: 'steps', steps: [{ title: '第一步', children: [] }] }] },
        '布局缺少字段',
      ],
      [
        'dialog 标题非法',
        {
          name: 's5',
          fields: baseFields,
          layout: [
            { type: 'field', name: 'title' },
            { type: 'dialog', title: 123, children: [] },
          ],
        },
        '标题',
      ],
    ];
    for (const [label, payload, message] of invalidPayloads) {
      const res = await createForm(payload);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }

    // 分步 / 弹窗 / 抽屉布局节点：字段可放在容器内并被引用，保存规范化
    const form = await createFormOk({
      name: '容器布局单',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'content', label: '内容', type: 'textarea' },
        { name: 'extra', label: '补充', type: 'input' },
      ],
      layout: [
        {
          type: 'steps',
          steps: [
            { title: ' 基本信息 ', children: [{ type: 'field', name: 'title' }] },
            { children: [{ type: 'field', name: 'content' }] },
          ],
        },
        { type: 'dialog', title: '补充信息', children: [{ type: 'field', name: 'extra' }] },
        { type: 'drawer', title: '', children: [] },
      ],
    });
    expect(form.layout).toEqual([
      {
        type: 'steps',
        steps: [
          { title: '基本信息', children: [{ type: 'field', name: 'title' }] },
          { title: '步骤2', children: [{ type: 'field', name: 'content' }] },
        ],
      },
      { type: 'dialog', title: '补充信息', children: [{ type: 'field', name: 'extra' }] },
      { type: 'drawer', title: '抽屉', children: [] },
    ]);
  });
});
