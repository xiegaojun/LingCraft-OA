import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface FieldItem {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  placeholder: string;
  options: Array<{ label: string; value: string }>;
}

interface LayoutNode {
  type: string;
  name?: string;
  title?: string;
  cols?: number;
  children?: LayoutNode[];
  cells?: LayoutNode[][];
  tabs?: Array<{ label: string; children: LayoutNode[] }>;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: FieldItem[];
  layout: LayoutNode[];
  /** 指向该表单的表单菜单 id（仅详情接口返回） */
  formMenuIds?: number[];
  createdAt: string;
  updatedAt: string;
}

interface FormListBody {
  list: FormItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

/** 元数据表（测试清理业务表时保留） */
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
]);

const ALL_FIELDS: Array<Record<string, unknown>> = [
  { name: 'title', label: '标题', type: 'input', required: true, placeholder: '请输入标题', defaultValue: '默认标题' },
  { name: 'remark', label: '备注', type: 'textarea' },
  { name: 'amount', label: '金额', type: 'number', defaultValue: 12.5 },
  { name: 'apply_date', label: '申请日期', type: 'date' },
  { name: 'apply_time', label: '申请时间', type: 'datetime' },
  {
    name: 'level',
    label: '级别',
    type: 'radio',
    options: [
      { label: '普通', value: 'normal' },
      { label: '紧急', value: 'urgent' },
    ],
    defaultValue: 'normal',
  },
  {
    name: 'tags',
    label: '标签',
    type: 'checkbox',
    options: [
      { label: '甲', value: 'a' },
      { label: '乙', value: 'b' },
    ],
    defaultValue: ['a'],
  },
  {
    name: 'category',
    label: '分类',
    type: 'select',
    options: [
      { label: '办公', value: 'office' },
      { label: '差旅', value: 'travel' },
    ],
  },
  {
    name: 'channels',
    label: '渠道',
    type: 'multiSelect',
    options: [
      { label: '线上', value: 'online' },
      { label: '线下', value: 'offline' },
    ],
  },
  { name: 'approved', label: '是否通过', type: 'switch', defaultValue: false },
];

const ALL_LAYOUT: Array<Record<string, unknown>> = [
  {
    type: 'group',
    title: '基本信息',
    children: [
      { type: 'field', name: 'title' },
      {
        type: 'grid',
        cols: 2,
        cells: [[{ type: 'field', name: 'remark' }], [{ type: 'field', name: 'amount' }]],
      },
    ],
  },
  {
    type: 'tabs',
    tabs: [
      {
        label: '日期',
        children: [
          { type: 'field', name: 'apply_date' },
          { type: 'field', name: 'apply_time' },
        ],
      },
      {
        label: '选项',
        children: [
          { type: 'field', name: 'level' },
          { type: 'field', name: 'tags' },
          { type: 'field', name: 'category' },
          { type: 'field', name: 'channels' },
          { type: 'field', name: 'approved' },
        ],
      },
    ],
  },
];

const SIMPLE_FIELDS: Array<Record<string, unknown>> = [
  { name: 'title', label: '标题', type: 'input', required: true },
  { name: 'amount', label: '金额', type: 'number' },
];

describe('表单设计：表单定义 CRUD、字段元数据校验与建表（Seam A）', () => {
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

  async function listFormsPage(query = '?pageSize=100'): Promise<FormListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms${query}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as FormListBody;
  }

  async function listForms(keyword?: string): Promise<FormItemBody[]> {
    const sep = keyword === undefined ? '' : `&keyword=${encodeURIComponent(keyword)}`;
    return (await listFormsPage(`?pageSize=100${sep}`)).list;
  }

  async function batchDeleteForms(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/forms/batch-delete')).send({ ids });
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  async function updateForm(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${id}`)).send(payload);
  }

  async function deleteForm(id: number) {
    return withAuth(app.httpRequest().delete(`/api/forms/${id}`));
  }

  async function tableColumns(tableName: string): Promise<Record<string, Record<string, string>>> {
    const rows = await queryRows<Record<string, string>>(
      `SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, EXTRA
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [tableName],
    );
    const result: Record<string, Record<string, string>> = {};
    for (const row of rows) {
      result[String(row.COLUMN_NAME ?? row.column_name)] = row;
    }
    return result;
  }

  function pickColumn(row: Record<string, string>, key: string): string {
    return String(row[key] ?? row[key.toLowerCase()] ?? '');
  }

  describe('表单定义 CRUD', () => {
    test('空库列表为空；保存表单返回规范化后的字段元数据与布局，可在列表/详情/搜索中读回', async () => {
      expect(await listForms()).toEqual([]);

      const res = await createForm({ name: '报销单', fields: ALL_FIELDS, layout: ALL_LAYOUT });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const created = res.body.data as FormItemBody;
      expect(typeof created.id).toBe('number');
      expect(created.name).toBe('报销单');
      expect(created.tableName).toBe(`lc_form_${created.id}`);
      expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(created.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

      expect(created.fields).toHaveLength(10);
      expect(created.fields.map((field) => field.name)).toEqual(ALL_FIELDS.map((field) => String(field.name)));
      expect(created.fields[0]).toEqual({
        name: 'title',
        label: '标题',
        type: 'input',
        required: true,
        defaultValue: '默认标题',
        placeholder: '请输入标题',
        options: [],
        hidden: false,
      });
      expect(created.fields[1]).toEqual({
        name: 'remark',
        label: '备注',
        type: 'textarea',
        required: false,
        defaultValue: null,
        placeholder: '',
        options: [],
        hidden: false,
      });
      expect(created.fields[3]).toMatchObject({ name: 'apply_date', type: 'date', defaultValue: null });
      expect(created.fields[5]).toMatchObject({ type: 'radio', defaultValue: 'normal' });
      expect(created.fields[6]).toMatchObject({ type: 'checkbox', defaultValue: ['a'] });
      expect(created.fields[9]).toMatchObject({ type: 'switch', defaultValue: false });

      expect(created.layout).toEqual([
        {
          type: 'group',
          title: '基本信息',
          children: [
            { type: 'field', name: 'title' },
            {
              type: 'grid',
              cols: 2,
              cells: [[{ type: 'field', name: 'remark' }], [{ type: 'field', name: 'amount' }]],
            },
          ],
        },
        {
          type: 'tabs',
          tabs: [
            {
              label: '日期',
              children: [
                { type: 'field', name: 'apply_date' },
                { type: 'field', name: 'apply_time' },
              ],
            },
            {
              label: '选项',
              children: [
                { type: 'field', name: 'level' },
                { type: 'field', name: 'tags' },
                { type: 'field', name: 'category' },
                { type: 'field', name: 'channels' },
                { type: 'field', name: 'approved' },
              ],
            },
          ],
        },
      ]);

      // 列表与详情（详情附带指向该表单的表单菜单 id：无表单菜单时为空数组，列表不含该字段）
      const { formMenuIds, ...createdWithoutMenuIds } = created;
      expect(formMenuIds).toEqual([]);
      const list = await listForms();
      expect(list).toHaveLength(1);
      expect(list[0]).toEqual(createdWithoutMenuIds);
      const detail = await withAuth(app.httpRequest().get(`/api/forms/${created.id}`));
      expect(detail.status).toBe(200);
      expect(detail.body.data).toEqual(created);

      // 搜索：按名称/表名模糊匹配
      await createForm({ name: '请假单', tableName: 'leave_request', fields: SIMPLE_FIELDS });
      expect((await listForms('报销')).map((form) => form.name)).toEqual(['报销单']);
      expect((await listForms('leave')).map((form) => form.name)).toEqual(['请假单']);
      expect(await listForms('不存在')).toEqual([]);
      expect((await listForms()).map((form) => form.name)).toEqual(['报销单', '请假单']);
    });

    test('保存后出现对应业务表：自动带系统列，字段列物理类型与映射一致且允许 NULL', async () => {
      const created = (await createForm({ name: '报销单', fields: ALL_FIELDS, layout: ALL_LAYOUT })).body
        .data as FormItemBody;
      const columns = await tableColumns(created.tableName);

      // 系统列
      const systemColumns = [
        'id',
        'created_by',
        'created_at',
        'updated_by',
        'updated_at',
        'is_deleted',
        'deleted_by',
        'deleted_at',
        'flow_status',
        'flow_instance_id',
      ];
      for (const column of systemColumns) {
        expect(columns[column], `系统列 ${column}`).toBeTruthy();
      }
      expect(pickColumn(columns.id, 'COLUMN_KEY')).toBe('PRI');
      expect(pickColumn(columns.id, 'EXTRA')).toContain('auto_increment');
      expect(pickColumn(columns.is_deleted, 'IS_NULLABLE')).toBe('NO');
      expect(pickColumn(columns.flow_status, 'IS_NULLABLE')).toBe('NO');
      expect(pickColumn(columns.flow_instance_id, 'IS_NULLABLE')).toBe('YES');

      // 字段列：组件 → 物理类型映射，且物理列允许 NULL（必填由应用层校验）
      const expectedTypes: Array<[string, string]> = [
        ['title', 'varchar(255)'],
        ['remark', 'text'],
        ['amount', 'decimal(18,4)'],
        ['apply_date', 'date'],
        ['apply_time', 'datetime'],
        ['level', 'varchar(64)'],
        ['tags', 'json'],
        ['category', 'varchar(64)'],
        ['channels', 'json'],
        ['approved', 'tinyint(1)'],
      ];
      for (const [column, columnType] of expectedTypes) {
        expect(columns[column], `字段列 ${column}`).toBeTruthy();
        expect(pickColumn(columns[column], 'COLUMN_TYPE').toLowerCase()).toBe(columnType);
        expect(pickColumn(columns[column], 'IS_NULLABLE')).toBe('YES');
      }
      expect(Object.keys(columns)).toHaveLength(systemColumns.length + expectedTypes.length);
    });

    test('手填表名保存生效；删除表单仅软删元数据、不 DROP 业务表，且表名仍被占用', async () => {
      const res = await createForm({
        name: '请假单',
        tableName: 'leave_request',
        fields: SIMPLE_FIELDS,
      });
      expect(res.status).toBe(200);
      const created = res.body.data as FormItemBody;
      expect(created.tableName).toBe('leave_request');
      // 未传 layout 时按字段顺序生成默认布局
      expect(created.layout).toEqual([
        { type: 'field', name: 'title' },
        { type: 'field', name: 'amount' },
      ]);
      expect((await tableColumns('leave_request')).title).toBeTruthy();

      const removed = await deleteForm(created.id);
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ code: 0, message: 'ok', data: null });

      // 列表/详情/编辑/再次删除均视为不存在
      expect(await listForms()).toEqual([]);
      const detail = await withAuth(app.httpRequest().get(`/api/forms/${created.id}`));
      expect(detail.status).toBe(404);
      expect(detail.body).toEqual({ code: 404, message: '表单不存在', data: null });
      const update = await updateForm(created.id, { name: '请假单2' });
      expect(update.status).toBe(404);
      const again = await deleteForm(created.id);
      expect(again.status).toBe(404);

      // 物理表仍然存在（未 DROP），表名不可被新表单复用
      const tables = await queryRows<Record<string, string>>(
        `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_request'`,
      );
      expect(tables).toHaveLength(1);
      const reuse = await createForm({ name: '请假单新', tableName: 'leave_request', fields: SIMPLE_FIELDS });
      expect(reuse.status).toBe(400);
      expect(reuse.body.message).toBe('表名「leave_request」已存在');
    });
  });

  describe('表名校验', () => {
    test('非法格式、保留字、重复表名与已有物理表名均被拒绝，且不产生表单定义', async () => {
      const invalidCases: Array<{ tableName: string; message: string }> = [
        {
          tableName: 'LeaveRequest',
          message: '表名「LeaveRequest」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线',
        },
        {
          tableName: '1leave',
          message: '表名「1leave」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线',
        },
        {
          tableName: 'leave-request',
          message: '表名「leave-request」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线',
        },
        {
          tableName: 'leave request',
          message: '表名「leave request」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线',
        },
        { tableName: 'order', message: '表名「order」为 MySQL 保留字，请更换' },
        { tableName: 'select', message: '表名「select」为 MySQL 保留字，请更换' },
        { tableName: 'sys_user', message: '表名「sys_user」已存在' },
        { tableName: 'form_def', message: '表名「form_def」已存在' },
      ];
      for (const { tableName, message } of invalidCases) {
        const res = await createForm({ name: '非法表单', tableName, fields: SIMPLE_FIELDS });
        expect(res.status, tableName).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, tableName).toBe(message);
      }
      expect(await listForms()).toEqual([]);

      // 重复手填表名
      const first = await createForm({ name: '表单A', tableName: 'custom_name', fields: SIMPLE_FIELDS });
      expect(first.status).toBe(200);
      const duplicate = await createForm({ name: '表单B', tableName: 'custom_name', fields: SIMPLE_FIELDS });
      expect(duplicate.status).toBe(400);
      expect(duplicate.body.message).toBe('表名「custom_name」已存在');
      expect((await listForms()).map((form) => form.name)).toEqual(['表单A']);
    });
  });

  describe('字段元数据与布局校验', () => {
    function fieldCases(): Array<{ fields: unknown; message: string }> {
      return [
        { fields: undefined, message: '请至少添加一个字段' },
        { fields: [], message: '请至少添加一个字段' },
        { fields: [{ label: '', name: 'title', type: 'input' }], message: '第 1 个字段缺少中文标签' },
        { fields: [{ label: '标题', type: 'input' }], message: '字段「标题」缺少列名' },
        {
          fields: [{ label: '标题', name: 'Title', type: 'input' }],
          message: '列名「Title」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线',
        },
        {
          fields: [
            { label: '标题', name: 'title', type: 'input' },
            { label: '标题二', name: 'title', type: 'input' },
          ],
          message: '列名「title」重复',
        },
        {
          fields: [{ label: '创建时间', name: 'created_at', type: 'datetime' }],
          message: '列名「created_at」与系统列重名',
        },
        {
          fields: [{ label: '流程状态', name: 'flow_status', type: 'input' }],
          message: '列名「flow_status」与系统列重名',
        },
        {
          fields: [{ label: '排序', name: 'order', type: 'number' }],
          message: '列名「order」为 MySQL 保留字，请更换',
        },
        { fields: [{ label: '附件', name: 'file', type: 'bogus' }], message: '不支持的字段类型「bogus」' },
        {
          fields: [{ label: '级别', name: 'level', type: 'radio' }],
          message: '选项类字段「级别」至少需要一个选项',
        },
        {
          fields: [{ label: '级别', name: 'level', type: 'select', options: [] }],
          message: '选项类字段「级别」至少需要一个选项',
        },
        {
          fields: [{ label: '级别', name: 'level', type: 'radio', options: [{ label: '', value: 'a' }] }],
          message: '字段「级别」的选项缺少显示文本',
        },
        {
          fields: [{ label: '级别', name: 'level', type: 'radio', options: [{ label: '甲', value: '' }] }],
          message: '字段「级别」的选项缺少值',
        },
        {
          fields: [
            {
              label: '级别',
              name: 'level',
              type: 'radio',
              options: [
                { label: '甲', value: 'a' },
                { label: '乙', value: 'a' },
              ],
            },
          ],
          message: '字段「级别」的选项值「a」重复',
        },
        {
          fields: [{ label: '金额', name: 'amount', type: 'number', defaultValue: 'abc' }],
          message: '字段「金额」必须是数字',
        },
        {
          fields: [
            { label: '级别', name: 'level', type: 'select', options: [{ label: '甲', value: 'a' }], defaultValue: 'b' },
          ],
          message: '字段「级别」的值不在可选项中',
        },
      ];
    }

    test('非法字段元数据被拒绝并返回明确提示，不产生表单定义', async () => {
      for (const { fields, message } of fieldCases()) {
        const res = await createForm({ name: '校验表单', fields });
        expect(res.status, message).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(fields)).toBe(message);
      }
      expect(await listForms()).toEqual([]);
    });

    test('布局 schema 校验：引用不存在字段、重复/遗漏字段、非法节点或分栏结构均被拒绝', async () => {
      const fields = SIMPLE_FIELDS;
      const layoutCases: Array<{ layout: unknown; message: string }> = [
        { layout: 'not-array', message: '布局格式错误，应为节点数组' },
        {
          layout: [{ type: 'field', name: 'ghost' }],
          message: '布局引用了不存在的字段「ghost」',
        },
        {
          layout: [
            { type: 'field', name: 'title' },
            { type: 'field', name: 'title' },
            { type: 'field', name: 'amount' },
          ],
          message: '布局中字段「title」重复出现',
        },
        {
          layout: [{ type: 'field', name: 'title' }],
          message: '布局缺少字段「amount」',
        },
        {
          layout: [{ type: 'card', children: [] }],
          message: '不支持的布局节点类型「card」',
        },
        {
          layout: [
            { type: 'field', name: 'title' },
            { type: 'field', name: 'amount' },
            { type: 'grid', cols: 2, cells: [[{ type: 'field', name: 'ghost' }]] },
          ],
          message: '分栏单元格数量必须与列数（2）一致',
        },
        {
          layout: [{ type: 'tabs', tabs: [] }],
          message: '标签页至少需要一个标签',
        },
      ];
      for (const { layout, message } of layoutCases) {
        const res = await createForm({ name: '布局表单', fields, layout });
        expect(res.status, message).toBe(400);
        expect(res.body.message, message).toBe(message);
      }
      expect(await listForms()).toEqual([]);
    });

    test('后端忽略设计器未知属性：字段/布局仅保留白名单属性', async () => {
      const res = await createForm({
        name: '规范化表单',
        designerJson: { huge: 'ignored' },
        fields: [
          {
            name: 'title',
            label: '标题',
            type: 'input',
            required: true,
            component: 'el-input',
            id: 'rule-1',
            designerExtra: { hack: true },
            hack: 'ignored',
          },
        ],
        layout: [
          {
            type: 'field',
            name: 'title',
            id: 'node-1',
            props: { style: 'color:red' },
            _fc_drag_tag: 'input',
            extra: 123,
          },
        ],
      });
      expect(res.status).toBe(200);
      const created = res.body.data as FormItemBody;
      expect(Object.keys(created.fields[0]).sort()).toEqual([
        'defaultValue',
        'hidden',
        'label',
        'name',
        'options',
        'placeholder',
        'required',
        'type',
      ]);
      expect(created.fields[0]).toEqual({
        name: 'title',
        label: '标题',
        type: 'input',
        required: true,
        defaultValue: null,
        placeholder: '',
        options: [],
        hidden: false,
      });
      expect(created.layout).toEqual([{ type: 'field', name: 'title' }]);
      expect(Object.keys(created)).not.toContain('designerJson');
    });
  });

  describe('编辑表单', () => {
    test('可修改名称、布局与字段属性（标签/必填/默认值/占位提示/选项）；表名不可修改', async () => {
      const created = (
        await createForm({
          name: '报销单',
          fields: [
            { name: 'title', label: '标题', type: 'input' },
            { name: 'amount', label: '金额', type: 'number' },
            { name: 'level', label: '级别', type: 'radio', options: [{ label: '甲', value: 'a' }] },
          ],
        })
      ).body.data as FormItemBody;

      const res = await updateForm(created.id, {
        name: '差旅报销单',
        fields: [
          {
            name: 'title',
            label: '报销标题',
            type: 'input',
            required: true,
            placeholder: '请填写标题',
            defaultValue: '未命名',
          },
          { name: 'amount', label: '金额（元）', type: 'number', required: true },
          {
            name: 'level',
            label: '级别',
            type: 'radio',
            options: [
              { label: '普通', value: 'normal' },
              { label: '加急', value: 'urgent' },
            ],
            defaultValue: 'urgent',
          },
        ],
        layout: [
          {
            type: 'group',
            title: '报销信息',
            children: [
              { type: 'field', name: 'title' },
              { type: 'field', name: 'amount' },
            ],
          },
          { type: 'field', name: 'level' },
        ],
        tableName: created.tableName,
      });
      expect(res.status).toBe(200);
      const updated = res.body.data as FormItemBody;
      expect(updated.name).toBe('差旅报销单');
      expect(updated.tableName).toBe(created.tableName);
      expect(updated.fields).toEqual([
        {
          name: 'title',
          label: '报销标题',
          type: 'input',
          required: true,
          defaultValue: '未命名',
          placeholder: '请填写标题',
          options: [],
          hidden: false,
        },
        {
          name: 'amount',
          label: '金额（元）',
          type: 'number',
          required: true,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
        },
        {
          name: 'level',
          label: '级别',
          type: 'radio',
          required: false,
          defaultValue: 'urgent',
          placeholder: '',
          options: [
            { label: '普通', value: 'normal' },
            { label: '加急', value: 'urgent' },
          ],
          hidden: false,
        },
      ]);
      expect(updated.layout).toEqual([
        {
          type: 'group',
          title: '报销信息',
          children: [
            { type: 'field', name: 'title' },
            { type: 'field', name: 'amount' },
          ],
        },
        { type: 'field', name: 'level' },
      ]);
      const detail = (await withAuth(app.httpRequest().get(`/api/forms/${created.id}`))).body.data as FormItemBody;
      expect(detail).toEqual(updated);

      // 表名不可修改
      const renameTable = await updateForm(created.id, { tableName: 'other_name' });
      expect(renameTable.status).toBe(400);
      expect(renameTable.body.message).toBe('表名不可修改');

      // 布局非法被拒绝且不落库
      const badLayout = await updateForm(created.id, { layout: [{ type: 'field', name: 'ghost' }] });
      expect(badLayout.status).toBe(400);
      expect(badLayout.body.message).toBe('布局引用了不存在的字段「ghost」');
      expect(((await withAuth(app.httpRequest().get(`/api/forms/${created.id}`))).body.data as FormItemBody).name).toBe(
        '差旅报销单',
      );
    });

    test('编辑表单不允许删除字段列（字段只能隐藏/停用），元数据与物理列保持原状', async () => {
      const created = (await createForm({ name: '报销单', fields: SIMPLE_FIELDS })).body.data as FormItemBody;

      const removeField = await updateForm(created.id, { fields: [SIMPLE_FIELDS[0]] });
      expect(removeField.status).toBe(400);
      expect(removeField.body.message).toBe('字段「金额」不可删除，只能隐藏/停用');

      // 元数据与物理列均保持原状
      const detail = (await withAuth(app.httpRequest().get(`/api/forms/${created.id}`))).body.data as FormItemBody;
      expect(detail.fields.map((field) => `${field.name}:${field.type}`)).toEqual(['title:input', 'amount:number']);
      expect((await tableColumns(created.tableName)).amount).toBeTruthy();
    });

    test('编辑/删除不存在的表单返回 404', async () => {
      const missingUpdate = await updateForm(999999, { name: '不存在' });
      expect(missingUpdate.status).toBe(404);
      expect(missingUpdate.body).toEqual({ code: 404, message: '表单不存在', data: null });
      const missingDelete = await deleteForm(999999);
      expect(missingDelete.status).toBe(404);
      expect(missingDelete.body.message).toBe('表单不存在');
      const invalidId = await withAuth(app.httpRequest().get('/api/forms/abc'));
      expect(invalidId.status).toBe(404);
    });
  });

  describe('表单列表分页搜索、候选项与批量删除', () => {
    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片并与 keyword 组合', async () => {
      expect(await listFormsPage('')).toEqual({ list: [], total: 0, page: 1, pageSize: 10 });

      for (let index = 1; index <= 11; index += 1) {
        const res = await createForm({ name: `批量表单${String(index).padStart(2, '0')}`, fields: SIMPLE_FIELDS });
        expect(res.status).toBe(200);
      }
      const all = await listFormsPage();
      expect(all.total).toBe(11);
      expect(all.list).toHaveLength(11);

      const first = await listFormsPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 11, page: 1, pageSize: 10 });
      expect(first.list.map((form) => form.id)).toEqual(all.list.slice(0, 10).map((form) => form.id));
      const second = await listFormsPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(second.list.map((form) => form.name)).toEqual(['批量表单11']);

      const filtered = await listFormsPage(`?keyword=${encodeURIComponent('批量表单')}&page=2&pageSize=10`);
      expect(filtered).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(filtered.list.map((form) => form.name)).toEqual(['批量表单11']);

      const beyond = await listFormsPage('?page=5&pageSize=10');
      expect(beyond).toMatchObject({ total: 11, page: 5, pageSize: 10, list: [] });

      for (const size of [10, 20, 50, 100]) {
        expect((await listFormsPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('分页参数非法返回 400 明确提示', async () => {
      for (const query of ['?pageSize=15', '?pageSize=0', '?pageSize=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/forms${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '每页条数只能是 10/20/50/100', data: null });
      }
      for (const query of ['?page=0', '?page=-1', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/forms${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '页码参数不正确', data: null });
      }
    });

    test('表单候选项 GET /api/forms/options：仅返回未软删表单的 id 与名称（表单设计器关联目标用）', async () => {
      const active = (await createForm({ name: '在用表单', fields: SIMPLE_FIELDS })).body.data as FormItemBody;
      const removed = (await createForm({ name: '已删表单', fields: SIMPLE_FIELDS })).body.data as FormItemBody;
      expect((await deleteForm(removed.id)).status).toBe(200);

      const res = await withAuth(app.httpRequest().get('/api/forms/options'));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ forms: [{ id: active.id, name: '在用表单' }] });
    });

    test('批量删除表单：整批软删（不 DROP 业务表），返回 data: null；列表与详情不再可见', async () => {
      const first = (await createForm({ name: '批量删一', fields: SIMPLE_FIELDS })).body.data as FormItemBody;
      const second = (await createForm({ name: '批量删二', fields: SIMPLE_FIELDS })).body.data as FormItemBody;

      const res = await batchDeleteForms([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect(await listForms()).toEqual([]);
      expect((await withAuth(app.httpRequest().get(`/api/forms/${first.id}`))).status).toBe(404);
      expect((await withAuth(app.httpRequest().get(`/api/forms/${second.id}`))).status).toBe(404);
      // 业务表保留（软删语义）
      expect(Object.keys(await tableColumns(first.tableName)).length).toBeGreaterThan(0);
    });

    test('整批原子：包含不存在（或已软删）的表单时整批失败并指出缺失 ID，其他表单不被删除', async () => {
      const active = (await createForm({ name: '保留表单', fields: SIMPLE_FIELDS })).body.data as FormItemBody;
      const removed = (await createForm({ name: '已删表单', fields: SIMPLE_FIELDS })).body.data as FormItemBody;
      expect((await deleteForm(removed.id)).status).toBe(200);

      const missing = await batchDeleteForms([active.id, 999999]);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '表单不存在（ID：999999）', data: null });

      const deleted = await batchDeleteForms([active.id, removed.id]);
      expect(deleted.status).toBe(404);
      expect(deleted.body).toEqual({ code: 404, message: `表单不存在（ID：${removed.id}）`, data: null });

      const remaining = await listForms();
      expect(remaining.map((form) => form.id)).toEqual([active.id]);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/forms/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/forms/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
    });
  });

  test('未登录访问表单设计与记录接口返回 401 统一响应', async () => {
    const requests = [
      app.httpRequest().get('/api/forms'),
      app.httpRequest().get('/api/forms/options'),
      app.httpRequest().get('/api/forms/1'),
      app.httpRequest().post('/api/forms').send({ name: 'x', fields: SIMPLE_FIELDS }),
      app.httpRequest().put('/api/forms/1').send({ name: 'x' }),
      app.httpRequest().delete('/api/forms/1'),
      app
        .httpRequest()
        .post('/api/forms/batch-delete')
        .send({ ids: [1] }),
      app.httpRequest().get('/api/forms/1/records'),
      app.httpRequest().get('/api/forms/1/records/1'),
      app.httpRequest().post('/api/forms/1/records').send({}),
      app.httpRequest().put('/api/forms/1/records/1').send({}),
      app.httpRequest().delete('/api/forms/1/records/1'),
    ];
    for (const res of await Promise.all(requests)) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });
    }
  });
});
