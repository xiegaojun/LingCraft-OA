import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures, type FlowInstanceBody } from './fixtures.ts';

interface DetailBody {
  instance: FlowInstanceBody;
  /** 当前审批动作是否启用审批备注（v3 由出线按钮聚合；无当前审批节点时为 false） */
  commentEnabled: boolean;
  actionButtons: Array<{ edgeId: string; commentEnabled: boolean }>;
  history: Array<{ action: string; comment: string | null }>;
  tasks: Array<{ status: string; comment: string | null }>;
}

interface SavedEdgeBody {
  id: string;
  color?: string;
  button?: { name: string; commentEnabled?: boolean };
}

interface SavedNodeBody {
  id: string;
  type: string;
  commentEnabled?: boolean;
}

/** v3 单审批节点流程；buttonCommentEnabled 为 undefined 时不写入该字段（模拟旧定义） */
function definitionWithComment(
  approverUserIds: number[],
  options: {
    buttonCommentEnabled?: unknown;
    legacyNodeCommentEnabled?: unknown;
    edgeColor?: unknown;
  } = {},
): {
  version: number;
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
} {
  const node: Record<string, unknown> = {
    id: 'approve_1',
    type: 'approval',
    name: '部门审批',
    x: 320,
    y: 160,
    approver: { type: 'user', userIds: approverUserIds },
  };
  if (options.legacyNodeCommentEnabled !== undefined) {
    node.commentEnabled = options.legacyNodeCommentEnabled;
  }
  const button: Record<string, unknown> = { name: '同意' };
  if (options.buttonCommentEnabled !== undefined) {
    button.commentEnabled = options.buttonCommentEnabled;
  }
  const startEdge: Record<string, unknown> = { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' };
  const approveEdge: Record<string, unknown> = { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button };
  if (options.edgeColor !== undefined) {
    startEdge.color = options.edgeColor;
    approveEdge.color = options.edgeColor;
  }
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      node,
      { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
    ],
    edges: [startEdge, approveEdge],
  };
}

describe('审批备注：审批出线按钮级开关与备注落库（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let fx: ReturnType<typeof flowFixtures>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetFlowFixtures();
    fx = flowFixtures(app, adminToken);
  });

  /** 建表单 + 审批人 + 流程 + 记录并提交审批，返回待办任务与令牌 */
  async function setupRunningInstance(
    definition: ReturnType<typeof definitionWithComment>,
    existingApproverId?: number,
  ) {
    const form = await fx.createForm();
    const approver = existingApproverId
      ? ({ id: existingApproverId } as Awaited<ReturnType<typeof fx.createUser>>)
      : await fx.createUser('approver1');
    await fx.grantMenus(approver.id, ['flow-center']);
    const flow = await fx.createFlow({
      name: '备注审批',
      formId: form.id,
      definition,
    });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', days: 3 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const approverToken = await fx.login('approver1');
    const task = (await fx.flowCenterGet('/todo', approverToken)).body.data.list[0] as { taskId: number };
    return { form, flow, approver, applicant, record, instance, approverToken, taskId: task.taskId };
  }

  test('出线按钮开关 schema：缺省关、显式开/关原样保存、非法值 400；连线颜色 #RRGGBB 规范化与非法 400', async () => {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');

    // 缺省（未传字段）→ 规范化为关
    const defaulted = await fx.createFlow({
      name: '缺省备注开关',
      formId: form.id,
      definition: definitionWithComment([approver.id]),
    });
    const defaultEdge = defaulted.definition.edges.find((edge) => edge.id === 'e2') as SavedEdgeBody;
    expect(defaultEdge.button?.commentEnabled).toBe(false);

    // 显式 true / false 原样保存
    for (const value of [true, false]) {
      const saved = await fx.createFlow({
        name: `备注开关-${String(value)}`,
        formId: form.id,
        definition: definitionWithComment([approver.id], { buttonCommentEnabled: value }),
      });
      const edge = saved.definition.edges.find((item) => item.id === 'e2') as SavedEdgeBody;
      expect(edge.button?.commentEnabled).toBe(value);
    }

    // 非法值（非布尔）→ 400
    for (const invalid of ['yes', 1, 0, 'true', {}]) {
      const res = await fx.post('/api/flows', {
        name: `非法备注开关-${String(invalid)}`,
        formId: form.id,
        definition: definitionWithComment([approver.id], { buttonCommentEnabled: invalid }),
      });
      expect(res.status, `commentEnabled=${String(invalid)}`).toBe(400);
      expect(res.body.message).toContain('审批备注开关不合法');
    }

    // 连线颜色：合法 #RRGGBB 统一大写，非法拒绝
    const colored = await fx.createFlow({
      name: '连线颜色',
      formId: form.id,
      definition: definitionWithComment([approver.id], { edgeColor: '#3b82f6' }),
    });
    expect((colored.definition.edges[0] as SavedEdgeBody).color).toBe('#3B82F6');
    for (const invalid of ['blue', '#fff', '#GGGGGG', 'rgb(1,2,3)', 123]) {
      const res = await fx.post('/api/flows', {
        name: `非法连线颜色-${String(invalid)}`,
        formId: form.id,
        definition: definitionWithComment([approver.id], { edgeColor: invalid }),
      });
      expect(res.status, `color=${String(invalid)}`).toBe(400);
      expect(res.body.message).toContain('颜色格式不正确');
    }
  });

  test('存量迁移：旧节点级 commentEnabled 自动下发到该节点所有审批出线，输出定义不再保留节点级字段', async () => {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');
    const definition = definitionWithComment([approver.id], { legacyNodeCommentEnabled: true });
    // 增加第二条审批出线，验证迁移覆盖全部出线
    definition.edges.push({ id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回' } });
    const saved = await fx.createFlow({
      name: '存量备注迁移',
      formId: form.id,
      definition,
    });
    const node = saved.definition.nodes.find((item) => item.id === 'approve_1') as SavedNodeBody;
    expect(node.commentEnabled).toBeUndefined();
    for (const edgeId of ['e2', 'e3']) {
      const edge = saved.definition.edges.find((item) => item.id === edgeId) as SavedEdgeBody;
      expect(edge.button?.commentEnabled, edgeId).toBe(true);
    }
    // 旧定义中非法节点级开关仍拒绝
    const res = await fx.post('/api/flows', {
      name: '非法存量备注',
      formId: form.id,
      definition: definitionWithComment([approver.id], { legacyNodeCommentEnabled: 'yes' }),
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('审批备注开关不合法');
  });

  test('出线开关开启：详情标记开启，审批流转携带审批备注落库（历史与任务）', async () => {
    const approver = await fx.createUser('approver1');
    const ctx = await setupRunningInstance(
      definitionWithComment([approver.id], { buttonCommentEnabled: true }),
      approver.id,
    );
    const runningDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body
      .data as DetailBody;
    expect(runningDetail.commentEnabled).toBe(true);
    expect(runningDetail.actionButtons[0].commentEnabled).toBe(true);

    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken, comment: '同意，材料齐全' });
    expect(approved.status).toBe(200);
    expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ action: 'approve', comment: '同意，材料齐全' });
    expect(detail.tasks[0]).toMatchObject({ status: 'approved', comment: '同意，材料齐全' });
    // 实例结束后无当前审批节点
    expect(detail.commentEnabled).toBe(false);
  });

  test('出线开关开启但留空跳过：流转不携带审批备注（comment 为 null）', async () => {
    const approver = await fx.createUser('approver1');
    const ctx = await setupRunningInstance(
      definitionWithComment([approver.id], { buttonCommentEnabled: true }),
      approver.id,
    );

    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken, comment: '   ' });
    expect(approved.status).toBe(200);

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(detail.history[0].comment).toBeNull();
    expect(detail.tasks[0].comment).toBeNull();
  });

  test('出线开关关闭（缺省）：详情标记关闭，流转不携带审批备注', async () => {
    const approver = await fx.createUser('approver1');
    const ctx = await setupRunningInstance(definitionWithComment([approver.id]), approver.id);

    const runningDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body
      .data as DetailBody;
    expect(runningDetail.commentEnabled).toBe(false);
    expect(runningDetail.actionButtons[0].commentEnabled).toBe(false);

    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken });
    expect(approved.status).toBe(200);

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(detail.history[0].comment).toBeNull();
    expect(detail.tasks[0].comment).toBeNull();
  });

  test('在途实例快照兼容：旧快照仅节点级 commentEnabled 时按开处理，缺字段按关处理', async () => {
    const approver = await fx.createUser('approver1');
    const ctx = await setupRunningInstance(
      definitionWithComment([approver.id], { legacyNodeCommentEnabled: true }),
      approver.id,
    );

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body.data as DetailBody;
    expect(detail.commentEnabled).toBe(true);
    expect(detail.actionButtons[0].commentEnabled).toBe(true);

    // 模拟开关上线前发起的在途实例：快照节点与出线按钮均无 commentEnabled 字段
    await executeSql(
      'UPDATE flow_instance SET definition = JSON_REMOVE(definition, ?), definition = JSON_REMOVE(definition, ?) WHERE id = ?',
      ['$.nodes[1].commentEnabled', '$.edges[1].button.commentEnabled', ctx.instance.id],
    );
    const legacyDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body
      .data as DetailBody;
    expect(legacyDetail.commentEnabled).toBe(false);
    expect(legacyDetail.actionButtons[0].commentEnabled).toBe(false);

    // 仍可正常流转（不携带备注）
    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken });
    expect(approved.status).toBe(200);
    const after = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(after.history[0].comment).toBeNull();
  });
});
