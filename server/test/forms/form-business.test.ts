import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  placeholder: string;
  options: unknown[];
  hidden: boolean;
  targetFormId?: number;
  serialPrefix?: string;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: FieldBody[];
}

interface RecordBody {
  id: number;
  [field: string]: unknown;
}

interface RecordPageBody {
  list: RecordBody[];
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

describe('表单业务组件：设计器元数据与建表（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await dropBusinessTables();
    await resetOrgFixtures();
    await queryRows('DELETE FROM form_def');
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

  async function tableColumns(tableName: string): Promise<Map<string, { columnType: string; isNullable: string }>> {
    const rows = await queryRows<{ column_name: string; column_type: string; is_nullable: string }>(
      `SELECT COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [tableName],
    );
    return new Map(
      rows.map((row) => [
        row.column_name.toLowerCase(),
        { columnType: row.column_type.toLowerCase(), isNullable: row.is_nullable.toUpperCase() },
      ]),
    );
  }

  async function createRecord(formId: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(payload);
  }

  async function updateRecord(formId: number, recordId: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${formId}/records/${recordId}`)).send(payload);
  }

  async function getRecord(formId: number, recordId: number) {
    return withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${recordId}`));
  }

  async function createUserOk(payload: Record<string, unknown>): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createDeptOk(payload: Record<string, unknown>): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function rootDeptId(): Promise<number> {
    const rows = await queryRows<{ id: number }>('SELECT id FROM sys_dept WHERE name = ? LIMIT 1', ['总部']);
    return Number(rows[0].id);
  }

  describe('设计器元数据与物理列', () => {
    test('保存含业务组件的表单：字段元数据保留业务属性，物理列类型正确（BIGINT / VARCHAR(64)）', async () => {
      const target = await createFormOk({
        name: '客户档案',
        fields: [{ name: 'customer_name', label: '客户名称', type: 'input', required: true }],
      });
      const created = await createFormOk({
        name: '业务申请单',
        tableName: 'biz_apply',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'applicant', label: '申请人', type: 'userSelect', required: true },
          { name: 'dept', label: '所属部门', type: 'deptSelect' },
          { name: 'related', label: '关联客户', type: 'relation', targetFormId: target.id, defaultValue: 99 },
          { name: 'serial_no', label: '单据编号', type: 'serial', serialPrefix: '  SQ  ', defaultValue: 'HACK' },
          { name: 'plain_serial', label: '无前缀流水号', type: 'serial' },
        ],
      });

      expect(created.fields).toEqual([
        {
          name: 'title',
          label: '标题',
          type: 'input',
          required: true,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
        },
        {
          name: 'applicant',
          label: '申请人',
          type: 'userSelect',
          required: true,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
        },
        {
          name: 'dept',
          label: '所属部门',
          type: 'deptSelect',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
        },
        {
          name: 'related',
          label: '关联客户',
          type: 'relation',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          targetFormId: target.id,
        },
        {
          name: 'serial_no',
          label: '单据编号',
          type: 'serial',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          serialPrefix: 'SQ',
        },
        {
          name: 'plain_serial',
          label: '无前缀流水号',
          type: 'serial',
          required: false,
          defaultValue: null,
          placeholder: '',
          options: [],
          hidden: false,
          serialPrefix: '',
        },
      ]);

      // 详情读回一致
      const detail = await withAuth(app.httpRequest().get(`/api/forms/${created.id}`));
      expect(detail.status).toBe(200);
      expect(detail.body.data.fields).toEqual(created.fields);

      // 物理列：用户/部门/关联表单 BIGINT，流水号 VARCHAR(64)，均可空
      const columns = await tableColumns('biz_apply');
      const expected: Array<[string, string]> = [
        ['applicant', 'bigint'],
        ['dept', 'bigint'],
        ['related', 'bigint'],
        ['serial_no', 'varchar(64)'],
        ['plain_serial', 'varchar(64)'],
      ];
      for (const [column, columnType] of expected) {
        expect(columns.get(column), `列 ${column}`).toBeTruthy();
        expect(columns.get(column)!.columnType).toBe(columnType);
        expect(columns.get(column)!.isNullable).toBe('YES');
      }

      // 非业务字段的元数据不携带业务属性
      expect(created.fields[0]).not.toHaveProperty('targetFormId');
      expect(created.fields[0]).not.toHaveProperty('serialPrefix');
      expect(created.fields[1]).not.toHaveProperty('serialPrefix');
    });

    test('业务组件元数据校验：关联表单必须选择存在的目标表单；流水号前缀类型与长度受限', async () => {
      const target = await createFormOk({
        name: '客户档案',
        fields: [{ name: 'customer_name', label: '客户名称', type: 'input' }],
      });

      const cases: Array<{ fields: unknown; message: string }> = [
        {
          fields: [{ label: '关联客户', name: 'related', type: 'relation' }],
          message: '关联表单字段「关联客户」必须选择目标表单',
        },
        {
          fields: [{ label: '关联客户', name: 'related', type: 'relation', targetFormId: 'abc' }],
          message: '关联表单字段「关联客户」必须选择目标表单',
        },
        {
          fields: [{ label: '关联客户', name: 'related', type: 'relation', targetFormId: 999999 }],
          message: '关联表单字段「关联客户」的目标表单不存在',
        },
        {
          fields: [{ label: '流水号', name: 'serial_no', type: 'serial', serialPrefix: 123 }],
          message: '字段「流水号」的流水号前缀必须是字符串',
        },
        {
          fields: [{ label: '流水号', name: 'serial_no', type: 'serial', serialPrefix: 'x'.repeat(33) }],
          message: '字段「流水号」的流水号前缀不能超过 32 个字符',
        },
      ];
      for (const { fields, message } of cases) {
        const res = await createForm({ name: '校验表单', fields });
        expect(res.status, message).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(fields)).toBe(message);
      }

      // 目标表单软删后被视为不存在
      const removed = await withAuth(app.httpRequest().delete(`/api/forms/${target.id}`));
      expect(removed.status).toBe(200);
      const stale = await createForm({
        name: '校验表单',
        fields: [{ label: '关联客户', name: 'related', type: 'relation', targetFormId: target.id }],
      });
      expect(stale.status).toBe(400);
      expect(stale.body.message).toBe('关联表单字段「关联客户」的目标表单不存在');

      // 编辑表单同样校验：新增非法关联字段被拒绝，且不产生字段/列
      const activeTarget = await createFormOk({
        name: '客户档案二',
        fields: [{ name: 'customer_name', label: '客户名称', type: 'input' }],
      });
      const host = await createFormOk({
        name: '宿主表单',
        fields: [{ name: 'title', label: '标题', type: 'input' }],
      });
      const badUpdate = await withAuth(app.httpRequest().put(`/api/forms/${host.id}`)).send({
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'related', label: '关联客户', type: 'relation', targetFormId: 999999 },
        ],
      });
      expect(badUpdate.status).toBe(400);
      expect(badUpdate.body.message).toBe('关联表单字段「关联客户」的目标表单不存在');
      const hostDetail = await withAuth(app.httpRequest().get(`/api/forms/${host.id}`));
      expect(hostDetail.body.data.fields).toHaveLength(1);

      const goodUpdate = await withAuth(app.httpRequest().put(`/api/forms/${host.id}`)).send({
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'related', label: '关联客户', type: 'relation', targetFormId: activeTarget.id },
          { name: 'serial_no', label: '流水号', type: 'serial', serialPrefix: 'LS' },
        ],
        layout: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'related' },
          { type: 'field', name: 'serial_no' },
        ],
      });
      expect(goodUpdate.status, JSON.stringify(goodUpdate.body)).toBe(200);
      expect(goodUpdate.body.data.fields[1]).toMatchObject({ type: 'relation', targetFormId: activeTarget.id });
      expect(goodUpdate.body.data.fields[2]).toMatchObject({ type: 'serial', serialPrefix: 'LS' });
      const columns = await tableColumns(host.tableName);
      expect(columns.get('related')!.columnType).toBe('bigint');
      expect(columns.get('serial_no')!.columnType).toBe('varchar(64)');
    });
  });

  describe('用户选择与部门选择', () => {
    test('用户选择：保存用户 ID，详情/列表回显姓名；更新可换人/清空', async () => {
      const alice = await createUserOk({ username: 'alice', name: '爱丽丝', password: '123456' });
      const bob = await createUserOk({ username: 'bob', name: '鲍勃', password: '123456' });
      const form = await createFormOk({
        name: '人员登记',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'applicant', label: '申请人', type: 'userSelect', required: true },
        ],
      });
      const created = await createRecord(form.id, { title: '登记一', applicant: alice.id });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const record = created.body.data as RecordBody;
      expect(record).toMatchObject({ title: '登记一', applicant: alice.id, applicantName: '爱丽丝' });

      // 详情与列表回显姓名
      const detail = await getRecord(form.id, record.id);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({ applicant: alice.id, applicantName: '爱丽丝' });
      const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
      expect(list.status).toBe(200);
      const page = list.body.data as RecordPageBody;
      expect(page.list[0]).toMatchObject({ id: record.id, applicant: alice.id, applicantName: '爱丽丝' });

      // 更新换人
      const swapped = await updateRecord(form.id, record.id, { applicant: bob.id });
      expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
      expect(swapped.body.data).toMatchObject({ applicant: bob.id, applicantName: '鲍勃', title: '登记一' });

      // 选填用户可清空
      const optionalForm = await createFormOk({
        name: '人员登记二',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'reviewer', label: '审核人', type: 'userSelect' },
        ],
      });
      const optional = (await createRecord(optionalForm.id, { title: '单据', reviewer: alice.id })).body
        .data as RecordBody;
      expect(optional).toMatchObject({ reviewer: alice.id, reviewerName: '爱丽丝' });
      const cleared = await updateRecord(optionalForm.id, optional.id, { reviewer: null });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toMatchObject({ reviewer: null, reviewerName: null });

      // 非数字 ID 也被接受（规范化为数字）
      const numericString = await createRecord(optionalForm.id, { reviewer: String(alice.id) });
      expect(numericString.status).toBe(200);
      expect(numericString.body.data).toMatchObject({ reviewer: alice.id, reviewerName: '爱丽丝' });
    });

    test('用户选择校验：必填、非法值、不存在用户、已停用用户均被拒绝且不落库', async () => {
      const enabled = await createUserOk({ username: 'carol', name: '卡罗尔', password: '123456' });
      const disabled = await createUserOk({ username: 'dave', name: '戴夫', password: '123456', status: 'disabled' });
      const form = await createFormOk({
        name: '人员登记',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'applicant', label: '申请人', type: 'userSelect', required: true },
        ],
      });

      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { title: '缺申请人' }, message: '字段「申请人」为必填项' },
        { payload: { applicant: null }, message: '字段「申请人」为必填项' },
        { payload: { applicant: 'abc' }, message: '字段「申请人」必须是用户 ID' },
        { payload: { applicant: 0 }, message: '字段「申请人」必须是用户 ID' },
        { payload: { applicant: 1.5 }, message: '字段「申请人」必须是用户 ID' },
        { payload: { applicant: 999999 }, message: '字段「申请人」选择的用户不存在' },
        { payload: { applicant: disabled.id }, message: '字段「申请人」选择的用户已停用' },
      ];
      for (const { payload, message } of cases) {
        const res = await createRecord(form.id, payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.message, JSON.stringify(payload)).toBe(message);
      }
      const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
      expect((list.body.data as RecordPageBody).total).toBe(0);

      // 记录创建时用户启用，之后被停用：读取仍回显姓名；仅修改其它字段不因停用被拒；改为停用用户仍被拒
      const created = (await createRecord(form.id, { title: '单据', applicant: enabled.id })).body.data as RecordBody;
      const disableRes = await withAuth(app.httpRequest().put(`/api/users/${enabled.id}`)).send({
        username: 'carol',
        name: '卡罗尔',
        status: 'disabled',
      });
      expect(disableRes.status).toBe(200);
      const readBack = await getRecord(form.id, created.id);
      expect(readBack.body.data).toMatchObject({ applicant: enabled.id, applicantName: '卡罗尔' });
      const titleOnly = await updateRecord(form.id, created.id, { title: '单据改' });
      expect(titleOnly.status, JSON.stringify(titleOnly.body)).toBe(200);
      expect(titleOnly.body.data).toMatchObject({ title: '单据改', applicant: enabled.id, applicantName: '卡罗尔' });
      const switchToDisabled = await updateRecord(form.id, created.id, { applicant: disabled.id });
      expect(switchToDisabled.status).toBe(400);
      expect(switchToDisabled.body.message).toBe('字段「申请人」选择的用户已停用');
      const keepSameDisabled = await updateRecord(form.id, created.id, { title: '再次修改', applicant: enabled.id });
      expect(keepSameDisabled.status, JSON.stringify(keepSameDisabled.body)).toBe(200);
      expect(keepSameDisabled.body.data).toMatchObject({ title: '再次修改', applicant: enabled.id });
    });

    test('部门选择：从部门树选部门，保存部门 ID 并回显名称；校验非法/不存在的部门', async () => {
      const rootId = await rootDeptId();
      const rd = await createDeptOk({ name: '研发部', parentId: rootId, sort: 10 });
      const form = await createFormOk({
        name: '部门登记',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'dept', label: '所属部门', type: 'deptSelect', required: true },
        ],
      });
      const created = await createRecord(form.id, { title: '登记', dept: rd.id });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const record = created.body.data as RecordBody;
      expect(record).toMatchObject({ dept: rd.id, deptName: '研发部' });

      const detail = await getRecord(form.id, record.id);
      expect(detail.body.data).toMatchObject({ dept: rd.id, deptName: '研发部' });
      const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
      expect((list.body.data as RecordPageBody).list[0]).toMatchObject({ dept: rd.id, deptName: '研发部' });

      const moved = await updateRecord(form.id, record.id, { dept: rootId });
      expect(moved.status).toBe(200);
      expect(moved.body.data).toMatchObject({ dept: rootId, deptName: '总部' });

      const clear = await updateRecord(form.id, record.id, { dept: null });
      expect(clear.status).toBe(400);
      expect(clear.body.message).toBe('字段「所属部门」为必填项');

      const badCases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { dept: 'x' }, message: '字段「所属部门」必须是部门 ID' },
        { payload: { dept: -3 }, message: '字段「所属部门」必须是部门 ID' },
        { payload: { dept: 999999 }, message: '字段「所属部门」选择的部门不存在' },
      ];
      for (const { payload, message } of badCases) {
        const res = await createRecord(form.id, payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.message).toBe(message);
      }
    });
  });

  describe('关联表单', () => {
    const TARGET_FIELDS: Array<Record<string, unknown>> = [
      { name: 'customer_name', label: '客户名称', type: 'input' },
      { name: 'remark', label: '备注', type: 'textarea' },
      {
        name: 'level',
        label: '级别',
        type: 'radio',
        options: [
          { label: '普通客户', value: 'normal' },
          { label: '重要客户', value: 'vip' },
        ],
      },
      { name: 'amount', label: '金额', type: 'number' },
    ];

    test('保存记录 ID，详情/列表回显目标记录标题；标题取首个文本字段值，并按文本→选项→数字→默认回退', async () => {
      const target = await createFormOk({ name: '客户档案', fields: TARGET_FIELDS });
      const r1 = (await createRecord(target.id, { customer_name: '华为技术', remark: '备注' })).body.data as RecordBody;
      const r2 = (await createRecord(target.id, { remark: '仅备注客户' })).body.data as RecordBody;
      const r3 = (await createRecord(target.id, { level: 'vip' })).body.data as RecordBody;
      const r4 = (await createRecord(target.id, { amount: 88.5 })).body.data as RecordBody;
      const r5 = (await createRecord(target.id, {})).body.data as RecordBody;

      const form = await createFormOk({
        name: '合同',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'customer', label: '关联客户', type: 'relation', targetFormId: target.id, required: true },
        ],
      });

      const created = await createRecord(form.id, { title: '合同一', customer: r1.id });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const record = created.body.data as RecordBody;
      expect(record).toMatchObject({ title: '合同一', customer: r1.id, customerTitle: '华为技术' });

      // 详情与列表回显标题
      const detail = await getRecord(form.id, record.id);
      expect(detail.body.data).toMatchObject({ customer: r1.id, customerTitle: '华为技术' });
      const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
      expect((list.body.data as RecordPageBody).list[0]).toMatchObject({ id: record.id, customerTitle: '华为技术' });

      // 标题推导回退规则
      const titleCases: Array<{ targetRecord: RecordBody; expected: string }> = [
        { targetRecord: r2, expected: '仅备注客户' },
        { targetRecord: r3, expected: '重要客户' },
        { targetRecord: r4, expected: '88.5' },
        { targetRecord: r5, expected: `记录 #${r5.id}` },
      ];
      for (const { targetRecord, expected } of titleCases) {
        const res = await createRecord(form.id, { title: `合同-${expected}`, customer: targetRecord.id });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(res.body.data).toMatchObject({ customer: targetRecord.id, customerTitle: expected });
      }

      // 更新：换关联记录后标题随之变化
      const swapped = await updateRecord(form.id, record.id, { customer: r3.id });
      expect(swapped.status).toBe(200);
      expect(swapped.body.data).toMatchObject({ customer: r3.id, customerTitle: '重要客户', title: '合同一' });
    });

    test('关联校验与缺失处理：非法/不存在的目标记录被拒；目标记录或目标表单之后失效时读取标题为空且不阻塞其它字段更新', async () => {
      const target = await createFormOk({ name: '客户档案', fields: TARGET_FIELDS });
      const keep = (await createRecord(target.id, { customer_name: '保留客户' })).body.data as RecordBody;
      const doomed = (await createRecord(target.id, { customer_name: '待删客户' })).body.data as RecordBody;
      const form = await createFormOk({
        name: '合同',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'customer', label: '关联客户', type: 'relation', targetFormId: target.id, required: true },
        ],
      });

      const badCases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: {}, message: '字段「关联客户」为必填项' },
        { payload: { customer: 'abc' }, message: '字段「关联客户」必须是关联记录 ID' },
        { payload: { customer: 0 }, message: '字段「关联客户」必须是关联记录 ID' },
        { payload: { customer: 999999 }, message: '字段「关联客户」关联的记录不存在' },
      ];
      for (const { payload, message } of badCases) {
        const res = await createRecord(form.id, payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.message).toBe(message);
      }
      const listBefore = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
      expect((listBefore.body.data as RecordPageBody).total).toBe(0);

      // 目标记录已软删：不能新建关联
      const removeTarget = await withAuth(app.httpRequest().delete(`/api/forms/${target.id}/records/${doomed.id}`));
      expect(removeTarget.status).toBe(200);
      const linkedDeleted = await createRecord(form.id, { title: '关联已删', customer: doomed.id });
      expect(linkedDeleted.status).toBe(400);
      expect(linkedDeleted.body.message).toBe('字段「关联客户」关联的记录不存在');

      // 已建立的关联：目标记录之后被软删 → 读取标题为空（空展示），其它字段仍可更新
      const source = (await createRecord(form.id, { title: '合同一', customer: keep.id })).body.data as RecordBody;
      expect(source).toMatchObject({ customerTitle: '保留客户' });
      const removeKeep = await withAuth(app.httpRequest().delete(`/api/forms/${target.id}/records/${keep.id}`));
      expect(removeKeep.status).toBe(200);
      const afterDelete = await getRecord(form.id, source.id);
      expect(afterDelete.status).toBe(200);
      expect(afterDelete.body.data).toMatchObject({ customer: keep.id, customerTitle: null, title: '合同一' });
      const listAfter = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
      expect((listAfter.body.data as RecordPageBody).list[0]).toMatchObject({ customerTitle: null });

      const titleOnly = await updateRecord(form.id, source.id, { title: '合同一改' });
      expect(titleOnly.status, JSON.stringify(titleOnly.body)).toBe(200);
      expect(titleOnly.body.data).toMatchObject({ title: '合同一改', customer: keep.id, customerTitle: null });
      const relink = await updateRecord(form.id, source.id, { customer: doomed.id });
      expect(relink.status).toBe(400);
      expect(relink.body.message).toBe('字段「关联客户」关联的记录不存在');

      // 目标表单被软删：读取标题为空；新建关联返回明确错误；未变更的旧关联不阻塞其它字段更新
      const removeForm = await withAuth(app.httpRequest().delete(`/api/forms/${target.id}`));
      expect(removeForm.status).toBe(200);
      const afterFormDelete = await getRecord(form.id, source.id);
      expect(afterFormDelete.body.data).toMatchObject({ customer: keep.id, customerTitle: null });
      const createWithStale = await createRecord(form.id, { title: '新合同', customer: keep.id });
      expect(createWithStale.status).toBe(400);
      expect(createWithStale.body.message).toBe('字段「关联客户」关联的目标表单不存在');
      const keepStale = await updateRecord(form.id, source.id, { title: '合同一再次修改', customer: keep.id });
      expect(keepStale.status, JSON.stringify(keepStale.body)).toBe(200);
      expect(keepStale.body.data).toMatchObject({ title: '合同一再次修改', customer: keep.id, customerTitle: null });
    });
  });

  describe('流水号', () => {
    function todayCompact(): string {
      const now = new Date();
      return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    }

    test('新增记录时后端生成「前缀 + 日期 + 当日补零序号」；前缀可配置、可为空；入参忽略且更新不可修改', async () => {
      const today = todayCompact();
      const form = await createFormOk({
        name: '报销单',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'serial_no', label: '单据编号', type: 'serial', serialPrefix: 'BX' },
        ],
      });

      const first = await createRecord(form.id, { title: '报销一' });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body.data).toMatchObject({ title: '报销一', serial_no: `BX${today}0001` });
      const second = await createRecord(form.id, { title: '报销二' });
      expect(second.body.data).toMatchObject({ serial_no: `BX${today}0002` });

      // 客户端传入的流水号被忽略，仍由后端生成并递增
      const third = await createRecord(form.id, { title: '报销三', serial_no: 'HACK' });
      expect(third.status).toBe(200);
      const thirdRecord = third.body.data as RecordBody;
      expect(thirdRecord.serial_no).toBe(`BX${today}0003`);

      // 更新不能修改流水号（忽略提交值），其它字段正常更新
      const updated = await updateRecord(form.id, thirdRecord.id, { title: '报销三改', serial_no: 'CHANGED' });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body.data).toMatchObject({ title: '报销三改', serial_no: `BX${today}0003` });
      const detail = await getRecord(form.id, thirdRecord.id);
      expect(detail.body.data).toMatchObject({ serial_no: `BX${today}0003` });

      // 未配置前缀：仅日期 + 序号
      const noPrefix = await createFormOk({
        name: '合同',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'no', label: '合同编号', type: 'serial' },
        ],
      });
      const plain = await createRecord(noPrefix.id, { title: '合同一' });
      expect(plain.body.data).toMatchObject({ no: `${today}0001` });

      // 不同表单各自独立计数（包含同前缀的情况）；中文前缀正常
      const another = await createFormOk({
        name: '报销单二',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'serial_no', label: '单据编号', type: 'serial', serialPrefix: 'BX' },
        ],
      });
      const anotherFirst = await createRecord(another.id, { title: '另一表单' });
      expect(anotherFirst.body.data).toMatchObject({ serial_no: `BX${today}0001` });
      const chinese = await createFormOk({
        name: '中文前缀单',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'serial_no', label: '编号', type: 'serial', serialPrefix: '报销-' },
        ],
      });
      const chineseFirst = await createRecord(chinese.id, { title: '中文前缀' });
      expect(chineseFirst.body.data).toMatchObject({ serial_no: `报销-${today}0001` });

      // 序号计数器持久化在元数据表 serial_counter（表结构含 form_id/field_name/counter_date/current_value）
      const counterColumns = await queryRows<{ column_name: string }>(
        `SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'serial_counter'`,
      );
      expect(counterColumns.map((row) => row.column_name.toLowerCase())).toEqual(
        expect.arrayContaining(['form_id', 'field_name', 'counter_date', 'current_value']),
      );
      const counters = await queryRows<{ current_value: number }>(
        'SELECT current_value FROM serial_counter WHERE form_id = ? AND field_name = ?',
        [form.id, 'serial_no'],
      );
      expect(counters).toHaveLength(1);
      expect(Number(counters[0].current_value)).toBe(3);
    });

    test('并发新增：并行创建的流水号唯一且当日序号连续；删除记录不回收序号', async () => {
      const today = todayCompact();
      const form = await createFormOk({
        name: '并发单据',
        fields: [
          { name: 'title', label: '标题', type: 'input' },
          { name: 'serial_no', label: '单据编号', type: 'serial', serialPrefix: 'PB' },
        ],
      });

      const parallelCount = 12;
      const responses = await Promise.all(
        Array.from({ length: parallelCount }, (_, index) => createRecord(form.id, { title: `并行${index + 1}` })),
      );
      const serials: string[] = [];
      for (const res of responses) {
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        serials.push(String((res.body.data as RecordBody).serial_no));
      }
      expect(new Set(serials).size).toBe(parallelCount);
      const expected = Array.from(
        { length: parallelCount },
        (_, index) => `PB${today}${String(index + 1).padStart(4, '0')}`,
      );
      expect([...serials].sort()).toEqual([...expected].sort());

      // 软删一条记录后继续新增：序号继续递增，不复用已删除的编号
      const removedId = (responses[0].body.data as RecordBody).id;
      const removed = await withAuth(app.httpRequest().delete(`/api/forms/${form.id}/records/${removedId}`));
      expect(removed.status).toBe(200);
      const next = await createRecord(form.id, { title: '删除后新增' });
      expect(next.status).toBe(200);
      expect(next.body.data).toMatchObject({ serial_no: `PB${today}${String(parallelCount + 1).padStart(4, '0')}` });

      const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records?pageSize=100`));
      const page = list.body.data as RecordPageBody;
      expect(page.total).toBe(parallelCount);
      const listedSerials = page.list.map((record) => String(record.serial_no));
      expect(new Set(listedSerials).size).toBe(parallelCount);
      expect(listedSerials).toContain(`PB${today}${String(parallelCount + 1).padStart(4, '0')}`);
    });
  });

  describe('运行时选项接口（仅需登录）', () => {
    async function loginPlainUser(): Promise<string> {
      await createUserOk({ username: 'plain', name: '普通用户', password: '123456' });
      const res = await app.httpRequest().post('/api/auth/login').send({ username: 'plain', password: '123456' });
      expect(res.status).toBe(200);
      return res.body.data.token as string;
    }

    test('未登录访问选项接口返回 401', async () => {
      for (const url of ['/api/form-options/users', '/api/form-options/depts', '/api/form-options/records/1']) {
        const res = await app.httpRequest().get(url);
        expect(res.status, url).toBe(401);
      }
    });

    test('用户候选项：仅返回启用用户（id + 姓名）；无任何角色的普通登录用户也可访问', async () => {
      await createUserOk({ username: 'enabled1', name: '启用甲', password: '123456' });
      await createUserOk({ username: 'disabled1', name: '停用乙', password: '123456', status: 'disabled' });
      const plainToken = await loginPlainUser();

      const res = await withAuth(app.httpRequest().get('/api/form-options/users')).set(
        'Authorization',
        `Bearer ${plainToken}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const users = res.body.data.users as Array<{ id: number; name: string }>;
      const names = users.map((user) => user.name);
      expect(names).toContain('超级管理员');
      expect(names).toContain('启用甲');
      expect(names).toContain('普通用户');
      expect(names).not.toContain('停用乙');
      const adminEntry = users.find((user) => user.name === '超级管理员');
      expect(adminEntry).toBeTruthy();
      expect(Object.keys(adminEntry!).sort()).toEqual(
        ['deptId', 'deptName', 'email', 'id', 'name', 'phone', 'roleIds', 'roleNames', 'status', 'username'].sort(),
      );

      // 树形候选项 userTree：部门分组节点（disabled 不可选）+ 启用用户叶子（isUser）；停用用户不出现
      interface UserTreeNodeBody {
        key: string;
        value: number;
        name: string;
        isUser: boolean;
        disabled?: boolean;
        children?: UserTreeNodeBody[];
      }
      const userTree = res.body.data.userTree as UserTreeNodeBody[];
      expect(Array.isArray(userTree)).toBe(true);
      const flatten = (nodes: UserTreeNodeBody[]): UserTreeNodeBody[] =>
        nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
      const allNodes = flatten(userTree);
      // 节点 key 全树唯一；部门节点均为不可选分组；用户叶子为 isUser
      expect(new Set(allNodes.map((node) => node.key)).size).toBe(allNodes.length);
      for (const node of allNodes) {
        if (node.isUser) {
          expect(node.key).toBe(`u-${node.value}`);
          expect(node.disabled).toBeFalsy();
        } else {
          expect(node.disabled).toBe(true);
          expect(node.key).toMatch(/^d-/);
        }
      }
      const leaves = allNodes.filter((node) => node.isUser);
      const leafNames = leaves.map((node) => node.name);
      expect(leafNames).toContain('超级管理员');
      expect(leafNames).toContain('启用甲');
      expect(leafNames).toContain('普通用户');
      expect(leafNames).not.toContain('停用乙');
      // admin 归属种子根部门「总部」：用户叶子挂在部门分组节点下
      const rootDept = userTree.find((node) => !node.isUser && node.name === '总部');
      expect(rootDept).toBeTruthy();
      expect((rootDept!.children ?? []).some((node) => node.isUser && node.name === '超级管理员')).toBe(true);
      // 未归属任何部门的启用用户归入「未分配部门」分组
      const unassigned = userTree.find((node) => !node.isUser && node.name === '未分配部门');
      expect(unassigned).toBeTruthy();
      expect((unassigned!.children ?? []).some((node) => node.isUser && node.name === '启用甲')).toBe(true);
      expect((unassigned!.children ?? []).some((node) => node.isUser && node.name === '普通用户')).toBe(true);
    });

    test('部门候选项：返回部门树（含子部门）；普通登录用户可访问', async () => {
      const rootId = await rootDeptId();
      const rd = await createDeptOk({ name: '研发部', parentId: rootId, sort: 10 });
      await createDeptOk({ name: '前端组', parentId: rd.id, sort: 1 });
      const plainToken = await loginPlainUser();

      const res = await withAuth(app.httpRequest().get('/api/form-options/depts')).set(
        'Authorization',
        `Bearer ${plainToken}`,
      );
      expect(res.status).toBe(200);
      const tree = res.body.data.depts as Array<{
        id: number;
        name: string;
        children: Array<{ name: string; children: Array<{ name: string }> }>;
      }>;
      const root = tree.find((dept) => dept.name === '总部');
      expect(root).toBeTruthy();
      const rdNode = root!.children.find((dept) => dept.name === '研发部');
      expect(rdNode).toBeTruthy();
      expect(rdNode!.children.map((dept) => dept.name)).toEqual(['前端组']);
    });

    test('关联表单记录候选项：返回未软删记录的 id 与推导标题；不存在表单返回 404；普通登录用户可访问', async () => {
      const target = await createFormOk({
        name: '客户档案',
        fields: [
          { name: 'customer_name', label: '客户名称', type: 'input' },
          { name: 'remark', label: '备注', type: 'textarea' },
        ],
      });
      const first = (await createRecord(target.id, { customer_name: '客户甲' })).body.data as RecordBody;
      const second = (await createRecord(target.id, { remark: '仅备注' })).body.data as RecordBody;
      const removed = (await createRecord(target.id, { customer_name: '待删客户' })).body.data as RecordBody;
      const removedRes = await withAuth(app.httpRequest().delete(`/api/forms/${target.id}/records/${removed.id}`));
      expect(removedRes.status).toBe(200);
      const plainToken = await loginPlainUser();

      const res = await withAuth(app.httpRequest().get(`/api/form-options/records/${target.id}`)).set(
        'Authorization',
        `Bearer ${plainToken}`,
      );
      expect(res.status).toBe(200);
      const records = res.body.data.records as Array<{ id: number; title: string }>;
      expect(records).toEqual(
        expect.arrayContaining([
          { id: first.id, title: '客户甲' },
          { id: second.id, title: '仅备注' },
        ]),
      );
      expect(records.some((record) => record.id === removed.id)).toBe(false);
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(Object.keys(record).sort()).toEqual(['id', 'title']);
      }

      const missing = await withAuth(app.httpRequest().get('/api/form-options/records/999999'));
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '表单不存在', data: null });
    });
  });
});
