import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import ExcelJS from 'exceljs';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, queryRows } from '../helpers/database.ts';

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

interface FormItemBody {
  id: number;
  fields: Array<Record<string, unknown>>;
  layout: Array<Record<string, unknown>>;
  settings?: Record<string, unknown>;
}

interface RecordBody {
  id: number;
  [key: string]: unknown;
}

const SIGNATURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const OPTION_TYPES = ['cascader', 'transfer', 'tree', 'treeSelect'] as const;

const newFields = [
  { name: 'secret', label: '口令', type: 'password' },
  { name: 'score', label: '评分', type: 'rate' },
  { name: 'progress', label: '进度', type: 'slider' },
  { name: 'color', label: '颜色', type: 'colorPicker' },
  { name: 'alarm', label: '时间', type: 'time' },
  { name: 'span', label: '日期区间', type: 'dateRange' },
  { name: 'work_span', label: '时间区间', type: 'timeRange' },
  {
    name: 'area',
    label: '级联',
    type: 'cascader',
    options: [
      { label: '华东', value: 'east' },
      { label: '上海', value: 'shanghai' },
    ],
  },
  {
    name: 'members',
    label: '穿梭',
    type: 'transfer',
    options: [
      { label: '张三', value: 'u1' },
      { label: '李四', value: 'u2' },
    ],
  },
  {
    name: 'tags_tree',
    label: '树形',
    type: 'tree',
    options: [
      { label: '研发', value: 'dev' },
      { label: '测试', value: 'qa' },
    ],
  },
  {
    name: 'category',
    label: '树选择',
    type: 'treeSelect',
    options: [
      { label: '硬件', value: 'hw' },
      { label: '软件', value: 'sw' },
    ],
  },
  { name: 'files', label: '附件', type: 'upload' },
  { name: 'content', label: '富文本', type: 'richText' },
  { name: 'sign', label: '签名', type: 'signaturePad' },
];

describe('表单组件补齐：新原子字段类型、布局/辅助节点与组件配置（Seam A）', () => {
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
    await dropBusinessTables(METADATA_TABLES);
    await queryRows('DELETE FROM form_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createForm(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  test('新原子字段类型：建表保存、记录写入/回显/更新与逐类校验', async () => {
    const form = await createForm({ name: '新组件单', fields: newFields });
    expect(form.fields.map((field) => field.type)).toEqual(newFields.map((field) => field.type));

    const payload = {
      secret: 'p@ssw0rd',
      score: 4.5,
      progress: 62.5,
      color: '#ff8800',
      alarm: '09:30:00',
      span: ['2026-12-01', '2026-12-31'],
      work_span: ['08:00:00', '18:30:00'],
      area: ['east', 'shanghai'],
      members: ['u1', 'u2'],
      tags_tree: ['dev'],
      category: 'hw',
      files: [{ id: 7, name: '合同.pdf', url: '/files/abc' }],
      content: '<p>你好<b>世界</b></p>',
      sign: SIGNATURE,
    };
    const created = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send(payload);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const record = created.body.data as RecordBody;
    expect(record).toMatchObject(payload);
    expect(record.area).toEqual(['east', 'shanghai']);
    expect(record.files).toEqual([{ id: 7, name: '合同.pdf', url: '/files/abc' }]);

    const detail = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${record.id}`));
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.data).toMatchObject(payload);

    // 更新（部分字段 + 清空区间）
    const updated = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${record.id}`)).send({
      score: 2,
      span: [],
      files: [],
      category: 'sw',
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({ score: 2, span: [], files: [], category: 'sw', secret: 'p@ssw0rd' });

    const invalidCases: Array<[string, unknown, number]> = [
      ['color', 'red', 400],
      ['alarm', '25:00:00', 400],
      ['span', ['2026-12-31', '2026-12-01'], 400],
      ['span', ['2026-12-01'], 400],
      ['work_span', ['18:00:00', '08:00:00'], 400],
      ['area', ['east', 'unknown'], 400],
      ['members', ['u1', 'nobody'], 400],
      ['tags_tree', 'dev', 400],
      ['category', 'unknown', 400],
      ['files', [{ id: 0 }], 400],
      ['files', 'not-array', 400],
      ['sign', 'data:text/html;base64,AAAA', 400],
      ['sign', 'not-a-signature', 400],
      ['score', 11, 400],
      ['score', 'abc', 400],
      ['progress', 'abc', 400],
      ['secret', 123, 400],
      ['content', { html: 'x' }, 400],
    ];
    for (const [field, value, status] of invalidCases) {
      const res = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({ [field]: value });
      expect(res.status, `${field}=${JSON.stringify(value)} → ${JSON.stringify(res.body)}`).toBe(status);
    }

    // 重新读取表单定义：新类型与选项完整保留
    const reloaded = await withAuth(app.httpRequest().get(`/api/forms/${form.id}`));
    const reloadedTypes = (reloaded.body.data.fields as Array<{ type: string; options: unknown[] }>).map((f) => f.type);
    expect(reloadedTypes).toEqual(newFields.map((field) => field.type));
    for (const type of OPTION_TYPES) {
      const field = (reloaded.body.data.fields as Array<{ type: string; options: unknown[] }>).find(
        (item) => item.type === type,
      );
      expect(field?.options.length).toBe(2);
    }
  });

  test('布局容器与辅助节点：折叠面板/表格/间距/文本/标题/分隔线/提示/HTML/标签/图片/辅助按钮校验与往返', async () => {
    const fields = [{ name: 'title', label: '标题', type: 'input' }];
    const layout = [
      {
        type: 'collapse',
        items: [
          { title: '基本信息', children: [{ type: 'field', name: 'title' }] },
          {
            title: '说明',
            children: [
              { type: 'text', content: '请如实填写' },
              { type: 'title', content: '大标题', level: 2 },
              { type: 'divider', content: '分隔' },
              { type: 'alert', title: '注意', description: '后果自负', alertType: 'warning' },
              { type: 'html', content: '<p>富 HTML</p>' },
              { type: 'tag', content: '重要', tagType: 'danger' },
              { type: 'image', src: '/files/logo.png', alt: '标志', width: 120 },
              { type: 'space', size: 24 },
              {
                type: 'table',
                cols: 2,
                cells: [
                  { type: 'text', content: '甲' },
                  { type: 'text', content: '乙' },
                ],
              },
              { type: 'auxButton', label: '触发', buttonStyle: 'primary', events: { click: 'api.message("ok")' } },
              {
                type: 'auxButtonGroup',
                buttons: [
                  { label: '甲', buttonStyle: 'default' },
                  { label: '乙', buttonStyle: 'danger', events: { click: 'api.reset()' } },
                ],
              },
            ],
          },
        ],
      },
    ];
    const form = await createForm({ name: '布局辅助单', fields, layout });
    expect(form.layout).toEqual(layout);

    const reloaded = await withAuth(app.httpRequest().get(`/api/forms/${form.id}`));
    expect(reloaded.body.data.layout).toEqual(layout);

    const invalidLayouts: Array<[Record<string, unknown>, number]> = [
      [{ type: 'marquee', content: 'x' }, 400],
      [{ type: 'image', src: 'javascript:alert(1)' }, 400],
      [{ type: 'alert', title: 'x', alertType: 'fatal' }, 400],
      [{ type: 'table', cols: 9, cells: [{ type: 'text', content: 'a' }] }, 400],
      [{ type: 'table', cols: 2, cells: [] }, 400],
      [{ type: 'collapse', items: [] }, 400],
      [{ type: 'space', size: 500 }, 400],
      [{ type: 'auxButton', label: '坏脚本', events: { click: 'if (' } }, 400],
      [{ type: 'auxButtonGroup', buttons: [] }, 400],
      [{ type: 'tag', content: 'x', tagType: 'neon' }, 400],
    ];
    for (const [node] of invalidLayouts) {
      const res = await withAuth(app.httpRequest().post('/api/forms')).send({
        name: '非法布局单',
        fields,
        layout: [{ type: 'field', name: 'title' }, node],
      });
      expect(res.status, JSON.stringify(node)).toBe(400);
    }
  });

  test('组件配置：校验规则/样式/自定义 props/联动条件/公式语法校验与记录写入执行规则', async () => {
    const form = await createForm({
      name: '组件配置单',
      fields: [
        {
          name: 'code',
          label: '编码',
          type: 'input',
          rules: [
            { type: 'minLength', value: 3, message: '编码至少 3 位' },
            { type: 'pattern', value: '^[A-Z]{2}-\\d+$', message: '编码格式应为 AA-1' },
            { type: 'custom', value: '\\d{2,}' },
          ],
          style: { id: 'code-item', className: 'wide-item', style: 'width: 240px' },
          props: { maxlength: 20, clearable: true, 'show-word-limit': true },
        },
        {
          name: 'amount',
          label: '金额',
          type: 'number',
          computed: 'IF(code == "AA-123", 100, 90)',
        },
        {
          name: 'total',
          label: '合计',
          type: 'number',
          computed: 'ROUND(amount * 1.1, 2)',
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
            disable: { logic: 'or', conditions: [{ field: 'amount', operator: 'gt', value: '100' }] },
          },
        },
      ],
    });
    const saved = form.fields as Array<Record<string, any>>;
    expect(saved[0].rules).toEqual([
      { type: 'minLength', value: 3, message: '编码至少 3 位' },
      { type: 'pattern', value: '^[A-Z]{2}-\\d+$', message: '编码格式应为 AA-1' },
      { type: 'custom', value: '\\d{2,}' },
    ]);
    expect(saved[0].style).toEqual({ id: 'code-item', className: 'wide-item', style: 'width: 240px' });
    expect(saved[0].props).toEqual({ maxlength: 20, clearable: true, 'show-word-limit': true });
    expect(saved[1].computed).toBe('IF(code == "AA-123", 100, 90)');
    expect(saved[4].control).toEqual({
      show: { logic: 'and', conditions: [{ field: 'status', operator: 'eq', value: 'done' }] },
      disable: { logic: 'or', conditions: [{ field: 'amount', operator: 'gt', value: 100 }] },
    });

    // 记录写入执行校验规则（服务端）
    const short = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({ code: 'A' });
    expect(short.status).toBe(400);
    expect(String(short.body.message)).toContain('编码至少 3 位');
    const badPattern = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      code: 'xx-123',
    });
    expect(badPattern.status).toBe(400);
    expect(String(badPattern.body.message)).toContain('编码格式应为 AA-1');
    const ok = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      code: 'AA-123',
      amount: 120,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({ code: 'AA-123', amount: 120 });

    // 非法配置入参 400
    const badFieldPayloads: Array<[Record<string, unknown>, RegExp]> = [
      [{ rules: [{ type: 'pattern', value: '(' }] }, /正则表达式不合法/],
      [{ rules: [{ type: 'minLength', value: 0 }] }, /长度校验/],
      [{ rules: [{ type: 'unknown', value: 1 }] }, /不支持的校验规则类型/],
      [{ style: { style: 'background: url(javascript:alert(1))' } }, /行内样式不合法/],
      [{ style: { id: 'bad id!' } }, /样式 id 不合法/],
      [{ props: { modelValue: 'x' } }, /保留属性/],
      [{ props: { 'bad key': 'x' } }, /属性名/],
      [{ computed: 'EVAL("1+1")' }, /不支持的公式函数/],
      [{ computed: 'amount +' }, /公式语法错误/],
      [{ control: { show: { logic: 'and', conditions: [{ field: 'ghost', operator: 'eq', value: 'x' }] } } }, /不存在/],
      [
        { control: { show: { logic: 'and', conditions: [{ field: 'code', operator: 'like', value: 'x' }] } } },
        /不合法/,
      ],
      [
        { control: { show: { logic: 'and', conditions: [{ field: 'code', operator: 'gt', value: 'x' }] } } },
        /不能引用自身/,
      ],
      [{ control: { show: { conditions: [] } } }, /至少需要一条/],
    ];
    for (const [extra, pattern] of badFieldPayloads) {
      const res = await withAuth(app.httpRequest().post('/api/forms')).send({
        name: '非法配置单',
        fields: [{ name: 'code', label: '编码', type: 'input', ...extra }],
      });
      expect(res.status, `${JSON.stringify(extra)} → ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message)).toMatch(pattern);
    }

    // 联动运算符须在引用字段类型的统一运算符白名单内
    const badOperator = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '非法联动运算符',
      fields: [
        {
          name: 'code',
          label: '编码',
          type: 'input',
          control: { show: { logic: 'and', conditions: [{ field: 'count', operator: 'contains', value: 'x' }] } },
        },
        { name: 'count', label: '数量', type: 'number' },
      ],
    });
    expect(badOperator.status).toBe(400);
    expect(String(badOperator.body.message)).toContain('不适用于');

    // 公式计算不允许用于上传/子表单等类型
    const badComputedType = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '非法公式类型',
      fields: [{ name: 'files', label: '附件', type: 'upload', computed: 'LEN(files)' }],
    });
    expect(badComputedType.status).toBe(400);
    expect(String(badComputedType.body.message)).toContain('不支持公式计算');
  });

  test('联动隐藏的必填字段跳过必填校验：新建与更新均按 control.show 是否满足判断', async () => {
    const form = await createForm({
      name: '联动必填单',
      fields: [
        { name: 'flag', label: '开关', type: 'switch' },
        { name: 'amount', label: '金额', type: 'number' },
        {
          name: 'code',
          label: '编码',
          type: 'input',
          required: true,
          control: {
            show: { logic: 'and', conditions: [{ field: 'flag', operator: 'eq', value: true }] },
          },
        },
        {
          name: 'extra',
          label: '补充',
          type: 'input',
          required: true,
          control: {
            show: { logic: 'or', conditions: [{ field: 'amount', operator: 'gte', value: 100 }] },
          },
        },
      ],
    });

    // 条件不满足：两个必填字段隐藏，不提交也能保存
    const hiddenSaved = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      amount: 50,
    });
    expect(hiddenSaved.status, JSON.stringify(hiddenSaved.body)).toBe(200);
    const hiddenRecord = hiddenSaved.body.data as RecordBody;
    expect(hiddenRecord.code).toBeNull();
    expect(hiddenRecord.extra).toBeNull();

    // 条件满足：隐藏变为显示，必填校验生效
    const missing = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: true,
      amount: 50,
    });
    expect(missing.status).toBe(400);
    expect(String(missing.body.message)).toContain('编码');
    const missingExtra = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      amount: 100,
    });
    expect(missingExtra.status).toBe(400);
    expect(String(missingExtra.body.message)).toContain('补充');

    // 条件满足且填写完整可保存
    const visibleSaved = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      amount: 50,
      code: 'A-1',
      extra: '补充说明',
    });
    expect(visibleSaved.status, JSON.stringify(visibleSaved.body)).toBe(200);

    // 更新：由隐藏变为显示时，未提交的必填字段按合并后的状态校验
    const updateToVisible = await withAuth(
      app.httpRequest().put(`/api/forms/${form.id}/records/${hiddenRecord.id}`),
    ).send({ flag: true });
    expect(updateToVisible.status).toBe(400);
    expect(String(updateToVisible.body.message)).toContain('编码');
    const updateOk = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${hiddenRecord.id}`)).send({
      flag: true,
      code: 'B-2',
    });
    expect(updateOk.status, JSON.stringify(updateOk.body)).toBe(200);
    expect(updateOk.body.data).toMatchObject({ flag: true, code: 'B-2' });

    // 更新：由显示变为隐藏时，必填跳过（额外字段仍保留历史值）
    const updateHidden = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${hiddenRecord.id}`)).send(
      {
        flag: false,
      },
    );
    expect(updateHidden.status, JSON.stringify(updateHidden.body)).toBe(200);
    expect(updateHidden.body.data).toMatchObject({ flag: false, code: 'B-2' });
  });

  test('联动动作 visible/hide/disable/enable 服务端口径：隐藏跳过必填与保存入参，禁用保留值', async () => {
    const rule = [
      {
        type: 'switch',
        _fc_drag_tag: 'switch',
        field: 'flag',
        title: '开关',
        props: { activeValue: true, inactiveValue: false },
        control: [{ rule: ['code'], condition: '==', value: true, method: 'hide' }],
      },
      {
        type: 'inputNumber',
        _fc_drag_tag: 'inputNumber',
        field: 'amount',
        title: '金额',
        control: [
          { rule: ['tag'], condition: '>', value: 100, method: 'disable' },
          { rule: ['memo'], condition: '>', value: 50, method: 'enable' },
        ],
      },
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'level',
        title: '级别',
        control: [{ rule: ['note'], condition: '==', value: 'on', method: 'visible' }],
      },
      { type: 'input', _fc_drag_tag: 'input', field: 'code', title: '编码', $required: true },
      { type: 'input', _fc_drag_tag: 'input', field: 'note', title: '补充', $required: true },
      { type: 'input', _fc_drag_tag: 'input', field: 'tag', title: '标签' },
      { type: 'input', _fc_drag_tag: 'input', field: 'memo', title: '备注' },
    ];
    const created = await withAuth(app.httpRequest().post('/api/forms')).send({ name: '联动动作单', rule });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const form = created.body.data as FormItemBody;
    const fieldControl = (name: string) => form.fields.find((field) => field.name === name)!.control;
    expect(fieldControl('code')).toEqual({
      hide: { logic: 'and', conditions: [{ field: 'flag', operator: 'eq', value: true }] },
    });
    expect(fieldControl('note')).toEqual({
      show: { logic: 'and', conditions: [{ field: 'level', operator: 'eq', value: 'on' }] },
    });
    expect(fieldControl('tag')).toEqual({
      disable: { logic: 'and', conditions: [{ field: 'amount', operator: 'gt', value: 100 }] },
    });
    expect(fieldControl('memo')).toEqual({
      enable: { logic: 'and', conditions: [{ field: 'amount', operator: 'gt', value: 50 }] },
    });

    // 隐藏字段（hide 成立 / visible 不成立）跳过必填校验且不入保存入参（失败提交值被丢弃）
    const hiddenSaved = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: true,
      amount: 80,
      level: 'off',
      code: 'C1',
      note: 'N1',
      tag: 'T1',
      memo: 'M1',
    });
    expect(hiddenSaved.status, JSON.stringify(hiddenSaved.body)).toBe(200);
    const hiddenRecord = hiddenSaved.body.data as RecordBody;
    expect(hiddenRecord).toMatchObject({ code: null, note: null, tag: 'T1', memo: 'M1' });

    // 非隐藏时必填校验生效：code 由 hide 动作在开关关闭时显示；note 由 visible 动作在 level=on 时显示
    const missingCode = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      amount: 10,
      level: 'off',
    });
    expect(missingCode.status).toBe(400);
    expect(String(missingCode.body.message)).toContain('编码');
    const missingNote = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: true,
      amount: 10,
      level: 'on',
    });
    expect(missingNote.status).toBe(400);
    expect(String(missingNote.body.message)).toContain('补充');

    // 禁用（disable 成立）与未启用（enable 不成立）字段仍可见、仍保存提交值
    const disabledSaved = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: true,
      amount: 150,
      level: 'on',
      note: 'N2',
      tag: 'T2',
      memo: 'M2',
    });
    expect(disabledSaved.status, JSON.stringify(disabledSaved.body)).toBe(200);
    expect(disabledSaved.body.data).toMatchObject({ note: 'N2', tag: 'T2', memo: 'M2', code: null });

    // 更新：由隐藏切回显示时必填生效
    const updateVisible = await withAuth(
      app.httpRequest().put(`/api/forms/${form.id}/records/${hiddenRecord.id}`),
    ).send({ flag: false });
    expect(updateVisible.status).toBe(400);
    expect(String(updateVisible.body.message)).toContain('编码');
    const updateOk = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${hiddenRecord.id}`)).send({
      flag: false,
      code: 'C3',
    });
    expect(updateOk.status, JSON.stringify(updateOk.body)).toBe(200);
    expect(updateOk.body.data).toMatchObject({ flag: false, code: 'C3', note: null });

    // 更新：由显示切为隐藏时忽略本次提交值并保留历史值
    const visibleRecord = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      amount: 10,
      level: 'off',
      code: 'C0',
    });
    expect(visibleRecord.status, JSON.stringify(visibleRecord.body)).toBe(200);
    const visibleId = (visibleRecord.body.data as RecordBody).id;
    const hideAgain = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${visibleId}`)).send({
      flag: true,
      code: 'C9',
    });
    expect(hideAgain.status, JSON.stringify(hideAgain.body)).toBe(200);
    expect(hideAgain.body.data).toMatchObject({ flag: true, code: 'C0' });
  });

  test('表单配置与表单事件：标签位置/宽度、尺寸、必填星号、提交/重置按钮、onSubmit/onReset 脚本语法校验', async () => {
    const form = await createForm({
      name: '表单配置单',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
    });
    const defaults = {
      labelPosition: 'top',
      labelWidth: '',
      size: 'default',
      hideRequiredAsterisk: false,
      submitButton: { visible: true, text: '' },
      resetButton: { visible: true, text: '' },
    };
    expect(form.settings).toEqual(defaults);

    const updated = await withAuth(app.httpRequest().put(`/api/forms/${form.id}`)).send({
      settings: {
        labelPosition: 'left',
        labelWidth: '120px',
        size: 'small',
        hideRequiredAsterisk: true,
        submitButton: { visible: true, text: '立即提交' },
        resetButton: { visible: false, text: '清空' },
        events: {
          onSubmit: 'api.message("已提交");',
          onReset: 'api.message("已重置");',
        },
      },
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const expected = {
      labelPosition: 'left',
      labelWidth: '120px',
      size: 'small',
      hideRequiredAsterisk: true,
      submitButton: { visible: true, text: '立即提交' },
      resetButton: { visible: false, text: '清空' },
      events: { onSubmit: 'api.message("已提交");', onReset: 'api.message("已重置");' },
    };
    expect(updated.body.data.settings).toEqual(expected);

    // 局部更新合并保留其它配置
    const partial = await withAuth(app.httpRequest().put(`/api/forms/${form.id}`)).send({
      settings: { submitButton: { text: '保存并提交' } },
    });
    expect(partial.status, JSON.stringify(partial.body)).toBe(200);
    expect(partial.body.data.settings).toEqual({
      ...expected,
      submitButton: { visible: true, text: '保存并提交' },
    });

    // 仅改名不传 settings 时保留原配置
    const renamed = await withAuth(app.httpRequest().put(`/api/forms/${form.id}`)).send({ name: '表单配置单改' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.settings).toMatchObject({ labelPosition: 'left', size: 'small' });

    const detail = await withAuth(app.httpRequest().get(`/api/forms/${form.id}`));
    expect(detail.body.data.settings).toMatchObject({ labelPosition: 'left', labelWidth: '120px' });

    const invalidSettings: Array<[Record<string, unknown>, RegExp]> = [
      [{ labelPosition: 'bottom' }, /标签位置/],
      [{ labelWidth: '10rem' }, /标签宽度格式/],
      [{ size: 'huge' }, /表单尺寸/],
      [{ hideRequiredAsterisk: 'yes' }, /隐藏必填星号/],
      [{ submitButton: { visible: 'yes' } }, /提交按钮显示配置/],
      [{ resetButton: { text: 123 } }, /重置按钮文案/],
      [{ resetButton: { text: '超过二十个字符的按钮文案会被拒绝掉的呀呀呀' } }, /不能超过 20 个字符/],
      [{ events: { onLoad: 'api.message("x")' } }, /不支持的表单事件/],
      [{ events: { onSubmit: 'if (' } }, /语法错误/],
      [{ events: { onSubmit: 123 } }, /脚本格式/],
    ];
    for (const [settings, pattern] of invalidSettings) {
      const res = await withAuth(app.httpRequest().put(`/api/forms/${form.id}`)).send({ settings });
      expect(res.status, `${JSON.stringify(settings)} → ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message)).toMatch(pattern);
    }
  });

  test('表单事件双通道持久化：option 的 $FNX: 与 settings.events 完整函数源码同时保存并回显', async () => {
    const onSubmit = 'function onSubmit($inject) { $inject.api.message("已提交"); }';
    const onReset = 'function onReset($inject) { $inject.api.message("已重置"); }';
    const option = {
      onSubmit: '$FNX:const api = $inject.api; api.message("已提交");',
      onReset: '$FNX:const api = $inject.api; api.message("已重置");',
    };
    const form = await createForm({
      name: '表单事件双通道单',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      option,
      settings: { events: { onSubmit, onReset } },
    });

    const detail = await withAuth(app.httpRequest().get(`/api/forms/${form.id}`));
    expect(detail.status).toBe(200);
    expect(detail.body.data.option).toMatchObject(option);
    expect(detail.body.data.settings.events).toEqual({ onSubmit, onReset });

    const updated = await withAuth(app.httpRequest().put(`/api/forms/${form.id}`)).send({
      option: { onSubmit: '$FNX:const api = $inject.api; api.message("再次提交");' },
      settings: {
        events: {
          onSubmit: 'function onSubmit($inject) { $inject.api.message("再次提交"); }',
          onReset: 'function onReset($inject) { $inject.api.message("已重置"); }',
        },
      },
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.option.onSubmit).toBe('$FNX:const api = $inject.api; api.message("再次提交");');
    expect(updated.body.data.settings.events.onSubmit).toBe(
      'function onSubmit($inject) { $inject.api.message("再次提交"); }',
    );
    expect(updated.body.data.settings.events.onReset).toBe(onReset);
  });

  test('联动隐藏字段同步置空合并值：被后续字段联动条件引用时与前端求值一致（新建与导入）', async () => {
    const form = await createForm({
      name: '联动隐藏合并值单',
      fields: [
        { name: 'flag', label: '开关', type: 'switch' },
        {
          name: 'code',
          label: '编码',
          type: 'input',
          control: { hide: { logic: 'and', conditions: [{ field: 'flag', operator: 'eq', value: true }] } },
        },
        {
          name: 'extra',
          label: '补充',
          type: 'input',
          required: true,
          control: { show: { logic: 'and', conditions: [{ field: 'code', operator: 'eq', value: 'X' }] } },
        },
      ],
    });

    // 新建：flag=true 时 code 被联动隐藏（不落库、合并值置空）→ extra 条件按 code=null 求值为隐藏，必填跳过且不落库
    const hiddenSaved = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: true,
      code: 'X',
      extra: 'E1',
    });
    expect(hiddenSaved.status, JSON.stringify(hiddenSaved.body)).toBe(200);
    expect(hiddenSaved.body.data).toMatchObject({ flag: true, code: null, extra: null });

    // flag=false 时 code 可见，extra 条件成立为显示：缺少必填仍被拦截，填写完整正常落库
    const visibleMissing = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      code: 'X',
    });
    expect(visibleMissing.status).toBe(400);
    expect(String(visibleMissing.body.message)).toContain('补充');
    const visibleSaved = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      flag: false,
      code: 'X',
      extra: 'E2',
    });
    expect(visibleSaved.status, JSON.stringify(visibleSaved.body)).toBe(200);
    expect(visibleSaved.body.data).toMatchObject({ flag: false, code: 'X', extra: 'E2' });

    // 导入：隐藏行同样按置空后的合并值求值（code 隐藏 → extra 条件不成立、不落库且必填跳过）
    const viewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '联动导入视图',
      formId: form.id,
    });
    expect(viewRes.status, JSON.stringify(viewRes.body)).toBe(200);
    const viewId = Number((viewRes.body.data as { id: number }).id);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('数据');
    sheet.addRow(['flag', 'code', 'extra']);
    sheet.addRow(['是', 'X', 'I1']);
    sheet.addRow(['否', 'X', 'I2']);
    const written = await workbook.xlsx.writeBuffer();
    const content = Buffer.isBuffer(written) ? written : Buffer.from(written as ArrayBuffer);
    const imported = await withAuth(app.httpRequest().post(`/api/views/${viewId}/import`)).attach('file', content, {
      filename: 'linkage.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body.data).toEqual({ total: 2, imported: 2, errors: [] });
    const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records?pageSize=100`));
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const importedRows = (list.body.data as { list: RecordBody[] }).list;
    expect(importedRows.map((row) => [row.flag, row.code, row.extra])).toEqual([
      [false, 'X', 'I2'],
      [true, null, null],
      [false, 'X', 'E2'],
      [true, null, null],
    ]);
  });

  test('联动条件值不套用字段业务规则：带 email 规则字段可用部分文本（ADR-0032）', async () => {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '邮箱规则联动条件表单',
      fields: [
        { name: 'email', label: '邮箱', type: 'input', required: true, rules: [{ type: 'email', value: true }] },
        {
          name: 'remark',
          label: '备注',
          type: 'input',
          control: {
            show: { logic: 'and', conditions: [{ field: 'email', operator: 'contains', value: 'qa' }] },
          },
        },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const saved = res.body.data.fields as Array<Record<string, any>>;
    expect(saved[1].control.show.conditions[0].value).toBe('qa');
  });
});
