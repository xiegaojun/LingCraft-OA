import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FormFieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  multiple?: boolean;
  carryOver?: Array<{ source: string; target: string }>;
}

interface FormItemBody {
  id: number;
  name: string;
  fields: FormFieldBody[];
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

describe('隐藏域与带出字段（Seam A）', () => {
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
    await queryRows('DELETE FROM sys_role');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createFormOk(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  test('隐藏域字段：不渲染但参与保存/回显，忽略必填标记，可设默认值', async () => {
    const form = await createFormOk({
      name: '隐藏域测试单',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'secret', label: '隐藏令牌', type: 'hidden', required: true, defaultValue: '默认令牌' },
      ],
    });
    const secretField = form.fields.find((field) => field.name === 'secret')!;
    expect(secretField).toMatchObject({ type: 'hidden', required: false, defaultValue: '默认令牌' });

    // 不传隐藏域：使用默认值落库
    const created = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '记录一',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const record = created.body.data as RecordBody;
    expect(record).toMatchObject({ title: '记录一', secret: '默认令牌' });

    // 回显可读
    const loaded = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${record.id}`));
    expect(loaded.body.data).toMatchObject({ secret: '默认令牌' });

    // 显式传值覆盖默认值；更新可修改
    const created2 = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({
      title: '记录二',
      secret: '带出值',
    });
    expect(created2.body.data).toMatchObject({ secret: '带出值' });
    const updated = await withAuth(
      app.httpRequest().put(`/api/forms/${form.id}/records/${(created2.body.data as RecordBody).id}`),
    ).send({ secret: '更新值' });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({ title: '记录二', secret: '更新值' });

    // 隐藏域为空时也不做必填校验（未设置默认值）
    const formNoDefault = await createFormOk({
      name: '隐藏域无默认单',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'secret', label: '隐藏令牌', type: 'hidden', required: true },
      ],
    });
    const emptyHidden = await withAuth(app.httpRequest().post(`/api/forms/${formNoDefault.id}/records`)).send({
      title: '无隐藏值',
    });
    expect(emptyHidden.status, JSON.stringify(emptyHidden.body)).toBe(200);
    expect(emptyHidden.body.data).toMatchObject({ title: '无隐藏值', secret: null });
  });

  test('带出字段映射校验：源字段白名单、目标字段存在且非自身/非业务组件、目标不重复；合法映射持久化', async () => {
    const baseFields = [
      { name: 'title', label: '标题', type: 'input' },
      { name: 'dept_text', label: '部门文本', type: 'textarea' },
      { name: 'secret', label: '隐藏域', type: 'hidden' },
      { name: 'owner', label: '负责人', type: 'userPicker', multiple: false },
      { name: 'members', label: '成员', type: 'userPicker', multiple: true },
      { name: 'own_dept', label: '部门', type: 'deptPicker' },
      { name: 'roles', label: '角色', type: 'rolePicker' },
    ];

    // 合法映射：三类弹窗选择器的带出源字段白名单均可配置
    const valid = await createFormOk({
      name: '带出字段测试单',
      fields: [
        ...baseFields.map((field) => {
          if (field.name === 'owner') {
            return {
              ...field,
              carryOver: [
                { source: 'name', target: 'secret' },
                { source: 'phone', target: 'title' },
                { source: 'roles', target: 'dept_text' },
              ],
            };
          }
          if (field.name === 'members') {
            return { ...field, carryOver: [{ source: 'username', target: 'dept_text' }] };
          }
          if (field.name === 'own_dept') {
            return {
              ...field,
              carryOver: [
                { source: 'leader', target: 'secret' },
                { source: 'sort', target: 'title' },
              ],
            };
          }
          if (field.name === 'roles') {
            return { ...field, carryOver: [{ source: 'remark', target: 'dept_text' }] };
          }
          return field;
        }),
      ],
    });
    const fieldsByName = new Map(valid.fields.map((field) => [field.name, field]));
    expect(fieldsByName.get('owner')!.carryOver).toEqual([
      { source: 'name', target: 'secret' },
      { source: 'phone', target: 'title' },
      { source: 'roles', target: 'dept_text' },
    ]);
    expect(fieldsByName.get('own_dept')!.carryOver).toEqual([
      { source: 'leader', target: 'secret' },
      { source: 'sort', target: 'title' },
    ]);
    expect(fieldsByName.get('roles')!.carryOver).toEqual([{ source: 'remark', target: 'dept_text' }]);
    expect(fieldsByName.get('title')!.carryOver).toBeUndefined();

    const expectCreate400 = async (ownerCarryOver: unknown, expectedText: string): Promise<void> => {
      const res = await createForm({
        name: '非法带出单',
        fields: [
          ...baseFields.filter((field) => field.name !== 'owner'),
          { name: 'owner', label: '负责人', type: 'userPicker', carryOver: ownerCarryOver },
        ],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(String(res.body.message)).toContain(expectedText);
    };

    // 源字段不在白名单（用户无密码类字段、部门无 name 之外的非法源）
    await expectCreate400([{ source: 'password', target: 'secret' }], '带出源字段');
    await expectCreate400([{ source: 'name', target: 'not_exists' }], '带出目标字段');
    await expectCreate400([{ source: 'name', target: 'owner' }], '自身');
    await expectCreate400([{ source: 'name', target: 'members' }], '不支持作为带出目标');
    await expectCreate400(
      [
        { source: 'name', target: 'secret' },
        { source: 'phone', target: 'secret' },
      ],
      '重复',
    );
    await expectCreate400('name->secret', '格式错误');
    await expectCreate400([{ source: '', target: 'secret' }], '带出源字段');
    await expectCreate400([{ source: 'name', target: '' }], '不能为空');

    // 部门选择器源字段白名单按类型区分（parent 合法，username 非法）；角色选择器不包含密码类源字段
    const badDept = await createForm({
      name: '非法部门带出',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'dept', label: '部门', type: 'deptPicker', carryOver: [{ source: 'username', target: 'title' }] },
      ],
    });
    expect(badDept.status).toBe(400);
    const badRole = await createForm({
      name: '非法角色带出',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'roles', label: '角色', type: 'rolePicker', carryOver: [{ source: 'password', target: 'title' }] },
      ],
    });
    expect(badRole.status).toBe(400);

    // 更新表单同样校验带出映射（并保留未变更字段的映射）
    const badUpdate = await withAuth(app.httpRequest().put(`/api/forms/${valid.id}`)).send({
      fields: valid.fields.map((field) =>
        field.name === 'owner' ? { ...field, carryOver: [{ source: 'name', target: 'missing' }] } : field,
      ),
    });
    expect(badUpdate.status).toBe(400);
    const okUpdate = await withAuth(app.httpRequest().put(`/api/forms/${valid.id}`)).send({
      fields: valid.fields.map((field) =>
        field.name === 'owner' ? { ...field, carryOver: [{ source: 'name', target: 'secret' }] } : field,
      ),
    });
    expect(okUpdate.status, JSON.stringify(okUpdate.body)).toBe(200);
    expect((okUpdate.body.data as FormItemBody).fields.find((field) => field.name === 'owner')!.carryOver).toEqual([
      { source: 'name', target: 'secret' },
    ]);
  });

  test('带出源数据：用户/角色/部门候选项接口返回可带出的完整字段（不含密码），仅需登录', async () => {
    const rootDeptId = Number(
      (await queryRows<{ id: number }>('SELECT id FROM sys_dept WHERE name = ? LIMIT 1', ['总部']))[0].id,
    );
    const deptRes = await withAuth(app.httpRequest().post('/api/depts')).send({
      name: '带出测试部',
      parentId: rootDeptId,
      sort: 7,
    });
    expect(deptRes.status, JSON.stringify(deptRes.body)).toBe(200);
    const deptId = Number(deptRes.body.data.id as number);
    const roleA = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '带出角色甲',
      remark: '角色备注甲',
    });
    expect(roleA.status, JSON.stringify(roleA.body)).toBe(200);
    const roleId = Number(roleA.body.data.id as number);
    const user = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'carry_user',
      name: '带出用户',
      password: 'carry-pass-123',
      phone: '13800001111',
      email: 'carry@example.com',
      deptId,
    });
    expect(user.status, JSON.stringify(user.body)).toBe(200);
    const userId = Number(user.body.data.id as number);
    const assign = await withAuth(app.httpRequest().put(`/api/users/${userId}`)).send({ roleIds: [roleId] });
    expect(assign.status, JSON.stringify(assign.body)).toBe(200);
    // 部门负责人
    const leaderSet = await withAuth(app.httpRequest().put(`/api/depts/${deptId}`)).send({
      name: '带出测试部',
      parentId: rootDeptId,
      sort: 7,
      leaderIds: [userId],
    });
    expect(leaderSet.status, JSON.stringify(leaderSet.body)).toBe(200);

    const usersRes = await withAuth(app.httpRequest().get('/api/form-options/users'));
    expect(usersRes.status).toBe(200);
    const carryUser = (usersRes.body.data.users as Array<Record<string, unknown>>).find(
      (item) => item.username === 'carry_user',
    )!;
    expect(carryUser).toMatchObject({
      id: userId,
      name: '带出用户',
      username: 'carry_user',
      phone: '13800001111',
      email: 'carry@example.com',
      deptId,
      deptName: '带出测试部',
      roleIds: [roleId],
      roleNames: ['带出角色甲'],
      status: 'enabled',
    });
    expect(carryUser.passwordHash).toBeUndefined();
    expect(carryUser.password).toBeUndefined();

    const rolesRes = await withAuth(app.httpRequest().get('/api/form-options/roles'));
    const roleEntry = (rolesRes.body.data.roles as Array<Record<string, unknown>>).find((item) => item.id === roleId)!;
    expect(roleEntry).toMatchObject({ id: roleId, name: '带出角色甲', remark: '角色备注甲' });
    expect(roleEntry.password).toBeUndefined();

    const deptsRes = await withAuth(app.httpRequest().get('/api/form-options/depts'));
    interface DeptNode {
      id: number;
      name: string;
      parentId: number | null;
      sort: number;
      leaderNames: string[];
      children: DeptNode[];
    }
    const flatten = (nodes: DeptNode[]): DeptNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
    const deptNode = flatten(deptsRes.body.data.depts as DeptNode[]).find((node) => node.id === deptId)!;
    expect(deptNode).toMatchObject({
      id: deptId,
      name: '带出测试部',
      parentId: rootDeptId,
      sort: 7,
      leaderNames: ['带出用户'],
    });
  });
});
