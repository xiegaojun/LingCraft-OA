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
  validate?: Array<Record<string, unknown>>;
  on?: Record<string, unknown>;
  control?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: Array<Record<string, unknown>>;
  layout: Array<Record<string, unknown>>;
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
  'flow_def',
  'flow_instance',
  'flow_task',
  'flow_approval_record',
  'flow_route',
  'flow_cc_record',
]);

const LEGACY_FIELDS: Array<Record<string, unknown>> = [
  {
    name: 'title',
    label: '标题',
    type: 'input',
    required: true,
    defaultValue: '默认标题',
    placeholder: '请输入标题',
    rules: [
      { type: 'minLength', value: 2, message: '至少 2 字' },
      { type: 'pattern', value: '^[\\s\\S]+$' },
    ],
    style: { id: 'code-item', className: 'wide-item', style: 'width: 240px' },
    props: { maxlength: 20, clearable: true },
    events: { change: 'api.message("标题已变更");', click: 'api.message("点击");' },
  },
  {
    name: 'status',
    label: '状态',
    type: 'select',
    options: [
      { label: '草稿', value: 'draft' },
      { label: '完成', value: 'done' },
    ],
  },
  {
    name: 'remark',
    label: '说明',
    type: 'textarea',
    control: {
      show: { logic: 'and', conditions: [{ field: 'status', operator: 'eq', value: 'done' }] },
      disable: {
        logic: 'or',
        conditions: [
          { field: 'title', operator: 'contains', value: 'xx' },
          { field: 'amount', operator: 'gt', value: 100 },
        ],
      },
    },
  },
  {
    name: 'extra_note',
    label: '补充说明',
    type: 'textarea',
    control: {
      show: {
        logic: 'and',
        conditions: [
          { field: 'status', operator: 'eq', value: 'done' },
          { field: 'amount', operator: 'gte', value: 10 },
        ],
      },
    },
  },
  { name: 'amount', label: '金额', type: 'number' },
  { name: 'total', label: '合计', type: 'number', computed: 'ROUND(amount * 1.1, 2)' },
  { name: 'legacy_flag', label: '旧标记', type: 'input', hidden: true },
  {
    name: 'sub_items',
    label: '明细',
    type: 'subform',
    subFields: [
      { name: 'name', label: '名称', type: 'input', required: true, options: [] },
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
    ],
  },
  {
    name: 'table_items',
    label: '表格明细',
    type: 'tableForm',
    subFields: [
      { name: 'item', label: '项目', type: 'input', required: true, options: [] },
      { name: 'price', label: '金额', type: 'number', required: false, options: [] },
    ],
    rowConfig: { minRows: 1, maxRows: 3, showRowNumber: true, copyable: true },
  },
];

function buildLegacyLayout(buttonId: number): Array<Record<string, unknown>> {
  return [
    {
      type: 'group',
      title: '基本信息',
      children: [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'status' },
        { type: 'field', name: 'remark' },
        { type: 'field', name: 'extra_note' },
      ],
    },
    {
      type: 'collapse',
      items: [
        {
          title: '金额面板',
          children: [
            {
              type: 'grid',
              cols: 2,
              cells: [[{ type: 'field', name: 'amount' }], [{ type: 'field', name: 'total' }]],
            },
          ],
        },
      ],
    },
    {
      type: 'tabs',
      tabs: [{ label: '扩展', children: [{ type: 'field', name: 'legacy_flag' }] }],
    },
    { type: 'field', name: 'sub_items' },
    { type: 'field', name: 'table_items' },
    { type: 'space', size: 24 },
    { type: 'text', content: '请如实填写' },
    { type: 'title', content: '大标题', level: 2 },
    { type: 'divider', content: '分隔' },
    { type: 'alert', title: '注意', description: '后果自负', alertType: 'warning' },
    { type: 'html', content: '<p>富 HTML</p>' },
    { type: 'tag', content: '重要', tagType: 'danger' },
    { type: 'image', src: '/files/logo.png', alt: '标志', width: 120 },
    { type: 'auxButton', label: '触发', buttonStyle: 'primary', events: { click: 'api.message("ok")' } },
    {
      type: 'auxButtonGroup',
      buttons: [
        { label: '甲', buttonStyle: 'default' },
        { label: '乙', buttonStyle: 'danger', events: { click: 'api.reset()' } },
      ],
    },
    {
      type: 'chart',
      chartType: 'line',
      title: '趋势',
      height: 280,
      showLegend: true,
      showLabel: false,
      smooth: true,
      doughnut: false,
      data: { categories: ['周一', '周二'], series: [{ name: '访问量', data: [1, 2] }] },
    },
    {
      type: 'table',
      cols: 2,
      cells: [
        { type: 'text', content: '左' },
        { type: 'text', content: '右' },
      ],
    },
    { type: 'steps', steps: [{ title: '步骤一', children: [{ type: 'text', content: '步骤说明' }] }] },
    { type: 'dialog', title: '弹窗', children: [{ type: 'text', content: '弹窗内容' }] },
    { type: 'drawer', title: '抽屉', children: [{ type: 'text', content: '抽屉内容' }] },
    {
      type: 'flex',
      direction: 'row',
      justify: 'center',
      align: 'center',
      wrap: true,
      gap: 8,
      children: [{ type: 'text', content: '弹性' }],
    },
    { type: 'flex2', cols: 2, gap: 8, children: [{ type: 'text', content: '等分' }] },
    { type: 'cell', span: 12, children: [{ type: 'text', content: '单元' }] },
    { type: 'inlineForm', gap: 6, children: [{ type: 'text', content: '行内' }] },
    { type: 'approvalRecord', title: '审批记录' },
    { type: 'statistic', title: '统计', value: 12, precision: 0, prefix: '', suffix: '' },
    {
      type: 'button',
      buttonId,
      label: '打印',
      icon: 'Printer',
      buttonStyle: 'primary',
      position: 'formFooter',
      events: { click: 'api.message("打印");' },
    },
  ];
}

function findRule(nodes: RuleNode[], field: string): RuleNode | undefined {
  for (const node of nodes) {
    if (node.field === field) {
      return node;
    }
    const nested = [
      ...(Array.isArray(node.props?.rule) ? (node.props?.rule as RuleNode[]) : []),
      ...((node.children ?? []) as RuleNode[]).flatMap((child) => [
        child,
        ...((Array.isArray(child.props?.rule) ? (child.props?.rule as RuleNode[]) : []) as RuleNode[]),
      ]),
    ];
    const found = findRule(nested, field);
    if (found) {
      return found;
    }
  }
  return undefined;
}

describe('表单 rule 旧数据兼容：旧 fields/layout 转换、旧表单读取与旧 designerRules 导入（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let builtinSaveButtonId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
    const buttons = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(buttons.status).toBe(200);
    const list = (buttons.body.data as { buttons: Array<{ id: number; code: string }> }).buttons;
    builtinSaveButtonId = list.find((button) => button.code === 'action:save')!.id;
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
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM flow_def');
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

  async function updateForm(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${id}`)).send(payload);
  }

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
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

  test('旧 fields/layout 保存路径自动转换为 rule JSON，并以 rule 保存回后字段/布局/列不丢', async () => {
    const layout = buildLegacyLayout(builtinSaveButtonId);
    const created = await createFormOk({ name: '旧格式单', fields: LEGACY_FIELDS, layout });
    expect(created.option).toEqual({});
    expect(created.rule.length).toBe(layout.length);
    expect(created.rule.map((node) => node.type)).toEqual([
      'subForm',
      'elCollapse',
      'elTabs',
      'group',
      'tableForm',
      'div',
      'div',
      'fcTitle',
      'elDivider',
      'elAlert',
      'html',
      'elTag',
      'elImage',
      'elButton',
      'elButtonGroup',
      'lcLineChart',
      'fcTable',
      'lcStepForm',
      'lcDialog',
      'lcDrawer',
      'lcFlex',
      'lcFlex2',
      'lcCell',
      'lcInlineForm',
      'lcApprovalRecord',
      'lcStatistic',
      'lcButton',
    ]);

    const titleRule = findRule(created.rule, 'title')!;
    expect(titleRule).toMatchObject({
      type: 'input',
      _fc_drag_tag: 'input',
      field: 'title',
      title: '标题',
      $required: true,
      value: '默认标题',
      class: 'wide-item',
      id: 'code-item',
    });
    expect(titleRule.props).toMatchObject({
      placeholder: '请输入标题',
      lcProps: { maxlength: 20, clearable: true },
    });
    expect(titleRule.style).toEqual({ width: '240px' });
    expect(titleRule.validate).toEqual([
      { mode: 'minLen', minLen: 2, adapter: true, message: '至少 2 字' },
      { mode: 'pattern', pattern: '^[\\s\\S]+$', adapter: true },
    ]);
    expect(String(titleRule.on?.change)).toMatch(/^\$FNX:/);
    expect(String(titleRule.on?.click)).toMatch(/^\$FNX:/);

    const remarkRule = findRule(created.rule, 'remark')!;
    expect(remarkRule.control).toBeUndefined();
    const statusRule = findRule(created.rule, 'status')!;
    expect(statusRule.control).toEqual([
      { rule: ['remark'], condition: '==', value: 'done', method: 'display' },
      { rule: ['extra_note'], method: 'display', handle: expect.stringMatching(/^\$FNX:/) },
    ]);
    expect(titleRule.control).toEqual([{ rule: ['remark'], condition: 'notOn', value: 'xx', method: 'disabled' }]);
    expect(findRule(created.rule, 'amount')!.control).toEqual([
      { rule: ['remark'], condition: '<=', value: 100, method: 'disabled' },
    ]);
    expect(findRule(created.rule, 'total')!.props).toMatchObject({ lcComputed: 'ROUND(amount * 1.1, 2)' });
    expect(findRule(created.rule, 'legacy_flag')!.props).toMatchObject({ lcHidden: true });

    const subRule = findRule(created.rule, 'sub_items')!;
    expect(subRule.type).toBe('group');
    expect((subRule.props?.rule as RuleNode[]).map((child) => [child.type, child.field])).toEqual([
      ['input', 'name'],
      ['datePicker', 'due'],
      ['select', 'kind'],
      ['switch', 'ok'],
    ]);
    const tableRule = findRule(created.rule, 'table_items')!;
    expect(tableRule.type).toBe('tableForm');
    expect(tableRule.props).toMatchObject({ min: 1, max: 3, showIndex: true, copyable: true });
    expect((tableRule.props?.columns as Array<Record<string, unknown>>).map((col) => col.label)).toEqual([
      '项目',
      '金额',
    ]);

    // 布局容器映射：grid→fcRow/col、table→fcTable(slot)、chart/display/按钮
    const collapseRule = created.rule[1];
    const collapseItem = (collapseRule.children as RuleNode[])[0];
    expect(collapseItem.type).toBe('elCollapseItem');
    const gridRule = (collapseItem.children as RuleNode[])[0];
    expect(gridRule.type).toBe('fcRow');
    expect(gridRule.children?.map((col) => [col.type, col.field ?? col.children?.[0]?.field])).toEqual([
      ['col', 'amount'],
      ['col', 'total'],
    ]);
    const tableLayoutRule = created.rule.find((node) => node.type === 'fcTable')!;
    expect(tableLayoutRule.props).toMatchObject({ rule: { row: 1, col: 2 } });
    expect(tableLayoutRule.children?.map((child) => child.slot)).toEqual(['1:1', '1:2']);
    const chartRule = created.rule.find((node) => node.type === 'lcLineChart')!;
    expect(JSON.parse(String(chartRule.props?.chartData))).toEqual({
      categories: ['周一', '周二'],
      series: [{ name: '访问量', data: [1, 2] }],
    });
    const auxRule = created.rule.find((node) => node.type === 'elButton')!;
    expect(String(auxRule.on?.click)).toMatch(/^\$FNX:/);
    const buttonRule = created.rule.find((node) => node.type === 'lcButton')!;
    expect(buttonRule.props).toMatchObject({ buttonId: builtinSaveButtonId, label: '打印' });
    expect(String(buttonRule.on?.click)).toMatch(/^\$FNX:/);

    // 旧路径响应仍保留原 fields/layout 读模型
    expect(created.fields.find((field) => field.name === 'title')).toMatchObject({
      required: true,
      defaultValue: '默认标题',
      placeholder: '请输入标题',
      style: { id: 'code-item', className: 'wide-item', style: 'width: 240px' },
      props: { maxlength: 20, clearable: true },
      events: { change: 'api.message("标题已变更");', click: 'api.message("点击");' },
    });
    expect(created.layout).toEqual(layout);

    // 写入记录并记录物理列
    const recordRes = await withAuth(app.httpRequest().post(`/api/forms/${created.id}/records`)).send({
      title: '原始记录',
      amount: 12,
      table_items: [{ item: '甲', price: 2 }],
      sub_items: [{ name: '子项', due: '2026-02-03', kind: 'a', ok: true }],
    });
    expect(recordRes.status, JSON.stringify(recordRes.body)).toBe(200);
    const recordId = (recordRes.body.data as RecordBody).id;
    const oldColumns = await tableColumns(created.tableName);

    // 以转换后的 rule 保存回新格式：字段/布局语义与物理数据保持一致
    const roundRes = await updateForm(created.id, { rule: created.rule });
    expect(roundRes.status, JSON.stringify(roundRes.body)).toBe(200);
    const saved = roundRes.body.data as FormItemBody;
    expect(saved.fields).toEqual(created.fields);
    expect(saved.layout).toEqual(created.layout);
    expect(saved.rule).toEqual(created.rule);
    expect(await tableColumns(created.tableName)).toEqual(oldColumns);
    const recordAfter = await withAuth(app.httpRequest().get(`/api/forms/${created.id}/records/${recordId}`));
    expect(recordAfter.status).toBe(200);
    expect(recordAfter.body.data).toMatchObject({
      title: '原始记录',
      amount: 12,
      table_items: [{ item: '甲', price: 2 }],
      sub_items: [{ name: '子项', due: '2026-02-03', kind: 'a', ok: true }],
    });
  });

  test('历史旧表单（form_def.rule 为空）读取自动转换 rule，记录/视图/流程引用保持正常且可保存回新格式', async () => {
    const fields = [
      { name: 'title', label: '标题', type: 'input', required: true },
      {
        name: 'status',
        label: '状态',
        type: 'select',
        options: [
          { label: '草稿', value: 'draft' },
          { label: '完成', value: 'done' },
        ],
      },
      { name: 'amount', label: '金额', type: 'number' },
    ];
    const layout = [
      {
        type: 'group',
        title: '基础',
        children: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'status' },
        ],
      },
      {
        type: 'grid',
        cols: 2,
        cells: [[{ type: 'field', name: 'amount' }], [{ type: 'text', content: '尾部说明' }]],
      },
    ];
    const created = await createFormOk({ name: '历史表单', fields, layout });
    const recordRes = await withAuth(app.httpRequest().post(`/api/forms/${created.id}/records`)).send({
      title: '历史记录',
      status: 'draft',
      amount: 8,
    });
    expect(recordRes.status, JSON.stringify(recordRes.body)).toBe(200);
    const recordId = (recordRes.body.data as RecordBody).id;

    // 模拟 #57 之前保存的旧数据：rule 列为空
    await executeSql('UPDATE form_def SET rule = NULL WHERE id = ?', [created.id]);

    const converted = await getForm(created.id);
    expect(converted.fields).toEqual(created.fields);
    expect(converted.layout).toEqual(created.layout);
    expect(converted.rule).toEqual(created.rule);
    expect(findRule(converted.rule, 'amount')).toMatchObject({ type: 'inputNumber', title: '金额' });
    expect(converted.rule[0]).toMatchObject({ type: 'subForm', title: '基础' });
    expect(converted.rule[1]).toMatchObject({ type: 'fcRow' });

    // 记录读写正常
    const record = await withAuth(app.httpRequest().get(`/api/forms/${created.id}/records/${recordId}`));
    expect(record.status).toBe(200);
    expect(record.body.data).toMatchObject({ title: '历史记录', status: 'draft', amount: 8 });
    const updateRecord = await withAuth(app.httpRequest().put(`/api/forms/${created.id}/records/${recordId}`)).send({
      title: '历史记录（改）',
      amount: 9,
    });
    expect(updateRecord.status, JSON.stringify(updateRecord.body)).toBe(200);
    expect(updateRecord.body.data).toMatchObject({ title: '历史记录（改）', amount: 9 });

    // 视图引用旧字段正常（新建视图默认列取表单字段并可取数）
    const viewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '历史视图',
      formId: created.id,
    });
    expect(viewRes.status, JSON.stringify(viewRes.body)).toBe(200);
    const view = viewRes.body.data as { id: number; columns: Array<{ field: string }> };
    expect(view.columns.map((column) => column.field)).toEqual(['title', 'status', 'amount']);
    const dataRes = await withAuth(app.httpRequest().get(`/api/views/${view.id}/data`));
    expect(dataRes.status, JSON.stringify(dataRes.body)).toBe(200);
    const data = dataRes.body.data as { list: Array<Record<string, unknown>> };
    expect(data.list[0]).toMatchObject({ title: '历史记录（改）', amount: 9 });

    // 流程绑定旧表单正常
    const flowRes = await withAuth(app.httpRequest().post('/api/flows')).send({
      name: '历史流程',
      formId: created.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    });
    expect(flowRes.status, JSON.stringify(flowRes.body)).toBe(200);
    expect((flowRes.body.data as { formName: string }).formName).toBe('历史表单');

    // 以转换后的 rule 保存回新格式：不丢字段、列与历史数据保留
    const oldColumns = await tableColumns(created.tableName);
    const saveBack = await updateForm(created.id, { rule: converted.rule });
    expect(saveBack.status, JSON.stringify(saveBack.body)).toBe(200);
    const saved = saveBack.body.data as FormItemBody;
    expect(saved.fields).toEqual(created.fields);
    expect(saved.layout).toEqual(created.layout);
    expect(saved.rule).toEqual(converted.rule);
    expect(await tableColumns(created.tableName)).toEqual(oldColumns);
    const storedRule = await queryRows<Record<string, unknown>>('SELECT rule FROM form_def WHERE id = ?', [created.id]);
    expect(storedRule[0].rule).toBeTruthy();
    const recordFinal = await withAuth(app.httpRequest().get(`/api/forms/${created.id}/records/${recordId}`));
    expect(recordFinal.body.data).toMatchObject({ title: '历史记录（改）', amount: 9 });
  });

  test('旧 v2 designerRules JSON 导入：按 _fc_drag_tag / lcBizType 识别自定义组件与旧布局包装并转规范结构', async () => {
    const legacyRules = [
      {
        type: 'input',
        _fc_drag_tag: 'lcUserSelect',
        field: 'owner',
        title: '负责人',
        props: { lcBizType: 'userSelect' },
      },
      {
        type: 'select',
        _fc_drag_tag: 'lcMultiSelect',
        field: 'channels',
        title: '渠道',
        props: { multiple: true },
        options: [{ label: '线上', value: 'online' }],
      },
      {
        type: 'select',
        _fc_drag_tag: 'lcDeptPicker',
        field: 'dept',
        title: '部门',
        props: { lcBizType: 'deptPicker', multiple: true },
      },
      {
        type: 'input',
        _fc_drag_tag: 'lcDateTime',
        field: 'apply_time',
        title: '申请时间',
        props: { type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
      },
      { type: 'input', _fc_drag_tag: 'lcHidden', field: 'memo', title: '备注', props: { lcBizType: 'hidden' } },
      {
        type: 'elCard',
        _fc_drag_tag: 'lcGroup',
        title: '分组',
        props: { header: '分组' },
        children: [
          { type: 'input', field: 'title', title: '标题', props: {} },
          {
            type: 'input',
            _fc_drag_tag: 'lcPieChart',
            field: 'lc_chart_pie_1',
            title: '饼图',
            props: {
              lcBizType: 'pieChart',
              disabled: true,
              placeholder: '饼图（运行时渲染）',
              title: '占比',
              height: 220,
              chartData: JSON.stringify({ items: [{ name: 'A', value: 1 }] }),
            },
          },
        ],
      },
      {
        type: 'elCard',
        _fc_drag_tag: 'lcTable',
        title: '表格布局',
        props: { header: '表格布局', cols: 2, lcLayout: 'table' },
        children: [
          { type: 'div', _fc_drag_tag: 'space', native: true, children: [], style: { height: '10px' } },
          { type: 'input', field: 'note', title: '备注文本', props: {} },
        ],
      },
    ];
    const created = await createFormOk({ name: '旧规则导入', rule: legacyRules });
    expect(created.rule.map((node) => node.type)).toEqual([
      'lcUserSelect',
      'select',
      'lcDeptPicker',
      'datePicker',
      'lcHidden',
      'subForm',
      'fcTable',
    ]);
    expect(findRule(created.rule, 'owner')).toMatchObject({ type: 'lcUserSelect', _fc_drag_tag: 'lcUserSelect' });
    expect(findRule(created.rule, 'channels')).toMatchObject({
      type: 'select',
      props: { multiple: true },
      options: [{ label: '线上', value: 'online' }],
    });
    expect(findRule(created.rule, 'dept')).toMatchObject({ type: 'lcDeptPicker', props: { multiple: true } });
    expect(findRule(created.rule, 'apply_time')).toMatchObject({
      type: 'datePicker',
      props: { type: 'datetime', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
    });
    expect(findRule(created.rule, 'memo')).toMatchObject({ type: 'lcHidden' });
    const groupRule = created.rule.find((node) => node.type === 'subForm')!;
    expect((groupRule.props?.rule as RuleNode[]).map((child) => child.type)).toEqual(['input', 'lcPieChart']);
    const pieRule = (groupRule.props?.rule as RuleNode[])[1];
    expect(pieRule.props).not.toHaveProperty('lcBizType');
    expect(pieRule.props).not.toHaveProperty('disabled');
    expect(pieRule).not.toHaveProperty('field');
    const tableRule = created.rule.find((node) => node.type === 'fcTable')!;
    expect(tableRule.props?.rule as Record<string, unknown>).toEqual({ row: 1, col: 2 });
    expect(tableRule.children?.map((child) => [child.type, child.slot])).toEqual([
      ['div', '1:1'],
      ['input', '1:2'],
    ]);

    // 派生字段与列（旧图表占位不建列）
    expect(created.fields.map((field) => [field.name, field.type])).toEqual([
      ['owner', 'userSelect'],
      ['channels', 'multiSelect'],
      ['dept', 'deptPicker'],
      ['apply_time', 'datetime'],
      ['memo', 'hidden'],
      ['title', 'input'],
      ['note', 'input'],
    ]);
    const columns = await tableColumns(created.tableName);
    expect(columns.owner).toBe('bigint');
    expect(columns.channels).toBe('json');
    expect(columns.dept).toBe('json');
    expect(columns.apply_time).toBe('datetime');
    expect(columns.memo).toBe('varchar(255)');
    expect(columns.lc_chart_pie_1).toBeUndefined();
    // 布局：subForm 分组 + 饼图展示节点；fcTable 表格布局
    const groupLayout = created.layout.find((node) => node.type === 'group') as
      { children: Array<Record<string, unknown>> } | undefined;
    expect(groupLayout?.children[0]).toEqual({ type: 'field', name: 'title' });
    expect(groupLayout?.children[1]).toMatchObject({ type: 'chart', chartType: 'pie', title: '占比', height: 220 });
    const tableLayout = created.layout.find((node) => node.type === 'table') as
      { cols: number; cells: Array<Record<string, unknown>> } | undefined;
    expect(tableLayout).toMatchObject({ cols: 2 });
    expect(tableLayout?.cells[0]).toEqual({ type: 'space', size: 10 });
    expect(tableLayout?.cells[1]).toEqual({ type: 'field', name: 'note' });
  });
});
