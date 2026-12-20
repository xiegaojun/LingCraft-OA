import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';

interface FlowNodeBody {
  id: string;
  type: string;
  name: string;
  x: number;
  y: number;
  approver?: { type: string; userIds?: number[] };
  multiMode?: string;
}

interface FlowEdgeBody {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
}

interface FlowItemBody {
  id: number;
  name: string;
  formId: number;
  formName: string | null;
  definition: { version: number; nodes: FlowNodeBody[]; edges: FlowEdgeBody[] };
  createdAt: string | null;
  updatedAt: string | null;
}

interface FlowListBody {
  list: FlowItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface MenuItemBody {
  id: number;
  code: string | null;
  name: string;
}

interface RoleItemBody {
  id: number;
  name: string;
}

interface UserItemBody {
  id: number;
  username: string;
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
  'serial_counter',
  'flow_def',
  'flow_instance',
  'flow_task',
  'flow_approval_record',
  'flow_route',
  'flow_cc_record',
]);

const FORM_PAYLOAD = {
  name: '请假单',
  fields: [
    { name: 'reason', label: '请假事由', type: 'input', required: true },
    { name: 'days', label: '天数', type: 'number' },
  ],
};

/** 合法的线性流程：开始 → 审批（指定成员）→ 结束 */
function linearDefinition(approverUserIds: number[], overrides: { name?: string } = {}) {
  return {
    version: 1,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: overrides.name ?? '部门审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: approverUserIds },
      },
      { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
    ],
  };
}

describe('流程定义 CRUD 与保存校验（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let approverId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM flow_def');
    await executeSql('DELETE FROM flow_instance');
    await executeSql('DELETE FROM flow_task');
    await executeSql('DELETE FROM flow_approval_record');
    await executeSql('DELETE FROM flow_route');
    await executeSql('DELETE FROM flow_cc_record');
    approverId = await createUser('approver', []);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(name = FORM_PAYLOAD.name): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({ ...FORM_PAYLOAD, name });
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createUser(username: string, roleIds: number[]): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds,
    });
    expect(res.status).toBe(200);
    return (res.body.data as UserItemBody).id;
  }

  async function grantMenusToNewUser(username: string, menuCodes: string[]): Promise<string> {
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    const menuIds = menuCodes.map((code) => {
      const menu = menus.find((item) => item.code === code);
      if (!menu) throw new Error(`builtin menu not found: ${code}`);
      return menu.id;
    });
    // 授予内置菜单的全部固定按钮（admin 从角色权限树读取配置）
    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = (grantRes.body.data as { tree: Array<{ code: string | null; children: Array<{ configId: number }> }> })
      .tree;
    const buttonConfigIds = menuCodes.flatMap((code) =>
      (tree.find((node) => node.code === code)?.children ?? []).map((child) => child.configId),
    );
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: `${username}-role`,
      menuIds,
      buttonConfigIds,
    });
    expect(roleRes.status).toBe(200);
    const role = roleRes.body.data as RoleItemBody;
    await createUser(username, [role.id]);
    return (await loginAs(app, username, `${username}-pass`)).token;
  }

  function createFlow(payload: Record<string, unknown>, token = adminToken) {
    return withAuth(app.httpRequest().post('/api/flows'), token).send(payload);
  }

  async function listFlowsPage(query = '?pageSize=100'): Promise<FlowListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/flows${query}`));
    expect(res.status).toBe(200);
    return res.body.data as FlowListBody;
  }

  async function batchDeleteFlows(ids: unknown) {
    return withAuth(app.httpRequest().post('/api/flows/batch-delete')).send({ ids });
  }

  test('流程定义增删改查：绑定表单、列表搜索、详情、更新、软删', async () => {
    const form = await createForm();
    const created = await createFlow({
      name: '请假审批',
      formId: form.id,
      definition: linearDefinition([approverId, approverId]),
    });
    expect(created.status).toBe(200);
    const flow = created.body.data as FlowItemBody;
    expect(flow).toMatchObject({ name: '请假审批', formId: form.id, formName: '请假单' });
    expect(flow.definition.version).toBe(1);
    expect(flow.definition.nodes.map((node) => [node.id, node.type, node.name])).toEqual([
      ['start', 'start', '开始'],
      ['approve_1', 'approval', '部门审批'],
      ['end', 'end', '结束'],
    ]);
    // 审批人去重
    expect(flow.definition.nodes[1].approver).toEqual({ type: 'user', userIds: [approverId] });
    expect(flow.definition.edges).toEqual([
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
    ]);

    // 省略坐标时默认 0；未知节点属性被忽略
    const minimal = await createFlow({
      name: '最简流程',
      formId: form.id,
      definition: {
        nodes: [
          { id: 's', type: 'start', name: '开始', extra: 'ignored' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] }, foo: 1 },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
    });
    expect(minimal.status).toBe(200);
    const minimalFlow = minimal.body.data as FlowItemBody;
    expect(minimalFlow.definition.nodes.map((node) => [node.id, node.x, node.y])).toEqual([
      ['s', 0, 0],
      ['a', 0, 0],
      ['e', 0, 0],
    ]);
    expect((minimalFlow.definition.nodes[0] as unknown as Record<string, unknown>).extra).toBeUndefined();
    expect((minimalFlow.definition.nodes[1] as unknown as Record<string, unknown>).foo).toBeUndefined();

    // 列表 + 关键字搜索
    const listRes = await withAuth(app.httpRequest().get('/api/flows'));
    expect(listRes.status).toBe(200);
    expect((listRes.body.data as FlowListBody).list.map((item) => item.name)).toEqual(['请假审批', '最简流程']);
    const searchRes = await withAuth(app.httpRequest().get('/api/flows?keyword=请假'));
    expect((searchRes.body.data as FlowListBody).list.map((item) => item.name)).toEqual(['请假审批']);

    // 详情
    const detailRes = await withAuth(app.httpRequest().get(`/api/flows/${flow.id}`));
    expect(detailRes.status).toBe(200);
    expect((detailRes.body.data as FlowItemBody).name).toBe('请假审批');

    // 更新：名称、绑定表单与定义均可改
    const otherForm = await createForm('报销单');
    const updatedDef = linearDefinition([approverId], { name: '总监审批' });
    const updateRes = await withAuth(app.httpRequest().put(`/api/flows/${flow.id}`)).send({
      name: '请假审批（改）',
      formId: otherForm.id,
      definition: updatedDef,
    });
    expect(updateRes.status).toBe(200);
    const updated = updateRes.body.data as FlowItemBody;
    expect(updated).toMatchObject({ name: '请假审批（改）', formId: otherForm.id, formName: '报销单' });
    expect(updated.definition.nodes[1].name).toBe('总监审批');

    // 删除（软删）：列表不再返回，详情 404，重复删除 404
    const delRes = await withAuth(app.httpRequest().delete(`/api/flows/${flow.id}`));
    expect(delRes.status).toBe(200);
    const afterList = await withAuth(app.httpRequest().get('/api/flows'));
    expect((afterList.body.data as FlowListBody).list.map((item) => item.id)).toEqual([minimalFlow.id]);
    const gone = await withAuth(app.httpRequest().get(`/api/flows/${flow.id}`));
    expect(gone.status).toBe(404);
    const delAgain = await withAuth(app.httpRequest().delete(`/api/flows/${flow.id}`));
    expect(delAgain.status).toBe(404);
  });

  test('设计器候选项：只返回未删除表单；含表单字段元数据、启用用户与角色', async () => {
    const form = await createForm('表单甲');
    const deletedForm = await createForm('表单乙');
    await withAuth(app.httpRequest().delete(`/api/forms/${deletedForm.id}`));
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({ name: '审批角色', menuIds: [] });
    expect(roleRes.status).toBe(200);
    const role = roleRes.body.data as RoleItemBody;
    const res = await withAuth(app.httpRequest().get('/api/flows/options'));
    expect(res.status).toBe(200);
    const options = res.body.data as {
      forms: Array<{ id: number; name: string; fields: Array<{ name: string; label: string; type: string }> }>;
      users: Array<{ id: number; name: string }>;
      roles: Array<{ id: number; name: string }>;
    };
    expect(options.forms).toHaveLength(1);
    expect(options.forms[0]).toMatchObject({ id: form.id, name: '表单甲' });
    expect(options.forms[0].fields.map((field) => [field.name, field.label, field.type])).toEqual([
      ['reason', '请假事由', 'input'],
      ['days', '天数', 'number'],
    ]);
    // 启用用户与角色候选项（admin 与 approver 均启用；用户以显示名返回）
    expect(options.users.map((user) => user.name)).toEqual(expect.arrayContaining(['超级管理员', 'approver']));
    expect(options.roles).toEqual(expect.arrayContaining([{ id: role.id, name: '审批角色' }]));
  });

  test('保存校验：名称、绑定表单与节点/连线结构', async () => {
    const form = await createForm();

    const noName = await createFlow({ formId: form.id, definition: linearDefinition([approverId]) });
    expect(noName.status).toBe(400);
    expect(noName.body.message).toContain('请输入流程名称');

    const noForm = await createFlow({ name: '流程', definition: linearDefinition([approverId]) });
    expect(noForm.status).toBe(400);
    expect(noForm.body.message).toContain('请选择绑定表单');

    const missingForm = await createFlow({ name: '流程', formId: 999999, definition: linearDefinition([approverId]) });
    expect(missingForm.status).toBe(400);
    expect(missingForm.body.message).toContain('绑定表单不存在');

    const deletedForm = await createForm('已删表单');
    await withAuth(app.httpRequest().delete(`/api/forms/${deletedForm.id}`));
    const useDeletedForm = await createFlow({
      name: '流程',
      formId: deletedForm.id,
      definition: linearDefinition([approverId]),
    });
    expect(useDeletedForm.status).toBe(400);
    expect(useDeletedForm.body.message).toContain('绑定表单不存在');

    const noDefinition = await createFlow({ name: '流程', formId: form.id });
    expect(noDefinition.status).toBe(400);
    expect(noDefinition.body.message).toContain('流程定义格式错误');

    const badNodes = await createFlow({
      name: '流程',
      formId: form.id,
      definition: { version: 1, nodes: 'x', edges: [] },
    });
    expect(badNodes.status).toBe(400);
    expect(badNodes.body.message).toContain('流程定义格式错误');

    async function expectInvalid(definition: unknown, message: string): Promise<void> {
      const res = await createFlow({ name: '流程', formId: form.id, definition });
      expect(res.status, `expected 400 for: ${message}`).toBe(400);
      expect(res.body.message).toContain(message);
    }

    // 不得缺少开始/结束节点，且各只能有一个
    await expectInvalid({ nodes: [], edges: [] }, '流程必须有且仅有一个开始节点');
    await expectInvalid(
      {
        nodes: [
          { id: 's1', type: 'start', name: '开始' },
          { id: 's2', type: 'start', name: '开始2' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 's1', targetNodeId: 'a' },
          { id: 'e2', sourceNodeId: 's2', targetNodeId: 'a' },
          { id: 'e3', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '流程必须有且仅有一个开始节点',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e1', type: 'end', name: '结束1' },
          { id: 'e2', type: 'end', name: '结束2' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e1' },
        ],
      },
      '流程必须有且仅有一个结束节点',
    );

    // 节点字段校验
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'gateway', name: '网关' },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '节点类型不合法',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '缺少名称',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 's', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'e' },
          { id: 'l2', sourceNodeId: 'e', targetNodeId: 's' },
        ],
      },
      '节点 ID 重复',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] }, x: 'left' },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '坐标不合法',
    );

    // 至少一个审批节点
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [{ id: 'l1', sourceNodeId: 's', targetNodeId: 'e' }],
      },
      '流程至少需要一个审批节点',
    );

    // 审批节点配置
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批' },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '缺少审批人配置',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '审批人不能为空',
    );
    // 指定角色：角色必须存在；角色 ID 不能为空
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'role', roleIds: [999999] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '角色不存在：999999',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'role', roleIds: [] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '审批角色不能为空',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'nobody' } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '审批人类型不合法：nobody',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [999999] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '审批人不存在或已停用',
    );

    // 多人审批方式：仅 or（或签）/ and（会签），缺省为 or；兼容旧版别名 any / all
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          {
            id: 'a',
            type: 'approval',
            name: '审批',
            approver: { type: 'user', userIds: [approverId] },
            multiMode: 'first',
          },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '多人审批方式不合法：first',
    );
    // 规范命名：省略 multiMode 默认 or（或签）；or/and 原样保存；旧版别名 users/any/all 规范化为 user/or/and
    const canonicalDef = linearDefinition([approverId]);
    const defaultModeFlow = await createFlow({ name: '缺省或签', formId: form.id, definition: canonicalDef });
    expect(defaultModeFlow.status).toBe(200);
    expect((defaultModeFlow.body.data as FlowItemBody).definition.nodes[1].multiMode).toBe('or');
    for (const [inputMode, expectedMode] of [
      ['or', 'or'],
      ['any', 'or'],
      ['and', 'and'],
      ['all', 'and'],
    ] as const) {
      const legacyDef = linearDefinition([approverId]);
      const legacyNode = legacyDef.nodes[1] as Record<string, unknown>;
      legacyNode.multiMode = inputMode;
      legacyNode.approver = { type: 'users', userIds: [approverId] };
      const savedRes = await createFlow({ name: `方式-${inputMode}`, formId: form.id, definition: legacyDef });
      expect(savedRes.status).toBe(200);
      const savedNode = (savedRes.body.data as FlowItemBody).definition.nodes[1];
      expect(savedNode.approver).toEqual({ type: 'user', userIds: [approverId] });
      expect(savedNode.multiMode).toBe(expectedMode);
    }
    // 发起人部门负责人 / 发起人自选：保存时不需额外配置
    for (const approver of [{ type: 'deptLeader' }, { type: 'initiatorSelect' }]) {
      const savedRes = await createFlow({
        name: `流程-${approver.type}`,
        formId: form.id,
        definition: {
          version: 1,
          nodes: [
            { id: 's', type: 'start', name: '开始', x: 100, y: 100 },
            { id: 'a', type: 'approval', name: '审批', x: 300, y: 100, approver },
            { id: 'e', type: 'end', name: '结束', x: 500, y: 100 },
          ],
          edges: [
            { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
            { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
          ],
        },
      });
      expect(savedRes.status).toBe(200);
      const saved = savedRes.body.data as FlowItemBody;
      expect(saved.definition.nodes.find((node) => node.type === 'approval')?.approver).toEqual(approver);
      await withAuth(app.httpRequest().delete(`/api/flows/${saved.id}`));
    }

    // 连线校验
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'ghost' },
        ],
      },
      '连线「l2」的终点节点不存在',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'a' },
          { id: 'l3', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '连线不能连接节点自身',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l3', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '存在重复连线',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
          { id: 'l3', sourceNodeId: 'e', targetNodeId: 'a' },
        ],
      },
      '结束节点不能有出线',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
          { id: 'l3', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '存在重复连线',
    );
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 's', targetNodeId: 'e' },
          { id: 'l3', sourceNodeId: 'a', targetNodeId: 'e' },
        ],
      },
      '开始节点必须有且仅有一条出线',
    );

    // 出线数量：审批节点可有多条普通出线（人工分支），但每条出线必须绑定按钮目录中的按钮
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a1', type: 'approval', name: '审批1', approver: { type: 'user', userIds: [approverId] } },
          { id: 'a2', type: 'approval', name: '审批2', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a1' },
          { id: 'l2', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'l3', sourceNodeId: 'a1', targetNodeId: 'a2' },
          { id: 'l4', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '审批节点「审批1」有多条出线时必须为每条出线绑定按钮目录中的按钮',
    );
    // 不可达节点（孤立节点）
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a', type: 'approval', name: '审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'orphan', type: 'approval', name: '孤立审批', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a' },
          { id: 'l2', sourceNodeId: 'a', targetNodeId: 'e' },
          { id: 'l3', sourceNodeId: 'orphan', targetNodeId: 'e' },
        ],
      },
      '存在从开始节点不可达的节点：孤立审批',
    );

    // 环路：开始 → 审批1 → 审批2 → 审批1（结束不可达）
    await expectInvalid(
      {
        nodes: [
          { id: 's', type: 'start', name: '开始' },
          { id: 'a1', type: 'approval', name: '审批1', approver: { type: 'user', userIds: [approverId] } },
          { id: 'a2', type: 'approval', name: '审批2', approver: { type: 'user', userIds: [approverId] } },
          { id: 'e', type: 'end', name: '结束' },
        ],
        edges: [
          { id: 'l1', sourceNodeId: 's', targetNodeId: 'a1' },
          { id: 'l2', sourceNodeId: 'a1', targetNodeId: 'a2' },
          { id: 'l3', sourceNodeId: 'a2', targetNodeId: 'a1' },
        ],
      },
      '存在从开始节点不可达的节点：结束',
    );
  });

  test('权限：流程设计接口需 flow-design 菜单权限，缺失返回 403', async () => {
    const form = await createForm();
    const noPermToken = await grantMenusToNewUser('noperm', []);

    const listDenied = await withAuth(app.httpRequest().get('/api/flows'), noPermToken);
    expect(listDenied.status).toBe(403);
    expect(listDenied.body.message).toContain('流程设计');
    expect((await withAuth(app.httpRequest().get('/api/flows/options'), noPermToken)).status).toBe(403);
    expect((await withAuth(app.httpRequest().get('/api/flows/1'), noPermToken)).status).toBe(403);
    const createDenied = await createFlow(
      { name: '请假审批', formId: form.id, definition: linearDefinition([approverId]) },
      noPermToken,
    );
    expect(createDenied.status).toBe(403);
    expect((await withAuth(app.httpRequest().put('/api/flows/1'), noPermToken).send({ name: 'x' })).status).toBe(403);
    expect((await withAuth(app.httpRequest().delete('/api/flows/1'), noPermToken)).status).toBe(403);
    expect(
      (await withAuth(app.httpRequest().post('/api/flows/batch-delete'), noPermToken).send({ ids: [1] })).status,
    ).toBe(403);

    const designerToken = await grantMenusToNewUser('designer', ['flow-design']);
    expect((await withAuth(app.httpRequest().get('/api/flows'), designerToken)).status).toBe(200);
    const createdByDesigner = await createFlow(
      { name: '设计师流程', formId: form.id, definition: linearDefinition([approverId]) },
      designerToken,
    );
    expect(createdByDesigner.status).toBe(200);
  });

  describe('流程列表分页搜索、数据源筛选与批量删除', () => {
    test('未传分页参数按默认分页返回 { list, total, page, pageSize }；page/pageSize 切片', async () => {
      expect(await listFlowsPage('')).toEqual({ list: [], total: 0, page: 1, pageSize: 20 });

      const form = await createForm('流程表单');
      for (let index = 1; index <= 11; index += 1) {
        const res = await createFlow({
          name: `批量流程${String(index).padStart(2, '0')}`,
          formId: form.id,
          definition: linearDefinition([approverId]),
        });
        expect(res.status).toBe(200);
      }
      const all = await listFlowsPage();
      expect(all.total).toBe(11);
      const first = await listFlowsPage('?page=1&pageSize=10');
      expect(first).toMatchObject({ total: 11, page: 1, pageSize: 10 });
      expect(first.list.map((flow) => flow.id)).toEqual(all.list.slice(0, 10).map((flow) => flow.id));
      const second = await listFlowsPage('?page=2&pageSize=10');
      expect(second).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(second.list.map((flow) => flow.name)).toEqual(['批量流程11']);
      expect(await listFlowsPage('?page=5&pageSize=10')).toMatchObject({ total: 11, page: 5, pageSize: 10, list: [] });
      for (const size of [10, 20, 50, 100]) {
        expect((await listFlowsPage(`?pageSize=${size}`)).pageSize).toBe(size);
      }
    });

    test('数据源筛选（formId）与名称搜索、分页组合；非法参数返回 400', async () => {
      const formA = await createForm('请假表单');
      const formB = await createForm('报销表单');
      const flowsA: FlowItemBody[] = [];
      for (let index = 1; index <= 11; index += 1) {
        const res = await createFlow({
          name: `请假流程${String(index).padStart(2, '0')}`,
          formId: formA.id,
          definition: linearDefinition([approverId]),
        });
        expect(res.status).toBe(200);
        flowsA.push(res.body.data as FlowItemBody);
      }
      const flowB1 = (
        await createFlow({ name: '报销流程', formId: formB.id, definition: linearDefinition([approverId]) })
      ).body.data as FlowItemBody;
      const flowB2 = (
        await createFlow({ name: '报销加急流程', formId: formB.id, definition: linearDefinition([approverId]) })
      ).body.data as FlowItemBody;

      // 仅按数据源筛选
      const filteredB = await listFlowsPage(`?formId=${formB.id}`);
      expect(filteredB.total).toBe(2);
      expect(filteredB.list.map((flow) => flow.id)).toEqual([flowB1.id, flowB2.id]);

      // 数据源 + 名称关键字组合
      const combined = await listFlowsPage(`?formId=${formB.id}&keyword=${encodeURIComponent('加急')}`);
      expect(combined.total).toBe(1);
      expect(combined.list.map((flow) => flow.id)).toEqual([flowB2.id]);

      // 数据源 + 分页组合
      const pagedA = await listFlowsPage(`?formId=${formA.id}&page=2&pageSize=10`);
      expect(pagedA).toMatchObject({ total: 11, page: 2, pageSize: 10 });
      expect(pagedA.list.map((flow) => flow.id)).toEqual([flowsA[10].id]);

      // 不存在的表单 id 返回空列表
      expect(await listFlowsPage('?formId=999999')).toMatchObject({ total: 0, list: [] });

      for (const query of ['?formId=abc', '?formId=0', '?formId=-1']) {
        const res = await withAuth(app.httpRequest().get(`/api/flows${query}`));
        expect(res.status, query).toBe(400);
        expect(res.body).toEqual({ code: 400, message: '数据源表单参数不正确', data: null });
      }
      for (const query of ['?pageSize=15', '?pageSize=0', '?page=0', '?page=abc']) {
        const res = await withAuth(app.httpRequest().get(`/api/flows${query}`));
        expect(res.status, query).toBe(400);
      }
    });

    test('批量删除流程：整批软删，返回 data: null；列表与详情不再可见', async () => {
      const form = await createForm();
      const first = (
        await createFlow({ name: '待删流程一', formId: form.id, definition: linearDefinition([approverId]) })
      ).body.data as FlowItemBody;
      const second = (
        await createFlow({ name: '待删流程二', formId: form.id, definition: linearDefinition([approverId]) })
      ).body.data as FlowItemBody;

      const res = await batchDeleteFlows([first.id, second.id]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ code: 0, message: 'ok', data: null });

      expect((await listFlowsPage('')).list).toEqual([]);
      expect((await withAuth(app.httpRequest().get(`/api/flows/${first.id}`))).status).toBe(404);
      expect((await withAuth(app.httpRequest().get(`/api/flows/${second.id}`))).status).toBe(404);
    });

    test('整批原子：包含不存在或已软删的流程时整批失败并指出具体 ID，其他流程不被删除', async () => {
      const form = await createForm();
      const active = (
        await createFlow({ name: '保留流程', formId: form.id, definition: linearDefinition([approverId]) })
      ).body.data as FlowItemBody;
      const removed = (
        await createFlow({ name: '已删流程', formId: form.id, definition: linearDefinition([approverId]) })
      ).body.data as FlowItemBody;
      expect((await withAuth(app.httpRequest().delete(`/api/flows/${removed.id}`))).status).toBe(200);

      const missing = await batchDeleteFlows([active.id, 999999]);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ code: 404, message: '流程不存在（ID：999999）', data: null });

      const deleted = await batchDeleteFlows([active.id, removed.id]);
      expect(deleted.status).toBe(404);
      expect(deleted.body).toEqual({ code: 404, message: `流程不存在（ID：${removed.id}）`, data: null });

      expect((await listFlowsPage('')).list.map((flow) => flow.id)).toEqual([active.id]);
    });

    test('ids 入参校验：空数组/非数组返回 400，非法元素返回 400', async () => {
      for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: null }]) {
        const res = await withAuth(app.httpRequest().post('/api/flows/batch-delete')).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message, JSON.stringify(body)).toBe('请选择要删除的记录');
      }
      for (const ids of [[0], [-1], [1.5], ['abc'], [null]]) {
        const res = await withAuth(app.httpRequest().post('/api/flows/batch-delete')).send({ ids });
        expect(res.status, JSON.stringify(ids)).toBe(400);
        expect(res.body.message, JSON.stringify(ids)).toBe('删除项格式不正确');
      }
    });
  });
});
