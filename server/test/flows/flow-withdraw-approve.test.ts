import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  singleApprovalDefinition,
  twoStepDefinition,
  type FlowDefinitionBody,
  type FlowDetailBody,
  type FlowInstanceBody,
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

interface WithdrawSetup {
  form: { id: number; name: string };
  record: { id: number };
  instance: FlowInstanceBody;
  u1: { id: number; token: string };
  u2: { id: number; token: string };
  u3: { id: number; token: string };
  applicant: { id: number; token: string };
  todo: (token: string) => Promise<FlowTodoItemBody[]>;
  detail: (token: string) => Promise<FlowDetailBody>;
  recordDetail: (token: string) => Promise<FlowDetailBody>;
}

/** 开始 → 审批1(u1) → 审批2(u2) → 结束；可按需改造定义（会签、退回线、多分支等） */
async function setupWithdrawFlow(
  options: {
    definition?: 'twoStep' | 'single';
    customize?: (
      definition: FlowDefinitionBody,
      users: { u1: { id: number }; u2: { id: number }; u3: { id: number } },
    ) => void;
  } = {},
): Promise<WithdrawSetup> {
  const form = await fx.createForm();
  const u1 = await fx.createUser('approver1');
  const u2 = await fx.createUser('approver2');
  const u3 = await fx.createUser('approver3');
  for (const user of [u1, u2, u3]) {
    await fx.grantMenus(user.id, ['flow-center']);
  }
  const definition =
    options.definition === 'single' ? singleApprovalDefinition([u1.id], '部门审批') : twoStepDefinition(u1.id, u2.id);
  options.customize?.(definition, { u1, u2, u3 });
  await fx.createFlow({ name: '撤回审批流程', formId: form.id, definition });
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
  const token1 = await fx.login('approver1');
  const token2 = await fx.login('approver2');
  const token3 = await fx.login('approver3');
  const todo = async (token: string): Promise<FlowTodoItemBody[]> => {
    const res = await fx.flowCenterGet('/todo', token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.list as FlowTodoItemBody[];
  };
  const detail = async (token: string): Promise<FlowDetailBody> => {
    const res = await fx.flowCenterGet(`/instances/${instance.id}`, token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FlowDetailBody;
  };
  const recordDetail = async (token: string): Promise<FlowDetailBody> => {
    const res = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`, token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.detail as FlowDetailBody;
  };
  return {
    form,
    record,
    instance,
    u1: { id: u1.id, token: token1 },
    u2: { id: u2.id, token: token2 },
    u3: { id: u3.id, token: token3 },
    applicant,
    todo,
    detail,
    recordDetail,
  };
}

describe('撤回审批：审批人收回本人刚点的通过（#107，Seam A）', () => {
  test('成功流转：能力字段仅动作本人可见，撤回后回到原节点并重建新一轮待办、保留原同意历史并记撤回审批', async () => {
    const s = await setupWithdrawFlow();
    // 提交后停留在审批1：u1 尚未通过，无撤回审批能力
    const initial = await s.detail(s.u1.token);
    expect(initial.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    const [task1] = await s.todo(s.u1.token);
    expect(task1.nodeId).toBe('approve_1');
    // 待处理任务不能撤回审批
    const pendingWithdraw = await fx.withdrawApprove(task1.taskId, { token: s.u1.token });
    expect(pendingWithdraw.status).toBe(400);
    expect(pendingWithdraw.body.message).toContain('尚未处理');

    // u1 通过 → 流转到审批2（下一节点尚无人处理）
    expect((await fx.approve(task1.taskId, { token: s.u1.token, comment: '同意' })).status).toBe(200);
    const movedDetail = await s.detail(s.u1.token);
    expect(movedDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    // 详情与记录流程详情均返回当前用户可撤回审批的任务；u2 不是动作本人，能力为空
    expect(movedDetail.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [task1.taskId],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.recordDetail(s.u1.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [task1.taskId],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u2.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.recordDetail(s.u2.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    // 同节点/下一节点的其他审批人调用被拒：u2 对 u1 的任务 403；u2 对自己的待办（尚未处理）400
    const byOther = await fx.withdrawApprove(task1.taskId, { token: s.u2.token });
    expect(byOther.status).toBe(403);
    expect(byOther.body.message).toContain('仅任务处理人');
    const [task2] = await s.todo(s.u2.token);
    expect(task2.nodeId).toBe('approve_2');
    const withdrawPendingNext = await fx.withdrawApprove(task2.taskId, { token: s.u2.token });
    expect(withdrawPendingNext.status).toBe(400);
    expect(withdrawPendingNext.body.message).toContain('尚未处理');

    // u1 撤回审批（不弹审批备注）：实例回到审批1
    const withdrawn = await fx.withdrawApprove(task1.taskId, { token: s.u1.token });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    expect(withdrawn.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });

    // 待办重建：u1 收到审批1 第 2 轮待办；u2 在下一节点的待办被取消
    const newTodo = await s.todo(s.u1.token);
    expect(newTodo).toHaveLength(1);
    expect(newTodo[0]).toMatchObject({ nodeId: 'approve_1', instanceId: s.instance.id });
    expect(newTodo[0].taskId).not.toBe(task1.taskId);
    expect(await s.todo(s.u2.token)).toEqual([]);

    const afterWithdraw = await s.detail(s.u1.token);
    expect(afterWithdraw.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    // 原同意任务保留 approved、原第 1 轮；下一节点任务取消；新一轮任务 round 2 待处理
    expect(afterWithdraw.tasks.map((item) => [item.id, item.nodeId, item.round, item.assigneeId, item.status])).toEqual(
      [
        [task1.taskId, 'approve_1', 1, s.u1.id, 'approved'],
        [task2.taskId, 'approve_2', 1, s.u2.id, 'cancelled'],
        [newTodo[0].taskId, 'approve_1', 2, s.u1.id, 'pending'],
      ],
    );
    // 历史留痕：保留原同意记录 + 新增撤回审批记录（归属原审批节点原轮次，无审批备注）
    expect(afterWithdraw.history.map((item) => [item.action, item.nodeId, item.round, item.operatorId])).toEqual([
      ['approve', 'approve_1', 1, s.u1.id],
      ['withdraw_approve', 'approve_1', 1, s.u1.id],
    ]);
    expect(afterWithdraw.history[1].comment).toBeNull();
    // 轮次聚合：审批1 第 1 轮结束（含同意与撤回审批）、第 2 轮进行中
    const round1 = afterWithdraw.rounds.find((item) => item.nodeId === 'approve_1' && item.round === 1);
    expect(round1).toBeTruthy();
    expect(round1!.endedAt).toBeTruthy();
    expect(round1!.records.map((item) => item.action)).toEqual(['approve', 'withdraw_approve']);
    const round2 = afterWithdraw.rounds.find((item) => item.nodeId === 'approve_1' && item.round === 2);
    expect(round2).toBeTruthy();
    expect(round2!.endedAt).toBeNull();
    expect(round2!.members.map((item) => [item.assigneeId, item.status])).toEqual([[s.u1.id, 'pending']]);
    // 撤回后当前停在原节点，旧任务不可重复撤回
    expect(afterWithdraw.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const again = await fx.withdrawApprove(task1.taskId, { token: s.u1.token });
    expect(again.status).toBe(400);
    expect(again.body.message).toContain('不能撤回审批');

    // 新一轮通过 → 再次流转到审批2（新轮次），u1 再次获得撤回审批能力；u2 通过后实例已通过不可撤回
    expect((await fx.approve(newTodo[0].taskId, { token: s.u1.token })).status).toBe(200);
    const movedAgain = await s.detail(s.u1.token);
    expect(movedAgain.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [newTodo[0].taskId],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const [task2Second] = await s.todo(s.u2.token);
    expect(task2Second.nodeId).toBe('approve_2');
    expect((await fx.approve(task2Second.taskId, { token: s.u2.token })).status).toBe(200);
    const approvedDetail = await s.detail(s.u1.token);
    expect(approvedDetail.instance.status).toBe('approved');
    expect(approvedDetail.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const withdrawApproved = await fx.withdrawApprove(newTodo[0].taskId, { token: s.u1.token });
    expect(withdrawApproved.status).toBe(400);
    expect(withdrawApproved.body.message).toContain('不能撤回审批');
  });

  test('下一节点为结束节点（单节点通过后实例已通过）：不可撤回', async () => {
    const s = await setupWithdrawFlow({
      definition: 'single',
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'or';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u3.id] };
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).instance.status).toBe('approved');
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    expect((await s.recordDetail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const approvedWithdraw = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(approvedWithdraw.status).toBe(400);
    expect(approvedWithdraw.body.message).toContain('已通过');
  });

  test('或签两节点流程：撤回审批恢复被取消同事的待办，且同节点同事看不到也调用被拒', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'or';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u3.id] };
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    const [u3Task] = await s.todo(s.u3.token);
    expect([u1Task.nodeId, u3Task.nodeId]).toEqual(['approve_1', 'approve_1']);

    // u1 通过 → 审批2（u2 待办）；u3 的任务被或签自动取消
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    expect(await s.todo(s.u3.token)).toEqual([]);
    expect((await s.detail(s.u1.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [u1Task.taskId],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u3.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    // 同节点其他审批人（u3）不能代撤
    const byColleague = await fx.withdrawApprove(u1Task.taskId, { token: s.u3.token });
    expect(byColleague.status).toBe(403);
    expect(byColleague.body.message).toContain('仅任务处理人');

    // u1 撤回审批：审批1 第 2 轮重新生成全部审批人待办（含此前被自动取消的 u3）
    expect((await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    const u1New = await s.todo(s.u1.token);
    const u3New = await s.todo(s.u3.token);
    expect(u1New).toHaveLength(1);
    expect(u3New).toHaveLength(1);
    expect([u1New[0].nodeId, u3New[0].nodeId]).toEqual(['approve_1', 'approve_1']);
    expect(u1New[0].taskId).not.toBe(u1Task.taskId);
    expect(u3New[0].taskId).not.toBe(u3Task.taskId);
    expect(await s.todo(s.u2.token)).toEqual([]);
    const detail = await s.detail(s.u3.token);
    expect(detail.tasks.map((item) => [item.nodeId, item.round, item.assigneeId, item.status])).toEqual([
      ['approve_1', 1, s.u1.id, 'approved'],
      ['approve_1', 1, s.u3.id, 'cancelled'],
      ['approve_2', 1, s.u2.id, 'cancelled'],
      ['approve_1', 2, s.u1.id, 'pending'],
      ['approve_1', 2, s.u3.id, 'pending'],
    ]);

    // 恢复待办的 u3 通过 → 流转到审批2，此时 u3 成为动作本人可撤回，u1 不可
    expect((await fx.approve(u3New[0].taskId, { token: s.u3.token })).status).toBe(200);
    expect((await s.detail(s.u3.token)).capabilities.withdrawApproveTaskIds).toEqual([u3New[0].taskId]);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
  });

  test('会签进行中（#118）：已同意本人可撤回本轮同意（同轮回到待处理、不重置他人、不新增轮次/待办/路由），全部同意流转后沿用原撤回规则', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u3.id, users.u2.id] };
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    const [u3Task] = await s.todo(s.u3.token);
    const [u2Task] = await s.todo(s.u2.token);
    expect([u1Task.nodeId, u3Task.nodeId, u2Task.nodeId]).toEqual(['approve_1', 'approve_1', 'approve_1']);

    // u1、u3 同意（会签尚未结束，仍停留在审批1 第 1 轮，u2 待处理）
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token, comment: '同意' })).status).toBe(200);
    expect((await fx.approve(u3Task.taskId, { token: s.u3.token })).status).toBe(200);
    const partial = await s.detail(s.u1.token);
    expect(partial.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    // 能力：已同意本人各自可见；未处理 u2 与发起人不可见
    expect(partial.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [u1Task.taskId],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.recordDetail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([u1Task.taskId]);
    expect((await s.detail(s.u3.token)).capabilities.withdrawApproveTaskIds).toEqual([u3Task.taskId]);
    expect((await s.detail(s.u2.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    expect((await s.detail(s.applicant.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    // 非本人（同事 u3）代撤 403；未处理本人 u2 撤回 400
    const byColleague = await fx.withdrawApprove(u1Task.taskId, { token: s.u3.token });
    expect(byColleague.status).toBe(403);
    expect(byColleague.body.message).toContain('仅任务处理人');
    const pendingWithdraw = await fx.withdrawApprove(u2Task.taskId, { token: s.u2.token });
    expect(pendingWithdraw.status).toBe(400);
    expect(pendingWithdraw.body.message).toContain('尚未处理');

    // u1 撤回审批：本人任务同轮回到待处理
    const beforeTasks = partial.tasks;
    const withdrawn = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    expect(withdrawn.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    // 待办恢复：仍是原任务（不新建待办、不新增轮次）
    expect(await s.todo(s.u1.token)).toEqual([
      expect.objectContaining({ taskId: u1Task.taskId, nodeId: 'approve_1', instanceId: s.instance.id }),
    ]);
    const afterWithdraw = await s.detail(s.u1.token);
    expect(afterWithdraw.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    // 任务集合不变：同 3 条、同轮次；u1 回到 pending（清理 comment/completedAt），u3 保持已同意、u2 待处理
    expect(afterWithdraw.tasks.map((item) => [item.id, item.nodeId, item.round, item.assigneeId, item.status])).toEqual(
      beforeTasks.map((item) => [
        item.id,
        item.nodeId,
        item.round,
        item.assigneeId,
        item.id === u1Task.taskId ? 'pending' : item.status,
      ]),
    );
    const u1After = afterWithdraw.tasks.find((item) => item.id === u1Task.taskId)!;
    expect(u1After.comment).toBeNull();
    expect(u1After.completedAt).toBeNull();
    expect(afterWithdraw.tasks.find((item) => item.id === u3Task.taskId)).toMatchObject({ status: 'approved' });
    expect(afterWithdraw.tasks.find((item) => item.id === u2Task.taskId)).toMatchObject({ status: 'pending' });
    // 历史：保留原同意记录（含审批备注）并追加 withdraw_approve（归属原节点原轮次、操作人本人、无审批备注）
    expect(afterWithdraw.history.map((item) => [item.action, item.nodeId, item.round, item.operatorId])).toEqual([
      ['approve', 'approve_1', 1, s.u1.id],
      ['approve', 'approve_1', 1, s.u3.id],
      ['withdraw_approve', 'approve_1', 1, s.u1.id],
    ]);
    expect(afterWithdraw.history[0].comment).toBe('同意');
    expect(afterWithdraw.history[2].comment).toBeNull();
    // 轮次不变：审批1 仅第 1 轮且仍进行中；会签进度 2/3 → 1/3
    const roundsAtNode = afterWithdraw.rounds.filter((item) => item.nodeId === 'approve_1');
    expect(roundsAtNode.map((item) => item.round)).toEqual([1]);
    expect(roundsAtNode[0].endedAt).toBeNull();
    expect(roundsAtNode[0].records.map((item) => item.action)).toEqual(['approve', 'approve', 'withdraw_approve']);
    expect(roundsAtNode[0].members.map((item) => [item.assigneeId, item.status])).toEqual([
      [s.u1.id, 'pending'],
      [s.u3.id, 'approved'],
      [s.u2.id, 'pending'],
    ]);
    // 能力更新：u1 无（待处理），u3 仍可撤回本人同意
    expect(afterWithdraw.capabilities.withdrawApproveTaskIds).toEqual([]);
    expect((await s.detail(s.u3.token)).capabilities.withdrawApproveTaskIds).toEqual([u3Task.taskId]);

    // 重复撤回安全拒绝
    const again = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(again.status).toBe(400);
    expect(again.body.message).toContain('不能撤回审批');

    // 本人可重新同意原任务；u2 同意后节点完成流转到审批2，沿用既有「下一节点无人处理」撤回规则
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token, comment: '重新同意' })).status).toBe(200);
    const reapproved = await s.detail(s.u1.token);
    expect(reapproved.instance.currentNodeId).toBe('approve_1');
    expect(reapproved.capabilities.withdrawApproveTaskIds).toEqual([u1Task.taskId]);
    expect((await fx.approve(u2Task.taskId, { token: s.u2.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).instance.currentNodeId).toBe('approve_2');
    // 节点已通过：三位会签审批人各自只能撤回本人的任务
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([u1Task.taskId]);
    expect((await s.detail(s.u3.token)).capabilities.withdrawApproveTaskIds).toEqual([u3Task.taskId]);
    expect((await s.detail(s.u2.token)).capabilities.withdrawApproveTaskIds).toEqual([u2Task.taskId]);
    // 交叉调用对方任务 403
    expect((await fx.withdrawApprove(u3Task.taskId, { token: s.u1.token })).status).toBe(403);

    // u3 通过后在下一节点无人处理时撤回：原节点第 2 轮重新生成全部会签审批人待办（沿用 #107 规则）
    expect((await fx.withdrawApprove(u3Task.taskId, { token: s.u3.token })).status).toBe(200);
    expect((await s.todo(s.u1.token)).map((item) => item.nodeId)).toEqual(['approve_1']);
    expect((await s.todo(s.u3.token)).map((item) => item.nodeId)).toEqual(['approve_1']);
    expect((await s.todo(s.u2.token)).map((item) => item.nodeId)).toEqual(['approve_1']);
    const detail = await s.detail(s.u1.token);
    expect(detail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(detail.history.map((item) => [item.action, item.operatorId, item.round])).toEqual([
      ['approve', s.u1.id, 1],
      ['approve', s.u3.id, 1],
      ['withdraw_approve', s.u1.id, 1],
      ['approve', s.u1.id, 1],
      ['approve', s.u2.id, 1],
      ['withdraw_approve', s.u3.id, 1],
    ]);
    expect(
      detail.tasks.filter((item) => item.nodeId === 'approve_1' && item.round === 2).map((item) => item.status),
    ).toEqual(['pending', 'pending', 'pending']);
    expect(detail.tasks.find((item) => item.nodeId === 'approve_2' && item.round === 1)).toMatchObject({
      status: 'cancelled',
    });
  });

  test('下一节点有人处理（含会签部分同意）时能力为空且撤回被拒；下一节点为结束节点（已通过）不可撤回', async () => {
    // 下一节点会签部分同意
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[2];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u2.id, users.u3.id] };
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([u1Task.taskId]);
    // 下一节点 u2 同意（会签尚未结束，实例仍 running 停留在审批2）
    const [u2Task] = await s.todo(s.u2.token);
    expect((await fx.approve(u2Task.taskId, { token: s.u2.token })).status).toBe(200);
    const partialNext = await s.detail(s.u1.token);
    expect(partialNext.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    expect(partialNext.capabilities.withdrawApproveTaskIds).toEqual([]);
    expect((await s.recordDetail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const denied = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(denied.status).toBe(400);
    expect(denied.body.message).toContain('下一节点');
    expect(denied.body.message).toContain('已有处理记录');
    expect(denied.body.message).toContain('不能撤回审批');

    // 下一节点完成 → 流转到结束节点（实例已通过）：原审批人不可撤回
    const [u3Task] = await s.todo(s.u3.token);
    expect((await fx.approve(u3Task.taskId, { token: s.u3.token })).status).toBe(200);
    const approved = await s.detail(s.u1.token);
    expect(approved.instance.status).toBe('approved');
    expect(approved.capabilities.withdrawApproveTaskIds).toEqual([]);
    const deniedApproved = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(deniedApproved.status).toBe(400);
    expect(deniedApproved.body.message).toContain('不能撤回审批');
  });

  test('驳回/退回不可撤回；实例已驳回或已撤回时撤回被拒', async () => {
    // 两节点 + 退回线（审批2 可退回审批1 / 退回发起人）
    const s = await setupWithdrawFlow({
      customize: (definition) => {
        definition.edges.push(
          { id: 'e_back', sourceNodeId: 'approve_2', targetNodeId: 'approve_1', button: { name: '退回部门' } },
          { id: 'e_start', sourceNodeId: 'approve_2', targetNodeId: 'start', button: { name: '驳回' } },
        );
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    const [u2Task] = await s.todo(s.u2.token);
    // u2 退回至审批1（驳回类动作）→ u2 的任务 rejected 不可撤回，u1 的旧同意任务也已被后续流转覆盖
    expect((await fx.reject(u2Task.taskId, { token: s.u2.token, edgeId: 'e_back' })).status).toBe(200);
    expect((await s.detail(s.u2.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const withdrawRejected = await fx.withdrawApprove(u2Task.taskId, { token: s.u2.token });
    expect(withdrawRejected.status).toBe(400);
    expect(withdrawRejected.body.message).toContain('不能撤回审批');
    const withdrawCovered = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(withdrawCovered.status).toBe(400);
    expect(withdrawCovered.body.message).toContain('不能撤回审批');

    // 审批1 第 2 轮同意 → 审批2 第 2 轮驳回至开始节点（实例 rejected）：u1 的通过任务不可撤回
    const [u1Task2] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task2.taskId, { token: s.u1.token })).status).toBe(200);
    const [u2Task2] = await s.todo(s.u2.token);
    expect((await fx.reject(u2Task2.taskId, { token: s.u2.token, edgeId: 'e_start' })).status).toBe(200);
    expect((await s.detail(s.u1.token)).instance.status).toBe('rejected');
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const deniedEnded = await fx.withdrawApprove(u1Task2.taskId, { token: s.u1.token });
    expect(deniedEnded.status).toBe(400);
    expect(deniedEnded.body.message).toContain('流程实例已结束');
    const deniedRejectTask = await fx.withdrawApprove(u2Task2.taskId, { token: s.u2.token });
    expect(deniedRejectTask.status).toBe(400);
    expect(deniedRejectTask.body.message).toContain('不能撤回审批');
  });

  test('转交动作不可撤回：原转交人不可撤回已转交任务，被转交人通过后仅被转交人可撤回', async () => {
    const s = await setupWithdrawFlow();
    const [transferTask] = await s.todo(s.u1.token);
    expect((await fx.transfer(transferTask.taskId, { token: s.u1.token, targetUserId: s.u3.id })).status).toBe(200);
    const [transferredTodo] = await s.todo(s.u3.token);
    expect((await fx.approve(transferredTodo.taskId, { token: s.u3.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const withdrawTransferred = await fx.withdrawApprove(transferTask.taskId, { token: s.u1.token });
    expect(withdrawTransferred.status).toBe(400);
    expect(withdrawTransferred.body.message).toContain('已转交');
    expect((await s.detail(s.u3.token)).capabilities.withdrawApproveTaskIds).toEqual([transferredTodo.taskId]);
  });

  test('下一节点上一轮处理记录不阻塞本轮撤回审批：退回后再次通过可撤回，撤回后回到原节点新一轮', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition) => {
        definition.edges.push({
          id: 'e_back',
          sourceNodeId: 'approve_2',
          targetNodeId: 'approve_1',
          button: { name: '退回部门' },
        });
      },
    });
    // 审批1 第 1 轮同意 → 审批2 第 1 轮；u2 退回至审批1 → 审批1 第 2 轮
    const [u1Task1] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task1.taskId, { token: s.u1.token })).status).toBe(200);
    const [u2Task1] = await s.todo(s.u2.token);
    expect((await fx.reject(u2Task1.taskId, { token: s.u2.token, edgeId: 'e_back' })).status).toBe(200);
    // 审批1 第 2 轮 u1 同意 → 审批2 第 2 轮（审批2 第 1 轮有 u2 退回记录，但属上一轮，不阻塞本轮撤回）
    const [u1Task2] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task2.taskId, { token: s.u1.token })).status).toBe(200);
    const moved = await s.detail(s.u1.token);
    expect(moved.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    expect(moved.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [u1Task2.taskId],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const withdrawn = await fx.withdrawApprove(u1Task2.taskId, { token: s.u1.token });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    expect(withdrawn.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    const after = await s.detail(s.u1.token);
    // 审批1 第 3 轮重建待办；审批2 第 2 轮待办取消
    expect(
      after.tasks
        .filter((item) => item.nodeId === 'approve_1')
        .map((item) => [item.round, item.assigneeId, item.status]),
    ).toEqual([
      [1, s.u1.id, 'approved'],
      [2, s.u1.id, 'approved'],
      [3, s.u1.id, 'pending'],
    ]);
    expect(after.tasks.find((item) => item.nodeId === 'approve_2' && item.round === 2)).toMatchObject({
      status: 'cancelled',
    });
    expect(await s.todo(s.u2.token)).toEqual([]);
  });

  test('下一节点本轮有人处理（会签部分同意）时撤回审批被拒（第 2 轮）', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[2];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u2.id, users.u3.id] };
        definition.edges.push({
          id: 'e_back',
          sourceNodeId: 'approve_2',
          targetNodeId: 'approve_1',
          button: { name: '退回部门' },
        });
      },
    });
    // 审批1 第 1 轮同意 → 审批2 第 1 轮；u2 退回至审批1 → 审批1 第 2 轮
    const [u1Task1] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task1.taskId, { token: s.u1.token })).status).toBe(200);
    const [u2Task1] = await s.todo(s.u2.token);
    expect((await fx.reject(u2Task1.taskId, { token: s.u2.token, edgeId: 'e_back' })).status).toBe(200);
    // 审批1 第 2 轮同意 → 审批2 第 2 轮（u2、u3 待办）
    const [u1Task2] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task2.taskId, { token: s.u1.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([u1Task2.taskId]);
    // 审批2 第 2 轮 u2 部分同意（会签尚未结束，仍停留在审批2 第 2 轮）→ 本轮已有人处理，不可撤回
    const [u2Task2] = await s.todo(s.u2.token);
    expect((await fx.approve(u2Task2.taskId, { token: s.u2.token, edgeId: 'e3' })).status).toBe(200);
    const partial = await s.detail(s.u1.token);
    expect(partial.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    expect(partial.capabilities.withdrawApproveTaskIds).toEqual([]);
    const denied = await fx.withdrawApprove(u1Task2.taskId, { token: s.u1.token });
    expect(denied.status).toBe(400);
    expect(denied.body.message).toContain('下一节点');
    expect(denied.body.message).toContain('已有处理记录');
    expect(denied.body.message).toContain('不能撤回审批');
  });

  test('会签退回后进入第 2 轮：上一轮同意任务不属于当前轮次不可撤回，能力仅含本轮本人同意任务', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u3.id] };
        definition.edges.push({
          id: 'e_back',
          sourceNodeId: 'approve_2',
          targetNodeId: 'approve_1',
          button: { name: '退回部门' },
        });
      },
    });
    // 审批1 第 1 轮会签：u1、u3 同意 → 审批2 第 1 轮；u2 退回 → 审批1 第 2 轮（u1、u3 待办）
    const [u1Round1] = await s.todo(s.u1.token);
    const [u3Round1] = await s.todo(s.u3.token);
    expect((await fx.approve(u1Round1.taskId, { token: s.u1.token })).status).toBe(200);
    expect((await fx.approve(u3Round1.taskId, { token: s.u3.token })).status).toBe(200);
    const [u2Task] = await s.todo(s.u2.token);
    expect((await fx.reject(u2Task.taskId, { token: s.u2.token, edgeId: 'e_back' })).status).toBe(200);
    const [u1Round2] = await s.todo(s.u1.token);
    expect(u1Round2.nodeId).toBe('approve_1');

    // 第 2 轮待处理：无能力；上一轮（第 1 轮）已同意任务不可撤回
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const oldRound = await fx.withdrawApprove(u1Round1.taskId, { token: s.u1.token });
    expect(oldRound.status).toBe(400);
    expect(oldRound.body.message).toContain('当前轮次');
    expect(oldRound.body.message).toContain('不能撤回审批');

    // 第 2 轮 u1 同意：仅本轮任务具备撤回能力；上一轮任务仍被拒
    expect((await fx.approve(u1Round2.taskId, { token: s.u1.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([u1Round2.taskId]);
    const oldRoundAgain = await fx.withdrawApprove(u1Round1.taskId, { token: s.u1.token });
    expect(oldRoundAgain.status).toBe(400);
    expect(oldRoundAgain.body.message).toContain('当前轮次');

    // 撤回第 2 轮同意：仅本人第 2 轮任务回到待处理，第 1 轮历史不受影响
    expect((await fx.withdrawApprove(u1Round2.taskId, { token: s.u1.token })).status).toBe(200);
    const after = await s.detail(s.u1.token);
    expect(after.tasks.filter((item) => item.nodeId === 'approve_1').map((item) => [item.round, item.status])).toEqual([
      [1, 'approved'],
      [1, 'approved'],
      [2, 'pending'],
      [2, 'pending'],
    ]);
    expect(after.history.at(-1)).toMatchObject({
      action: 'withdraw_approve',
      nodeId: 'approve_1',
      round: 2,
      operatorId: s.u1.id,
      comment: null,
    });
  });

  test('或签节点当前停留时不可按会签规则撤回（构造在途状态验证服务端拒绝）', async () => {
    const s = await setupWithdrawFlow();
    const [task1] = await s.todo(s.u1.token);
    expect(task1.nodeId).toBe('approve_1');
    // 构造「或签节点任务已同意但实例仍停留在该节点」的在途状态（正常流转下或签同意即离开节点）
    await executeSql("UPDATE flow_task SET status = 'approved', completed_at = NOW() WHERE id = ?", [task1.taskId]);
    await executeSql(
      'INSERT INTO flow_approval_record (instance_id, node_id, node_name, task_id, operator_id, action, round, created_at) ' +
        "VALUES (?, 'approve_1', '部门审批', ?, ?, 'approve', 1, NOW())",
      [s.instance.id, task1.taskId, s.u1.id],
    );
    const detail = await s.detail(s.u1.token);
    expect(detail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(detail.capabilities.withdrawApproveTaskIds).toEqual([]);
    expect((await s.recordDetail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([]);
    const denied = await fx.withdrawApprove(task1.taskId, { token: s.u1.token });
    expect(denied.status).toBe(400);
    expect(denied.body.message).toContain('会签');
    expect(denied.body.message).toContain('不能撤回审批');
  });

  test('会签本轮已有驳回记录时能力为空且撤回被拒（构造在途状态验证服务端拒绝）', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u3.id] };
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    const [u3Task] = await s.todo(s.u3.token);
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    // 构造「同一会签轮次内存在驳回记录但实例仍停留在该节点」的在途状态（正常流转下驳回即离开节点）
    await executeSql(
      'INSERT INTO flow_approval_record (instance_id, node_id, node_name, task_id, operator_id, action, round, created_at) ' +
        "VALUES (?, 'approve_1', '部门审批', ?, ?, 'reject', 1, NOW())",
      [s.instance.id, u3Task.taskId, s.u3.id],
    );
    const detail = await s.detail(s.u1.token);
    expect(detail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(detail.capabilities.withdrawApproveTaskIds).toEqual([]);
    const denied = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(denied.status).toBe(400);
    expect(denied.body.message).toContain('驳回');
    expect(denied.body.message).toContain('不能撤回审批');
  });

  test('会签进行中并发重复撤回仅一个成功：任务回到待处理且只追加一条撤回审批历史', async () => {
    const s = await setupWithdrawFlow({
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u3.id] };
      },
    });
    const [u1Task] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).capabilities.withdrawApproveTaskIds).toEqual([u1Task.taskId]);
    const results = await Promise.all([
      fx.withdrawApprove(u1Task.taskId, { token: s.u1.token }),
      fx.withdrawApprove(u1Task.taskId, { token: s.u1.token }),
    ]);
    expect(results.map((item) => item.status).sort()).toEqual([200, 400]);
    const failed = results.find((item) => item.status === 400)!;
    expect(failed.body.message).toContain('不能撤回审批');
    const after = await s.detail(s.u1.token);
    expect(after.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(after.tasks.find((item) => item.id === u1Task.taskId)?.status).toBe('pending');
    expect(after.history.filter((item) => item.action === 'withdraw_approve')).toHaveLength(1);
  });

  test('不存在/非法任务 id 返回 404；发起人撤回与撤回审批互不影响', async () => {
    const s = await setupWithdrawFlow();
    expect((await fx.withdrawApprove(999999, { token: s.u1.token })).status).toBe(404);
    expect((await fx.withdrawApprove('abc' as unknown as number, { token: s.u1.token })).status).toBe(404);

    const [u1Task] = await s.todo(s.u1.token);
    expect((await fx.approve(u1Task.taskId, { token: s.u1.token })).status).toBe(200);
    // 下一节点尚无人处理：发起人可撤回流程实例，审批人可撤回审批；发起人撤回后实例已结束，撤回审批被拒
    expect((await s.detail(s.applicant.token)).capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await fx.withdraw(s.instance.id, { token: s.applicant.token })).status).toBe(200);
    const afterInstanceWithdraw = await s.detail(s.u1.token);
    expect(afterInstanceWithdraw.instance.status).toBe('withdrawn');
    expect(afterInstanceWithdraw.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const denied = await fx.withdrawApprove(u1Task.taskId, { token: s.u1.token });
    expect(denied.status).toBe(400);
    expect(denied.body.message).toContain('流程实例已结束');
  });
});
