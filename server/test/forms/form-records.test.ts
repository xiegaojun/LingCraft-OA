import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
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

const RECORD_FIELDS: Array<Record<string, unknown>> = [
  { name: 'title', label: '标题', type: 'input', required: true, defaultValue: '默认标题', placeholder: '请输入标题' },
  { name: 'applicant', label: '申请人', type: 'input', required: true },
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

const DATETIME_FORMAT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

describe('表单记录：业务记录 CRUD、系统列、校验、分页与软删（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let formId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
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

  beforeEach(async () => {
    await dropBusinessTables();
    await executeSql('DELETE FROM sys_user WHERE is_builtin = 0');
    await executeSql('DELETE FROM form_def');
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '报销单',
      tableName: 'expense_record',
      fields: RECORD_FIELDS,
    });
    expect(res.status).toBe(200);
    formId = (res.body.data as FormItemBody).id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createRecord(payload: Record<string, unknown>, token = adminToken) {
    return withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), token).send(payload);
  }

  async function updateRecord(recordId: number | string, payload: Record<string, unknown>, token = adminToken) {
    return withAuth(app.httpRequest().put(`/api/forms/${formId}/records/${recordId}`), token).send(payload);
  }

  async function getRecord(recordId: number | string, token = adminToken) {
    return withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${recordId}`), token);
  }

  async function deleteRecord(recordId: number | string, token = adminToken) {
    return withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`), token);
  }

  async function listRecords(query = ''): Promise<RecordPageBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records${query}`));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as RecordPageBody;
  }

  describe('新增与读取', () => {
    test('新增记录：值按字段类型返回，写入系统列（created_by/at、updated_by/at、flow_status 默认 none、flow_instance_id 为空）', async () => {
      const res = await createRecord({
        title: '差旅报销',
        applicant: '张三',
        remark: '多行\n备注',
        amount: '1234.5',
        apply_date: '2026-12-01',
        apply_time: '2026-12-01T09:30:00',
        level: 'urgent',
        tags: ['a', 'b'],
        category: 'travel',
        channels: ['online', 'offline'],
        approved: true,
      });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      const record = res.body.data as RecordBody;
      expect(typeof record.id).toBe('number');
      expect(record).toMatchObject({
        title: '差旅报销',
        applicant: '张三',
        remark: '多行\n备注',
        amount: 1234.5,
        apply_date: '2026-12-01',
        apply_time: '2026-12-01 09:30:00',
        level: 'urgent',
        tags: ['a', 'b'],
        category: 'travel',
        channels: ['online', 'offline'],
        approved: true,
        createdBy: adminId,
        updatedBy: adminId,
        flowStatus: 'none',
        flowInstanceId: null,
      });
      expect(record.createdAt).toMatch(DATETIME_FORMAT);
      expect(record.updatedAt).toMatch(DATETIME_FORMAT);
      expect(record).not.toHaveProperty('isDeleted');

      // 详情读回
      const detail = await getRecord(record.id);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toEqual(record);

      // 列表读回
      const page = await listRecords();
      expect(page).toEqual({ list: [record], total: 1, page: 1, pageSize: 20 });
    });

    test('新增记录：缺省字段使用默认值；选填字段为空返回 null；数字四舍五入到 4 位小数', async () => {
      const res = await createRecord({ applicant: '李四', amount: 1.23456 });
      expect(res.status).toBe(200);
      const record = res.body.data as RecordBody;
      expect(record).toMatchObject({
        title: '默认标题',
        applicant: '李四',
        remark: null,
        amount: 1.2346,
        apply_date: null,
        apply_time: null,
        level: 'normal',
        tags: ['a'],
        category: null,
        channels: null,
        approved: false,
      });

      // 显式传入空值：选填字段存 NULL，多选空数组原样返回；开关 false 正常保存
      const second = await createRecord({
        applicant: '王五',
        title: null,
        remark: '',
        tags: [],
        channels: [],
        approved: false,
      });
      // title 必填：即使有默认值，显式传 null 也不得用默认值绕过必填校验
      expect(second.status).toBe(400);
      expect(second.body.message).toBe('字段「标题」为必填项');

      const third = await createRecord({ applicant: '王五', title: '   ' });
      expect(third.status).toBe(400);
      expect(third.body.message).toBe('字段「标题」为必填项');

      const fourth = await createRecord({ applicant: '王五', tags: [], channels: [], approved: false });
      expect(fourth.status).toBe(200);
      expect(fourth.body.data).toMatchObject({ tags: [], channels: [], approved: false, title: '默认标题' });

      // 特殊字符与引号按参数绑定安全写入读回
      const tricky = await createRecord({
        applicant: "赵六'); DROP TABLE expense_record; --",
        title: '含引号"与\\反斜杠',
        remark: "'; DELETE FROM expense_record; --",
      });
      expect(tricky.status).toBe(200);
      expect(tricky.body.data).toMatchObject({
        applicant: "赵六'); DROP TABLE expense_record; --",
        title: '含引号"与\\反斜杠',
        remark: "'; DELETE FROM expense_record; --",
      });
      expect((await listRecords()).total).toBe(3);
    });

    test('created_by/updated_by 来自 JWT 当前用户；创建与更新人分别记录', async () => {
      // 普通用户写记录需入口菜单：授予该表单的表单菜单（表单菜单入口菜单权限即可，无需按钮权限码）
      const menuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
        name: '报销录入',
        icon: '📝',
        sort: 200,
        contentType: 'form',
        target: String(formId),
      });
      expect(menuRes.status).toBe(200);
      const formMenuId = (menuRes.body.data as { id: number }).id;
      const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
        name: 'clerk-role',
        menuIds: [formMenuId],
      });
      expect(roleRes.status).toBe(200);
      const roleId = (roleRes.body.data as { id: number }).id;
      const createUser = await withAuth(app.httpRequest().post('/api/users')).send({
        username: 'clerk',
        name: '专员',
        password: '123456',
        roleIds: [roleId],
      });
      expect(createUser.status).toBe(200);
      const clerkId = createUser.body.data.id as number;
      const login = await app.httpRequest().post('/api/auth/login').send({ username: 'clerk', password: '123456' });
      expect(login.status).toBe(200);
      const clerkToken = login.body.data.token as string;

      // 缺少 X-Menu-Id 的普通用户写操作 → 403
      const noHeader = await createRecord({ applicant: '无入口', title: '被拒' }, clerkToken);
      expect(noHeader.status).toBe(403);
      const created = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), clerkToken)
        .set('X-Menu-Id', String(formMenuId))
        .send({ applicant: '专员提交', title: '专员单据' });
      expect(created.status).toBe(200);
      const record = created.body.data as RecordBody;
      expect(record.createdBy).toBe(clerkId);
      expect(record.updatedBy).toBe(clerkId);

      const updated = await updateRecord(record.id, { amount: 88 }, adminToken);
      expect(updated.status).toBe(200);
      expect(updated.body.data).toMatchObject({
        id: record.id,
        amount: 88,
        createdBy: clerkId,
        updatedBy: adminId,
      });

      const removed = await deleteRecord(record.id, adminToken);
      expect(removed.status).toBe(200);
      const rows = await queryRows<Record<string, unknown>>(
        'SELECT is_deleted, created_by, updated_by FROM expense_record WHERE id = ?',
        [record.id],
      );
      expect(Number(rows[0].is_deleted)).toBe(1);
      expect(Number(rows[0].created_by)).toBe(clerkId);
      expect(Number(rows[0].updated_by)).toBe(adminId);
    });
  });

  describe('字段校验', () => {
    test('必填、类型、选项、长度与范围校验失败时返回 400 明确提示且不写入记录', async () => {
      const longText = 'x'.repeat(256);
      const longRemark = 'x'.repeat(65_536);
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { title: '标题' }, message: '字段「申请人」为必填项' },
        { payload: { applicant: '   ' }, message: '字段「申请人」为必填项' },
        { payload: { applicant: '张三', title: null }, message: '字段「标题」为必填项' },
        { payload: { applicant: '张三', amount: 'abc' }, message: '字段「金额」必须是数字' },
        { payload: { applicant: '张三', amount: '12abc' }, message: '字段「金额」必须是数字' },
        {
          payload: { applicant: '张三', amount: 1e15 },
          message: '字段「金额」超出数字范围（最多 14 位整数、4 位小数）',
        },
        {
          payload: { applicant: '张三', apply_date: '2026/12/01' },
          message: '字段「申请日期」日期格式不正确，应为 YYYY-MM-DD',
        },
        {
          payload: { applicant: '张三', apply_date: '2026-02-30' },
          message: '字段「申请日期」日期格式不正确，应为 YYYY-MM-DD',
        },
        {
          payload: { applicant: '张三', apply_time: '2026-12-01' },
          message: '字段「申请时间」日期时间格式不正确，应为 YYYY-MM-DD HH:mm:ss',
        },
        {
          payload: { applicant: '张三', apply_time: '2026-12-01 25:00:00' },
          message: '字段「申请时间」日期时间格式不正确，应为 YYYY-MM-DD HH:mm:ss',
        },
        { payload: { applicant: '张三', level: 'unknown' }, message: '字段「级别」的值不在可选项中' },
        { payload: { applicant: '张三', category: 'other' }, message: '字段「分类」的值不在可选项中' },
        { payload: { applicant: '张三', tags: 'a' }, message: '字段「标签」必须是数组' },
        { payload: { applicant: '张三', tags: ['z'] }, message: '字段「标签」的值不在可选项中' },
        { payload: { applicant: '张三', channels: ['online', 'bad'] }, message: '字段「渠道」的值不在可选项中' },
        { payload: { applicant: '张三', approved: 'yes' }, message: '字段「是否通过」必须为布尔值' },
        { payload: { applicant: '张三', title: longText }, message: '字段「标题」长度不能超过 255 个字符' },
        { payload: { applicant: '张三', remark: longRemark }, message: '字段「备注」长度不能超过 65535 个字符' },
      ];
      for (const { payload, message } of cases) {
        const res = await createRecord(payload);
        expect(res.status, JSON.stringify(payload).slice(0, 120)).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(payload).slice(0, 120)).toBe(message);
      }
      expect((await listRecords()).total).toBe(0);

      const nonObject = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send([1, 2]);
      expect(nonObject.status).toBe(400);
      expect(nonObject.body.message).toBe('请求参数格式错误');
    });

    test('未知字段被忽略，不写入业务表', async () => {
      const res = await createRecord({ applicant: '张三', unknown_field: 'ignored', is_deleted: 1, id: 99 });
      expect(res.status).toBe(200);
      expect(res.body.data.id).not.toBe(99);
      expect(res.body.data).not.toHaveProperty('unknown_field');
      expect((await listRecords()).total).toBe(1);
      const rows = await queryRows<Record<string, unknown>>('SELECT * FROM expense_record');
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toHaveProperty('unknown_field');
    });
  });

  describe('更新与软删', () => {
    test('更新记录：支持部分字段更新，维护 updated_by/at；必填清空与非法值被拒绝且不落库', async () => {
      const created = (await createRecord({ applicant: '张三', title: '原标题', level: 'normal' })).body
        .data as RecordBody;

      const res = await updateRecord(created.id, {
        title: '新标题',
        amount: 99.5,
        channels: ['online'],
        approved: true,
      });
      expect(res.status).toBe(200);
      const updated = res.body.data as RecordBody;
      expect(updated).toMatchObject({
        id: created.id,
        title: '新标题',
        applicant: '张三',
        level: 'normal',
        amount: 99.5,
        channels: ['online'],
        approved: true,
        createdBy: adminId,
        updatedBy: adminId,
      });
      expect(updated.createdAt).toBe(created.createdAt);
      expect(updated.updatedAt).toMatch(DATETIME_FORMAT);

      // 必填字段不得清空
      const emptyRequired = await updateRecord(created.id, { applicant: '' });
      expect(emptyRequired.status).toBe(400);
      expect(emptyRequired.body.message).toBe('字段「申请人」为必填项');

      // 非法类型/选项被拒绝
      const badNumber = await updateRecord(created.id, { amount: 'not-number' });
      expect(badNumber.status).toBe(400);
      expect(badNumber.body.message).toBe('字段「金额」必须是数字');
      const badLevel = await updateRecord(created.id, { level: 'nope' });
      expect(badLevel.status).toBe(400);
      expect(badLevel.body.message).toBe('字段「级别」的值不在可选项中');

      // 失败后记录保持上次成功更新的值
      const detail = await getRecord(created.id);
      expect(detail.body.data).toMatchObject({ title: '新标题', applicant: '张三', amount: 99.5, level: 'normal' });

      // 可选字段可置空
      const cleared = await updateRecord(created.id, { remark: null, channels: [], amount: null });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toMatchObject({ remark: null, channels: [], amount: null });

      // 不存在/非法 id 返回 404
      const missing = await updateRecord(999999, { title: 'x' });
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '记录不存在', data: null });
      const invalid = await updateRecord('abc', { title: 'x' });
      expect(invalid.status).toBe(404);
      expect(invalid.body.message).toBe('记录不存在');
    });

    test('软删记录：不再出现在列表与详情中，重复删除返回 404；列表排除软删且分页正确', async () => {
      const ids: number[] = [];
      for (let i = 1; i <= 5; i += 1) {
        const res = await createRecord({ applicant: `用户${i}`, title: `单据${i}` });
        expect(res.status).toBe(200);
        ids.push(res.body.data.id as number);
      }

      // 默认分页：按创建时间倒序（同秒按 id 倒序）
      const firstPage = await listRecords();
      expect(firstPage.total).toBe(5);
      expect(firstPage.page).toBe(1);
      expect(firstPage.pageSize).toBe(20);
      expect(firstPage.list.map((record) => record.title)).toEqual(['单据5', '单据4', '单据3', '单据2', '单据1']);

      const secondPage = await listRecords('?page=2&pageSize=2');
      expect(secondPage).toEqual({
        list: secondPage.list,
        total: 5,
        page: 2,
        pageSize: 2,
      });
      expect(secondPage.list.map((record) => record.title)).toEqual(['单据3', '单据2']);
      const thirdPage = await listRecords('?page=3&pageSize=2');
      expect(thirdPage.list.map((record) => record.title)).toEqual(['单据1']);
      const beyond = await listRecords('?page=4&pageSize=2');
      expect(beyond.list).toEqual([]);
      expect(beyond.total).toBe(5);

      // 非法分页参数
      for (const query of [
        '?page=0',
        '?page=-1',
        '?page=abc',
        '?page=1.5',
        '?pageSize=0',
        '?pageSize=101',
        '?pageSize=abc',
      ]) {
        const res = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body.message, query).toBe('分页参数不合法');
      }

      // 软删第 3 条
      const removed = await deleteRecord(ids[2]);
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ code: 0, message: 'ok', data: null });

      const afterDelete = await listRecords();
      expect(afterDelete.total).toBe(4);
      expect(afterDelete.list.map((record) => record.title)).toEqual(['单据5', '单据4', '单据2', '单据1']);
      const detail = await getRecord(ids[2]);
      expect(detail.status).toBe(404);
      expect(detail.body).toEqual({ code: 404, message: '记录不存在', data: null });
      const again = await deleteRecord(ids[2]);
      expect(again.status).toBe(404);
      const updateDeleted = await updateRecord(ids[2], { title: '复活' });
      expect(updateDeleted.status).toBe(404);

      // 物理行仍在（逻辑删除）
      const rows = await queryRows<Record<string, unknown>>('SELECT id, is_deleted FROM expense_record WHERE id = ?', [
        ids[2],
      ]);
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].is_deleted)).toBe(1);
    });

    test('软删表单后其记录接口均返回 404（表单不存在）', async () => {
      const created = (await createRecord({ applicant: '张三' })).body.data as RecordBody;
      const removed = await withAuth(app.httpRequest().delete(`/api/forms/${formId}`));
      expect(removed.status).toBe(200);

      const list = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records`));
      expect(list.status).toBe(404);
      expect(list.body).toEqual({ code: 404, message: '表单不存在', data: null });
      const detail = await getRecord(created.id);
      expect(detail.status).toBe(404);
      const create = await createRecord({ applicant: '李四' });
      expect(create.status).toBe(404);
      const update = await updateRecord(created.id, { title: 'x' });
      expect(update.status).toBe(404);
      const del = await deleteRecord(created.id);
      expect(del.status).toBe(404);

      // 业务表仍在
      const tables = await queryRows<Record<string, string>>(
        `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'expense_record'`,
      );
      expect(tables).toHaveLength(1);
    });

    test('不存在的表单返回 404（记录接口）', async () => {
      const res = await withAuth(app.httpRequest().get('/api/forms/999999/records'));
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: 404, message: '表单不存在', data: null });
      const invalid = await withAuth(app.httpRequest().post('/api/forms/abc/records')).send({});
      expect(invalid.status).toBe(404);
      expect(invalid.body.message).toBe('表单不存在');
    });
  });
});
