import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  singleApprovalDefinition,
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

interface UndoSetup {
  form: { id: number };
  formMenu: { id: number };
  applicant: { id: number; token: string };
  record: { id: number };
  instance: FlowInstanceBody;
  u1: { id: number; token: string };
  u2: { id: number; token: string };
  u3: { id: number; token: string };
  todo: (token: string) => Promise<FlowTodoItemBody[]>;
  detail: (token: string) => Promise<FlowDetailBody>;
  recordDetail: (token: string) => Promise<FlowDetailBody>;
}

/** 夹具：开始 → 审批(u1) → 结束 的单节点流程 + 记录并提交审批；u1 为审批人，u2 / u3 为可转交用户 */
async function setupUndoFlow(
  customize?: (
    definition: FlowDefinitionBody,
    users: { u1: { id: number }; u2: { id: number }; u3: { id: number } },
  ) => void,
): Promise<UndoSetup> {
  const form = await fx.createForm();
  const u1 = await fx.createUser('approver1');
  const u2 = await fx.createUser('approver2');
  const u3 = await fx.createUser('approver3');
  for (const user of [u1, u2, u3]) {
    await fx.grantMenus(user.id, ['flow-center']);
  }
  const definition = singleApprovalDefinition([u1.id]);
  customize?.(definition, { u1, u2, u3 });
  await fx.createFlow({ name: '转交撤回流程', formId: form.id, definition });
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
    formMenu,
    applicant,
    record,
    instance,
    u1: { id: u1.id, token: await fx.login('approver1') },
    u2: { id: u2.id, token: await fx.login('approver2') },
    u3: { id: u3.id, token: await fx.login('approver3') },
    todo,
    detail,
    recordDetail,
  };
}

/** 转交当前待办给目标用户并返回目标用户收到的新待办任务 id */
async function transferTo(s: UndoSetup, fromToken: string, targetUserId: number, comment?: string): Promise<number> {
  const [task] = await s.todo(fromToken);
  const res = await fx.transfer(task.taskId, { token: fromToken, targetUserId, comment });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const todo = await s.todo(targetUserId === s.u3.id ? s.u3.token : s.u2.token);
  expect(todo).toHaveLength(1);
  return todo[0].taskId;
}

describe('转交撤回 / 退回转交人（#108，Seam A）', () => {
  test('撤回转交：被转交人未处理前转交人可撤回（可填审批备注），任务收回同一节点同一轮并写审批历史', async () => {
    const s = await setupUndoFlow();
    const [original] = await s.todo(s.u1.token);
    const transferredTaskId = await transferTo(s, s.u1.token, s.u3.id, '请代为审批');

    // 能力字段：详情与记录流程详情均按当前用户返回（转交人可撤回转交；被转交人可退回转交人；无关人员为空）
    for (const detail of [await s.detail(s.u1.token), await s.recordDetail(s.u1.token)]) {
      expect(detail.capabilities.transferRevokeTaskIds).toEqual([transferredTaskId]);
      expect(detail.capabilities.transferReturnTaskIds).toEqual([]);
    }
    for (const detail of [await s.detail(s.u3.token), await s.recordDetail(s.u3.token)]) {
      expect(detail.capabilities.transferRevokeTaskIds).toEqual([]);
      expect(detail.capabilities.transferReturnTaskIds).toEqual([transferredTaskId]);
    }
    expect((await s.detail(s.applicant.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.recordDetail(s.u2.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    // 非转交人撤回转交 → 403（被转交人 / 其他审批人均不可撤回）
    const byTransferee = await fx.revokeTransfer(transferredTaskId, { token: s.u3.token });
    expect(byTransferee.status).toBe(403);
    expect(byTransferee.body.message).toContain('仅转交人可撤回转交');
    const byOther = await fx.revokeTransfer(transferredTaskId, { token: s.u2.token });
    expect(byOther.status).toBe(403);
    expect(byOther.body.message).toContain('仅转交人可撤回转交');
    // 原任务（已转交）不是被转交人的待办，不能作为撤回转交对象
    const revokeSource = await fx.revokeTransfer(original.taskId, { token: s.u1.token });
    expect(revokeSource.status).toBe(400);
    expect(revokeSource.body.message).toContain('不是转交任务');

    // 转交人撤回转交（携带审批备注）
    const revoked = await fx.revokeTransfer(transferredTaskId, { token: s.u1.token, comment: '先收回自己处理' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect(revoked.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });

    // 被转交人的任务置为 cancelled（展示「未处理」），转交人在同一节点同一轮获得新待办（不增轮次）
    const detail = await s.detail(s.u1.token);
    const cancelled = detail.tasks.find((item) => item.id === transferredTaskId);
    expect(cancelled).toMatchObject({ status: 'cancelled', assigneeId: s.u3.id, nodeId: 'approve_1' });
    const newTasks = detail.tasks.filter(
      (item) => item.assigneeId === s.u1.id && item.status === 'pending' && item.id !== original.taskId,
    );
    expect(newTasks).toHaveLength(1);
    const regainedTaskId = newTasks[0].id;
    expect(newTasks[0].round).toBe(cancelled!.round);
    expect(newTasks[0].nodeId).toBe('approve_1');
    expect(newTasks[0].nodeName).toBe('部门审批');

    // 待办归属：转交人重新收到待办、被转交人待办消失
    expect((await s.todo(s.u1.token)).map((item) => item.taskId)).toEqual([regainedTaskId]);
    expect(await s.todo(s.u3.token)).toEqual([]);

    // 审批历史：转交记录 + 撤回转交记录（操作人为转交人、带备注、归属同一轮）
    expect(detail.history).toHaveLength(2);
    expect(detail.history[0]).toMatchObject({
      action: 'transfer',
      operatorId: s.u1.id,
      comment: '请代为审批',
      targetUserId: s.u3.id,
      nodeId: 'approve_1',
    });
    expect(detail.history[1]).toMatchObject({
      action: 'transfer_revoke',
      operatorId: s.u1.id,
      comment: '先收回自己处理',
      targetUserId: s.u3.id,
      nodeId: 'approve_1',
      round: detail.history[0].round,
    });

    // 撤回后能力清空（新待办不是转交产生）
    expect((await s.detail(s.u1.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u3.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    // 转交人可继续处理收回的待办：同意 → 流程通过
    const approved = await fx.approve(regainedTaskId, { token: s.u1.token, comment: '同意' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((await s.detail(s.u1.token)).instance.status).toBe('approved');
  });

  test('退回转交人：被转交人未处理前可退回直接转交人（备注可跳过），转交人获得同节点同轮新待办', async () => {
    const s = await setupUndoFlow();
    const transferredTaskId = await transferTo(s, s.u1.token, s.u3.id, '请代办');

    // 仅被转交人可退回：转交人 / 其他用户 → 403
    const byTransferor = await fx.returnTransfer(transferredTaskId, { token: s.u1.token });
    expect(byTransferor.status).toBe(403);
    expect(byTransferor.body.message).toContain('仅被转交人可退回转交人');
    const byOther = await fx.returnTransfer(transferredTaskId, { token: s.u2.token });
    expect(byOther.status).toBe(403);

    // 审批备注超长 / 格式错误 → 400，任务仍待处理
    const tooLong = await fx.returnTransfer(transferredTaskId, { token: s.u3.token, comment: 'a'.repeat(501) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.message).toContain('审批备注不能超过 500 个字符');
    const badComment = await fx.returnTransfer(transferredTaskId, {
      token: s.u3.token,
      comment: 123 as unknown as string,
    });
    expect(badComment.status).toBe(400);
    expect(badComment.body.message).toContain('审批备注格式错误');
    expect((await s.todo(s.u3.token)).map((item) => item.taskId)).toEqual([transferredTaskId]);

    // 被转交人退回转交人（跳过备注：空白视为未填）
    const returned = await fx.returnTransfer(transferredTaskId, { token: s.u3.token, comment: '   ' });
    expect(returned.status, JSON.stringify(returned.body)).toBe(200);
    expect(returned.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });

    const detail = await s.detail(s.u3.token);
    const cancelled = detail.tasks.find((item) => item.id === transferredTaskId);
    expect(cancelled).toMatchObject({ status: 'cancelled', assigneeId: s.u3.id });
    const newTasks = detail.tasks.filter(
      (item) => item.assigneeId === s.u1.id && item.status === 'pending' && item.nodeId === 'approve_1',
    );
    expect(newTasks).toHaveLength(1);
    const regainedTaskId = newTasks[0].id;
    expect(newTasks[0].round).toBe(cancelled!.round);

    // 待办归属：转交人收回待办、被转交人待办消失
    expect((await s.todo(s.u1.token)).map((item) => item.taskId)).toEqual([regainedTaskId]);
    expect(await s.todo(s.u3.token)).toEqual([]);

    // 审批历史：退回转交人记录（操作人为被转交人、备注为 null、记录直接转交人）
    const lastHistory = detail.history.at(-1)!;
    expect(lastHistory).toMatchObject({
      action: 'transfer_return',
      operatorId: s.u3.id,
      comment: null,
      targetUserId: s.u1.id,
      nodeId: 'approve_1',
      round: detail.history[0].round,
    });

    // 退回后能力清空；转交人处理收回的待办 → 流程通过
    expect((await s.detail(s.u3.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u1.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await fx.approve(regainedTaskId, { token: s.u1.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).instance.status).toBe('approved');
  });

  test('被转交人已处理（同意 / 再转交）后两动作不可用且服务端拒绝；转交链 A→B→C 仅直接转交关系生效', async () => {
    const s = await setupUndoFlow();
    // A(u1) 转交 B(u3)：B 获得待办；B 再转交 C(u2)：C 获得待办
    const taskForB = await transferTo(s, s.u1.token, s.u3.id);
    const taskForC = await transferTo(s, s.u3.token, s.u2.id);

    // 能力字段：A 无任何转交能力（B 已再转交，A 不能越过 B 撤回）；B 可撤回 B→C；C 可退回 B
    expect((await s.detail(s.u1.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u3.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [taskForC],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u2.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [taskForC],
    });

    // A 尝试撤回 B→C 的任务：非直接转交人 → 403
    const byA = await fx.revokeTransfer(taskForC, { token: s.u1.token });
    expect(byA.status).toBe(403);
    expect(byA.body.message).toContain('仅转交人可撤回转交');
    // A 尝试撤回已被 B 处理的 A→B 任务：被转交人已处理 → 400
    const revokeProcessed = await fx.revokeTransfer(taskForB, { token: s.u1.token });
    expect(revokeProcessed.status).toBe(400);
    expect(revokeProcessed.body.message).toContain('被转交人已处理');
    // C 尝试越过 B 退回 A：只能退回直接转交人 B
    const returnByOther = await fx.returnTransfer(taskForC, { token: s.u1.token });
    expect(returnByOther.status).toBe(403);

    // B 撤回转交（B→C）：C 的任务取消，B 获得同节点同轮新待办
    const revoked = await fx.revokeTransfer(taskForC, { token: s.u3.token, comment: '收回' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    const afterRevoke = await s.detail(s.u3.token);
    expect(afterRevoke.tasks.find((item) => item.id === taskForC)?.status).toBe('cancelled');
    const regainedByB = afterRevoke.tasks.find(
      (item) => item.assigneeId === s.u3.id && item.status === 'pending' && item.nodeId === 'approve_1',
    );
    expect(regainedByB).toBeTruthy();
    expect((await s.todo(s.u3.token)).map((item) => item.taskId)).toEqual([regainedByB!.id]);
    expect(await s.todo(s.u2.token)).toEqual([]);
    // C 对已取消的任务退回 → 400
    const returnCancelled = await fx.returnTransfer(taskForC, { token: s.u2.token });
    expect(returnCancelled.status).toBe(400);
    expect(returnCancelled.body.message).toContain('已取消');

    // B 再次转交给 C → C 退回：任务只回到直接转交人 B（不会回到 A）
    const transferredAgain = await fx.transfer(regainedByB!.id, { token: s.u3.token, targetUserId: s.u2.id });
    expect(transferredAgain.status, JSON.stringify(transferredAgain.body)).toBe(200);
    const taskForCAgain = (await s.todo(s.u2.token))[0].taskId;
    const returned = await fx.returnTransfer(taskForCAgain, { token: s.u2.token, comment: '退回给 B' });
    expect(returned.status, JSON.stringify(returned.body)).toBe(200);
    const afterReturn = await s.detail(s.u3.token);
    expect(afterReturn.tasks.find((item) => item.id === taskForCAgain)?.status).toBe('cancelled');
    const regainedByB2 = afterReturn.tasks.find(
      (item) => item.assigneeId === s.u3.id && item.status === 'pending' && item.nodeId === 'approve_1',
    );
    expect(regainedByB2).toBeTruthy();
    expect(afterReturn.history.at(-1)).toMatchObject({
      action: 'transfer_return',
      operatorId: s.u2.id,
      comment: '退回给 B',
      targetUserId: s.u3.id,
    });
    expect((await s.todo(s.u3.token)).map((item) => item.taskId)).toEqual([regainedByB2!.id]);
    expect(await s.todo(s.u1.token)).toEqual([]);
    expect(await s.todo(s.u2.token)).toEqual([]);

    // B 处理收回的待办（同意）→ 流程通过；已处理/已取消任务均不能再撤回或退回
    expect((await fx.approve(regainedByB2!.id, { token: s.u3.token })).status).toBe(200);
    expect((await s.detail(s.u3.token)).instance.status).toBe('approved');
    const revokeAfterApprove = await fx.revokeTransfer(taskForC, { token: s.u3.token });
    expect(revokeAfterApprove.status).toBe(400);
    const returnAfterApprove = await fx.returnTransfer(taskForC, { token: s.u2.token });
    expect(returnAfterApprove.status).toBe(400);
  });

  test('被转交人同意后两动作均被拒绝（能力清空）', async () => {
    const s = await setupUndoFlow();
    const taskForB = await transferTo(s, s.u1.token, s.u3.id);
    expect((await fx.approve(taskForB, { token: s.u3.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).instance.status).toBe('approved');
    expect((await s.detail(s.u1.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.detail(s.u3.token)).capabilities).toMatchObject({
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const revokeAfterApprove = await fx.revokeTransfer(taskForB, { token: s.u1.token });
    expect(revokeAfterApprove.status).toBe(400);
    expect(revokeAfterApprove.body.message).toContain('被转交人已处理');
    const returnAfterApprove = await fx.returnTransfer(taskForB, { token: s.u3.token });
    expect(returnAfterApprove.status).toBe(400);
    expect(returnAfterApprove.body.message).toContain('被转交人已处理');
  });

  test('或签：同节点另一位审批人同意导致转交任务自动取消后，撤回转交能力消失且被拒绝', async () => {
    const s = await setupUndoFlow((definition, users) => {
      definition.nodes[1].approver = { type: 'user', userIds: [users.u1.id, users.u3.id] };
    });
    const [taskU1] = await s.todo(s.u1.token);
    const [colleagueTask] = await s.todo(s.u3.token);
    const transferred = await fx.transfer(taskU1.taskId, { token: s.u1.token, targetUserId: s.u2.id });
    expect(transferred.status, JSON.stringify(transferred.body)).toBe(200);
    const taskForU2 = (await s.todo(s.u2.token))[0].taskId;
    expect((await s.detail(s.u1.token)).capabilities.transferRevokeTaskIds).toEqual([taskForU2]);
    expect((await fx.approve(colleagueTask.taskId, { token: s.u3.token })).status).toBe(200);
    expect((await s.detail(s.u1.token)).capabilities.transferRevokeTaskIds).toEqual([]);
    const revokeCancelled = await fx.revokeTransfer(taskForU2, { token: s.u1.token });
    expect(revokeCancelled.status).toBe(400);
    expect(revokeCancelled.body.message).toContain('已取消');
  });

  test('非法请求：任务不存在 404、非转交任务不可撤回/退回、审批参数非法 400', async () => {
    const s = await setupUndoFlow();
    const [original] = await s.todo(s.u1.token);

    // 任务不存在 / 非法 id → 404
    for (const badId of [999999, 0, -1]) {
      const revokeRes = await fx.revokeTransfer(badId, { token: s.u1.token });
      expect(revokeRes.status, `revoke ${badId}`).toBe(404);
      expect(revokeRes.body.message).toContain('审批任务不存在');
      const returnRes = await fx.returnTransfer(badId, { token: s.u1.token });
      expect(returnRes.status, `return ${badId}`).toBe(404);
    }

    // 非转交产生的普通待办：撤回转交 / 退回转交人均 400
    const revokePlain = await fx.revokeTransfer(original.taskId, { token: s.u1.token });
    expect(revokePlain.status).toBe(400);
    expect(revokePlain.body.message).toContain('不是转交任务');
    const returnPlain = await fx.returnTransfer(original.taskId, { token: s.u1.token });
    expect(returnPlain.status).toBe(400);
    expect(returnPlain.body.message).toContain('不是转交任务');

    // 转交后：审批参数非对象 / 备注非字符串 / 超长 → 400，任务仍待处理
    const taskForB = await transferTo(s, s.u1.token, s.u3.id);
    const badBody = await fx.post(`/api/flow-center/tasks/${taskForB}/transfer-revoke`, [1, 2]);
    expect(badBody.status).toBe(400);
    expect(badBody.body.message).toContain('审批参数格式错误');
    const badComment = await fx.returnTransfer(taskForB, { token: s.u3.token, comment: 42 as unknown as string });
    expect(badComment.status).toBe(400);
    expect(badComment.body.message).toContain('审批备注格式错误');
    const tooLong = await fx.revokeTransfer(taskForB, { token: s.u1.token, comment: 'x'.repeat(501) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.message).toContain('审批备注不能超过 500 个字符');
    expect((await s.todo(s.u3.token)).map((item) => item.taskId)).toEqual([taskForB]);

    // 被转交人处理后实例结束：撤回转交 / 退回转交人均拒绝，状态不再变化
    expect((await fx.approve(taskForB, { token: s.u3.token })).status).toBe(200);
    const revokeEnded = await fx.revokeTransfer(taskForB, { token: s.u1.token });
    expect(revokeEnded.status).toBe(400);
    expect(revokeEnded.body.message).toContain('被转交人已处理');
    const returnEnded = await fx.returnTransfer(taskForB, { token: s.u3.token });
    expect(returnEnded.status).toBe(400);
    expect(returnEnded.body.message).toContain('被转交人已处理');
    expect((await s.detail(s.u1.token)).instance.status).toBe('approved');
  });
});
