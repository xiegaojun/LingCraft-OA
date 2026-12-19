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
  hidden: boolean;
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
  createdAt: string;
  updatedAt: string;
}

interface RecordBody {
  id: number;
  createdBy: number | null;
  createdAt: string | null;
  updatedBy: number | null;
  updatedAt: string | null;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

interface RecordPageBody {
  list: RecordBody[];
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

const BASE_FIELDS: Array<Record<string, unknown>> = [
  { name: 'title', label: '标题', type: 'input', required: true },
  { name: 'amount', label: '金额', type: 'number' },
];

describe('表单受控演进：新增字段、修改字段类型、隐藏停用与软删保留（Seam A）', () => {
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

  async function createFormOk(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await createForm(payload);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as FormItemBody;
  }

  async function updateForm(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${id}`)).send(payload);
  }

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as FormItemBody;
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

  async function listRecords(formId: number) {
    return withAuth(app.httpRequest().get(`/api/forms/${formId}/records`));
  }

  async function tableColumns(tableName: string): Promise<Record<string, Record<string, string>>> {
    const rows = await queryRows<Record<string, string>>(
      `SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE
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

  describe('新增字段（ADD COLUMN）', () => {
    test('已保存表单新增字段：物理表新增可空列，旧记录该列为空且可继续读写', async () => {
      const created = await createFormOk({
        name: '报销单',
        fields: BASE_FIELDS,
      });
      const oldCreated = await createRecord(created.id, { title: '旧记录', amount: 12.5 });
      expect(oldCreated.status).toBe(200);
      const oldRecord = oldCreated.body.data as RecordBody;

      const res = await updateForm(created.id, {
        fields: [...BASE_FIELDS, { name: 'remark', label: '备注', type: 'textarea' }],
        layout: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'amount' },
          { type: 'field', name: 'remark' },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const updated = res.body.data as FormItemBody;
      expect(updated.fields.map((field) => `${field.name}:${field.type}`)).toEqual([
        'title:input',
        'amount:number',
        'remark:textarea',
      ]);
      expect(updated.fields[2]).toEqual({
        name: 'remark',
        label: '备注',
        type: 'textarea',
        required: false,
        defaultValue: null,
        placeholder: '',
        options: [],
        hidden: false,
      });
      // 元数据已落库
      expect(await getForm(created.id)).toEqual(updated);

      // 物理表新增列且允许 NULL
      const columns = await tableColumns(created.tableName);
      expect(columns.remark).toBeTruthy();
      expect(pickColumn(columns.remark, 'COLUMN_TYPE').toLowerCase()).toBe('text');
      expect(pickColumn(columns.remark, 'IS_NULLABLE')).toBe('YES');

      // 旧记录：新列为空，原有字段值不变，详情与列表均可读
      const oldDetail = await getRecord(created.id, oldRecord.id);
      expect(oldDetail.status).toBe(200);
      expect(oldDetail.body.data).toMatchObject({ id: oldRecord.id, title: '旧记录', amount: 12.5, remark: null });
      const page = (await listRecords(created.id)).body.data as RecordPageBody;
      expect(page.total).toBe(1);
      expect(page.list[0]).toMatchObject({ id: oldRecord.id, title: '旧记录', amount: 12.5, remark: null });

      // 旧记录可写入新字段
      const updatedOld = await updateRecord(created.id, oldRecord.id, { remark: '补充备注' });
      expect(updatedOld.status).toBe(200);
      expect(updatedOld.body.data).toMatchObject({ title: '旧记录', amount: 12.5, remark: '补充备注' });

      // 新记录可写入新字段
      const newRecord = await createRecord(created.id, { title: '新记录', remark: '新备注' });
      expect(newRecord.status).toBe(200);
      expect(newRecord.body.data).toMatchObject({ title: '新记录', amount: null, remark: '新备注' });
    });

    test('新增字段未提供包含该字段的布局时被拒绝，且不会执行 ADD COLUMN', async () => {
      const created = await createFormOk({
        name: '报销单',
        fields: BASE_FIELDS,
        layout: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'amount' },
        ],
      });

      const res = await updateForm(created.id, {
        fields: [...BASE_FIELDS, { name: 'remark', label: '备注', type: 'textarea' }],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('布局缺少字段「remark」');

      // 表单定义与物理表均保持原状
      const detail = await getForm(created.id);
      expect(detail.fields.map((field) => field.name)).toEqual(['title', 'amount']);
      const columns = await tableColumns(created.tableName);
      expect(columns.remark).toBeUndefined();
    });
  });

  describe('修改字段类型（MODIFY COLUMN）', () => {
    test('单行文本改为数字/日期：旧数据按新类型读回，物理列类型随元数据更新，后续写入按新类型校验', async () => {
      const created = await createFormOk({
        name: '类型转换单',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'amount', label: '金额', type: 'input' },
          { name: 'day', label: '日期', type: 'input' },
          {
            name: 'level',
            label: '级别',
            type: 'radio',
            options: [
              { label: '普通', value: 'normal' },
              { label: '紧急', value: 'urgent' },
            ],
          },
        ],
      });
      const createdRecord = await createRecord(created.id, {
        title: '类型转换',
        amount: '42.5',
        day: '2026-12-01',
        level: 'normal',
      });
      expect(createdRecord.status).toBe(200);
      const record = createdRecord.body.data as RecordBody;

      const res = await updateForm(created.id, {
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'amount', label: '金额', type: 'number' },
          { name: 'day', label: '日期', type: 'date' },
          {
            name: 'level',
            label: '级别',
            type: 'select',
            options: [
              { label: '普通', value: 'normal' },
              { label: '紧急', value: 'urgent' },
            ],
          },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const updated = res.body.data as FormItemBody;
      expect(updated.fields.map((field) => `${field.name}:${field.type}`)).toEqual([
        'title:input',
        'amount:number',
        'day:date',
        'level:select',
      ]);
      expect(await getForm(created.id)).toEqual(updated);

      // 物理列类型已变更且仍允许 NULL
      const columns = await tableColumns(created.tableName);
      expect(pickColumn(columns.amount, 'COLUMN_TYPE').toLowerCase()).toBe('decimal(18,4)');
      expect(pickColumn(columns.amount, 'IS_NULLABLE')).toBe('YES');
      expect(pickColumn(columns.day, 'COLUMN_TYPE').toLowerCase()).toBe('date');
      expect(pickColumn(columns.day, 'IS_NULLABLE')).toBe('YES');
      // 物理类型相同的类型切换（单选 → 下拉单选）不改变列类型
      expect(pickColumn(columns.level, 'COLUMN_TYPE').toLowerCase()).toBe('varchar(64)');

      // 旧数据按新类型读回（详情与列表）
      const detail = await getRecord(created.id, record.id);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({
        id: record.id,
        title: '类型转换',
        amount: 42.5,
        day: '2026-12-01',
        level: 'normal',
      });
      expect(typeof (detail.body.data as RecordBody).amount).toBe('number');
      const page = (await listRecords(created.id)).body.data as RecordPageBody;
      expect(page.list[0]).toMatchObject({ id: record.id, amount: 42.5, day: '2026-12-01' });

      // 后续写入按新类型校验
      const updatedRecord = await updateRecord(created.id, record.id, { amount: '99.5', day: '2026-12-31' });
      expect(updatedRecord.status).toBe(200);
      expect(updatedRecord.body.data).toMatchObject({ amount: 99.5, day: '2026-12-31' });
      const badAmount = await updateRecord(created.id, record.id, { amount: 'abc' });
      expect(badAmount.status).toBe(400);
      expect(badAmount.body.message).toBe('字段「金额」必须是数字');
      const badDay = await updateRecord(created.id, record.id, { day: '2026/12/01' });
      expect(badDay.status).toBe(400);
      expect(badDay.body.message).toBe('字段「日期」日期格式不正确，应为 YYYY-MM-DD');
      const badLevel = await updateRecord(created.id, record.id, { level: 'other' });
      expect(badLevel.status).toBe(400);
      expect(badLevel.body.message).toBe('字段「级别」的值不在可选项中');
    });

    test('数字改为单行文本：旧值按字符串读回，之后可写入任意文本', async () => {
      const created = await createFormOk({
        name: '类型转换单二',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'code', label: '编号', type: 'number' },
        ],
      });
      const record = (await createRecord(created.id, { title: '单据', code: 120 })).body.data as RecordBody;
      expect(record.code).toBe(120);

      const res = await updateForm(created.id, {
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'code', label: '编号', type: 'input' },
        ],
      });
      expect(res.status).toBe(200);
      expect((res.body.data as FormItemBody).fields.map((field) => field.type)).toEqual(['input', 'input']);

      const columns = await tableColumns(created.tableName);
      expect(pickColumn(columns.code, 'COLUMN_TYPE').toLowerCase()).toBe('varchar(255)');

      // DECIMAL(18,4) 的旧值按字符串读回
      const detail = await getRecord(created.id, record.id);
      expect(detail.status).toBe(200);
      expect(detail.body.data.code).toBe('120.0000');

      // 之后可写入任意文本
      const updated = await updateRecord(created.id, record.id, { code: 'A-001' });
      expect(updated.status).toBe(200);
      expect(updated.body.data.code).toBe('A-001');
      const newRecord = await createRecord(created.id, { title: '新单据', code: '任意文本' });
      expect(newRecord.status).toBe(200);
      expect(newRecord.body.data.code).toBe('任意文本');
    });

    test('类型转换失败：返回明确错误，字段元数据、布局与物理列保持原状，旧数据完整保留（含同请求中的加列回滚）', async () => {
      const created = await createFormOk({
        name: '转换失败单',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'code', label: '编码', type: 'input' },
        ],
      });
      const record = (await createRecord(created.id, { title: '单据', code: 'abc' })).body.data as RecordBody;
      const before = await getForm(created.id);

      // 同一请求中：改名 + 编码改类型（abc→数字会失败）+ 标签变更 + 新增字段 remark
      const res = await updateForm(created.id, {
        name: '改名不应生效',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'code', label: '编码新版', type: 'number' },
          { name: 'remark', label: '备注', type: 'textarea' },
        ],
        layout: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'code' },
          { type: 'field', name: 'remark' },
        ],
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.message).toMatch(/^字段「编码新版」类型转换失败：/);
      expect(res.body.message).toContain('DECIMAL');

      // 表单定义（名称/字段/布局）完全保持原状
      expect(await getForm(created.id)).toEqual(before);

      // 物理列：code 仍为 VARCHAR，同请求中的 remark 列未新增
      const columns = await tableColumns(created.tableName);
      expect(pickColumn(columns.code, 'COLUMN_TYPE').toLowerCase()).toBe('varchar(255)');
      expect(columns.remark).toBeUndefined();

      // 旧数据完整保留，且仍按原类型（字符串）读取与写入
      const detail = await getRecord(created.id, record.id);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({ id: record.id, title: '单据', code: 'abc' });
      const updated = await updateRecord(created.id, record.id, { code: 'xyz' });
      expect(updated.status).toBe(200);
      expect(updated.body.data.code).toBe('xyz');
      const rejectedNumber = await updateRecord(created.id, record.id, { code: 123 });
      expect(rejectedNumber.status).toBe(400);
      expect(rejectedNumber.body.message).toBe('字段「编码」必须是字符串');
    });

    test('日期转换失败：错误信息指明字段，列类型与元数据保持不变且旧数据可继续读取', async () => {
      const created = await createFormOk({
        name: '日期转换失败单',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'day', label: '日期', type: 'input' },
        ],
      });
      const record = (await createRecord(created.id, { title: '单据', day: 'not-a-date' })).body.data as RecordBody;

      const res = await updateForm(created.id, {
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'day', label: '日期', type: 'date' },
        ],
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message).toMatch(/^字段「日期」类型转换失败：/);

      const detail = await getForm(created.id);
      expect(detail.fields.map((field) => `${field.name}:${field.type}`)).toEqual(['title:input', 'day:input']);
      const columns = await tableColumns(created.tableName);
      expect(pickColumn(columns.day, 'COLUMN_TYPE').toLowerCase()).toBe('varchar(255)');
      const recordDetail = await getRecord(created.id, record.id);
      expect(recordDetail.body.data).toMatchObject({ id: record.id, day: 'not-a-date' });
    });
  });

  describe('字段隐藏/停用', () => {
    test('隐藏必填字段：不接受新输入且不阻塞必填校验，物理列与历史数据保留，可恢复显示', async () => {
      const created = await createFormOk({
        name: '隐藏字段单',
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'memo', label: '内部备注', type: 'input', required: true },
          { name: 'source', label: '来源', type: 'input', defaultValue: '默认来源' },
          { name: 'amount', label: '金额', type: 'number' },
        ],
      });
      const oldRecord = (
        await createRecord(created.id, { title: '单据一', memo: '内部备注内容', source: '手工', amount: 5 })
      ).body.data as RecordBody;
      expect(oldRecord).toMatchObject({ memo: '内部备注内容', source: '手工' });

      // 隐藏 memo（仍保留必填配置）与 source（保留默认值配置），布局不变
      const hiddenPayload = {
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'memo', label: '内部备注', type: 'input', required: true, hidden: true },
          { name: 'source', label: '来源', type: 'input', defaultValue: '默认来源', hidden: true },
          { name: 'amount', label: '金额', type: 'number' },
        ],
      };
      const res = await updateForm(created.id, hiddenPayload);
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const updated = res.body.data as FormItemBody;
      expect(updated.fields.map((field) => `${field.name}:${field.hidden}`)).toEqual([
        'title:false',
        'memo:true',
        'source:true',
        'amount:false',
      ]);
      expect(updated.fields[1]).toEqual({
        name: 'memo',
        label: '内部备注',
        type: 'input',
        required: true,
        defaultValue: null,
        placeholder: '',
        options: [],
        hidden: true,
      });
      expect(updated.layout).toEqual(created.layout);

      // 物理列与历史数据保留；详情与列表仍可读取隐藏字段的历史值
      const columns = await tableColumns(created.tableName);
      expect(columns.memo).toBeTruthy();
      expect(columns.source).toBeTruthy();
      const oldDetail = await getRecord(created.id, oldRecord.id);
      expect(oldDetail.status).toBe(200);
      expect(oldDetail.body.data).toMatchObject({
        id: oldRecord.id,
        title: '单据一',
        memo: '内部备注内容',
        source: '手工',
        amount: 5,
      });
      const page = (await listRecords(created.id)).body.data as RecordPageBody;
      expect(page.total).toBe(1);
      expect(page.list[0]).toMatchObject({ id: oldRecord.id, memo: '内部备注内容', source: '手工' });

      // 新增记录：隐藏字段不接受输入（提交值被忽略、不套用默认值、不触发必填校验）
      const withHiddenInput = await createRecord(created.id, {
        title: '单据二',
        memo: '不应保存',
        source: '也不应保存',
        amount: 1,
      });
      expect(withHiddenInput.status).toBe(200);
      expect(withHiddenInput.body.data).toMatchObject({ title: '单据二', memo: null, source: null, amount: 1 });
      const withoutHidden = await createRecord(created.id, { title: '单据三' });
      expect(withoutHidden.status).toBe(200);
      expect(withoutHidden.body.data).toMatchObject({ title: '单据三', memo: null, source: null });

      // 更新记录：隐藏字段输入被忽略，历史数据不被覆盖；必填隐藏字段不阻塞更新
      const updatedOld = await updateRecord(created.id, oldRecord.id, {
        title: '单据一改',
        memo: '篡改',
        source: '篡改',
      });
      expect(updatedOld.status).toBe(200);
      expect(updatedOld.body.data).toMatchObject({
        title: '单据一改',
        memo: '内部备注内容',
        source: '手工',
      });
      const physicalRows = await queryRows<Record<string, unknown>>(
        `SELECT memo, source FROM \`${created.tableName}\` WHERE id = ?`,
        [oldRecord.id],
      );
      expect(physicalRows[0]).toMatchObject({ memo: '内部备注内容', source: '手工' });

      // 恢复显示：历史数据仍在；必填与默认值恢复生效，可继续写入
      const restored = await updateForm(created.id, {
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'memo', label: '内部备注', type: 'input', required: true, hidden: false },
          { name: 'source', label: '来源', type: 'input', defaultValue: '默认来源', hidden: false },
          { name: 'amount', label: '金额', type: 'number' },
        ],
      });
      expect(restored.status).toBe(200);
      expect((restored.body.data as FormItemBody).fields.map((field) => field.hidden)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      const restoredOld = await getRecord(created.id, oldRecord.id);
      expect(restoredOld.body.data).toMatchObject({ memo: '内部备注内容', source: '手工' });
      const missingMemo = await createRecord(created.id, { title: '单据四' });
      expect(missingMemo.status).toBe(400);
      expect(missingMemo.body.message).toBe('字段「内部备注」为必填项');
      const restoredNew = await createRecord(created.id, { title: '单据五', memo: '重新填写' });
      expect(restoredNew.status).toBe(200);
      expect(restoredNew.body.data).toMatchObject({ title: '单据五', memo: '重新填写', source: '默认来源' });
      const rewritten = await updateRecord(created.id, oldRecord.id, { memo: '新备注', source: '新来源' });
      expect(rewritten.status).toBe(200);
      expect(rewritten.body.data).toMatchObject({ memo: '新备注', source: '新来源' });
      expect((await tableColumns(created.tableName)).memo).toBeTruthy();
    });
  });

  describe('保存校验与不提供删除列能力', () => {
    test('编辑保存时校验字段名唯一性、系统列冲突、类型白名单与标识符白名单，失败时不改动表单/物理列/数据', async () => {
      const created = await createFormOk({ name: '校验单', fields: BASE_FIELDS });
      const record = (await createRecord(created.id, { title: '单据', amount: 1 })).body.data as RecordBody;
      const before = await getForm(created.id);

      const cases: Array<{ fields: unknown; message: string }> = [
        {
          fields: [BASE_FIELDS[0], BASE_FIELDS[1], { name: 'title', label: '重复标题', type: 'input' }],
          message: '列名「title」重复',
        },
        {
          fields: [...BASE_FIELDS, { name: 'created_at', label: '创建时间', type: 'datetime' }],
          message: '列名「created_at」与系统列重名',
        },
        {
          fields: [...BASE_FIELDS, { name: 'flow_status', label: '流程状态', type: 'input' }],
          message: '列名「flow_status」与系统列重名',
        },
        {
          fields: [...BASE_FIELDS, { name: 'attachment', label: '附件', type: 'upload' }],
          message: '不支持的字段类型「upload」',
        },
        {
          fields: [...BASE_FIELDS, { name: 'BadName', label: '坏列名', type: 'input' }],
          message: '列名「BadName」格式不合法，需以小写字母开头，仅包含小写字母、数字与下划线',
        },
        {
          fields: [...BASE_FIELDS, { name: 'order', label: '排序', type: 'number' }],
          message: '列名「order」为 MySQL 保留字，请更换',
        },
      ];
      for (const { fields, message } of cases) {
        const res = await updateForm(created.id, { fields });
        expect(res.status, message).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, message).toBe(message);
      }

      // 表单定义、物理列与数据均保持原状
      expect(await getForm(created.id)).toEqual(before);
      const columns = await tableColumns(created.tableName);
      expect(columns.created_at).toBeTruthy();
      expect(columns.attachment).toBeUndefined();
      expect(columns.badname).toBeUndefined();
      expect((await getRecord(created.id, record.id)).body.data).toMatchObject({ title: '单据', amount: 1 });
    });

    test('不存在删除列接口：尝试删除字段的请求不匹配任何接口，字段、物理列与数据保持原状', async () => {
      const created = await createFormOk({ name: '删除列测试单', fields: BASE_FIELDS });
      const record = (await createRecord(created.id, { title: '单据', amount: 2 })).body.data as RecordBody;

      const requests = [
        withAuth(app.httpRequest().delete(`/api/forms/${created.id}/fields/amount`)),
        withAuth(app.httpRequest().delete(`/api/forms/${created.id}/columns/amount`)),
        withAuth(app.httpRequest().post(`/api/forms/${created.id}/fields/amount/delete`)).send({}),
        withAuth(app.httpRequest().delete(`/api/forms/${created.id}/fields?name=amount`)),
      ];
      for (const res of await Promise.all(requests)) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ code: 404, message: '接口不存在', data: null });
      }

      // 字段定义、物理列与数据完整，可继续写入
      const form = await getForm(created.id);
      expect(form.fields.map((field) => field.name)).toEqual(['title', 'amount']);
      const columns = await tableColumns(created.tableName);
      expect(columns.amount).toBeTruthy();
      expect((await getRecord(created.id, record.id)).body.data).toMatchObject({ title: '单据', amount: 2 });
      const updated = await updateRecord(created.id, record.id, { amount: 3 });
      expect(updated.status).toBe(200);
      expect(updated.body.data.amount).toBe(3);
    });

    test('受控演进后软删表单：物理表保留演进后的列与数据，不执行 DROP TABLE', async () => {
      const created = await createFormOk({ name: '软删保留单', fields: BASE_FIELDS });
      const evolved = await updateForm(created.id, {
        fields: [
          { name: 'title', label: '标题', type: 'input', required: true },
          { name: 'amount', label: '金额', type: 'input' },
          { name: 'remark', label: '备注', type: 'textarea' },
        ],
        layout: [
          { type: 'field', name: 'title' },
          { type: 'field', name: 'amount' },
          { type: 'field', name: 'remark' },
        ],
      });
      expect(evolved.status).toBe(200);
      const record = (await createRecord(created.id, { title: '单据', amount: '42.5', remark: '备注' })).body
        .data as RecordBody;

      const removed = await withAuth(app.httpRequest().delete(`/api/forms/${created.id}`));
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ code: 0, message: 'ok', data: null });

      // 表单与记录接口视为不存在
      expect((await withAuth(app.httpRequest().get(`/api/forms/${created.id}`))).status).toBe(404);
      expect((await listRecords(created.id)).status).toBe(404);

      // 物理表仍在，演进后的列与数据保留
      const tables = await queryRows<Record<string, string>>(
        `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
        [created.tableName],
      );
      expect(tables).toHaveLength(1);
      const columns = await tableColumns(created.tableName);
      expect(columns.remark).toBeTruthy();
      expect(pickColumn(columns.amount, 'COLUMN_TYPE').toLowerCase()).toBe('varchar(255)');
      const rows = await queryRows<Record<string, unknown>>(`SELECT * FROM \`${created.tableName}\` WHERE id = ?`, [
        record.id,
      ]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ title: '单据', amount: '42.5', remark: '备注' });
    });
  });
});
