import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  singleApprovalDefinition,
  threeStepDefinition,
  twoStepDefinition,
  twoStepWithReturnDefinition,
  type FlowDefinitionBody,
  type FlowDetailBody,
  type FlowInstanceBody,
} from './fixtures.ts';

interface SetupTwoStepResult {
  form: { id: number; name: string };
  formMenu: { id: number };
  u1: { id: number };
  u2: { id: number };
  applicant: { id: number; token: string };
  record: { id: number };
  instance: FlowInstanceBody;
  token1: string;
  token2: string;
  todoTask: (token: string) => Promise<{ taskId: number; nodeId: string } | undefined>;
}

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

describe('驳回：默认退回上一审批节点、退回线目标选择与退回开始节点（Seam A）', () => {
  async function setupTwoStep(
    options: { returnOptions?: { toApprove1?: boolean; toStart?: boolean } } = {},
  ): Promise<SetupTwoStepResult> {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    await fx.grantMenus(u1.id, ['flow-center']);
    await fx.grantMenus(u2.id, ['flow-center']);
    const definition = options.returnOptions
      ? twoStepWithReturnDefinition(u1.id, u2.id, options.returnOptions)
      : twoStepDefinition(u1.id, u2.id);
    await fx.createFlow({ name: '两节点审批', formId: form.id, definition });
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
    const todoTask = async (token: string): Promise<{ taskId: number; nodeId: string } | undefined> => {
      const res = await fx.flowCenterGet('/todo', token);
      expect(res.status).toBe(200);
      return res.body.data.list[0];
    };
    return { form, formMenu, u1, u2, applicant, record, instance, token1, token2, todoTask };
  }

  async function detailOf(instanceId: number, token: string): Promise<FlowDetailBody> {
    const res = await fx.flowCenterGet(`/instances/${instanceId}`, token);
    expect(res.status).toBe(200);
    return res.body.data as FlowDetailBody;
  }

  test('无退回线：驳回默认退回上一审批节点，实例保持审批中、目标节点重新出现待办、审批历史保留，可继续审批通过', async () => {
    const s = await setupTwoStep();
    const firstTask = await s.todoTask(s.token1);
    expect(firstTask?.nodeId).toBe('approve_1');
    expect((await fx.approve(firstTask!.taskId, { token: s.token1, comment: '同意' })).status).toBe(200);

    const secondTask = await s.todoTask(s.token2);
    expect(secondTask?.nodeId).toBe('approve_2');
    // 详情中的驳回目标：无退回线 → 仅上一审批节点（默认）
    const detailBefore = await detailOf(s.instance.id, s.applicant.token);
    expect(detailBefore.rejectTargets).toEqual([{ nodeId: 'approve_1', nodeName: '部门审批' }]);

    const rejected = await fx.reject(secondTask!.taskId, { token: s.token2, comment: '材料不全' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.instance).toMatchObject({
      status: 'running',
      currentNodeId: 'approve_1',
      finishedAt: null,
    });

    // 记录仍为 pending；审批人二待办消失；审批人一重新收到 approve_1 的待办（新任务）
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('pending');
    expect(await s.todoTask(s.token2)).toBeUndefined();
    const newTask = await s.todoTask(s.token1);
    expect(newTask?.nodeId).toBe('approve_1');
    expect(newTask!.taskId).not.toBe(firstTask!.taskId);

    // 审批历史保留：同意 + 驳回（含目标节点）；旧任务标记 rejected，新任务 pending
    const detailAfter = await detailOf(s.instance.id, s.applicant.token);
    expect(detailAfter.history.map((item) => item.action)).toEqual(['approve', 'reject']);
    expect(detailAfter.history[1]).toMatchObject({
      nodeId: 'approve_2',
      operatorId: s.u2.id,
      comment: '材料不全',
      targetNodeId: 'approve_1',
      targetNodeName: '部门审批',
      targetUserId: null,
    });
    expect(detailAfter.tasks.find((task) => task.id === secondTask!.taskId)?.status).toBe('rejected');
    expect(detailAfter.tasks.find((task) => task.id === newTask!.taskId)?.status).toBe('pending');
    // 当前节点为第一个审批节点且无退回线：驳回目标默认退回开始节点
    expect(detailAfter.rejectTargets).toEqual([{ nodeId: 'start', nodeName: '开始' }]);

    // 重新审批：同意 → 总监审批重新生成任务 → 同意 → 实例与记录通过
    expect((await fx.approve(newTask!.taskId, { token: s.token1 })).status).toBe(200);
    const thirdTask = await s.todoTask(s.token2);
    expect(thirdTask?.nodeId).toBe('approve_2');
    expect(thirdTask!.taskId).not.toBe(secondTask!.taskId);
    expect((await fx.approve(thirdTask!.taskId, { token: s.token2 })).status).toBe(200);
    const finalDetail = await detailOf(s.instance.id, s.applicant.token);
    expect(finalDetail.instance.status).toBe('approved');
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');
  });

  test('有退回线：可选择退回更早审批节点或开始节点；退回开始节点后记录 rejected 可编辑并重新提交创建新实例', async () => {
    const s = await setupTwoStep({ returnOptions: { toApprove1: true, toStart: true } });
    const firstTask = await s.todoTask(s.token1);
    expect((await fx.approve(firstTask!.taskId, { token: s.token1 })).status).toBe(200);
    const secondTask = await s.todoTask(s.token2);
    expect(secondTask?.nodeId).toBe('approve_2');

    // 驳回目标：默认上一审批节点在前，另有开始节点
    const detailBefore = await detailOf(s.instance.id, s.applicant.token);
    expect(detailBefore.rejectTargets).toEqual([
      { nodeId: 'approve_1', nodeName: '部门审批' },
      { nodeId: 'start', nodeName: '开始' },
    ]);

    // 非法目标：结束节点 / 节点自身 / 不存在节点 → 400 且任务仍待处理
    for (const badTarget of ['end', 'approve_2', 'not-exist']) {
      const bad = await fx.reject(secondTask!.taskId, { token: s.token2, targetNodeId: badTarget });
      expect(bad.status, `target ${badTarget}`).toBe(400);
      expect(bad.body.message).toContain('驳回目标');
    }
    expect((await s.todoTask(s.token2))?.taskId).toBe(secondTask!.taskId);

    // 选择退回开始节点（发起人）→ 实例与记录 rejected
    const rejected = await fx.reject(secondTask!.taskId, {
      token: s.token2,
      comment: '重新填写',
      targetNodeId: 'start',
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.instance).toMatchObject({ status: 'rejected', currentNodeId: null });
    expect(rejected.body.data.instance.finishedAt).toBeTruthy();
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('rejected');
    expect(await s.todoTask(s.token2)).toBeUndefined();
    expect(await s.todoTask(s.token1)).toBeUndefined();

    const rejectedDetail = await detailOf(s.instance.id, s.applicant.token);
    expect(rejectedDetail.instance.status).toBe('rejected');
    expect(rejectedDetail.rejectTargets).toEqual([]);
    expect(rejectedDetail.history.at(-1)).toMatchObject({
      action: 'reject',
      targetNodeId: 'start',
      targetNodeName: '开始',
    });

    // 发起人编辑记录（rejected 可编辑）并重新提交 → 创建新实例
    const edited = await fx.updateRecord(
      s.form.id,
      s.record.id,
      { reason: '补充材料后的年假', days: 5 },
      { token: s.applicant.token, menuId: s.formMenu.id },
    );
    expect(edited.status).toBe(200);
    expect(edited.body.data.reason).toBe('补充材料后的年假');
    const resubmitted = await fx.submit(s.form.id, s.record.id, { token: s.applicant.token, menuId: s.formMenu.id });
    expect(resubmitted.status).toBe(200);
    const newInstance = resubmitted.body.data.instance as FlowInstanceBody;
    expect(newInstance.id).not.toBe(s.instance.id);
    expect(newInstance).toMatchObject({
      status: 'running',
      currentNodeId: 'approve_1',
      recordTitle: '补充材料后的年假',
    });
    const recordResubmitted = await fx.getRecord(s.form.id, s.record.id, s.applicant.token);
    expect(recordResubmitted.flowStatus).toBe('pending');
    expect(recordResubmitted.flowInstanceId).toBe(newInstance.id);
    const newTask = await s.todoTask(s.token1);
    expect(newTask?.nodeId).toBe('approve_1');

    // 选择退回更早审批节点：同意 → 驳回至 approve_1 → 实例仍 running、approve_1 重新待办、记录仍 pending、历史保留
    expect((await fx.approve(newTask!.taskId, { token: s.token1 })).status).toBe(200);
    const directorTask = await s.todoTask(s.token2);
    expect(directorTask?.nodeId).toBe('approve_2');
    const backToDept = await fx.reject(directorTask!.taskId, {
      token: s.token2,
      comment: '退回部门复核',
      targetNodeId: 'approve_1',
    });
    expect(backToDept.status).toBe(200);
    expect(backToDept.body.data.instance).toMatchObject({
      id: newInstance.id,
      status: 'running',
      currentNodeId: 'approve_1',
    });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('pending');
    const backTask = await s.todoTask(s.token1);
    expect(backTask?.nodeId).toBe('approve_1');
    const newDetail = await detailOf(newInstance.id, s.applicant.token);
    expect(newDetail.history.map((item) => item.action)).toEqual(['approve', 'reject']);
    expect(newDetail.history[1]).toMatchObject({
      targetNodeId: 'approve_1',
      targetNodeName: '部门审批',
      comment: '退回部门复核',
    });
  });

  test('有退回线但省略目标时默认退回上一审批节点；首个审批节点驳回默认退回开始节点；重复处理同一任务被拒且状态不重复变化', async () => {
    // 有退回线（指向 approve_1 与 start）时省略 targetNodeId → 默认退回上一审批节点 approve_1
    const s = await setupTwoStep({ returnOptions: { toApprove1: true, toStart: true } });
    const firstTask = await s.todoTask(s.token1);
    expect((await fx.approve(firstTask!.taskId, { token: s.token1 })).status).toBe(200);
    const secondTask = await s.todoTask(s.token2);
    const defaultReject = await fx.reject(secondTask!.taskId, { token: s.token2 });
    expect(defaultReject.status).toBe(200);
    expect(defaultReject.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    const target = await s.todoTask(s.token1);
    expect(target?.nodeId).toBe('approve_1');

    // 幂等：已驳回的任务再次驳回 / 同意均返回 400，不产生新任务、历史不增加、当前节点不变
    const taskCountBefore = (await detailOf(s.instance.id, s.applicant.token)).tasks.length;
    const rejectAgain = await fx.reject(secondTask!.taskId, { token: s.token2 });
    expect(rejectAgain.status).toBe(400);
    expect(rejectAgain.body.message).toContain('已处理');
    const approveRejected = await fx.approve(secondTask!.taskId, { token: s.token2 });
    expect(approveRejected.status).toBe(400);
    expect(approveRejected.body.message).toContain('已处理');
    const afterIdempotent = await detailOf(s.instance.id, s.applicant.token);
    expect(afterIdempotent.instance.currentNodeId).toBe('approve_1');
    expect(afterIdempotent.history).toHaveLength(2);
    expect(afterIdempotent.tasks).toHaveLength(taskCountBefore);

    // 幂等：已同意的任务再次同意返回 400，不重复流转
    expect((await fx.approve(target!.taskId, { token: s.token1 })).status).toBe(200);
    const directorTask = await s.todoTask(s.token2);
    const historyBefore = (await detailOf(s.instance.id, s.applicant.token)).history.length;
    const approveAgain = await fx.approve(target!.taskId, { token: s.token1 });
    expect(approveAgain.status).toBe(400);
    expect(approveAgain.body.message).toContain('已处理');
    const afterApproveAgain = await detailOf(s.instance.id, s.applicant.token);
    expect(afterApproveAgain.history).toHaveLength(historyBefore);
    expect(afterApproveAgain.instance.currentNodeId).toBe('approve_2');
    expect((await s.todoTask(s.token2))?.taskId).toBe(directorTask!.taskId);

    // 首个审批节点（无上一审批节点）驳回默认退回开始节点 → 实例/记录 rejected
    const form = await fx.createForm('单节点表单');
    const approver = await fx.createUser('approver3');
    await fx.grantMenus(approver.id, ['flow-center']);
    await fx.createFlow({
      name: '单节点审批',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id], '部门审批'),
    });
    const menu = await fx.createFormMenu(form.id, '单节点菜单');
    const button = await fx.defaultButton(menu.id, 'submit');
    const applicant = await fx.createUserWithAccess('singleapplicant', {
      menuCodes: ['flow-center'],
      menuIds: [menu.id],
      buttonIds: [button.id],
    });
    const record = await fx.createRecord(form.id, { reason: '事假' }, { token: applicant.token, menuId: menu.id });
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: menu.id });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const approverToken = await fx.login('approver3');
    const todoRes = await fx.flowCenterGet('/todo', approverToken);
    const singleTask = todoRes.body.data.list[0] as { taskId: number };
    const singleDetail = await detailOf(instance.id, applicant.token);
    expect(singleDetail.rejectTargets).toEqual([{ nodeId: 'start', nodeName: '开始' }]);
    const singleReject = await fx.reject(singleTask.taskId, { token: approverToken, comment: '不同意' });
    expect(singleReject.status).toBe(200);
    expect(singleReject.body.data.instance).toMatchObject({ status: 'rejected', currentNodeId: null });
    expect((await fx.getRecord(form.id, record.id, applicant.token)).flowStatus).toBe('rejected');
  });
});

describe('退回线：保存校验（Seam A）', () => {
  test('合法退回线：从审批节点指向更早的审批节点或开始节点，不占用审批节点的普通出线；普通连线不携带 type', async () => {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    const definition = twoStepWithReturnDefinition(u1.id, u2.id, { toApprove1: true, toStart: true });
    const flow = await fx.createFlow({ name: '退回线流程', formId: form.id, definition });

    const returnEdges = flow.definition.edges.filter((edge) => edge.type === 'return');
    expect(returnEdges.map((edge) => `${edge.sourceNodeId}->${edge.targetNodeId}`).sort()).toEqual([
      'approve_2->approve_1',
      'approve_2->start',
    ]);
    const normalEdge = flow.definition.edges.find((edge) => edge.id === 'e2');
    expect(normalEdge?.type).toBeUndefined();
    // 普通出线仍唯一（approve_2 → end）
    const normalOutgoing = flow.definition.edges.filter(
      (edge) => edge.sourceNodeId === 'approve_2' && edge.type !== 'return',
    );
    expect(normalOutgoing.map((edge) => edge.targetNodeId)).toEqual(['end']);
  });

  test('非法退回线保存被拒：起点非审批节点 / 目标非更早节点 / 目标为结束或条件节点 / 带条件 / 类型不合法 / 缺少普通出线', async () => {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    const u3 = await fx.createUser('approver3');

    async function expectInvalid(definition: unknown, message: string): Promise<void> {
      const res = await fx.post('/api/flows', { name: '非法退回线', formId: form.id, definition });
      expect(res.status, `expected 400 for: ${message}`).toBe(400);
      expect(res.body.message).toContain(message);
    }

    // 起点不是审批节点：开始节点出发的退回线
    const fromStart = twoStepDefinition(u1.id, u2.id);
    fromStart.edges.push({ id: 'r_bad', sourceNodeId: 'start', targetNodeId: 'approve_2', type: 'return' });
    await expectInvalid(fromStart, '退回线「r_bad」只能从审批节点出发');

    // 目标为结束节点
    const toEnd = twoStepDefinition(u1.id, u2.id);
    toEnd.edges.push({ id: 'r_end', sourceNodeId: 'approve_1', targetNodeId: 'end', type: 'return' });
    await expectInvalid(toEnd, '退回线「r_end」的目标只能是更早的审批节点或开始节点');

    // 目标为更晚的审批节点（approve_1 的退回线指向 approve_3：不是更早节点）
    const lateDef = threeStepDefinition(u1.id, u2.id, u3.id);
    lateDef.edges.push({ id: 'r_late', sourceNodeId: 'approve_1', targetNodeId: 'approve_3', type: 'return' });
    await expectInvalid(lateDef, '退回线「r_late」的目标节点「总经理审批」不是更早的节点');

    // 目标为条件分支节点（不是审批节点或开始节点）
    const condDef: FlowDefinitionBody = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'app1',
          type: 'approval',
          name: '部门审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: [u1.id] },
        },
        { id: 'cond', type: 'condition', name: '条件分支', x: 540, y: 160 },
        {
          id: 'app2',
          type: 'approval',
          name: '总监审批',
          x: 760,
          y: 160,
          approver: { type: 'user', userIds: [u2.id] },
        },
        { id: 'end', type: 'end', name: '结束', x: 980, y: 160 },
      ],
      edges: [
        { id: 'c1', sourceNodeId: 'start', targetNodeId: 'app1' },
        { id: 'c2', sourceNodeId: 'app1', targetNodeId: 'cond' },
        {
          id: 'c3',
          sourceNodeId: 'cond',
          targetNodeId: 'app2',
          condition: { logic: 'and', rules: [{ field: 'days', operator: 'gt', value: 3 }] },
        },
        { id: 'c4', sourceNodeId: 'cond', targetNodeId: 'end' },
        { id: 'c5', sourceNodeId: 'app2', targetNodeId: 'end' },
      ],
    };
    condDef.edges.push({ id: 'r_cond', sourceNodeId: 'app2', targetNodeId: 'cond', type: 'return' });
    await expectInvalid(condDef, '退回线「r_cond」的目标只能是更早的审批节点或开始节点');

    // 退回线不能配置条件
    const withCondition = twoStepDefinition(u1.id, u2.id);
    withCondition.edges.push({
      id: 'r_cond2',
      sourceNodeId: 'approve_2',
      targetNodeId: 'approve_1',
      type: 'return',
      condition: { logic: 'and', rules: [{ field: 'days', operator: 'gt', value: 3 }] },
    });
    await expectInvalid(withCondition, '退回线「r_cond2」不能配置条件');

    // 连线类型不合法
    const badType = twoStepDefinition(u1.id, u2.id);
    badType.edges.push({ id: 'e_badtype', sourceNodeId: 'approve_2', targetNodeId: 'approve_1', type: 'jump' });
    await expectInvalid(badType, '类型不合法');

    // 审批节点只有退回线、没有普通出线 → 仍须有且仅有一条普通出线
    const onlyReturn: FlowDefinitionBody = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: [u1.id] },
        },
        {
          id: 'approve_2',
          type: 'approval',
          name: '总监审批',
          x: 540,
          y: 160,
          approver: { type: 'user', userIds: [u2.id] },
        },
        { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
      ],
      edges: [
        { id: 'n1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'n2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2' },
        { id: 'n3', sourceNodeId: 'approve_2', targetNodeId: 'start', type: 'return' },
      ],
    };
    await expectInvalid(onlyReturn, '审批节点「总监审批」必须有且仅有一条出线');
  });
});
