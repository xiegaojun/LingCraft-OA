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
  /** 指向该表单的表单菜单 id（仅详情接口返回） */
  formMenuIds?: number[];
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

    // 详情与列表返回一致（详情附带指向该表单的表单菜单 id：无表单菜单时为空数组，列表不含该字段）
    const detail = await getForm(created.id);
    expect(detail).toEqual(created);
    expect(created.formMenuIds).toEqual([]);
    const { formMenuIds: _detailMenuIds, ...createdWithoutMenuIds } = created;
    const list = await withAuth(app.httpRequest().get('/api/forms?pageSize=100'));
    expect(list.status).toBe(200);
    expect((list.body.data as { list: FormItemBody[] }).list[0]).toEqual(createdWithoutMenuIds);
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

  test('非法 rule / 危险 props / 校验与事件 / 联动 / 样式 / option 均返回 400 且不产生表单与物理表', async () => {
    const validField: RuleNode = { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' };
    const cases: Array<{ label: string; payload: Record<string, unknown>; message: string }> = [
      { label: 'non-object rule', payload: { rule: 'bad' }, message: '表单 rule 格式不正确' },
      { label: 'empty rule', payload: { rule: [] }, message: '请至少添加一个字段' },
      {
        label: 'unknown type',
        payload: { rule: [{ type: 'bogus', field: 'x', title: 'X' }] },
        message: '不支持的组件类型',
      },
      { label: 'missing field', payload: { rule: [{ type: 'input', title: '标题' }] }, message: '缺少列名' },
      { label: 'bad field name', payload: { rule: [{ ...validField, field: 'Title' }] }, message: '格式不合法' },
      {
        label: 'duplicate field',
        payload: { rule: [validField, { ...validField, title: '标题2' }] },
        message: '列名「title」重复',
      },
      { label: 'system field', payload: { rule: [{ ...validField, field: 'created_at' }] }, message: '与系统列重名' },
      { label: 'reserved field', payload: { rule: [{ ...validField, field: 'order' }] }, message: 'MySQL 保留字' },
      {
        label: 'unknown rule key',
        payload: { rule: [{ ...validField, dangerouslySetInnerHTML: '<b>x</b>' }] },
        message: '不支持的规则属性',
      },
      {
        label: 'missing title',
        payload: { rule: [{ type: 'input', field: 'title' }] },
        message: '缺少标题',
      },
      {
        label: 'event prop',
        payload: { rule: [{ ...validField, props: { onClick: 'alert(1)' } }] },
        message: '不支持事件属性',
      },
      {
        label: 'formCreate prop',
        payload: { rule: [{ ...validField, props: { formCreateX: 1 } }] },
        message: 'formCreate',
      },
      {
        label: 'dangerous html prop',
        payload: {
          rule: [{ type: 'elAlert', props: { title: '提示', dangerouslyUseHTMLString: true } }, validField],
        },
        message: 'dangerouslyUseHTMLString',
      },
      {
        label: 'script prop value',
        payload: { rule: [{ ...validField, props: { placeholder: '$FNX:alert(1)' } }] },
        message: '函数脚本',
      },
      {
        label: 'slider range',
        payload: {
          rule: [{ type: 'slider', _fc_drag_tag: 'slider', field: 'score', title: '分数', props: { range: true } }],
        },
        message: '滑块不支持区间',
      },
      {
        label: 'switch non-boolean',
        payload: {
          rule: [{ type: 'switch', _fc_drag_tag: 'switch', field: 'ok', title: '开关', props: { activeValue: 'Y' } }],
        },
        message: '开关仅支持布尔值',
      },
      {
        label: 'treeSelect multiple',
        payload: {
          rule: [
            {
              type: 'elTreeSelect',
              _fc_drag_tag: 'elTreeSelect',
              field: 'tree',
              title: '树',
              props: { multiple: true, data: [{ value: 'a', label: 'A' }] },
            },
          ],
        },
        message: '树选择仅支持单选',
      },
      {
        label: 'input wrong type',
        payload: { rule: [{ ...validField, props: { type: 'email' } }] },
        message: '输入框类型仅支持',
      },
      {
        label: 'select remote',
        payload: {
          rule: [
            {
              type: 'select',
              _fc_drag_tag: 'select',
              field: 'sel',
              title: '下拉',
              props: { remote: true },
              options: [{ label: 'A', value: 'a' }],
            },
          ],
        },
        message: '远程选项',
      },
      {
        label: 'nested flat options',
        payload: {
          rule: [
            {
              type: 'radio',
              _fc_drag_tag: 'radio',
              field: 'r',
              title: '单选',
              options: [{ label: 'A', value: 'a', children: [{ label: 'B', value: 'b' }] }],
            },
          ],
        },
        message: '一级扁平',
      },
      {
        label: 'dangerous style',
        payload: { rule: [{ ...validField, style: { background: 'url(javascript:alert(1))' } }] },
        message: '行内样式不合法',
      },
      {
        label: 'bad class',
        payload: { rule: [{ ...validField, class: 'bad class!' }] },
        message: '样式 class 不合法',
      },
      {
        label: 'bad id',
        payload: { rule: [{ ...validField, id: 'bad id!' }] },
        message: '样式 id 不合法',
      },
      {
        label: 'function validate',
        payload: { rule: [{ ...validField, validate: [{ validator: 'function(){}' }] }] },
        message: '不支持函数型校验',
      },
      {
        label: 'validator mode',
        payload: { rule: [{ ...validField, validate: [{ mode: 'validator', validator: 'x' }] }] },
        message: '不支持函数型校验',
      },
      {
        label: 'bad validate pattern',
        payload: { rule: [{ ...validField, validate: [{ mode: 'pattern', pattern: '(' }] }] },
        message: '正则表达式不合法',
      },
      {
        label: 'unknown validate key',
        payload: { rule: [{ ...validField, validate: [{ mode: 'minLen', minLen: 2, evil: 1 }] }] },
        message: '不支持的配置项',
      },
      {
        label: 'non fnx event',
        payload: { rule: [{ ...validField, on: { change: 'api.message(1)' } }] },
        message: '须为 $FNX',
      },
      {
        label: 'syntax error event',
        payload: { rule: [{ ...validField, on: { change: '$FNX:if (' } }] },
        message: '语法错误',
      },
      {
        label: 'unsupported event name',
        payload: { rule: [{ ...validField, on: { submit: '$FNX:return 1;' } }] },
        message: '不支持',
      },
      {
        label: 'control empty rule',
        payload: { rule: [{ ...validField, control: [{ rule: [], condition: '==', value: 1 }] }] },
        message: '联动目标字段不能为空',
      },
      {
        label: 'control missing target',
        payload: {
          rule: [{ ...validField, control: [{ rule: ['ghost'], condition: '==', value: 1, method: 'display' }] }],
        },
        message: '联动目标字段「ghost」不存在',
      },
      {
        label: 'control bad condition',
        payload: {
          rule: [
            {
              ...validField,
              control: [{ rule: ['title2'], condition: 'like', value: 1 }],
            },
            { ...validField, field: 'title2', title: '标题2' },
          ],
        },
        message: '不支持的联动条件',
      },
      {
        label: 'control bad method',
        payload: {
          rule: [
            {
              ...validField,
              control: [{ rule: ['title2'], condition: '==', value: 1, method: 'explode' }],
            },
            { ...validField, field: 'title2', title: '标题2' },
          ],
        },
        message: '不支持的联动动作',
      },
      {
        label: 'control bad handle',
        payload: {
          rule: [
            {
              ...validField,
              control: [{ rule: ['title2'], handle: '$FNX:if (' }],
            },
            { ...validField, field: 'title2', title: '标题2' },
          ],
        },
        message: '语法错误',
      },
      {
        label: 'control missing value',
        payload: {
          rule: [
            {
              ...validField,
              control: [{ rule: ['title2'], condition: '==', method: 'display' }],
            },
            { ...validField, field: 'title2', title: '标题2' },
          ],
        },
        message: '缺少比较值',
      },
      {
        label: 'control unknown key',
        payload: {
          rule: [
            {
              ...validField,
              control: [{ rule: ['title2'], condition: '==', value: 1, evil: true }],
            },
            { ...validField, field: 'title2', title: '标题2' },
          ],
        },
        message: '不支持属性',
      },
      {
        label: 'computed bad formula',
        payload: {
          rule: [
            {
              type: 'inputNumber',
              _fc_drag_tag: 'inputNumber',
              field: 'n',
              title: '数字',
              props: { lcComputed: 'EVAL("1")' },
            },
          ],
        },
        message: '不支持的公式函数',
      },
      {
        label: 'computed disallowed type',
        payload: {
          rule: [
            {
              type: 'lcUserSelect',
              _fc_drag_tag: 'lcUserSelect',
              field: 'owner',
              title: '负责人',
              props: { lcComputed: 'ROUND(1, 0)' },
            },
          ],
        },
        message: '不支持公式计算',
      },
      {
        label: 'nested subform',
        payload: {
          rule: [
            {
              type: 'group',
              _fc_drag_tag: 'group',
              field: 'items',
              title: '明细',
              props: {
                rule: [
                  {
                    type: 'group',
                    _fc_drag_tag: 'group',
                    field: 'inner',
                    title: '内部',
                    props: { rule: [{ type: 'input', _fc_drag_tag: 'input', field: 'x', title: 'X' }] },
                  },
                ],
              },
            },
          ],
        },
        message: '不可嵌套',
      },
      {
        label: 'subfield unsupported type',
        payload: {
          rule: [
            {
              type: 'group',
              _fc_drag_tag: 'group',
              field: 'items',
              title: '明细',
              props: {
                rule: [{ type: 'elButton', _fc_drag_tag: 'elButton', props: {}, children: ['按钮'] }],
              },
            },
          ],
        },
        message: '不支持组件类型',
      },
      {
        label: 'tableForm no columns',
        payload: {
          rule: [
            { type: 'tableForm', _fc_drag_tag: 'tableForm', field: 'grid_rows', title: '表格', props: { columns: [] } },
          ],
        },
        message: '至少需要一个子字段',
      },
      {
        label: 'form option bad event',
        payload: { rule: [validField], option: { onChange: '$FNX:return 1;' } },
        message: '表单事件仅支持 onSubmit / onReset',
      },
      {
        label: 'form option bad script',
        payload: { rule: [validField], option: { onSubmit: 'api.message(1)' } },
        message: '须为 $FNX',
      },
    ];
    for (const { label, payload, message } of cases) {
      const res = await createForm({ name: `非法-${label}`, ...payload });
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(res.body.code, label).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
    const list = await withAuth(app.httpRequest().get('/api/forms?pageSize=100'));
    expect((list.body.data as { list: FormItemBody[] }).list).toEqual([]);
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        expect(name, `不应创建业务表 ${name}`).toMatch(/^never$/);
      }
    }
  });

  test('rule 校验规则/联动/公式/样式/props/事件规范化派生并执行记录校验', async () => {
    const rule: RuleNode[] = [
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'code',
        title: '编码',
        $required: true,
        validate: [
          { mode: 'minLen', minLen: 3, adapter: true, message: '编码至少 3 位' },
          { mode: 'pattern', pattern: '^[A-Z]{2}-\\d+$', adapter: true, message: '编码格式应为 AA-1' },
        ],
        props: { placeholder: '请输入编码', lcProps: { maxlength: 20, clearable: true } },
        style: { width: 240, color: 'red' },
        class: 'wide-item',
        id: 'code-item',
      },
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'email',
        title: '邮箱',
        validate: [{ mode: 'email', email: true, adapter: true, message: '邮箱格式不正确' }],
      },
      {
        type: 'select',
        _fc_drag_tag: 'select',
        field: 'status',
        title: '状态',
        options: [
          { label: '草稿', value: 'draft' },
          { label: '完成', value: 'done' },
        ],
        control: [{ rule: ['remark'], condition: '==', value: 'done', method: 'display' }],
      },
      { type: 'textarea', _fc_drag_tag: 'textarea', field: 'remark', title: '说明' },
      { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额' },
      {
        type: 'inputNumber',
        _fc_drag_tag: 'inputNumber',
        field: 'total',
        title: '合计',
        props: { lcComputed: 'ROUND(amount * 1.1, 2)' },
      },
      { type: 'input', _fc_drag_tag: 'input', field: 'legacy_note', title: '旧字段', props: { lcHidden: true } },
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'title',
        title: '标题',
        on: { change: '$FNX:const data = $inject.api.form; $inject.api.message("标题已变更");' },
      },
    ];
    const res = await createForm({
      name: '校验单',
      rule,
      option: { labelPosition: 'top', onSubmit: '$FNX:const api = $inject.api; api.message("ok");' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const form = res.body.data as FormItemBody;
    expect(form.option).toMatchObject({ labelPosition: 'top' });

    const code = form.fields.find((field) => field.name === 'code')!;
    expect(code.required).toBe(true);
    expect(code.placeholder).toBe('请输入编码');
    expect(code.rules).toEqual([
      { type: 'minLength', value: 3, message: '编码至少 3 位' },
      { type: 'pattern', value: '^[A-Z]{2}-\\d+$', message: '编码格式应为 AA-1' },
    ]);
    expect(code.style).toEqual({ id: 'code-item', className: 'wide-item', style: 'width: 240px; color: red' });
    expect(code.props).toEqual({ maxlength: 20, clearable: true });
    expect(form.fields.find((field) => field.name === 'email')!.rules).toEqual([
      { type: 'email', value: true, message: '邮箱格式不正确' },
    ]);
    expect(form.fields.find((field) => field.name === 'remark')!.control).toEqual({
      show: { logic: 'and', conditions: [{ field: 'status', operator: 'eq', value: 'done' }] },
    });
    expect(form.fields.find((field) => field.name === 'total')!.computed).toBe('ROUND(amount * 1.1, 2)');
    expect(form.fields.find((field) => field.name === 'legacy_note')!.hidden).toBe(true);
    const titleRule = findRule(form.rule, 'title')!;
    expect(String((titleRule.on as Record<string, unknown> | undefined)?.change)).toContain('$FNX:');
    const titleEvents = form.fields.find((field) => field.name === 'title')!.events as Record<string, string>;
    expect(titleEvents.change).toContain('$inject.api.message("标题已变更")');
    expect(titleEvents.change).toContain('api, ctx');

    const createRecord = (payload: Record<string, unknown>) =>
      withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send(payload);
    const short = await createRecord({ code: 'A' });
    expect(short.status).toBe(400);
    expect(String(short.body.message)).toContain('编码至少 3 位');
    const badPattern = await createRecord({ code: 'xx-123' });
    expect(badPattern.status).toBe(400);
    expect(String(badPattern.body.message)).toContain('编码格式应为 AA-1');
    const badEmail = await createRecord({ code: 'AA-123', email: 'bad' });
    expect(badEmail.status).toBe(400);
    expect(String(badEmail.body.message)).toContain('邮箱格式不正确');
    const ok = await createRecord({
      code: 'AA-123',
      email: 'a@b.com',
      status: 'done',
      amount: 100,
      legacy_note: 'ignored',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({ code: 'AA-123', email: 'a@b.com', amount: 100, legacy_note: null });
  });

  test('rule 子表单（group）与表格表单（tableForm）派生、记录校验与嵌套限制', async () => {
    const rule: RuleNode[] = [
      {
        type: 'group',
        _fc_drag_tag: 'group',
        field: 'items',
        title: '明细',
        props: {
          rule: [
            { type: 'input', _fc_drag_tag: 'input', field: 'name', title: '名称', $required: true },
            { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'qty', title: '数量' },
            {
              type: 'datePicker',
              _fc_drag_tag: 'datePicker',
              field: 'due',
              title: '日期',
              props: { type: 'date', valueFormat: 'YYYY-MM-DD' },
            },
            {
              type: 'select',
              _fc_drag_tag: 'select',
              field: 'kind',
              title: '类型',
              options: [
                { label: '甲', value: 'a' },
                { label: '乙', value: 'b' },
              ],
            },
            {
              type: 'switch',
              _fc_drag_tag: 'switch',
              field: 'ok',
              title: '启用',
              props: { activeValue: true, inactiveValue: false },
            },
          ],
        },
      },
      {
        type: 'tableForm',
        _fc_drag_tag: 'tableForm',
        field: 'grid_rows',
        title: '表格',
        props: {
          min: 1,
          max: 3,
          showIndex: true,
          copyable: true,
          columns: [
            {
              label: '项目',
              required: true,
              rule: [{ type: 'input', _fc_drag_tag: 'input', field: 'item', title: '项目' }],
            },
            {
              label: '金额',
              rule: [{ type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'price', title: '金额' }],
            },
          ],
        },
      },
      {
        type: 'lcNestedTableForm',
        _fc_drag_tag: 'lcNestedTableForm',
        field: 'nested',
        title: '嵌套',
        props: {
          subFields: [{ name: 'grp', label: '分组', type: 'input', required: false, options: [] }],
          nestedSubFields: [{ name: 'sub', label: '子项', type: 'number', required: false, options: [] }],
          rowConfig: { minRows: 0, maxRows: null, showRowNumber: true, copyable: false },
        },
      },
    ];
    const res = await createForm({ name: '表格单', rule });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const form = res.body.data as FormItemBody;
    const items = form.fields.find((field) => field.name === 'items')!;
    expect(items.type).toBe('subform');
    expect(items.subFields).toEqual([
      { name: 'name', label: '名称', type: 'input', required: true, options: [] },
      { name: 'qty', label: '数量', type: 'number', required: false, options: [] },
      { name: 'due', label: '日期', type: 'date', required: false, options: [] },
      {
        name: 'kind',
        label: '类型',
        type: 'select',
        required: false,
        options: [
          { label: '甲', value: 'a' },
          { label: '乙', value: 'b' },
        ],
      },
      { name: 'ok', label: '启用', type: 'switch', required: false, options: [] },
    ]);
    const rowsField = form.fields.find((field) => field.name === 'grid_rows')!;
    expect(rowsField.type).toBe('tableForm');
    expect(rowsField.rowConfig).toEqual({ minRows: 1, maxRows: 3, showRowNumber: true, copyable: true });
    expect(rowsField.subFields).toEqual([
      { name: 'item', label: '项目', type: 'input', required: true, options: [] },
      { name: 'price', label: '金额', type: 'number', required: false, options: [] },
    ]);
    const nested = form.fields.find((field) => field.name === 'nested')!;
    expect(nested.type).toBe('nestedTableForm');
    expect(nested.nestedSubFields).toEqual([
      { name: 'sub', label: '子项', type: 'number', required: false, options: [] },
    ]);
    expect((await tableColumns(form.tableName)).grid_rows).toBe('json');

    const createRecord = (payload: Record<string, unknown>) =>
      withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send(payload);
    const noRows = await createRecord({
      items: [{ name: 'a', qty: 1, kind: 'a', ok: true }],
      grid_rows: [],
      nested: [],
    });
    expect(noRows.status).toBe(400);
    expect(String(noRows.body.message)).toContain('至少需要 1 行');
    const badItem = await createRecord({
      items: [{ qty: 1 }],
      grid_rows: [{ item: 'x', price: 1 }],
      nested: [],
    });
    expect(badItem.status).toBe(400);
    expect(String(badItem.body.message)).toContain('必填');
    const ok = await createRecord({
      items: [{ name: 'a', qty: 1, due: '2026-01-02', kind: 'a', ok: true }],
      grid_rows: [{ item: 'x', price: 1 }],
      nested: [{ grp: 'g', nestedRows: [{ sub: 2 }] }],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({
      items: [{ name: 'a', qty: 1, due: '2026-01-02', kind: 'a', ok: true }],
      grid_rows: [{ item: 'x', price: 1 }],
      nested: [{ grp: 'g', nestedRows: [{ sub: 2 }] }],
    });

    // 规则往返：以返回的 rule 再次保存，字段与子字段不丢
    const roundTrip = await updateForm(form.id, { rule: form.rule });
    expect(roundTrip.status, JSON.stringify(roundTrip.body)).toBe(200);
    const saved = roundTrip.body.data as FormItemBody;
    expect(saved.fields.find((field) => field.name === 'items')!.subFields).toEqual(items.subFields);
    expect(saved.fields.find((field) => field.name === 'grid_rows')!.rowConfig).toEqual(rowsField.rowConfig);
    expect(saved.fields.find((field) => field.name === 'nested')!.nestedSubFields).toEqual(nested.nestedSubFields);
  });

  test('组件联动动作保存归一与旧值兼容、派生按序覆盖，无字段组件拒绝联动配置', async () => {
    const baseFields = (): RuleNode[] => [
      { type: 'input', _fc_drag_tag: 'input', field: 'a', title: 'A' },
      { type: 'input', _fc_drag_tag: 'input', field: 'b', title: 'B' },
      { type: 'input', _fc_drag_tag: 'input', field: 'c', title: 'C' },
      { type: 'input', _fc_drag_tag: 'input', field: 'd', title: 'D' },
      { type: 'input', _fc_drag_tag: 'input', field: 'e', title: 'E' },
    ];
    const rule: RuleNode[] = [
      ...baseFields(),
      { type: 'input', _fc_drag_tag: 'input', field: 'src', title: '来源' },
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'legacy_src',
        title: '旧来源',
        control: [
          // 四种规范动作：条件成立时执行该动作
          { rule: ['a'], condition: '==', value: 'on', method: 'visible' },
          { rule: ['b'], condition: '==', value: 'on', method: 'hide' },
          { rule: ['c'], condition: '>', value: 1, method: 'disable' },
          { rule: ['d'], condition: '==', value: 'on', method: 'enable' },
          // 多条规则按顺序生效，后条覆盖前条：e 最终为 hide
          { rule: ['e'], condition: '==', value: 'on', method: 'visible' },
          { rule: ['e'], condition: '==', value: 'on', method: 'hide' },
        ],
      },
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'src2',
        title: '来源2',
        control: [
          // 历史动作值：if/display/show/hidden → visible，disabled/enabled → enable
          { rule: ['a'], condition: '==', value: 'on', method: 'if' },
          { rule: ['a'], condition: '==', value: 'on', method: 'display' },
          { rule: ['a'], condition: '==', value: 'on', method: 'show' },
          { rule: ['b'], condition: '==', value: 'on', method: 'hidden' },
          { rule: ['c'], condition: '==', value: 'on', method: 'disabled' },
          { rule: ['d'], condition: '==', value: 'on', method: 'enabled' },
        ],
      },
    ];
    const res = await createForm({ name: '联动动作归一单', rule });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const form = res.body.data as FormItemBody;
    expect(findRule(form.rule, 'legacy_src')!.control).toEqual([
      { rule: ['a'], condition: '==', value: 'on', method: 'visible' },
      { rule: ['b'], condition: '==', value: 'on', method: 'hide' },
      { rule: ['c'], condition: '>', value: 1, method: 'disable' },
      { rule: ['d'], condition: '==', value: 'on', method: 'enable' },
      { rule: ['e'], condition: '==', value: 'on', method: 'visible' },
      { rule: ['e'], condition: '==', value: 'on', method: 'hide' },
    ]);
    expect(findRule(form.rule, 'src2')!.control).toEqual([
      { rule: ['a'], condition: '==', value: 'on', method: 'visible' },
      { rule: ['a'], condition: '==', value: 'on', method: 'visible' },
      { rule: ['a'], condition: '==', value: 'on', method: 'visible' },
      { rule: ['b'], condition: '==', value: 'on', method: 'visible' },
      { rule: ['c'], condition: '==', value: 'on', method: 'enable' },
      { rule: ['d'], condition: '==', value: 'on', method: 'enable' },
    ]);
    const controlOf = (name: string) => form.fields.find((field) => field.name === name)!.control;
    const legacyGroup = (field: string, operator: string, value: unknown) => ({
      logic: 'and',
      conditions: [{ field, operator, value }],
    });
    // 派生读模型按字段维度保留最后一条生效规则（后条覆盖前条）
    expect(controlOf('a')).toEqual({ show: legacyGroup('src2', 'eq', 'on') });
    expect(controlOf('b')).toEqual({ show: legacyGroup('src2', 'eq', 'on') });
    expect(controlOf('c')).toEqual({ enable: legacyGroup('src2', 'eq', 'on') });
    expect(controlOf('d')).toEqual({ enable: legacyGroup('src2', 'eq', 'on') });
    expect(controlOf('e')).toEqual({ hide: legacyGroup('legacy_src', 'eq', 'on') });
    expect(form.fields.find((field) => field.name === 'src')!.control).toBeUndefined();

    // 无字段组件（布局 / 展示 / 按钮 / 审批记录）保存联动配置继续 400
    const noFieldNodes: Array<Record<string, unknown>> = [
      {
        type: 'fcRow',
        _fc_drag_tag: 'fcRow',
        children: [
          {
            type: 'col',
            props: { span: 12 },
            children: [{ type: 'input', _fc_drag_tag: 'input', field: 'layout_child', title: '分栏字段' }],
          },
        ],
      },
      { type: 'html', _fc_drag_tag: 'html', attrs: { innerHTML: '<p>展示</p>' } },
      { type: 'lcButton', _fc_drag_tag: 'lcButton', props: { action: 'save' } },
      { type: 'lcApprovalRecord', _fc_drag_tag: 'lcApprovalRecord' },
    ];
    for (const node of noFieldNodes) {
      const bad = await createForm({
        name: `无字段联动-${String(node.type)}`,
        rule: [
          ...baseFields(),
          {
            ...node,
            control: [{ rule: ['a'], condition: '==', value: 'on', method: 'visible' }],
          },
        ],
      });
      expect(bad.status, `${String(node.type)} → ${JSON.stringify(bad.body)}`).toBe(400);
      expect(String(bad.body.message)).toContain('不支持联动配置');
    }
  });
});
