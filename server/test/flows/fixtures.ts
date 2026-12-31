import { expect } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs } from '../helpers/auth.ts';
import { executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

/** 含流程相关表在内的全部元数据表（其余表视为业务表，用例间清理） */
export const FLOW_METADATA_TABLES = new Set([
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

export interface FlowNodeBody {
  id: string;
  type: string;
  name: string;
  x: number;
  y: number;
  approver?: {
    type: string;
    userIds?: number[];
    roleIds?: number[];
    deptIds?: number[];
    initiatorField?: string;
  };
  recipients?: { type: string; userIds?: number[]; roleIds?: number[]; deptIds?: number[] };
  multiMode?: string;
}

export interface FlowConditionBody {
  logic: 'and' | 'or';
  /** value 对 isNull/notNull 可省略（无值运算符） */
  rules: Array<{ field: string; operator: string; value?: unknown }>;
}

export interface FlowEdgeBody {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** v3 出入线锚点方向（可选：top / right / bottom / left；缺省表示旧定义按就近锚点回退） */
  sourceAnchor?: string;
  targetAnchor?: string;
  /** v3 审批按钮配置：名称必填（节点内唯一）、图标可选 */
  button?: { name: string; icon?: string | null } | Record<string, unknown> | null;
  /** v3 连线抄送配置（可空，指定成员/角色/组织） */
  cc?: { type: string; userIds?: number[]; roleIds?: number[]; deptIds?: number[] } | null;
  /** 旧版 DSL（仅供旧定义拒绝/在途实例兼容用例）：条件 */
  condition?: FlowConditionBody | null;
  /** 旧版 DSL：连线类型 normal / return */
  type?: string;
}

export interface FlowDefinitionBody {
  version: number;
  nodes: FlowNodeBody[];
  edges: FlowEdgeBody[];
}

export interface FlowItemBody {
  id: number;
  name: string;
  formId: number;
  formName: string | null;
  definition: FlowDefinitionBody;
  /** 旧流程定义（非 v3 DSL）标记与重设计提示 */
  legacy?: boolean;
  legacyMessage?: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
}

export interface ButtonItemBody {
  id: number;
  menuId: number;
  name: string;
  code: string;
  icon?: string;
  category?: string;
}

export interface RoleItemBody {
  id: number;
  name: string;
}

export interface UserItemBody {
  id: number;
  username: string;
}

export interface DeptItemBody {
  id: number;
  name: string;
}

export interface FormItemBody {
  id: number;
  name: string;
}

export interface FormRecordItemBody {
  id: number;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

export interface FlowTodoItemBody {
  taskId: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
}

export interface FlowInstanceBody {
  id: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  status: string;
  currentNodeId: string | null;
  currentNodeName: string | null;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/** 动作能力字段（#105/#107/#108，Spec #102）：按当前登录用户计算；前端据此渲染按钮 */
export interface FlowActionCapabilitiesBody {
  withdrawInstance: boolean;
  /** 当前用户可「撤回审批」的任务 id 列表（仅详情返回；「我发起的」列表项恒为空数组） */
  withdrawApproveTaskIds: number[];
  /** 可撤回转交的任务 id 列表（#108；仅详情返回，无则为空数组） */
  transferRevokeTaskIds?: number[];
  /** 可退回转交人的任务 id 列表（#108；仅详情返回，无则为空数组） */
  transferReturnTaskIds?: number[];
}

/** 「我发起的」列表项：流程实例 + 当前用户可执行的流程动作能力 */
export interface FlowStartedItemBody extends FlowInstanceBody {
  capabilities: FlowActionCapabilitiesBody;
}

export interface FlowHistoryBody {
  id: number;
  nodeId: string;
  nodeName: string;
  round: number;
  operatorId: number;
  operatorName: string | null;
  action: string;
  comment: string | null;
  targetNodeId: string | null;
  targetNodeName: string | null;
  targetUserId: number | null;
  targetUserName: string | null;
  buttonId: number | null;
  buttonCode: string | null;
  buttonLabel: string | null;
  createdAt: string | null;
}

export interface RejectTargetBody {
  nodeId: string;
  nodeName: string;
}

export interface FlowTaskBody {
  id: number;
  nodeId: string;
  nodeName: string;
  round: number;
  assigneeId: number;
  assigneeName: string | null;
  status: string;
  comment: string | null;
  completedAt: string | null;
}

export interface FlowRoundMemberBody {
  taskId: number;
  assigneeId: number;
  assigneeName: string | null;
  status: string;
  comment: string | null;
  completedAt: string | null;
}

export interface FlowRoundRecordBody {
  id: number;
  operatorId: number;
  operatorName: string | null;
  action: string;
  comment: string | null;
  targetNodeId: string | null;
  targetNodeName: string | null;
  targetUserId: number | null;
  targetUserName: string | null;
  buttonLabel: string | null;
  createdAt: string | null;
}

export interface FlowRoundBody {
  nodeId: string;
  nodeName: string;
  round: number;
  multiMode: 'or' | 'and' | null;
  members: FlowRoundMemberBody[];
  records: FlowRoundRecordBody[];
  isReturn: boolean;
  targetNodeId: string | null;
  targetNodeName: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface FlowProgressBody {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  status: string;
}

export interface FlowCcItemBody {
  id: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
  createdAt: string | null;
}

export interface FlowDetailBody {
  instance: FlowInstanceBody;
  record: FormRecordItemBody;
  fields: Array<{ name: string; label: string; type: string }>;
  progress: FlowProgressBody[];
  history: FlowHistoryBody[];
  tasks: FlowTaskBody[];
  rounds: FlowRoundBody[];
  /** 当前节点驳回时可选的目标（默认目标在前；无退回线时仅含上一审批节点或开始节点） */
  rejectTargets: RejectTargetBody[];
  /** 当前节点审批按钮组（节点全部出线快照：名称/图标/目标） */
  actionButtons: Array<{
    edgeId: string;
    targetNodeId: string;
    targetNodeName: string;
    targetNodeType?: string;
    buttonId: number | null;
    code: string | null;
    name?: string;
    label: string;
    icon: string;
    visible: boolean;
  }>;
  /** 当前节点可点的退回按钮（仅旧版在途实例快照返回；v3 为 []） */
  rejectButtons: Array<{
    edgeId: string | null;
    targetNodeId: string;
    targetNodeName: string;
    buttonId: number | null;
    code: string;
    label: string;
    icon: string;
    visible: boolean;
  }>;
  /** 当前用户可执行的流程动作能力（发起人撤回等；服务端按当前登录用户计算） */
  capabilities: FlowActionCapabilitiesBody;
}

export interface ApiResponseBody {
  status: number;
  body: {
    code: number;
    message: string;
    data: any;
  };
}

export const DEFAULT_FORM_FIELDS = [
  { name: 'reason', label: '请假事由', type: 'input', required: true },
  { name: 'days', label: '天数', type: 'number' },
];

/** v3 单审批节点流程：开始 → 审批(name) → 结束（出线按钮「同意」） */
export function singleApprovalDefinition(userIds: number[], nodeName = '部门审批'): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: nodeName,
        x: 320,
        y: 160,
        approver: { type: 'user', userIds },
      },
      { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

/** v3 单审批节点流程（自定义审批人配置）：开始 → 审批(approver) → 结束 */
export function approverDefinition(
  approver: Record<string, unknown>,
  options: { nodeName?: string; multiMode?: string } = {},
): FlowDefinitionBody {
  const node: FlowNodeBody = {
    id: 'approve_1',
    type: 'approval',
    name: options.nodeName ?? '部门审批',
    x: 320,
    y: 160,
    approver: approver as FlowNodeBody['approver'],
  };
  if (options.multiMode !== undefined) {
    node.multiMode = options.multiMode;
  }
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      node,
      { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

/** v3 两审批节点流程：开始 → 部门审批(u1) → 总监审批(u2) → 结束 */
export function twoStepDefinition(user1: number, user2: number): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: [user1] },
      },
      {
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 540,
        y: 160,
        approver: { type: 'user', userIds: [user2] },
      },
      { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
      { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

/** v3 三审批节点流程：开始 → 部门审批(u1) → 总监审批(u2) → 总经理审批(u3) → 结束 */
export function threeStepDefinition(user1: number, user2: number, user3: number): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: [user1] },
      },
      {
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 540,
        y: 160,
        approver: { type: 'user', userIds: [user2] },
      },
      {
        id: 'approve_3',
        type: 'approval',
        name: '总经理审批',
        x: 760,
        y: 160,
        approver: { type: 'user', userIds: [user3] },
      },
      { id: 'end', type: 'end', name: '结束', x: 980, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
      { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'approve_3', button: { name: '同意' } },
      { id: 'e4', sourceNodeId: 'approve_3', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

/**
 * v3 两审批节点流程 + 普通出线表达退回：
 * 开始 → 部门审批(u1) → 总监审批(u2) → 结束；
 * - toApprove1：总监审批增加出线「退回部门」→ 部门审批（回到更早审批节点重新审批）；
 * - toStart：总监审批增加出线「驳回」→ 开始（退回发起人，实例已驳回）；
 * - fromFirstToStart：部门审批增加出线「退回发起人」→ 开始。
 */
export function twoStepWithBackEdgesDefinition(
  user1: number,
  user2: number,
  options: { toApprove1?: boolean; toStart?: boolean; fromFirstToStart?: boolean } = {},
): FlowDefinitionBody {
  const definition = twoStepDefinition(user1, user2);
  if (options.fromFirstToStart) {
    definition.edges.push({
      id: 'e_first_start',
      sourceNodeId: 'approve_1',
      targetNodeId: 'start',
      button: { name: '退回发起人' },
    });
  }
  if (options.toApprove1) {
    definition.edges.push({
      id: 'e_approve1',
      sourceNodeId: 'approve_2',
      targetNodeId: 'approve_1',
      button: { name: '退回部门' },
    });
  }
  if (options.toStart) {
    definition.edges.push({
      id: 'e_start',
      sourceNodeId: 'approve_2',
      targetNodeId: 'start',
      button: { name: '驳回' },
    });
  }
  return definition;
}

/** 旧版（DSL v1）两审批节点流程 + 退回线：用于旧定义拒绝保存与在途实例兼容用例 */
export function legacyTwoStepWithReturnDefinition(
  user1: number,
  user2: number,
  options: { toApprove1?: boolean; toStart?: boolean } = { toApprove1: true },
): FlowDefinitionBody {
  const edges: FlowEdgeBody[] = [
    { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
    { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2' },
    { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'end' },
  ];
  if (options.toApprove1) {
    edges.push({ id: 'r_approve1', sourceNodeId: 'approve_2', targetNodeId: 'approve_1', type: 'return' });
  }
  if (options.toStart) {
    edges.push({ id: 'r_start', sourceNodeId: 'approve_2', targetNodeId: 'start', type: 'return' });
  }
  return {
    version: 1,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: [user1] },
      },
      {
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 540,
        y: 160,
        approver: { type: 'user', userIds: [user2] },
      },
      { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
    ],
    edges,
  };
}

/** 旧版（DSL v1）含抄送节点流程：开始 → 审批(u1) → 抄送(cc) → 结束 */
export function legacyCcNodeDefinition(user1: number, ccUserIds: number[]): FlowDefinitionBody {
  return {
    version: 1,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: [user1] },
      },
      { id: 'cc_1', type: 'cc', name: '备案抄送', x: 540, y: 160, recipients: { type: 'user', userIds: ccUserIds } },
      { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cc_1' },
      { id: 'e3', sourceNodeId: 'cc_1', targetNodeId: 'end' },
    ],
  };
}

/** 清理除元数据表外的业务表及流程/表单数据（保留 14 个内置菜单、admin 与内置按钮定义/固定配置） */
export async function resetFlowFixtures(): Promise<void> {
  await resetRbacFixtures();
  const tables = await queryRows<Record<string, string>>('SHOW TABLES');
  for (const row of tables) {
    const name = String(Object.values(row)[0]);
    if (!FLOW_METADATA_TABLES.has(name)) {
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
}

/** Seam A 流程测试夹具：所有业务操作只走 /api/* HTTP 接口 */
export function flowFixtures(app: MockApplication, adminToken: string) {
  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function get(url: string, token = adminToken): Promise<ApiResponseBody> {
    return (await withAuth(app.httpRequest().get(url), token)) as unknown as ApiResponseBody;
  }

  async function post(url: string, body: object, token = adminToken): Promise<ApiResponseBody> {
    return (await withAuth(app.httpRequest().post(url), token).send(body)) as unknown as ApiResponseBody;
  }

  async function put(url: string, body: object, token = adminToken): Promise<ApiResponseBody> {
    return (await withAuth(app.httpRequest().put(url), token).send(body)) as unknown as ApiResponseBody;
  }

  async function del(url: string, token = adminToken): Promise<ApiResponseBody> {
    return (await withAuth(app.httpRequest().delete(url), token)) as unknown as ApiResponseBody;
  }

  async function createForm(name = '请假单', fields: unknown[] = DEFAULT_FORM_FIELDS): Promise<FormItemBody> {
    const res = await post('/api/forms', { name, fields });
    expect(res.status, `create form ${name}`).toBe(200);
    return res.body.data as FormItemBody;
  }

  async function createRole(
    name: string,
    payload: { menuIds?: number[]; buttonIds?: number[]; buttonConfigIds?: number[] } = {},
  ): Promise<RoleItemBody> {
    const res = await post('/api/roles', { name, ...payload });
    expect(res.status, `create role ${name}`).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function createUser(username: string, roleIds: number[] = []): Promise<UserItemBody> {
    const res = await post('/api/users', {
      username,
      name: username === 'approver1' ? '审批人一' : username === 'approver2' ? '审批人二' : username,
      password: `${username}-pass`,
      roleIds,
    });
    expect(res.status, `create user ${username}`).toBe(200);
    return res.body.data as UserItemBody;
  }

  async function createDept(
    name: string,
    options: { leaderId?: number | null; parentId?: number | null; sort?: number } = {},
  ): Promise<DeptItemBody> {
    const res = await post('/api/depts', {
      name,
      parentId: options.parentId ?? null,
      sort: options.sort ?? 0,
      leaderId: options.leaderId ?? null,
    });
    expect(res.status, `create dept ${name}`).toBe(200);
    return res.body.data as DeptItemBody;
  }

  async function updateUser(userId: number, payload: Record<string, unknown>): Promise<ApiResponseBody> {
    return put(`/api/users/${userId}`, payload);
  }

  async function login(username: string): Promise<string> {
    const { token } = await loginAs(app, username, `${username}-pass`);
    return token;
  }

  /** 创建用户并授予指定角色权限：menuCodes 为内置菜单 code，extraMenuIds 为自定义菜单 id */
  async function createUserWithAccess(
    username: string,
    options: { menuCodes?: string[]; menuIds?: number[]; buttonIds?: number[] } = {},
  ): Promise<{ id: number; token: string }> {
    const menusRes = await get('/api/menus?pageSize=100');
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    const menuIds = [
      ...(options.menuCodes ?? []).map((code) => {
        const menu = menus.find((item) => item.code === code);
        if (!menu) throw new Error(`builtin menu not found: ${code}`);
        return menu.id;
      }),
      ...(options.menuIds ?? []),
    ];
    const role = await createRole(`${username}-role`, { menuIds, buttonIds: options.buttonIds ?? [] });
    const user = await createUser(username, [role.id]);
    return { id: user.id, token: await login(username) };
  }

  /** 授予用户内置菜单权限（新建角色并整体替换用户角色） */
  async function grantMenus(userId: number, menuCodes: string[]): Promise<RoleItemBody> {
    const menusRes = await get('/api/menus?pageSize=100');
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    const menuIds = menuCodes.map((code) => {
      const menu = menus.find((item) => item.code === code);
      if (!menu) throw new Error(`builtin menu not found: ${code}`);
      return menu.id;
    });
    const role = await createRole(`grant-${userId}-${menuCodes.join('-')}`, { menuIds });
    const res = await put(`/api/users/${userId}`, { roleIds: [role.id] });
    expect(res.status, `grant menus to user ${userId}`).toBe(200);
    return role;
  }

  async function createFormMenu(formId: number, name = '请假申请'): Promise<MenuItemBody> {
    const created = await post('/api/menus', { name, icon: '📝', sort: 200, contentType: 'form', target: formId });
    expect(created.status, 'create form menu').toBe(200);
    const menu = created.body.data as MenuItemBody;
    return menu;
  }

  async function defaultButton(menuId: number, suffix: 'submit' | 'add' | 'edit' | 'delete'): Promise<ButtonItemBody> {
    const res = await get('/api/buttons/catalog');
    expect(res.status).toBe(200);
    const buttons = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
    const button = buttons.find((item) => item.code === `menu:${menuId}:${suffix}`);
    if (!button) throw new Error(`default button not found: menu:${menuId}:${suffix}`);
    return button;
  }

  async function createFlow(payload: Record<string, unknown>, token = adminToken): Promise<FlowItemBody> {
    const res = await post('/api/flows', payload, token);
    expect(res.status, `create flow ${String(payload.name)}`).toBe(200);
    return res.body.data as FlowItemBody;
  }

  async function createRecord(
    formId: number,
    data: Record<string, unknown>,
    options: { token?: string; menuId?: number } = {},
  ): Promise<FormRecordItemBody> {
    let req = withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), options.token ?? adminToken);
    if (options.menuId !== undefined) req = req.set('X-Menu-Id', String(options.menuId));
    const res = (await req.send(data)) as unknown as ApiResponseBody;
    expect(res.status, 'create record').toBe(200);
    return res.body.data as FormRecordItemBody;
  }

  /** 保存草稿（?draft=1：跳过必填校验，flow_status 保持 none） */
  async function createDraft(
    formId: number,
    data: Record<string, unknown>,
    options: { token?: string; menuId?: number } = {},
  ): Promise<FormRecordItemBody> {
    let req = withAuth(app.httpRequest().post(`/api/forms/${formId}/records?draft=1`), options.token ?? adminToken);
    if (options.menuId !== undefined) req = req.set('X-Menu-Id', String(options.menuId));
    const res = (await req.send(data)) as unknown as ApiResponseBody;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormRecordItemBody;
  }

  /** 工作台草稿页签删除草稿（DELETE /api/flow-center/drafts/:formId/:recordId） */
  async function deleteDraft(formId: number, recordId: number, token = adminToken): Promise<ApiResponseBody> {
    return del(`/api/flow-center/drafts/${formId}/${recordId}`, token);
  }

  async function updateRecord(
    formId: number,
    recordId: number,
    data: Record<string, unknown>,
    options: { token?: string; menuId?: number } = {},
  ): Promise<ApiResponseBody> {
    let req = withAuth(app.httpRequest().put(`/api/forms/${formId}/records/${recordId}`), options.token ?? adminToken);
    if (options.menuId !== undefined) req = req.set('X-Menu-Id', String(options.menuId));
    return (await req.send(data)) as unknown as ApiResponseBody;
  }

  async function deleteRecord(
    formId: number,
    recordId: number,
    options: { token?: string; menuId?: number } = {},
  ): Promise<ApiResponseBody> {
    let req = withAuth(
      app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`),
      options.token ?? adminToken,
    );
    if (options.menuId !== undefined) req = req.set('X-Menu-Id', String(options.menuId));
    return (await req) as unknown as ApiResponseBody;
  }

  async function getRecord(formId: number, recordId: number, token = adminToken): Promise<FormRecordItemBody> {
    const res = await get(`/api/forms/${formId}/records/${recordId}`, token);
    expect(res.status, 'get record').toBe(200);
    return res.body.data as FormRecordItemBody;
  }

  /** 提交审批：X-Menu-Id 由 menuId 指定（不传时不带请求头）；approverSelections 为发起人自选节点的选人结果 */
  async function submit(
    formId: number,
    recordId: number,
    options: {
      token?: string;
      menuId?: number;
      flowId?: number;
      approverSelections?: Record<string, number[]>;
    } = {},
  ): Promise<ApiResponseBody> {
    let req = withAuth(app.httpRequest().post('/api/flows/submit'), options.token ?? adminToken);
    if (options.menuId !== undefined) req = req.set('X-Menu-Id', String(options.menuId));
    const body: Record<string, unknown> = { formId, recordId };
    if (options.flowId !== undefined) body.flowId = options.flowId;
    if (options.approverSelections !== undefined) body.approverSelections = options.approverSelections;
    return (await req.send(body)) as unknown as ApiResponseBody;
  }

  async function approve(
    taskId: number,
    options: { token?: string; comment?: string | null; edgeId?: string | null } = {},
  ): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/tasks/${taskId}/approve`), token);
    const body: Record<string, unknown> = { comment: options.comment };
    if (options.edgeId !== undefined) body.edgeId = options.edgeId;
    return (await req.send(body)) as unknown as ApiResponseBody;
  }

  async function reject(
    taskId: number,
    options: { token?: string; comment?: string | null; targetNodeId?: string | null; edgeId?: string | null } = {},
  ): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/tasks/${taskId}/reject`), token);
    const body: Record<string, unknown> = { comment: options.comment };
    if (options.targetNodeId !== undefined) body.targetNodeId = options.targetNodeId;
    if (options.edgeId !== undefined) body.edgeId = options.edgeId;
    return (await req.send(body)) as unknown as ApiResponseBody;
  }

  /** 按钮目录（流程按钮：category = flow，含内置标准按钮与自定义按钮） */
  async function flowButtons(): Promise<ButtonItemBody[]> {
    const res = await get('/api/buttons/catalog');
    expect(res.status).toBe(200);
    const buttons = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
    return buttons.filter((button) => button.category === 'flow');
  }

  /** 新增旧目录自定义流程按钮（v3 起按钮目录无新增接口，旧数据兼容直接写库；用例结束由调用方清理） */
  async function createFlowButton(name: string, code: string, icon = 'Star'): Promise<ButtonItemBody> {
    const id = await insertLegacyButton({
      menuId: null,
      name,
      code,
      icon,
      category: 'flow',
      position: 'flowAction',
      visible: true,
      type: 'custom',
      sort: 500,
    });
    return { id, menuId: null as unknown as number, name, code, icon, category: 'flow' };
  }

  /** 清理测试创建的旧目录按钮（按钮管理写接口已移除，直接删除夹具行） */
  async function removeLegacyButton(id: number): Promise<void> {
    await executeSql('DELETE FROM sys_menu_button WHERE button_id = ?', [id]);
    await executeSql('DELETE FROM sys_button WHERE id = ? AND builtin = 0', [id]);
  }

  async function transfer(
    taskId: number,
    options: { token?: string; targetUserId?: number | null; comment?: string | null } = {},
  ): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/tasks/${taskId}/transfer`), token);
    return (await req.send({
      targetUserId: options.targetUserId,
      comment: options.comment,
    })) as unknown as ApiResponseBody;
  }

  async function withdraw(
    instanceId: number,
    options: { token?: string; comment?: string | null } = {},
  ): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/instances/${instanceId}/withdraw`), token);
    return (await req.send({ comment: options.comment })) as unknown as ApiResponseBody;
  }

  /** 撤回审批（#107）：审批人撤回本人已通过的审批任务（不弹审批备注） */
  async function withdrawApprove(taskId: number, options: { token?: string } = {}): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/tasks/${taskId}/withdraw-approve`), token);
    return (await req.send({})) as unknown as ApiResponseBody;
  }

  /** 撤回转交（#108）：被转交人未处理前转交人收回转交任务（taskId 为被转交人的待办任务 id） */
  async function revokeTransfer(
    taskId: number,
    options: { token?: string; comment?: string | null } = {},
  ): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/tasks/${taskId}/transfer-revoke`), token);
    return (await req.send({ comment: options.comment })) as unknown as ApiResponseBody;
  }

  /** 退回转交人（#108）：被转交人未处理前把转交任务退回给直接转交人（taskId 为被转交人的待办任务 id） */
  async function returnTransfer(
    taskId: number,
    options: { token?: string; comment?: string | null } = {},
  ): Promise<ApiResponseBody> {
    const token = options.token ?? adminToken;
    const req = withAuth(app.httpRequest().post(`/api/flow-center/tasks/${taskId}/transfer-return`), token);
    return (await req.send({ comment: options.comment })) as unknown as ApiResponseBody;
  }

  async function flowCenterGet(path: string, token = adminToken): Promise<ApiResponseBody> {
    return get(`/api/flow-center${path}`, token);
  }

  async function taskIdsFor(instanceId: number): Promise<number[]> {
    const rows = await queryRows<{ id: number }>('SELECT id FROM flow_task WHERE instance_id = ? ORDER BY id ASC', [
      instanceId,
    ]);
    return rows.map((row) => Number(row.id));
  }

  return {
    withAuth,
    get,
    post,
    put,
    del,
    createForm,
    createRole,
    createUser,
    createDept,
    updateUser,
    login,
    createUserWithAccess,
    grantMenus,
    createFormMenu,
    defaultButton,
    createFlow,
    flowButtons,
    createFlowButton,
    removeLegacyButton,
    createRecord,
    createDraft,
    deleteDraft,
    updateRecord,
    deleteRecord,
    getRecord,
    submit,
    approve,
    reject,
    transfer,
    withdraw,
    withdrawApprove,
    revokeTransfer,
    returnTransfer,
    flowCenterGet,
    taskIdsFor,
  };
}
