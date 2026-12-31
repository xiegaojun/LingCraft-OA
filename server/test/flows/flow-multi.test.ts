import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { approverDefinition, flowFixtures, resetFlowFixtures, type FlowInstanceBody } from './fixtures.ts';

interface DetailTaskBody {
  id: number;
  nodeId: string;
  nodeName: string;
  assigneeId: number;
  assigneeName: string | null;
  status: string;
  comment: string | null;
  completedAt: string | null;
}

interface DetailBody {
  instance: FlowInstanceBody;
  progress: Array<{ nodeId: string; nodeName: string; nodeType: string; status: string; multiMode: string | null }>;
  tasks: DetailTaskBody[];
  history: Array<{ operatorId: number; action: string; comment: string | null }>;
}

const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

describe('多人审批方式：或签 / 会签（Seam A）', () => {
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

  async function setupTwoApprovers(multiMode?: string) {
    const form = await fx.createForm();
    const approver1 = await fx.createUser('approver1');
    const approver2 = await fx.createUser('approver2');
    await fx.grantMenus(approver1.id, ['flow-center']);
    await fx.grantMenus(approver2.id, ['flow-center']);
    const flow = await fx.createFlow({
      name: '多人审批',
      formId: form.id,
      definition: approverDefinition({ type: 'user', userIds: [approver1.id, approver2.id] }, { multiMode }),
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
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const approver1Token = await fx.login('approver1');
    const approver2Token = await fx.login('approver2');
    const task1 = (await fx.flowCenterGet('/todo', approver1Token)).body.data.list[0] as { taskId: number };
    const task2 = (await fx.flowCenterGet('/todo', approver2Token)).body.data.list[0] as { taskId: number };
    return {
      form,
      flow,
      record,
      applicant,
      approver1,
      approver2,
      instance,
      approver1Token,
      approver2Token,
      taskId1: task1.taskId,
      taskId2: task2.taskId,
    };
  }

  test('或签（or，缺省默认）：任一审批人同意即通过节点，其余待办被取消；详情展示任务处理状态与或签标记', async () => {
    const ctx = await setupTwoApprovers();
    // 省略 multiMode 时规范化为 or（或签，默认）
    const savedFlow = (await fx.get(`/api/flows/${ctx.flow.id}`)).body.data as {
      definition: { nodes: Array<{ id: string; multiMode?: string }> };
    };
    expect(savedFlow.definition.nodes.find((node) => node.id === 'approve_1')?.multiMode).toBe('or');
    expect(await fx.taskIdsFor(ctx.instance.id)).toHaveLength(2);

    // 审批人一同意 → 节点立即通过（单节点流程到达结束），实例与记录 approved
    const approved = await fx.approve(ctx.taskId1, { token: ctx.approver1Token, comment: '或签同意' });
    expect(approved.status).toBe(200);
    const finished = approved.body.data.instance as FlowInstanceBody;
    expect(finished).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(ctx.form.id, ctx.record.id)).flowStatus).toBe('approved');

    // 审批人二的待办被取消：待办为空、已办为空（未处理过）
    expect((await fx.flowCenterGet('/todo', ctx.approver2Token)).body.data.list).toHaveLength(0);
    expect((await fx.flowCenterGet('/done', ctx.approver2Token)).body.data.list).toHaveLength(0);
    // 尝试处理已取消的任务 → 400 明确提示
    const cancelledApprove = await fx.approve(ctx.taskId2, { token: ctx.approver2Token });
    expect(cancelledApprove.status).toBe(400);
    expect(cancelledApprove.body.message).toContain('已取消');

    // 流程详情：任务处理状态（谁同意 / 谁被取消）、进度带或签标记
    const detailRes = await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token);
    expect(detailRes.status).toBe(200);
    const detail = detailRes.body.data as DetailBody;
    expect(detail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'approve_1', nodeName: '部门审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'done', multiMode: null },
    ]);
    expect(detail.tasks).toHaveLength(2);
    const taskOf1 = detail.tasks.find((item) => item.assigneeId === ctx.approver1.id)!;
    const taskOf2 = detail.tasks.find((item) => item.assigneeId === ctx.approver2.id)!;
    expect(taskOf1).toMatchObject({
      id: ctx.taskId1,
      nodeId: 'approve_1',
      nodeName: '部门审批',
      assigneeName: '审批人一',
      status: 'approved',
      comment: '或签同意',
    });
    expect(taskOf1.completedAt).toMatch(DATETIME_PATTERN);
    expect(taskOf2).toMatchObject({
      id: ctx.taskId2,
      nodeId: 'approve_1',
      assigneeName: '审批人二',
      status: 'cancelled',
      comment: null,
    });
    expect(taskOf2.completedAt).toMatch(DATETIME_PATTERN);
    // 审批历史只包含实际同意的一条
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ operatorId: ctx.approver1.id, action: 'approve', comment: '或签同意' });
  });

  test('会签（and）：全部审批人同意才通过；详情展示各位审批人任务状态与会签标记', async () => {
    const ctx = await setupTwoApprovers('and');
    const savedFlow = (await fx.get(`/api/flows/${ctx.flow.id}`)).body.data as {
      definition: { nodes: Array<{ id: string; multiMode?: string }> };
    };
    expect(savedFlow.definition.nodes.find((node) => node.id === 'approve_1')?.multiMode).toBe('and');

    // 审批人一同意 → 仍在部门审批节点，审批人二仍有待办
    const first = await fx.approve(ctx.taskId1, { token: ctx.approver1Token, comment: '会签一' });
    expect(first.status).toBe(200);
    expect(first.body.data.instance as FlowInstanceBody).toMatchObject({
      status: 'running',
      currentNodeId: 'approve_1',
    });
    expect((await fx.flowCenterGet('/todo', ctx.approver2Token)).body.data.list).toHaveLength(1);

    const midDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(midDetail.progress[1]).toMatchObject({ nodeId: 'approve_1', status: 'current', multiMode: 'and' });
    const midTask1 = midDetail.tasks.find((item) => item.assigneeId === ctx.approver1.id)!;
    const midTask2 = midDetail.tasks.find((item) => item.assigneeId === ctx.approver2.id)!;
    expect(midTask1).toMatchObject({ status: 'approved', comment: '会签一' });
    expect(midTask2).toMatchObject({ status: 'pending', comment: null, completedAt: null });

    // 审批人二同意 → 节点完成，实例通过；全部任务 approved
    const second = await fx.approve(ctx.taskId2, { token: ctx.approver2Token, comment: '会签二' });
    expect(second.status).toBe(200);
    expect((second.body.data.instance as FlowInstanceBody).status).toBe('approved');
    const doneDetail = (await fx.flowCenterGet(`/instances/${ctx.instance.id}`, ctx.applicant.token)).body
      .data as DetailBody;
    expect(doneDetail.tasks.map((item) => [item.assigneeId, item.status])).toEqual([
      [ctx.approver1.id, 'approved'],
      [ctx.approver2.id, 'approved'],
    ]);
    expect(doneDetail.progress.every((item) => item.status === 'done')).toBe(true);
  });
});
