import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures, type FlowInstanceBody } from './fixtures.ts';

interface DetailBody {
  instance: FlowInstanceBody;
  /** 当前审批节点是否启用审批备注（无当前审批节点时为 false） */
  commentEnabled: boolean;
  history: Array<{ action: string; comment: string | null }>;
  tasks: Array<{ status: string; comment: string | null }>;
}

interface SavedNodeBody {
  id: string;
  type: string;
  commentEnabled?: boolean;
}

/** v3 单审批节点流程；commentEnabled 为 undefined 时不写入该字段（模拟旧定义） */
function definitionWithComment(
  approverUserIds: number[],
  commentEnabled?: unknown,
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
  if (commentEnabled !== undefined) {
    node.commentEnabled = commentEnabled;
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

describe('审批备注：节点级开关与备注落库（Seam A）', () => {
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
  async function setupRunningInstance(commentEnabled?: unknown) {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');
    await fx.grantMenus(approver.id, ['flow-center']);
    const flow = await fx.createFlow({
      name: '备注审批',
      formId: form.id,
      definition: definitionWithComment([approver.id], commentEnabled),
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

  test('开关 schema：缺省关、显式开/关原样保存、非法值 400', async () => {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');

    // 缺省（未传字段）→ 规范化为关
    const defaulted = await fx.createFlow({
      name: '缺省备注开关',
      formId: form.id,
      definition: definitionWithComment([approver.id]),
    });
    const defaultNode = defaulted.definition.nodes.find((node) => node.id === 'approve_1') as SavedNodeBody;
    expect(defaultNode.commentEnabled).toBe(false);

    // 显式 true / false 原样保存
    for (const value of [true, false]) {
      const saved = await fx.createFlow({
        name: `备注开关-${String(value)}`,
        formId: form.id,
        definition: definitionWithComment([approver.id], value),
      });
      const node = saved.definition.nodes.find((item) => item.id === 'approve_1') as SavedNodeBody;
      expect(node.commentEnabled).toBe(value);
    }

    // 非法值（非布尔）→ 400
    for (const invalid of ['yes', 1, 0, 'true', {}]) {
      const res = await fx.post('/api/flows', {
        name: `非法备注开关-${String(invalid)}`,
        formId: form.id,
        definition: definitionWithComment([approver.id], invalid),
      });
      expect(res.status, `commentEnabled=${String(invalid)}`).toBe(400);
      expect(res.body.message).toContain('审批备注开关不合法');
    }
  });

  test('开关开启：详情标记开启，审批流转携带审批备注落库（历史与任务）', async () => {
    const ctx = await setupRunningInstance(true);

    const runningDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body
      .data as DetailBody;
    expect(runningDetail.commentEnabled).toBe(true);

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

  test('开关开启但留空跳过：流转不携带审批备注（comment 为 null）', async () => {
    const ctx = await setupRunningInstance(true);

    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken, comment: '   ' });
    expect(approved.status).toBe(200);

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(detail.history[0].comment).toBeNull();
    expect(detail.tasks[0].comment).toBeNull();
  });

  test('开关关闭（缺省）：详情标记关闭，流转不携带审批备注', async () => {
    const ctx = await setupRunningInstance();

    const runningDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body
      .data as DetailBody;
    expect(runningDetail.commentEnabled).toBe(false);

    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken });
    expect(approved.status).toBe(200);

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(detail.history[0].comment).toBeNull();
    expect(detail.tasks[0].comment).toBeNull();
  });

  test('旧定义/在途快照兼容：实例快照缺 commentEnabled 字段时按关处理', async () => {
    const ctx = await setupRunningInstance(true);
    // 模拟开关上线前发起的在途实例：快照节点无 commentEnabled 字段
    await executeSql('UPDATE flow_instance SET definition = JSON_REMOVE(definition, ?) WHERE id = ?', [
      '$.nodes[1].commentEnabled',
      ctx.instance.id,
    ]);

    const detail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.approverToken)).body
      .data as DetailBody;
    expect(detail.commentEnabled).toBe(false);

    // 仍可正常流转（不携带备注）
    const approved = await fx.approve(ctx.taskId, { token: ctx.approverToken });
    expect(approved.status).toBe(200);
    const after = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(after.history[0].comment).toBeNull();
  });
});
