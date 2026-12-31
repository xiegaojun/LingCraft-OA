import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowDefinitionBody,
  type FlowDetailBody,
  type FlowInstanceBody,
  type FlowRoundBody,
  type FlowTodoItemBody,
} from './fixtures.ts';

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

interface RoundSetup {
  formId: number;
  recordId: number;
  instanceId: number;
  users: Record<string, { id: number; token: string }>;
  todo: (key: string) => Promise<FlowTodoItemBody[]>;
  approve: (key: string, edgeId: string, comment?: string) => Promise<void>;
  reject: (key: string, edgeId: string, comment?: string) => Promise<void>;
  detail: () => Promise<FlowDetailBody>;
}

/** 开始 → 审批1(u1) → 审批2(u2,u3 或签) → 审批3(u4,u5 会签) → 结束；审批2 可退回审批1，审批3 可退回审批2 */
function roundDefinition(userIds: { u1: number; u2: number; u3: number; u4: number; u5: number }): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '审批1',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: [userIds.u1] },
        multiMode: 'or',
      },
      {
        id: 'approve_2',
        type: 'approval',
        name: '审批2',
        x: 540,
        y: 160,
        approver: { type: 'user', userIds: [userIds.u2, userIds.u3] },
        multiMode: 'or',
      },
      {
        id: 'approve_3',
        type: 'approval',
        name: '审批3',
        x: 760,
        y: 160,
        approver: { type: 'user', userIds: [userIds.u4, userIds.u5] },
        multiMode: 'and',
      },
      { id: 'end', type: 'end', name: '结束', x: 980, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
      { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'approve_1', button: { name: '退回' } },
      { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'approve_3', button: { name: '同意' } },
      { id: 'e5', sourceNodeId: 'approve_3', targetNodeId: 'approve_2', button: { name: '退回' } },
      { id: 'e6', sourceNodeId: 'approve_3', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

async function setupRoundFlow(): Promise<RoundSetup> {
  const form = await fx.createForm();
  const keys = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'] as const;
  const created: Record<string, { id: number; token: string }> = {};
  for (const key of keys) {
    const user = await fx.createUser(`round_${key}`);
    await fx.grantMenus(user.id, ['flow-center']);
    created[key] = { id: user.id, token: await fx.login(`round_${key}`) };
  }
  const flow = await fx.createFlow({
    name: '轮次测试流程',
    formId: form.id,
    definition: roundDefinition({
      u1: created.u1.id,
      u2: created.u2.id,
      u3: created.u3.id,
      u4: created.u4.id,
      u5: created.u5.id,
    }),
  });
  const record = await fx.createRecord(form.id, { reason: '年假', days: 3 });
  const submitted = await fx.submit(form.id, record.id, { flowId: flow.id });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  const instance = submitted.body.data.instance as FlowInstanceBody;
  const todo = async (key: string): Promise<FlowTodoItemBody[]> => {
    const res = await fx.flowCenterGet('/todo', created[key].token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.list as FlowTodoItemBody[];
  };
  const taskOf = async (key: string): Promise<FlowTodoItemBody> => {
    const list = await todo(key);
    const item = list.find((row) => row.instanceId === instance.id);
    expect(item, `${key} 的待办`).toBeTruthy();
    return item!;
  };
  const approve = async (key: string, edgeId: string, comment?: string): Promise<void> => {
    const task = await taskOf(key);
    const res = await fx.approve(task.taskId, { token: created[key].token, edgeId, comment });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const reject = async (key: string, edgeId: string, comment?: string): Promise<void> => {
    const task = await taskOf(key);
    const res = await fx.reject(task.taskId, { token: created[key].token, edgeId, comment });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const detail = async (): Promise<FlowDetailBody> => {
    const res = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.detail as FlowDetailBody;
  };
  return {
    formId: form.id,
    recordId: record.id,
    instanceId: instance.id,
    users: created,
    todo,
    approve,
    reject,
    detail,
  };
}

/**
 * 走完截图同款场景：
 * 审批1 同意 → 审批2 第 1 轮 u2 退回（u3 自动取消）→ 审批1 第 2 轮同意
 * → 审批2 第 2 轮 u2 转交 u6 后 u3 同意 → 审批3 第 1 轮 u4 同意、u5 退回
 * → 当前停在审批2 第 3 轮（u2、u3 待处理）。
 */
async function runMultiRoundScenario(s: RoundSetup): Promise<void> {
  // 审批1 第 1 轮同意 → 审批2 第 1 轮（u2、u3 待办）
  await s.approve('u1', 'e2');
  // 审批2 第 1 轮：u2 退回至审批1，u3 自动取消（留在第 1 轮）
  await s.reject('u2', 'e3');
  // 审批1 第 2 轮同意 → 审批2 第 2 轮
  await s.approve('u1', 'e2');
  // 审批2 第 2 轮：u2 转交给 u6（同轮不增轮次），u3 同意后流转审批3
  const secondRound = (await s.todo('u2')).find(
    (item) => item.instanceId === s.instanceId && item.nodeId === 'approve_2',
  );
  expect(secondRound).toBeTruthy();
  const transferred = await fx.transfer(secondRound!.taskId, {
    token: s.users.u2.token,
    targetUserId: s.users.u6.id,
    comment: '请代为审批',
  });
  expect(transferred.status, JSON.stringify(transferred.body)).toBe(200);
  await s.approve('u3', 'e4');
  // 审批3 第 1 轮（会签）：u4 同意、u5 退回至审批2 第 3 轮
  await s.approve('u4', 'e6');
  await s.reject('u5', 'e5');
}

function roundOf(rounds: FlowRoundBody[], nodeId: string, round: number): FlowRoundBody {
  const found = rounds.find((item) => item.nodeId === nodeId && item.round === round);
  expect(found, `轮次 ${nodeId}#${round}`).toBeTruthy();
  return found!;
}

describe('审批轮次：持久化、详情轮次与轮次聚合（Seam A）', () => {
  test('轮次写入：每批待办取节点最大轮次 + 1，转交与或签自动取消留同轮，历史与聚合按节点 + 轮次归属', async () => {
    const s = await setupRoundFlow();
    // 提交后：审批1 第 1 轮
    const initial = await s.detail();
    expect(initial.tasks).toHaveLength(1);
    expect(initial.tasks[0]).toMatchObject({ nodeId: 'approve_1', round: 1, status: 'pending' });
    expect(initial.rounds).toHaveLength(1);
    expect(initial.rounds[0]).toMatchObject({
      nodeId: 'approve_1',
      round: 1,
      nodeName: '审批1',
      multiMode: 'or',
      isReturn: false,
      endedAt: null,
    });
    expect(initial.rounds[0].members.map((item) => [item.assigneeId, item.status])).toEqual([
      [s.users.u1.id, 'pending'],
    ]);

    await runMultiRoundScenario(s);

    const detail = await s.detail();
    expect(detail.instance.status).toBe('running');
    expect(detail.instance.currentNodeId).toBe('approve_2');

    // 详情任务带轮次：审批2 第 1 轮（u2 已退回、u3 未处理）、第 2 轮（u2 已转交、u3 已同意、u6 未处理）、第 3 轮（u2、u3 待处理）
    const tasks = detail.tasks.map((item) => ({
      nodeId: item.nodeId,
      round: item.round,
      assigneeId: item.assigneeId,
      status: item.status,
    }));
    expect(tasks).toEqual([
      { nodeId: 'approve_1', round: 1, assigneeId: s.users.u1.id, status: 'approved' },
      { nodeId: 'approve_2', round: 1, assigneeId: s.users.u2.id, status: 'rejected' },
      { nodeId: 'approve_2', round: 1, assigneeId: s.users.u3.id, status: 'cancelled' },
      { nodeId: 'approve_1', round: 2, assigneeId: s.users.u1.id, status: 'approved' },
      { nodeId: 'approve_2', round: 2, assigneeId: s.users.u2.id, status: 'transferred' },
      { nodeId: 'approve_2', round: 2, assigneeId: s.users.u3.id, status: 'approved' },
      { nodeId: 'approve_2', round: 2, assigneeId: s.users.u6.id, status: 'cancelled' },
      { nodeId: 'approve_3', round: 1, assigneeId: s.users.u4.id, status: 'approved' },
      { nodeId: 'approve_3', round: 1, assigneeId: s.users.u5.id, status: 'rejected' },
      { nodeId: 'approve_2', round: 3, assigneeId: s.users.u2.id, status: 'pending' },
      { nodeId: 'approve_2', round: 3, assigneeId: s.users.u3.id, status: 'pending' },
    ]);
    // 任务轮次已持久化（非仅读侧推导）
    const persistedTaskRounds = await queryRows<{ node_id: string; round: number | null; status: string }>(
      'SELECT node_id, round, status FROM flow_task WHERE instance_id = ? ORDER BY id ASC',
      [s.instanceId],
    );
    expect(persistedTaskRounds.map((row) => [row.node_id, Number(row.round), row.status])).toEqual(
      tasks.map((item) => [item.nodeId, item.round, item.status]),
    );

    // 历史记录带轮次：同一节点同轮的动作共享轮次（转交与同意同属审批2 第 2 轮）
    const history = detail.history.map((item) => ({
      nodeId: item.nodeId,
      round: item.round,
      action: item.action,
      operatorId: item.operatorId,
      targetNodeId: item.targetNodeId,
      targetNodeName: item.targetNodeName,
    }));
    expect(history).toEqual([
      {
        nodeId: 'approve_1',
        round: 1,
        action: 'approve',
        operatorId: s.users.u1.id,
        targetNodeId: null,
        targetNodeName: null,
      },
      {
        nodeId: 'approve_2',
        round: 1,
        action: 'reject',
        operatorId: s.users.u2.id,
        targetNodeId: 'approve_1',
        targetNodeName: '审批1',
      },
      {
        nodeId: 'approve_1',
        round: 2,
        action: 'approve',
        operatorId: s.users.u1.id,
        targetNodeId: null,
        targetNodeName: null,
      },
      {
        nodeId: 'approve_2',
        round: 2,
        action: 'transfer',
        operatorId: s.users.u2.id,
        targetNodeId: null,
        targetNodeName: null,
      },
      {
        nodeId: 'approve_2',
        round: 2,
        action: 'approve',
        operatorId: s.users.u3.id,
        targetNodeId: null,
        targetNodeName: null,
      },
      {
        nodeId: 'approve_3',
        round: 1,
        action: 'approve',
        operatorId: s.users.u4.id,
        targetNodeId: null,
        targetNodeName: null,
      },
      {
        nodeId: 'approve_3',
        round: 1,
        action: 'reject',
        operatorId: s.users.u5.id,
        targetNodeId: 'approve_2',
        targetNodeName: '审批2',
      },
    ]);
    const persistedRecordRounds = await queryRows<{ node_id: string; round: number | null; action: string }>(
      'SELECT node_id, round, action FROM flow_approval_record WHERE instance_id = ? ORDER BY id ASC',
      [s.instanceId],
    );
    expect(persistedRecordRounds.map((row) => [row.node_id, Number(row.round), row.action])).toEqual(
      history.map((item) => [item.nodeId, item.round, item.action]),
    );

    // 轮次聚合视图：审批2 共 3 轮、审批1 共 2 轮、审批3 共 1 轮；仅当前轮（审批2#3）endedAt 为 null
    expect(detail.rounds.map((item) => `${item.nodeId}#${item.round}`).sort()).toEqual(
      ['approve_1#1', 'approve_1#2', 'approve_2#1', 'approve_2#2', 'approve_2#3', 'approve_3#1'].sort(),
    );
    const r1 = roundOf(detail.rounds, 'approve_2', 1);
    expect(r1).toMatchObject({ nodeName: '审批2', multiMode: 'or', isReturn: true, targetNodeId: 'approve_1' });
    expect(r1.targetNodeName).toBe('审批1');
    expect(r1.members.map((item) => [item.assigneeId, item.status])).toEqual([
      [s.users.u2.id, 'rejected'],
      [s.users.u3.id, 'cancelled'],
    ]);
    expect(r1.records.map((item) => [item.action, item.buttonLabel])).toEqual([['reject', '退回']]);
    expect(r1.startedAt).toBeTruthy();
    expect(r1.endedAt).toBeTruthy();

    const r2 = roundOf(detail.rounds, 'approve_2', 2);
    expect(r2).toMatchObject({ isReturn: false, targetNodeId: null, targetNodeName: null });
    expect(r2.members.map((item) => [item.assigneeId, item.status])).toEqual([
      [s.users.u2.id, 'transferred'],
      [s.users.u3.id, 'approved'],
      [s.users.u6.id, 'cancelled'],
    ]);
    expect(r2.records.map((item) => [item.action, item.operatorId, item.targetUserId])).toEqual([
      ['transfer', s.users.u2.id, s.users.u6.id],
      ['approve', s.users.u3.id, null],
    ]);
    expect(r2.endedAt).toBeTruthy();

    const r3 = roundOf(detail.rounds, 'approve_2', 3);
    expect(r3.members.map((item) => [item.assigneeId, item.status])).toEqual([
      [s.users.u2.id, 'pending'],
      [s.users.u3.id, 'pending'],
    ]);
    expect(r3.records).toEqual([]);
    expect(r3.endedAt).toBeNull();
    expect(r3.startedAt).toBeTruthy();

    const approve3Round = roundOf(detail.rounds, 'approve_3', 1);
    expect(approve3Round).toMatchObject({
      nodeName: '审批3',
      multiMode: 'and',
      isReturn: true,
      targetNodeId: 'approve_2',
      targetNodeName: '审批2',
    });
    expect(approve3Round.members.map((item) => [item.assigneeId, item.status])).toEqual([
      [s.users.u4.id, 'approved'],
      [s.users.u5.id, 'rejected'],
    ]);
    expect(approve3Round.records.map((item) => item.action)).toEqual(['approve', 'reject']);
    expect(approve3Round.endedAt).toBeTruthy();

    const approve1Round2 = roundOf(detail.rounds, 'approve_1', 2);
    expect(approve1Round2.members.map((item) => [item.assigneeId, item.status])).toEqual([[s.users.u1.id, 'approved']]);
    expect(detail.rounds.filter((item) => item.endedAt === null)).toHaveLength(1);
  });

  test('旧实例推导：任务与历史无 round 时按路由与任务顺序回放，轮次与聚合结果一致且不报错', async () => {
    const s = await setupRoundFlow();
    await runMultiRoundScenario(s);
    const before = await s.detail();

    // 模拟迁移前的旧实例：清空任务与历史的 round 列
    await executeSql('UPDATE flow_task SET round = NULL WHERE instance_id = ?', [s.instanceId]);
    await executeSql('UPDATE flow_approval_record SET round = NULL WHERE instance_id = ?', [s.instanceId]);
    const cleared = await queryRows<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM flow_task WHERE instance_id = ? AND round IS NOT NULL',
      [s.instanceId],
    );
    expect(Number(cleared[0].cnt)).toBe(0);

    const after = await s.detail();
    expect(after.tasks.map((item) => [item.id, item.round])).toEqual(before.tasks.map((item) => [item.id, item.round]));
    expect(after.history.map((item) => [item.id, item.round])).toEqual(
      before.history.map((item) => [item.id, item.round]),
    );
    const summarizeRounds = (rounds: FlowRoundBody[]) =>
      rounds.map((item) => ({
        nodeId: item.nodeId,
        round: item.round,
        nodeName: item.nodeName,
        multiMode: item.multiMode,
        isReturn: item.isReturn,
        targetNodeId: item.targetNodeId,
        targetNodeName: item.targetNodeName,
        members: item.members.map((member) => [member.assigneeId, member.status]),
        records: item.records.map((record) => [record.action, record.operatorId, record.targetUserId]),
        active: item.endedAt === null,
      }));
    expect(summarizeRounds(after.rounds)).toEqual(summarizeRounds(before.rounds));
  });

  test('旧实例（round 为 NULL）升级后再次到达曾到达节点：新待办写推导最大轮次 + 1（第 2 轮），不与第 1 轮合并', async () => {
    const s = await setupRoundFlow();
    // 审批1 第 1 轮同意 → 审批2 第 1 轮（u2、u3 待办）
    await s.approve('u1', 'e2');
    // 模拟升级前的旧实例：任务与历史 round 列均为 NULL
    await executeSql('UPDATE flow_task SET round = NULL WHERE instance_id = ?', [s.instanceId]);
    await executeSql('UPDATE flow_approval_record SET round = NULL WHERE instance_id = ?', [s.instanceId]);
    // 审批2 第 1 轮 u2 退回审批1 → 审批1 第 2 轮（旧任务 round=NULL 推导为第 1 轮，新任务应写第 2 轮）
    await s.reject('u2', 'e3');
    const persisted = await queryRows<{ node_id: string; round: number | null; status: string }>(
      'SELECT node_id, round, status FROM flow_task WHERE instance_id = ? ORDER BY id ASC',
      [s.instanceId],
    );
    expect(persisted.map((row) => [row.node_id, row.round === null ? null : Number(row.round), row.status])).toEqual([
      ['approve_1', null, 'approved'],
      ['approve_2', null, 'rejected'],
      ['approve_2', null, 'cancelled'],
      ['approve_1', 2, 'pending'],
    ]);
    const detail = await s.detail();
    expect(detail.tasks.map((item) => [item.nodeId, item.round, item.status])).toEqual([
      ['approve_1', 1, 'approved'],
      ['approve_2', 1, 'rejected'],
      ['approve_2', 1, 'cancelled'],
      ['approve_1', 2, 'pending'],
    ]);
    // 轮次聚合：审批1 第 1 轮（已同意）与第 2 轮（当前进行中，仅 1 人待处理）分开
    expect(detail.rounds.map((item) => `${item.nodeId}#${item.round}`).sort()).toEqual(
      ['approve_1#1', 'approve_1#2', 'approve_2#1'].sort(),
    );
    const first = roundOf(detail.rounds, 'approve_1', 1);
    expect(first.endedAt).toBeTruthy();
    expect(first.members.map((item) => [item.assigneeId, item.status])).toEqual([[s.users.u1.id, 'approved']]);
    const active = roundOf(detail.rounds, 'approve_1', 2);
    expect(active.endedAt).toBeNull();
    expect(active.members.map((item) => [item.assigneeId, item.status])).toEqual([[s.users.u1.id, 'pending']]);
    expect(active.records).toEqual([]);
  });

  test('撤回记录归属当前轮：发起人撤回时待办取消留在同轮，无 round 时同样可推导', async () => {
    const form = await fx.createForm();
    const u1 = await fx.createUser('round_u1');
    const u2 = await fx.createUser('round_u2');
    const flow = await fx.createFlow({
      name: '撤回轮次流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '审批1',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [u1.id, u2.id] },
            multiMode: 'or',
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    });
    const record = await fx.createRecord(form.id, { reason: '年假', days: 3 });
    const submitted = await fx.submit(form.id, record.id, { flowId: flow.id });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instanceId = Number((submitted.body.data.instance as FlowInstanceBody).id);
    const withdrawn = await fx.withdraw(instanceId, { comment: '不需要审批了' });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);

    const readDetail = async (): Promise<FlowDetailBody> => {
      const res = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data.detail as FlowDetailBody;
    };
    const before = await readDetail();
    expect(before.tasks.map((item) => [item.assigneeId, item.status, item.round])).toEqual([
      [u1.id, 'cancelled', 1],
      [u2.id, 'cancelled', 1],
    ]);
    expect(before.history).toHaveLength(1);
    expect(before.history[0]).toMatchObject({ action: 'withdraw', nodeId: 'approve_1', round: 1 });
    expect(before.rounds).toHaveLength(1);
    expect(before.rounds[0]).toMatchObject({ nodeId: 'approve_1', round: 1, isReturn: false });
    expect(before.rounds[0].members.map((item) => item.status)).toEqual(['cancelled', 'cancelled']);
    expect(before.rounds[0].records.map((item) => item.action)).toEqual(['withdraw']);
    expect(before.rounds[0].endedAt).toBeTruthy();

    // 清空 round 后仍可推导出撤回记录与取消任务同属第 1 轮
    await executeSql('UPDATE flow_task SET round = NULL WHERE instance_id = ?', [instanceId]);
    await executeSql('UPDATE flow_approval_record SET round = NULL WHERE instance_id = ?', [instanceId]);
    const after = await readDetail();
    expect(after.tasks.map((item) => item.round)).toEqual([1, 1]);
    expect(after.history.map((item) => item.round)).toEqual([1]);
    expect(after.rounds.map((item) => `${item.nodeId}#${item.round}`)).toEqual(['approve_1#1']);
  });
});
