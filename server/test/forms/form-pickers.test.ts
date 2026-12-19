import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  multiple?: boolean;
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

describe('弹窗选择器业务组件：字段元数据/建表/校验/回显/选项（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let userA: { id: number; name: string };
  let userB: { id: number; name: string };
  let disabledUser: { id: number; name: string };
  let deptA: { id: number; name: string };
  let deptB: { id: number; name: string };
  let roleA: { id: number; name: string };
  let roleB: { id: number; name: string };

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
    await queryRows('DELETE FROM sys_role');
    userA = await createUserOk({ username: 'picker_a', name: '张三', password: 'pass-123456' });
    userB = await createUserOk({ username: 'picker_b', name: '李四', password: 'pass-123456' });
    disabledUser = await createUserOk({
      username: 'picker_c',
      name: '停用丙',
      password: 'pass-123456',
      status: 'disabled',
    });
    const rootId = await rootDeptId();
    deptA = await createDeptOk({ name: '研发部', parentId: rootId });
    deptB = await createDeptOk({ name: '市场部', parentId: rootId });
    roleA = await createRoleOk({ name: '管理员' });
    roleB = await createRoleOk({ name: '审批员' });
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  async function createFormOk(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await createForm(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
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

  async function createRoleOk(payload: Record<string, unknown>): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function rootDeptId(): Promise<number> {
    const rows = await queryRows<{ id: number }>('SELECT id FROM sys_dept WHERE name = ? LIMIT 1', ['总部']);
    return Number(rows[0].id);
  }

  async function tableColumns(tableName: string): Promise<Map<string, string>> {
    const rows = await queryRows<{ column_name: string; column_type: string }>(
      `SELECT COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [tableName],
    );
    return new Map(rows.map((row) => [row.column_name.toLowerCase(), row.column_type.toLowerCase()]));
  }

  const PICKER_FIELDS = [
    { name: 'owner', label: '负责人', type: 'userPicker' },
    { name: 'members', label: '成员', type: 'userPicker', multiple: true },
    { name: 'own_dept', label: '所属部门', type: 'deptPicker' },
    { name: 'depts', label: '协作部门', type: 'deptPicker', multiple: true },
    { name: 'roles', label: '角色', type: 'rolePicker' },
  ];

  test('字段元数据：userPicker/deptPicker 可配单选多选，rolePicker 固定多选；物理列 BIGINT/JSON', async () => {
    const form = await createFormOk({ name: '选择器表单', fields: PICKER_FIELDS });
    const pickerFields = form.fields.filter((field) => field.type.endsWith('Picker'));
    expect(pickerFields.map((field) => ({ name: field.name, multiple: field.multiple }))).toEqual([
      { name: 'owner', multiple: false },
      { name: 'members', multiple: true },
      { name: 'own_dept', multiple: false },
      { name: 'depts', multiple: true },
      { name: 'roles', multiple: true },
    ]);

    const columns = await tableColumns(form.tableName);
    expect(columns.get('owner')).toBe('bigint');
    expect(columns.get('members')).toBe('json');
    expect(columns.get('own_dept')).toBe('bigint');
    expect(columns.get('depts')).toBe('json');
    expect(columns.get('roles')).toBe('json');
  });

  test('单选存 ID、多选存 ID 数组；响应回显名称（Name / Names），编辑可更新与清空', async () => {
    const form = await createFormOk({ name: '选择器表单', fields: PICKER_FIELDS });
    const created = await createRecord(form.id, {
      owner: userA.id,
      members: [userA.id, userB.id],
      own_dept: deptA.id,
      depts: [deptA.id, deptB.id],
      roles: [roleA.id, roleB.id],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const record = created.body.data as RecordBody;
    expect(record).toMatchObject({
      owner: userA.id,
      ownerName: '张三',
      members: [userA.id, userB.id],
      membersNames: ['张三', '李四'],
      own_dept: deptA.id,
      own_deptName: '研发部',
      depts: [deptA.id, deptB.id],
      deptsNames: ['研发部', '市场部'],
      roles: [roleA.id, roleB.id],
      rolesNames: ['管理员', '审批员'],
    });

    const detail = await getRecord(form.id, record.id);
    expect(detail.body.data).toMatchObject({
      ownerName: '张三',
      membersNames: ['张三', '李四'],
      rolesNames: ['管理员', '审批员'],
    });
    const list = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records`));
    expect((list.body.data as { list: RecordBody[] }).list[0]).toMatchObject({
      owner: userA.id,
      depts: [deptA.id, deptB.id],
      deptsNames: ['研发部', '市场部'],
    });

    // 更新：切换单选、裁剪多选、清空
    const updated = await updateRecord(form.id, record.id, {
      owner: userB.id,
      members: [userB.id],
      depts: [],
      roles: [roleB.id],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({
      owner: userB.id,
      ownerName: '李四',
      members: [userB.id],
      membersNames: ['李四'],
      depts: [],
      deptsNames: [],
      roles: [roleB.id],
      rolesNames: ['审批员'],
    });

    // 空值：单选空串归一为 null，名称回显 null
    const cleared = await updateRecord(form.id, record.id, { owner: '', own_dept: null });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body.data).toMatchObject({ owner: null, ownerName: null, own_dept: null, own_deptName: null });
  });

  test('保存校验：非法格式、不存在的用户/部门/角色、已停用用户均返回 400', async () => {
    const form = await createFormOk({
      name: '选择器校验',
      fields: [...PICKER_FIELDS, { name: 'required_owner', label: '必选负责人', type: 'userPicker', required: true }],
    });
    const base = { required_owner: userA.id };
    const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
      { payload: { ...base, owner: 'x' }, message: '字段「负责人」必须是用户 ID' },
      { payload: { ...base, owner: -1 }, message: '字段「负责人」必须是用户 ID' },
      { payload: { ...base, owner: 999999 }, message: '字段「负责人」选择的用户不存在' },
      { payload: { ...base, owner: disabledUser.id }, message: '字段「负责人」选择的用户已停用' },
      { payload: { ...base, members: 'x' }, message: '字段「成员」必须是用户 ID 数组' },
      { payload: { ...base, members: [999999] }, message: '字段「成员」选择的用户不存在' },
      { payload: { ...base, members: [disabledUser.id] }, message: '字段「成员」选择的用户已停用' },
      { payload: { ...base, own_dept: 'x' }, message: '字段「所属部门」必须是部门 ID' },
      { payload: { ...base, own_dept: 999999 }, message: '字段「所属部门」选择的部门不存在' },
      { payload: { ...base, depts: [999999] }, message: '字段「协作部门」选择的部门不存在' },
      { payload: { ...base, roles: 'x' }, message: '字段「角色」必须是角色 ID 数组' },
      { payload: { ...base, roles: [999999] }, message: '字段「角色」选择的角色不存在' },
    ];
    for (const { payload, message } of cases) {
      const res = await createRecord(form.id, payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.message, JSON.stringify(payload)).toBe(message);
    }
    const missingRequired = await createRecord(form.id, {});
    expect(missingRequired.status).toBe(400);
    expect(missingRequired.body.message).toBe('字段「必选负责人」为必填项');
  });

  test('角色选项接口 /api/form-options/roles：仅需登录，返回 id + 名称（按 id 升序）', async () => {
    const unauth = await app.httpRequest().get('/api/form-options/roles');
    expect(unauth.status).toBe(401);

    await createUserOk({ username: 'plain', name: '普通用户', password: '123456' });
    const login = await app.httpRequest().post('/api/auth/login').send({ username: 'plain', password: '123456' });
    expect(login.status).toBe(200);
    const token = login.body.data.token as string;

    const res = await withAuth(app.httpRequest().get('/api/form-options/roles'), token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const roles = res.body.data.roles as Array<{ id: number; name: string }>;
    expect(roles.map((role) => role.name)).toEqual(['管理员', '审批员']);
    expect(roles.map((role) => role.id)).toEqual([roleA.id, roleB.id]);
    expect(Object.keys(roles[0]).sort()).toEqual(['id', 'name', 'remark']);
  });
});
