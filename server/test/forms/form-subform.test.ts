import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface SubFieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  options: Array<{ label: string; value: string }>;
}

interface FormFieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  subFields?: SubFieldBody[];
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: FormFieldBody[];
  layout: Array<{ type: string; name?: string }>;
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

const SUB_FIELDS = [
  { name: 'item_name', label: '品名', type: 'input', required: true },
  { name: 'qty', label: '数量', type: 'number' },
  {
    name: 'kind',
    label: '类型',
    type: 'radio',
    options: [
      { label: '甲类', value: 'a' },
      { label: '乙类', value: 'b' },
    ],
  },
];

describe('子表单业务组件（Seam A，ADR-0008 单列 JSON 数组）', () => {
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

  test('字段元数据与建表：子表单保存为单列 JSON 数组，子字段按元数据规范化；不可嵌套子表单', async () => {
    const form = await createFormOk({
      name: '子表单测试单',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        {
          name: 'items',
          label: '采购明细',
          type: 'subform',
          subFields: SUB_FIELDS,
          defaultValue: [{ item_name: '忽略' }],
        },
      ],
    });
    const itemsField = form.fields.find((field) => field.name === 'items')!;
    expect(itemsField).toMatchObject({ type: 'subform', required: false, defaultValue: null });
    expect(itemsField.subFields).toEqual([
      { name: 'item_name', label: '品名', type: 'input', required: true, options: [] },
      { name: 'qty', label: '数量', type: 'number', required: false, options: [] },
      {
        name: 'kind',
        label: '类型',
        type: 'radio',
        required: false,
        options: [
          { label: '甲类', value: 'a' },
          { label: '乙类', value: 'b' },
        ],
      },
    ]);
    expect(form.layout.map((node) => node.name)).toEqual(['title', 'items']);

    // 物理列为单列 JSON
    const columns = await queryRows<{ DATA_TYPE: string }>(
      `SELECT DATA_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'items'`,
      [form.tableName],
    );
    expect(columns[0]?.DATA_TYPE?.toLowerCase()).toBe('json');

    // 元数据校验：缺子字段 / 嵌套子表单 / 子列名重复 / 选项缺失 / 非法列名
    const badPayloads: Array<[Record<string, unknown>, string]> = [
      [{ type: 'subform' }, '至少需要一个子字段'],
      [
        {
          type: 'subform',
          subFields: [{ name: 'nested_field', label: '嵌套', type: 'subform', subFields: SUB_FIELDS }],
        },
        '不支持的类型',
      ],
      [
        {
          type: 'subform',
          subFields: [
            { name: 'dup', label: '一', type: 'input' },
            { name: 'dup', label: '二', type: 'input' },
          ],
        },
        '重复',
      ],
      [{ type: 'subform', subFields: [{ name: 'kind', label: '类型', type: 'radio' }] }, '至少需要一个选项'],
      [{ type: 'subform', subFields: [{ name: 'BadName', label: '非法', type: 'input' }] }, '格式不合法'],
      [{ type: 'subform', subFields: [{ name: 'no_label', type: 'input' }] }, '缺少中文标签'],
    ];
    for (const [fieldExtra, expectedText] of badPayloads) {
      const res = await createForm({
        name: '非法子表单',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'items', label: '明细', ...fieldExtra },
        ],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(String(res.body.message)).toContain(expectedText);
    }
  });

  test('记录校验与回填：按子字段元数据逐行校验（必填/类型/选项），保存回显并支持整组更新', async () => {
    const form = await createFormOk({
      name: '子表单记录单',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'items', label: '采购明细', type: 'subform', subFields: SUB_FIELDS },
      ],
    });

    // 合法保存：逐行规范化（数字/选项），未填子字段为 null，忽略未知键
    const created = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '采购单',
      items: [
        { item_name: '铅笔', qty: '10', kind: 'a', unknown_key: 'ignored' },
        { item_name: '橡皮', qty: 2, kind: 'b' },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const record = created.body.data as RecordBody;
    expect(record.items).toEqual([
      { item_name: '铅笔', qty: 10, kind: 'a' },
      { item_name: '橡皮', qty: 2, kind: 'b' },
    ]);
    const loaded = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${record.id}`));
    expect(loaded.body.data.items).toEqual(record.items);

    // 空数组合法（非必填子表单）；非数组 400
    const empty = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '空明细单',
      items: [],
    });
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.data.items).toEqual([]);
    const notArray = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '非法明细',
      items: 'not-array',
    });
    expect(notArray.status).toBe(400);

    // 逐行校验：第 2 行必填缺失 / 第 1 行类型非法 / 第 1 行选项非法
    const missingRequired = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '缺必填',
      items: [{ item_name: '铅笔' }, { qty: 1 }],
    });
    expect(missingRequired.status).toBe(400);
    expect(String(missingRequired.body.message)).toContain('第 2 行');
    expect(String(missingRequired.body.message)).toContain('品名');
    expect(String(missingRequired.body.message)).toContain('为必填项');
    const badNumber = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '类型非法',
      items: [{ item_name: '铅笔', qty: 'abc' }],
    });
    expect(badNumber.status).toBe(400);
    expect(String(badNumber.body.message)).toContain('第 1 行');
    expect(String(badNumber.body.message)).toContain('数量');
    const badOption = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '选项非法',
      items: [{ item_name: '铅笔', kind: 'z' }],
    });
    expect(badOption.status).toBe(400);
    expect(String(badOption.body.message)).toContain('第 1 行');

    // 更新：整组替换行；草稿保存跳过子字段必填校验，正式保存仍校验
    const updated = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${record.id}`)).send({
      items: [{ item_name: '钢笔', qty: 1 }],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.items).toEqual([{ item_name: '钢笔', qty: 1, kind: null }]);
    const draftRow = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${record.id}?draft=1`)).send({
      items: [{ item_name: '', qty: 3 }],
    });
    expect(draftRow.status, JSON.stringify(draftRow.body)).toBe(200);
    expect(draftRow.body.data.items).toEqual([{ item_name: null, qty: 3, kind: null }]);
    const strictRow = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${record.id}`)).send({
      items: [{ item_name: '', qty: 3 }],
    });
    expect(strictRow.status).toBe(400);
    expect(String(strictRow.body.message)).toContain('第 1 行');
  });

  test('必填子表单：空数组按必填校验拦截', async () => {
    const form = await createFormOk({
      name: '必填子表单单',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'items', label: '明细', type: 'subform', required: true, subFields: SUB_FIELDS },
      ],
    });
    const missing = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '无明细',
      items: [],
    });
    expect(missing.status).toBe(400);
    expect(String(missing.body.message)).toContain('明细');
    expect(String(missing.body.message)).toContain('必填项');
    const ok = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '有明细',
      items: [{ item_name: '铅笔' }],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  test('不参与视图：默认列排除子表单，显式配置子表单列或搜索项返回 400', async () => {
    const form = await createFormOk({
      name: '子表单视图单',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'items', label: '采购明细', type: 'subform', subFields: SUB_FIELDS },
      ],
    });
    const created = await withAuth(app.httpRequest().post('/api/views')).send({ name: '子表单视图', formId: form.id });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect((created.body.data.columns as Array<{ field: string }>).map((column) => column.field)).toEqual(['title']);

    const withSubformColumn = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '非法子表单列视图',
      formId: form.id,
      columns: [{ field: 'items', title: '明细' }],
    });
    expect(withSubformColumn.status).toBe(400);
    expect(String(withSubformColumn.body.message)).toContain('子表单');

    const withSubformSearch = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '非法子表单搜索视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题' }],
      searchItems: [{ field: 'items', operator: 'eq', control: 'input' }],
    });
    expect(withSubformSearch.status).toBe(400);
  });
});
