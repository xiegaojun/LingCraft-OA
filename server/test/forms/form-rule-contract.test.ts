import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface RuleNode {
  type: string;
  _fc_drag_tag?: string;
  field?: string;
  title?: string;
  props?: Record<string, unknown>;
  options?: Array<{ label: string; value: string }>;
  children?: RuleNode[];
  $required?: boolean | string;
  value?: unknown;
  [key: string]: unknown;
}

interface FieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  placeholder: string;
  options: Array<{ label: string; value: string }>;
  hidden: boolean;
  [key: string]: unknown;
}

interface LayoutNode {
  type: string;
  name?: string;
  title?: string;
  cols?: number;
  cells?: LayoutNode[][];
  tabs?: Array<{ label: string; children: LayoutNode[] }>;
  children?: LayoutNode[];
  [key: string]: unknown;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: FieldBody[];
  layout: LayoutNode[];
  rule: RuleNode[];
  option: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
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
  'serial_counter',
]);

const SIMPLE_RULE: RuleNode[] = [
  {
    type: 'subForm',
    _fc_drag_tag: 'subForm',
    title: '基本信息',
    props: {
      rule: [
        {
          type: 'input',
          _fc_drag_tag: 'input',
          field: 'title',
          title: '标题',
          $required: true,
          value: '默认标题',
          props: { placeholder: '请输入标题' },
        },
        { type: 'textarea', _fc_drag_tag: 'textarea', field: 'remark', title: '备注' },
      ],
    },
  },
  {
    type: 'fcRow',
    _fc_drag_tag: 'fcRow',
    children: [
      {
        type: 'col',
        _fc_drag_tag: 'col',
        props: { span: 12 },
        children: [
          {
            type: 'datePicker',
            _fc_drag_tag: 'datePicker',
            field: 'apply_at',
            title: '申请时间',
            props: { type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
          },
        ],
      },
      {
        type: 'col',
        _fc_drag_tag: 'col',
        props: { span: 12 },
        children: [{ type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额' }],
      },
    ],
  },
  {
    type: 'elTabs',
    _fc_drag_tag: 'elTabs',
    children: [
      {
        type: 'elTabPane',
        _fc_drag_tag: 'elTabPane',
        props: { label: '选项' },
        children: [
          {
            type: 'select',
            _fc_drag_tag: 'select',
            field: 'category',
            title: '分类',
            options: [
              { label: '办公', value: 'office' },
              { label: '差旅', value: 'travel' },
            ],
          },
          {
            type: 'switch',
            _fc_drag_tag: 'switch',
            field: 'approved',
            title: '是否通过',
            props: { activeValue: true, inactiveValue: false },
            value: false,
          },
          {
            type: 'input',
            _fc_drag_tag: 'password',
            field: 'secret',
            title: '密码',
            props: { type: 'password' },
          },
          {
            type: 'datePicker',
            _fc_drag_tag: 'dateRange',
            field: 'date_span',
            title: '区间',
            props: { type: 'daterange', valueFormat: 'YYYY-MM-DD' },
          },
          {
            type: 'select',
            _fc_drag_tag: 'select',
            field: 'channels',
            title: '渠道',
            props: { multiple: true },
            options: [
              { label: '线上', value: 'online' },
              { label: '线下', value: 'offline' },
            ],
          },
        ],
      },
    ],
  },
  { type: 'lcUserSelect', _fc_drag_tag: 'lcUserSelect', field: 'owner', title: '负责人' },
  { type: 'lcHidden', _fc_drag_tag: 'lcHidden', field: 'memo', title: '隐藏备注' },
  {
    type: 'lcStatistic',
    _fc_drag_tag: 'lcStatistic',
    props: { title: '统计', value: 12, precision: 0, prefix: '', suffix: '' },
  },
];

describe('表单 rule 契约：保存/读取/派生字段与列（Seam A）', () => {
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
    await executeSql('DELETE FROM form_def');
  });

  async function dropBusinessTables(): Promise<void> {
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
  }

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  async function updateForm(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${id}`)).send(payload);
  }

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  function findRule(nodes: RuleNode[], field: string): RuleNode | undefined {
    for (const node of nodes) {
      if (node.field === field) return node;
      const nested = [
        ...(Array.isArray(node.props?.rule) ? (node.props?.rule as RuleNode[]) : []),
        ...((node.children ?? []) as RuleNode[]).flatMap((child) => [
          child,
          ...((Array.isArray(child.props?.rule) ? (child.props?.rule as RuleNode[]) : []) as RuleNode[]),
        ]),
      ];
      const found = findRule(nested, field);
      if (found) return found;
    }
    return undefined;
  }

  async function tableColumns(tableName: string): Promise<Record<string, string>> {
    const rows = await queryRows<Record<string, string>>(
      `SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [tableName],
    );
    const result: Record<string, string> = {};
    for (const row of rows) {
      result[String(row.COLUMN_NAME ?? row.column_name)] = String(row.COLUMN_TYPE ?? row.column_type).toLowerCase();
    }
    return result;
  }

  test('新格式表单：保存 rule JSON（含 option）派生字段/布局/物理列，读取与列表返回同一 rule', async () => {
    const res = await createForm({
      name: '契约单',
      rule: { rule: SIMPLE_RULE, option: { labelPosition: 'top', size: 'small' } },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const created = res.body.data as FormItemBody;
    expect(created.option).toEqual({ labelPosition: 'top', size: 'small' });
    expect(Array.isArray(created.rule)).toBe(true);
    expect(created.rule).toHaveLength(SIMPLE_RULE.length);
    expect(findRule(created.rule, 'title')).toMatchObject({
      type: 'input',
      _fc_drag_tag: 'input',
      field: 'title',
      title: '标题',
      $required: true,
      value: '默认标题',
      props: { placeholder: '请输入标题' },
    });
    expect(findRule(created.rule, 'secret')).toMatchObject({
      type: 'input',
      _fc_drag_tag: 'password',
      props: { type: 'password' },
    });
    expect(findRule(created.rule, 'date_span')).toMatchObject({
      type: 'datePicker',
      _fc_drag_tag: 'dateRange',
      props: { type: 'daterange', valueFormat: 'YYYY-MM-DD' },
    });
    expect(findRule(created.rule, 'channels')).toMatchObject({
      type: 'select',
      _fc_drag_tag: 'select',
      props: { multiple: true },
    });

    // 派生 fields（既有 FormField 读模型）
    expect(created.fields.map((field) => [field.name, field.type])).toEqual([
      ['title', 'input'],
      ['remark', 'textarea'],
      ['apply_at', 'datetime'],
      ['amount', 'number'],
      ['category', 'select'],
      ['approved', 'switch'],
      ['secret', 'password'],
      ['date_span', 'dateRange'],
      ['channels', 'multiSelect'],
      ['owner', 'userSelect'],
      ['memo', 'hidden'],
    ]);
    expect(created.fields[0]).toMatchObject({
      name: 'title',
      label: '标题',
      type: 'input',
      required: true,
      defaultValue: '默认标题',
      placeholder: '请输入标题',
      hidden: false,
    });
    expect(created.fields[5]).toMatchObject({ name: 'approved', type: 'switch', defaultValue: false });
    expect(created.fields[11 - 1]).toMatchObject({ name: 'memo', label: '隐藏备注', type: 'hidden', required: false });
    expect(created.fields.find((field) => field.name === 'category')?.options).toEqual([
      { label: '办公', value: 'office' },
      { label: '差旅', value: 'travel' },
    ]);

    // 派生 layout
    expect(created.layout).toEqual([
      {
        type: 'group',
        title: '基本信息',
        children: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'remark' },
        ],
      },
      {
        type: 'grid',
        cols: 2,
        cells: [[{ type: 'field', name: 'apply_at' }], [{ type: 'field', name: 'amount' }]],
      },
      {
        type: 'tabs',
        tabs: [
          {
            label: '选项',
            children: [
              { type: 'field', name: 'category' },
              { type: 'field', name: 'approved' },
              { type: 'field', name: 'secret' },
              { type: 'field', name: 'date_span' },
              { type: 'field', name: 'channels' },
            ],
          },
        ],
      },
      { type: 'field', name: 'owner' },
      { type: 'field', name: 'memo' },
      {
        type: 'statistic',
        title: '统计',
        value: 12,
        precision: 0,
        prefix: '',
        suffix: '',
      },
    ]);

    // 物理列（展示节点不建列）
    const columns = await tableColumns(created.tableName);
    expect(columns.title).toBe('varchar(255)');
    expect(columns.remark).toBe('text');
    expect(columns.apply_at).toBe('datetime');
    expect(columns.amount).toBe('decimal(18,4)');
    expect(columns.category).toBe('varchar(64)');
    expect(columns.approved).toBe('tinyint(1)');
    expect(columns.secret).toBe('varchar(255)');
    expect(columns.date_span).toBe('json');
    expect(columns.channels).toBe('json');
    expect(columns.owner).toBe('bigint');
    expect(columns.memo).toBe('varchar(255)');
    expect(columns.lc_statistic_1).toBeUndefined();

    // 详情与列表返回一致
    const detail = await getForm(created.id);
    expect(detail).toEqual(created);
    const list = await withAuth(app.httpRequest().get('/api/forms?pageSize=100'));
    expect(list.status).toBe(200);
    expect((list.body.data as { list: FormItemBody[] }).list[0]).toEqual(created);
  });

  test('rule 保存的字段可正常读写记录并按派生规则校验', async () => {
    const res = await createForm({ name: '契约记录单', rule: SIMPLE_RULE });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const form = res.body.data as FormItemBody;
    const createRecord = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '出差申请',
      amount: 120.5,
      category: 'travel',
      channels: ['online'],
      approved: true,
    });
    expect(createRecord.status, JSON.stringify(createRecord.body)).toBe(200);
    const record = createRecord.body.data as RecordBody;
    expect(record).toMatchObject({
      title: '出差申请',
      amount: 120.5,
      category: 'travel',
      channels: ['online'],
      approved: true,
    });
    const fetched = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${record.id}`));
    expect(fetched.status).toBe(200);
    expect(fetched.body.data).toMatchObject({ title: '出差申请', amount: 120.5 });

    const missing = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '',
      amount: 1,
    });
    expect(missing.status).toBe(400);
    expect(String(missing.body.message)).toContain('必填');

    // 草稿跳过必填
    const draft = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records?draft=1`)).send({ amount: 2 });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect((draft.body.data as RecordBody).flowStatus).toBe('none');
  });

  test('rule 更新走受控字段演进：新增列/改列类型/隐藏停用，不允许删列', async () => {
    const res = await createForm({ name: '演进单', rule: SIMPLE_RULE });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const form = res.body.data as FormItemBody;
    const oldColumns = await tableColumns(form.tableName);

    const created = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '原记录',
      amount: 10,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const recordId = (created.body.data as RecordBody).id;
    const rule = form.rule as RuleNode[];
    const runFlat = rule.flatMap((node) =>
      node.type === 'subForm'
        ? ((node.props?.rule as RuleNode[]) ?? [])
        : node.type === 'elTabs'
          ? ((node.children ?? []).flatMap((pane) => (pane.children ?? []) as RuleNode[]) as RuleNode[])
          : node.type === 'fcRow'
            ? ((node.children ?? []).flatMap((col) => (col.children ?? []) as RuleNode[]) as RuleNode[])
            : [node],
    );
    // 新增字段 + 修改字段类型（secret 文本→数字）+ 隐藏 amount 停用
    const nextRule = rule.map((node) => {
      if (node.type === 'subForm') {
        return {
          ...node,
          props: {
            rule: [
              ...((node.props?.rule as RuleNode[]) ?? []),
              { type: 'input', _fc_drag_tag: 'input', field: 'extra', title: '新增字段' },
            ],
          },
        };
      }
      if (node.type === 'elTabs') {
        return {
          ...node,
          children: (node.children ?? []).map((pane) => ({
            ...pane,
            children: (pane.children ?? []).map((child) =>
              child.field === 'secret'
                ? { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'secret', title: '密码' }
                : child,
            ),
          })),
        };
      }
      if (node.type === 'fcRow') {
        return {
          ...node,
          children: (node.children ?? []).map((col) => ({
            ...col,
            children: (col.children ?? []).map((child) =>
              child.field === 'amount' ? { ...child, props: { ...(child.props ?? {}), lcHidden: true } } : child,
            ),
          })),
        };
      }
      return node;
    });
    void runFlat;

    const updatedRes = await updateForm(form.id, { rule: nextRule });
    expect(updatedRes.status, JSON.stringify(updatedRes.body)).toBe(200);
    const updated = updatedRes.body.data as FormItemBody;
    expect(updated.fields.find((field) => field.name === 'extra')).toMatchObject({ type: 'input' });
    expect(updated.fields.find((field) => field.name === 'secret')).toMatchObject({ type: 'number' });
    expect(updated.fields.find((field) => field.name === 'amount')).toMatchObject({ hidden: true });

    const columns = await tableColumns(form.tableName);
    expect(columns.extra).toBe('varchar(255)');
    expect(columns.secret).toBe('decimal(18,4)');
    expect(columns.amount).toBe(oldColumns.amount);

    // 历史记录保留
    const record = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${recordId}`));
    expect(record.status, JSON.stringify(record.body)).toBe(200);
    expect(record.body.data).toMatchObject({ title: '原记录', amount: 10 });

    // 删除字段列被拒绝（400），元数据与物理列保持原状
    const removeRule = rule.filter((node) => !(node.type === 'lcHidden' && node.field === 'memo'));
    const removeRes = await updateForm(form.id, { rule: removeRule });
    expect(removeRes.status).toBe(400);
    expect(String(removeRes.body.message)).toContain('不可删除');
    expect((await tableColumns(form.tableName)).memo).toBe('varchar(255)');
    expect((await getForm(form.id)).fields.some((field) => field.name === 'memo')).toBe(true);
  });
});
