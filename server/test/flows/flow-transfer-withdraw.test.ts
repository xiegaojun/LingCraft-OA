import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  singleApprovalDefinition,
  twoStepDefinition,
  type FlowDefinitionBody,
  type FlowDetailBody,
  type FlowInstanceBody,
  type FlowItemBody,
  type FlowStartedItemBody,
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

interface SetupResult {
  form: { id: number; name: string };
  formMenu: { id: number };
  flow: FlowItemBody;
  u1: { id: number };
  u2: { id: number };
  u3: { id: number };
  applicant: { id: number; token: string };
  record: { id: number };
  instance: FlowInstanceBody;
  token1: string;
  token2: string;
  token3: string;
  todo: (token: string) => Promise<FlowTodoItemBody[]>;
  detail: (instanceId: number, token: string) => Promise<FlowDetailBody>;
  started: (token: string) => Promise<FlowStartedItemBody[]>;
}

async function setupFlow(
  options: {
    definition?: 'twoStep' | 'single';
    customize?: (
      definition: FlowDefinitionBody,
      users: { u1: { id: number }; u2: { id: number }; u3: { id: number } },
    ) => void;
  } = {},
): Promise<SetupResult> {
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
  const flow = await fx.createFlow({ name: '转交撤回流程', formId: form.id, definition });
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
  expect(submitted.status).toBe(200);
  const instance = submitted.body.data.instance as FlowInstanceBody;
  const token1 = await fx.login('approver1');
  const token2 = await fx.login('approver2');
  const token3 = await fx.login('approver3');
  const todo = async (token: string): Promise<FlowTodoItemBody[]> => {
    const res = await fx.flowCenterGet('/todo', token);
    expect(res.status).toBe(200);
    return res.body.data.list as FlowTodoItemBody[];
  };
  const detail = async (instanceId: number, token: string): Promise<FlowDetailBody> => {
    const res = await fx.flowCenterGet(`/instances/${instanceId}`, token);
    expect(res.status).toBe(200);
    return res.body.data as FlowDetailBody;
  };
  const started = async (token: string): Promise<FlowStartedItemBody[]> => {
    const res = await fx.flowCenterGet('/started', token);
    expect(res.status).toBe(200);
    return res.body.data.list as FlowStartedItemBody[];
  };
  return {
    form,
    formMenu,
    flow,
    u1,
    u2,
    u3,
    applicant,
    record,
    instance,
    token1,
    token2,
    token3,
    todo,
    detail,
    started,
  };
}

describe('转交：当前待办转给另一启用用户（Seam A）', () => {
  test('转交后新审批人收到待办、原任务标记已转交并记入历史；仅处理人可转交，目标须为启用用户且不能是自己', async () => {
    const s = await setupFlow();
    const [task] = await s.todo(s.token1);
    expect(task.nodeId).toBe('approve_1');

    // 非处理人转交 → 403
    const byOther = await fx.transfer(task.taskId, { token: s.token2, targetUserId: s.u3.id });
    expect(byOther.status).toBe(403);

    // 非法目标：自己 / 不存在 / 已停用 → 400，任务仍待处理
    const toSelf = await fx.transfer(task.taskId, { token: s.token1, targetUserId: s.u1.id });
    expect(toSelf.status).toBe(400);
    expect(toSelf.body.message).toContain('不能转交给自己');
    const toMissing = await fx.transfer(task.taskId, { token: s.token1, targetUserId: 999999 });
    expect(toMissing.status).toBe(400);
    expect(toMissing.body.message).toContain('不存在或已停用');
    const disabled = await fx.createUser('disabled3');
    const disableRes = await fx.updateUser(disabled.id, { status: 'disabled' });
    expect(disableRes.status).toBe(200);
    const toDisabled = await fx.transfer(task.taskId, { token: s.token1, targetUserId: disabled.id });
    expect(toDisabled.status).toBe(400);
    expect(toDisabled.body.message).toContain('不存在或已停用');
    expect((await s.todo(s.token1)).map((item) => item.taskId)).toEqual([task.taskId]);

    // 正常转交：approver1 → approver3
    const transferred = await fx.transfer(task.taskId, {
      token: s.token1,
      targetUserId: s.u3.id,
      comment: '请代为审批',
    });
    expect(transferred.status).toBe(200);
    expect(transferred.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });

    // 原审批人待办消失、已办出现转交记录；新审批人收到待办（新任务）
    expect(await s.todo(s.token1)).toEqual([]);
    const doneRes = await fx.flowCenterGet('/done', s.token1);
    expect(doneRes.status).toBe(200);
    expect(doneRes.body.data.list[0]).toMatchObject({ action: 'transfer', comment: '请代为审批', nodeId: 'approve_1' });
    const newTodo = await s.todo(s.token3);
    expect(newTodo).toHaveLength(1);
    expect(newTodo[0]).toMatchObject({ nodeId: 'approve_1', instanceId: s.instance.id });
    expect(newTodo[0].taskId).not.toBe(task.taskId);

    // 详情：原任务 transferred，新任务 pending；历史 action=transfer 且记录转交目标用户
    const detail = await s.detail(s.instance.id, s.applicant.token);
    expect(detail.tasks.find((item) => item.id === task.taskId)?.status).toBe('transferred');
    expect(detail.tasks.find((item) => item.id === newTodo[0].taskId)).toMatchObject({
      assigneeId: s.u3.id,
      status: 'pending',
    });
    expect(detail.instance.currentNodeId).toBe('approve_1');
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({
      action: 'transfer',
      nodeId: 'approve_1',
      operatorId: s.u1.id,
      comment: '请代为审批',
      targetUserId: s.u3.id,
      targetUserName: 'approver3',
    });

    // 原任务不能再被处理（幂等：已处理任务重复转交/同意均被拒）
    const transferAgain = await fx.transfer(task.taskId, { token: s.token1, targetUserId: s.u2.id });
    expect(transferAgain.status).toBe(400);
    expect(transferAgain.body.message).toContain('已处理');
    const approveOld = await fx.approve(task.taskId, { token: s.token1 });
    expect(approveOld.status).toBe(400);
    expect(approveOld.body.message).toContain('已处理');

    // 新审批人可继续处理：同意 → 流转至下一节点 approver2 → 同意 → 通过
    expect((await fx.approve(newTodo[0].taskId, { token: s.token3, comment: '代为同意' })).status).toBe(200);
    const nextTodo = await s.todo(s.token2);
    expect(nextTodo).toHaveLength(1);
    expect(nextTodo[0].nodeId).toBe('approve_2');
    expect((await fx.approve(nextTodo[0].taskId, { token: s.token2 })).status).toBe(200);
    const finalDetail = await s.detail(s.instance.id, s.applicant.token);
    expect(finalDetail.instance.status).toBe('approved');
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');
  });
});

describe('撤回：发起人仅在实例审批中时可撤回（Seam A）', () => {
  test('撤回后实例与记录 withdrawn、待办取消、历史记录撤回；发起人可编辑记录并重新提交创建新实例；重复撤回被拒', async () => {
    const s = await setupFlow();
    const [task] = await s.todo(s.token1);

    // 非发起人撤回 → 403
    const byApprover = await fx.withdraw(s.instance.id, { token: s.token1 });
    expect(byApprover.status).toBe(403);
    expect(byApprover.body.message).toContain('仅发起人可撤回');
    // 不存在实例 → 404
    expect((await fx.withdraw(999999, { token: s.applicant.token })).status).toBe(404);

    // 发起人撤回（审批中）→ 实例与记录 withdrawn
    const withdrawn = await fx.withdraw(s.instance.id, { token: s.applicant.token, comment: '不请了' });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.instance).toMatchObject({ status: 'withdrawn', currentNodeId: null });
    expect(withdrawn.body.data.instance.finishedAt).toBeTruthy();
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('withdrawn');

    // 审批人待办消失（任务被取消）；详情历史记录撤回动作
    expect(await s.todo(s.token1)).toEqual([]);
    const detail = await s.detail(s.instance.id, s.applicant.token);
    expect(detail.instance.status).toBe('withdrawn');
    expect(detail.tasks[0]).toMatchObject({ id: task.taskId, status: 'cancelled' });
    expect(detail.history.at(-1)).toMatchObject({
      action: 'withdraw',
      operatorId: s.applicant.id,
      comment: '不请了',
    });

    // 幂等：重复撤回被拒且状态不再变化；已随实例结束的待办任务不能处理
    const finishedAt = withdrawn.body.data.instance.finishedAt;
    const withdrawAgain = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(withdrawAgain.status).toBe(400);
    expect(withdrawAgain.body.message).toContain('不能重复撤回');
    const afterAgain = await s.detail(s.instance.id, s.applicant.token);
    expect(afterAgain.instance.status).toBe('withdrawn');
    expect(afterAgain.instance.finishedAt).toBe(finishedAt);
    expect(afterAgain.history).toHaveLength(1);
    const approveCancelled = await fx.approve(task.taskId, { token: s.token1 });
    expect(approveCancelled.status).toBe(400);
    expect(approveCancelled.body.message).toContain('已取消');

    // 撤回后记录可编辑并重新提交 → 新实例
    const edited = await fx.updateRecord(
      s.form.id,
      s.record.id,
      { reason: '取消年假', days: 0 },
      { token: s.applicant.token, menuId: s.formMenu.id },
    );
    expect(edited.status).toBe(200);
    const resubmitted = await fx.submit(s.form.id, s.record.id, { token: s.applicant.token, menuId: s.formMenu.id });
    expect(resubmitted.status).toBe(200);
    const newInstance = resubmitted.body.data.instance as FlowInstanceBody;
    expect(newInstance.id).not.toBe(s.instance.id);
    expect(newInstance).toMatchObject({ status: 'running', currentNodeId: 'approve_1', recordTitle: '取消年假' });
    const record = await fx.getRecord(s.form.id, s.record.id, s.applicant.token);
    expect(record.flowStatus).toBe('pending');
    expect(record.flowInstanceId).toBe(newInstance.id);
    expect(await s.todo(s.token1)).toHaveLength(1);

    // 审批通过后不可撤回：旧实例仍为 withdrawn，不再重复流转
    const [newTask] = await s.todo(s.token1);
    expect((await fx.approve(newTask.taskId, { token: s.token1 })).status).toBe(200);
    const [directorTask] = await s.todo(s.token2);
    expect((await fx.approve(directorTask.taskId, { token: s.token2 })).status).toBe(200);
    const withdrawApproved = await fx.withdraw(newInstance.id, { token: s.applicant.token });
    expect(withdrawApproved.status).toBe(400);
    expect(withdrawApproved.body.message).toContain('已结束');
    expect((await s.detail(newInstance.id, s.applicant.token)).instance.status).toBe('approved');
  });

  test('驳回至开始节点（rejected）与已通过（approved）的实例不可撤回', async () => {
    // rejected：单节点点击指向开始节点的出线（退回发起人）
    const s = await setupFlow({
      definition: 'single',
      customize: (definition) => {
        definition.edges.push({
          id: 'e_reject',
          sourceNodeId: 'approve_1',
          targetNodeId: 'start',
          button: { name: '退回发起人' },
        });
      },
    });
    const [task] = await s.todo(s.token1);
    expect((await fx.reject(task.taskId, { token: s.token1, comment: '不同意', edgeId: 'e_reject' })).status).toBe(200);
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('rejected');
    const withdrawRejected = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(withdrawRejected.status).toBe(400);
    expect(withdrawRejected.body.message).toContain('已结束');
    expect((await s.detail(s.instance.id, s.applicant.token)).instance.status).toBe('rejected');

    // approved：重新提交后同意通过
    await fx.updateRecord(
      s.form.id,
      s.record.id,
      { reason: '修改后重新提交' },
      { token: s.applicant.token, menuId: s.formMenu.id },
    );
    const resubmitted = await fx.submit(s.form.id, s.record.id, { token: s.applicant.token, menuId: s.formMenu.id });
    expect(resubmitted.status).toBe(200);
    const newInstance = resubmitted.body.data.instance as FlowInstanceBody;
    const [newTask] = await s.todo(s.token1);
    expect((await fx.approve(newTask.taskId, { token: s.token1, edgeId: 'e2' })).status).toBe(200);
    const withdrawApproved = await fx.withdraw(newInstance.id, { token: s.applicant.token });
    expect(withdrawApproved.status).toBe(400);
    expect(withdrawApproved.body.message).toContain('已结束');
    expect((await s.detail(newInstance.id, s.applicant.token)).instance.status).toBe('approved');
  });
});

describe('撤回截止条件与动作能力字段（#105，Seam A）', () => {
  test('当前停留节点无人处理时能力为 true（详情/记录流程详情/我发起的）；流转到后续节点仍无人处理时可撤回', async () => {
    const s = await setupFlow();
    const recordDetail = async (token: string): Promise<FlowDetailBody> => {
      const res = await fx.get(`/api/flows/records/${s.form.id}/${s.record.id}/detail`, token);
      expect(res.status).toBe(200);
      return res.body.data.detail as FlowDetailBody;
    };

    // 提交后停留在第一审批节点且无人处理：发起人的详情、「我发起的」与记录流程详情均返回可撤回能力
    expect((await s.detail(s.instance.id, s.applicant.token)).capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await recordDetail(s.applicant.token)).capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.started(s.applicant.token))[0].capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
    });
    // 能力按当前用户计算：审批人不是发起人，能力为 false（撤回接口仍 403）
    expect((await s.detail(s.instance.id, s.token1)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await recordDetail(s.token1)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });

    // 第一审批节点同意后流转到第二审批节点（尚无人处理）：发起人仍可撤回
    const [firstTask] = await s.todo(s.token1);
    expect((await fx.approve(firstTask.taskId, { token: s.token1 })).status).toBe(200);
    const movedDetail = await s.detail(s.instance.id, s.applicant.token);
    expect(movedDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    expect(movedDetail.capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await recordDetail(s.applicant.token)).capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.started(s.applicant.token))[0]).toMatchObject({
      currentNodeId: 'approve_2',
      capabilities: { withdrawInstance: true },
    });
    const withdrawn = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.instance.status).toBe('withdrawn');

    // 已撤回：能力字段变为 false
    expect((await s.detail(s.instance.id, s.applicant.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await recordDetail(s.applicant.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.started(s.applicant.token))[0].capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
    });
  });

  test('会签部分同意（节点尚未结束）后能力为 false，直接撤回被服务端拒绝', async () => {
    const s = await setupFlow({
      definition: 'single',
      customize: (definition, users) => {
        const node = definition.nodes[1];
        node.multiMode = 'and';
        node.approver = { type: 'user', userIds: [users.u1.id, users.u2.id] };
      },
    });
    const [task] = await s.todo(s.token1);
    expect((await fx.approve(task.taskId, { token: s.token1 })).status).toBe(200);
    const partialDetail = await s.detail(s.instance.id, s.applicant.token);
    expect(partialDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(partialDetail.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.started(s.applicant.token))[0].capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
    });
    const recordRes = await fx.get(`/api/flows/records/${s.form.id}/${s.record.id}/detail`, s.applicant.token);
    expect(recordRes.status).toBe(200);
    expect((recordRes.body.data.detail as FlowDetailBody).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const withdrawRes = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(withdrawRes.status).toBe(400);
    expect(withdrawRes.body.message).toContain('已有处理记录');
    expect(withdrawRes.body.message).toContain('不能撤回');
    expect((await s.detail(s.instance.id, s.applicant.token)).instance.status).toBe('running');
  });

  test('转交后当前节点已有处理记录时能力为 false，直接撤回被服务端拒绝', async () => {
    const s = await setupFlow();
    const [task] = await s.todo(s.token1);
    expect((await fx.transfer(task.taskId, { token: s.token1, targetUserId: s.u3.id })).status).toBe(200);
    expect((await s.detail(s.instance.id, s.applicant.token)).capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.started(s.applicant.token))[0].capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
    });
    const withdrawRes = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(withdrawRes.status).toBe(400);
    expect(withdrawRes.body.message).toContain('已有处理记录');
  });

  test('退回后重新到达同一节点（第 2 轮无人处理）：上一轮处理记录不阻塞本轮撤回，可撤回实例', async () => {
    const s = await setupFlow({
      customize: (definition) => {
        definition.edges.push({
          id: 'e_back',
          sourceNodeId: 'approve_2',
          targetNodeId: 'approve_1',
          button: { name: '退回部门' },
        });
      },
    });
    const [firstTask] = await s.todo(s.token1);
    expect((await fx.approve(firstTask.taskId, { token: s.token1 })).status).toBe(200);
    const [directorTask] = await s.todo(s.token2);
    expect((await fx.approve(directorTask.taskId, { token: s.token2, edgeId: 'e_back' })).status).toBe(200);
    const backDetail = await s.detail(s.instance.id, s.applicant.token);
    expect(backDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    // 审批1 第 2 轮尚无任何处理（上一轮同意 / 审批2 退回均属旧轮次）：发起人可撤回
    expect(backDetail.capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    expect((await s.started(s.applicant.token))[0].capabilities).toEqual({
      withdrawInstance: true,
      withdrawApproveTaskIds: [],
    });
    const withdrawRes = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.data.instance).toMatchObject({ status: 'withdrawn', currentNodeId: null });
    const afterWithdraw = await s.detail(s.instance.id, s.applicant.token);
    expect(afterWithdraw.tasks.find((item) => item.nodeId === 'approve_1' && item.round === 2)?.status).toBe(
      'cancelled',
    );
    expect(afterWithdraw.history.at(-1)).toMatchObject({
      action: 'withdraw',
      nodeId: 'approve_1',
      round: 2,
      operatorId: s.applicant.id,
    });
    expect(afterWithdraw.capabilities.withdrawInstance).toBe(false);
  });

  test('节点第 2 轮本轮已有人处理（会签部分同意）时能力为 false，直接撤回被服务端拒绝；本轮完成流转后恢复可撤回', async () => {
    const s = await setupFlow({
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
    // 审批1 第 1 轮会签：u1、u3 同意 → 审批2 第 1 轮
    const [u1First] = await s.todo(s.token1);
    expect((await fx.approve(u1First.taskId, { token: s.token1 })).status).toBe(200);
    const [u3First] = await s.todo(s.token3);
    expect((await fx.approve(u3First.taskId, { token: s.token3 })).status).toBe(200);
    // 审批2 第 1 轮退回 → 审批1 第 2 轮（u1、u3 待办）
    const [directorTask] = await s.todo(s.token2);
    expect((await fx.approve(directorTask.taskId, { token: s.token2, edgeId: 'e_back' })).status).toBe(200);
    // 审批1 第 2 轮 u1 部分同意（会签尚未结束，仍停留在审批1 第 2 轮）→ 本轮已有人处理，不可撤回
    const [u1Second] = await s.todo(s.token1);
    expect((await fx.approve(u1Second.taskId, { token: s.token1 })).status).toBe(200);
    const partialDetail = await s.detail(s.instance.id, s.applicant.token);
    expect(partialDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    expect(partialDetail.capabilities).toEqual({
      withdrawInstance: false,
      withdrawApproveTaskIds: [],
      transferRevokeTaskIds: [],
      transferReturnTaskIds: [],
    });
    const denied = await fx.withdraw(s.instance.id, { token: s.applicant.token });
    expect(denied.status).toBe(400);
    expect(denied.body.message).toContain('已有处理记录');
    expect(denied.body.message).toContain('不能撤回');
    // u3 同意完成审批1 第 2 轮 → 流转至审批2 第 2 轮（本轮无人处理，旧轮次退回记录不阻塞）→ 恢复可撤回
    const [u3Second] = await s.todo(s.token3);
    expect((await fx.approve(u3Second.taskId, { token: s.token3 })).status).toBe(200);
    const movedDetail = await s.detail(s.instance.id, s.applicant.token);
    expect(movedDetail.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    expect(movedDetail.capabilities.withdrawInstance).toBe(true);
  });
});
