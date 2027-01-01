import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  twoStepWithBackEdgesDefinition,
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
  detail: (token: string) => Promise<FlowDetailBody>;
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

describe('v3 目标节点流转：结束=通过、更早审批=重审、开始=退回发起人可重新提交、成环可运行（Seam A）', () => {
  async function setupTwoStep(
    options: {
      toApprove1?: boolean;
      toStart?: boolean;
      fromFirstToStart?: boolean;
      customize?: (definition: FlowDefinitionBody) => void;
    } = {},
  ): Promise<SetupTwoStepResult> {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    await fx.grantMenus(u1.id, ['flow-center']);
    await fx.grantMenus(u2.id, ['flow-center']);
    const definition = twoStepWithBackEdgesDefinition(u1.id, u2.id, options);
    options.customize?.(definition);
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
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const token1 = await fx.login('approver1');
    const token2 = await fx.login('approver2');
    const todoTask = async (token: string): Promise<{ taskId: number; nodeId: string } | undefined> => {
      const res = await fx.flowCenterGet('/todo', token);
      expect(res.status).toBe(200);
      return res.body.data.list[0];
    };
    const detail = async (token: string): Promise<FlowDetailBody> => {
      const res = await fx.flowCenterGet(`/instances/${instance.id}`, token);
      expect(res.status).toBe(200);
      return res.body.data as FlowDetailBody;
    };
    return { form, formMenu, u1, u2, applicant, record, instance, token1, token2, todoTask, detail };
  }

  test('目标更早审批节点：回到该节点重新审批（历史保留、重新生成待办），之后可继续审批通过', async () => {
    const s = await setupTwoStep({
      toApprove1: true,
      customize: (definition) => {
        const backEdge = definition.edges.find((edge) => edge.id === 'e_approve1');
        if (backEdge) {
          backEdge.button = { name: '退回部门', icon: 'RefreshLeft' };
        }
      },
    });
    const firstTask = await s.todoTask(s.token1);
    expect(firstTask?.nodeId).toBe('approve_1');
    expect((await fx.approve(firstTask!.taskId, { token: s.token1, comment: '同意' })).status).toBe(200);

    const secondTask = await s.todoTask(s.token2);
    expect(secondTask?.nodeId).toBe('approve_2');
    // 审批按钮接口 = 当前节点出线快照（名称/图标/目标）；v3 无独立退回按钮组与驳回目标
    const detailAtB = await s.detail(s.applicant.token);
    expect(detailAtB.actionButtons).toEqual([
      {
        edgeId: 'e3',
        targetNodeId: 'end',
        targetNodeName: '结束',
        targetNodeType: 'end',
        buttonId: null,
        code: null,
        name: '同意',
        label: '同意',
        icon: '',
        visible: true,
        commentEnabled: false,
      },
      {
        edgeId: 'e_approve1',
        targetNodeId: 'approve_1',
        targetNodeName: '部门审批',
        targetNodeType: 'approval',
        buttonId: null,
        code: null,
        name: '退回部门',
        label: '退回部门',
        icon: 'RefreshLeft',
        visible: true,
        commentEnabled: false,
      },
    ]);
    expect(detailAtB.rejectButtons).toEqual([]);
    expect(detailAtB.rejectTargets).toEqual([]);

    // 点击「退回部门」：回到更早审批节点重新审批（实例保持 running、历史保留、目标节点重新生成待办）
    const returned = await fx.approve(secondTask!.taskId, {
      token: s.token2,
      comment: '材料不全',
      edgeId: 'e_approve1',
    });
    expect(returned.status, JSON.stringify(returned.body)).toBe(200);
    expect(returned.body.data.instance).toMatchObject({
      status: 'running',
      currentNodeId: 'approve_1',
      finishedAt: null,
    });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('pending');
    expect(await s.todoTask(s.token2)).toBeUndefined();
    const newTask = await s.todoTask(s.token1);
    expect(newTask?.nodeId).toBe('approve_1');
    expect(newTask!.taskId).not.toBe(firstTask!.taskId);

    const detailAfterReturn = await s.detail(s.applicant.token);
    expect(detailAfterReturn.history.map((item) => item.action)).toEqual(['approve', 'reject']);
    expect(detailAfterReturn.history[1]).toMatchObject({
      nodeId: 'approve_2',
      operatorId: s.u2.id,
      comment: '材料不全',
      targetNodeId: 'approve_1',
      targetNodeName: '部门审批',
      buttonId: null,
      buttonCode: null,
      buttonLabel: '退回部门',
    });
    expect(detailAfterReturn.tasks.find((task) => task.id === secondTask!.taskId)?.status).toBe('rejected');
    expect(detailAfterReturn.tasks.find((task) => task.id === newTask!.taskId)?.status).toBe('pending');
    // 进度回到活动路径：开始已完成、当前为部门审批、后续待处理
    expect(detailAfterReturn.progress.map((item) => [item.nodeId, item.status])).toEqual([
      ['start', 'done'],
      ['approve_1', 'current'],
      ['approve_2', 'pending'],
      ['end', 'pending'],
    ]);

    // 重新审批：部门审批（单出线可省略 edgeId）→ 总监审批重新生成待办 → 点击「同意」→ 通过
    expect((await fx.approve(newTask!.taskId, { token: s.token1 })).status).toBe(200);
    const thirdTask = await s.todoTask(s.token2);
    expect(thirdTask?.nodeId).toBe('approve_2');
    expect(thirdTask!.taskId).not.toBe(secondTask!.taskId);
    const approved = await fx.approve(thirdTask!.taskId, { token: s.token2, comment: '同意', edgeId: 'e3' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');

    const finalDetail = await s.detail(s.applicant.token);
    expect(finalDetail.history.map((item) => item.action)).toEqual(['approve', 'reject', 'approve', 'approve']);
    expect(finalDetail.history[3]).toMatchObject({ action: 'approve', targetNodeId: null, buttonLabel: '同意' });
    expect(finalDetail.actionButtons).toEqual([]);
    expect(finalDetail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'approve_1', nodeName: '部门审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'approve_2', nodeName: '总监审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'done', multiMode: null },
    ]);
  });

  test('目标开始节点：退回发起人（实例与记录 rejected），发起人可编辑并重新提交', async () => {
    const s = await setupTwoStep({
      toApprove1: true,
      toStart: true,
      customize: (definition) => {
        // 开始节点四向出线（bottom）与四向入线（left，退回发起人）锚点字段不影响运行时流转语义
        const edgeById = new Map(definition.edges.map((edge) => [edge.id, edge]));
        edgeById.get('e1')!.sourceAnchor = 'bottom';
        edgeById.get('e2')!.targetAnchor = 'top';
        edgeById.get('e_approve1')!.targetAnchor = 'bottom';
        edgeById.get('e_start')!.targetAnchor = 'left';
      },
    });
    const firstTask = await s.todoTask(s.token1);
    expect((await fx.approve(firstTask!.taskId, { token: s.token1 })).status).toBe(200);
    const secondTask = await s.todoTask(s.token2);
    expect(secondTask?.nodeId).toBe('approve_2');

    // 按钮快照：目标开始节点的出线
    const detailBefore = await s.detail(s.applicant.token);
    expect(
      detailBefore.actionButtons.map((button) => [
        button.edgeId,
        button.name,
        button.targetNodeId,
        button.targetNodeType,
      ]),
    ).toEqual([
      ['e3', '同意', 'end', 'end'],
      ['e_approve1', '退回部门', 'approve_1', 'approval'],
      ['e_start', '驳回', 'start', 'start'],
    ]);

    // 非法按钮：不属于本节点出线 / 目标与按钮不一致 → 400 且任务仍待处理
    const badEdge = await fx.reject(secondTask!.taskId, { token: s.token2, edgeId: 'e2' });
    expect(badEdge.status).toBe(400);
    expect(badEdge.body.message).toContain('审批按钮不合法');
    const mismatch = await fx.reject(secondTask!.taskId, {
      token: s.token2,
      edgeId: 'e_start',
      targetNodeId: 'approve_1',
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.message).toContain('驳回目标');
    const badTarget = await fx.reject(secondTask!.taskId, { token: s.token2, targetNodeId: 'approve_2' });
    expect(badTarget.status).toBe(400);
    expect(badTarget.body.message).toContain('驳回目标');
    expect((await s.todoTask(s.token2))?.taskId).toBe(secondTask!.taskId);

    // 退回发起人 → 实例与记录 rejected、待办清空、历史记录驳回目标与按钮名称
    const rejected = await fx.reject(secondTask!.taskId, {
      token: s.token2,
      comment: '重新填写',
      edgeId: 'e_start',
    });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.data.instance).toMatchObject({ status: 'rejected', currentNodeId: null });
    expect(rejected.body.data.instance.finishedAt).toBeTruthy();
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('rejected');
    expect(await s.todoTask(s.token2)).toBeUndefined();
    expect(await s.todoTask(s.token1)).toBeUndefined();

    const rejectedDetail = await s.detail(s.applicant.token);
    expect(rejectedDetail.instance.status).toBe('rejected');
    expect(rejectedDetail.rejectTargets).toEqual([]);
    expect(rejectedDetail.rejectButtons).toEqual([]);
    expect(rejectedDetail.actionButtons).toEqual([]);
    expect(rejectedDetail.history.at(-1)).toMatchObject({
      action: 'reject',
      targetNodeId: 'start',
      targetNodeName: '开始',
      buttonLabel: '驳回',
    });
    expect(rejectedDetail.progress.map((item) => [item.nodeId, item.status])).toEqual([
      ['start', 'done'],
      ['approve_1', 'done'],
      ['approve_2', 'pending'],
    ]);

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

    // 新实例：部门审批同意 → 总监审批按 targetNodeId 指定退回部门（驳回接口兼容按目标节点匹配出线）
    expect((await fx.approve(newTask!.taskId, { token: s.token1 })).status).toBe(200);
    const directorTask = await s.todoTask(s.token2);
    expect(directorTask?.nodeId).toBe('approve_2');
    const backToDept = await fx.reject(directorTask!.taskId, {
      token: s.token2,
      comment: '退回部门复核',
      targetNodeId: 'approve_1',
    });
    expect(backToDept.status, JSON.stringify(backToDept.body)).toBe(200);
    expect(backToDept.body.data.instance).toMatchObject({
      id: newInstance.id,
      status: 'running',
      currentNodeId: 'approve_1',
    });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('pending');
    const backTask = await s.todoTask(s.token1);
    expect(backTask?.nodeId).toBe('approve_1');
    const newDetailRes = await fx.flowCenterGet(`/instances/${newInstance.id}`, s.applicant.token);
    expect(newDetailRes.status).toBe(200);
    const newDetail = newDetailRes.body.data as FlowDetailBody;
    expect(newDetail.history.map((item) => item.action)).toEqual(['approve', 'reject']);
    expect(newDetail.history[1]).toMatchObject({
      targetNodeId: 'approve_1',
      targetNodeName: '部门审批',
      comment: '退回部门复核',
      buttonLabel: '退回部门',
    });
  });

  test('审批接口同样按目标节点语义流转：点击指向开始节点的出线即退回发起人', async () => {
    const s = await setupTwoStep({ toStart: true });
    const firstTask = await s.todoTask(s.token1);
    expect((await fx.approve(firstTask!.taskId, { token: s.token1 })).status).toBe(200);
    const secondTask = await s.todoTask(s.token2);
    const rejected = await fx.approve(secondTask!.taskId, {
      token: s.token2,
      comment: '退回修改',
      edgeId: 'e_start',
    });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.data.instance).toMatchObject({ status: 'rejected', currentNodeId: null });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('rejected');
    const detail = await s.detail(s.applicant.token);
    expect(detail.history.at(-1)).toMatchObject({
      action: 'reject',
      targetNodeId: 'start',
      targetNodeName: '开始',
      buttonLabel: '驳回',
    });
  });

  test('多出线必须指定按钮；成环流程可多轮往返后通过', async () => {
    const s = await setupTwoStep({ toApprove1: true, toStart: true, fromFirstToStart: true });
    const firstTask = await s.todoTask(s.token1);
    // 部门审批有多条出线（同意 / 退回发起人）：缺省 edgeId 400 且任务仍待处理
    const missingEdge = await fx.approve(firstTask!.taskId, { token: s.token1 });
    expect(missingEdge.status).toBe(400);
    expect(missingEdge.body.message).toContain('多个审批按钮');
    expect((await s.todoTask(s.token1))?.taskId).toBe(firstTask!.taskId);

    // 第一轮：部门同意 → 总监退回部门 → 部门同意 → 总监再退回发起人（场景可重新发起，这里改用第二实例验证完整环）
    expect((await fx.approve(firstTask!.taskId, { token: s.token1, edgeId: 'e2' })).status).toBe(200);
    const director1 = await s.todoTask(s.token2);
    expect((await fx.approve(director1!.taskId, { token: s.token2, edgeId: 'e_approve1' })).status).toBe(200);
    const deptAgain = await s.todoTask(s.token1);
    expect((await fx.approve(deptAgain!.taskId, { token: s.token1, edgeId: 'e2' })).status).toBe(200);
    const director2 = await s.todoTask(s.token2);
    const approved = await fx.approve(director2!.taskId, { token: s.token2, edgeId: 'e3' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');

    const detail = await s.detail(s.applicant.token);
    expect(detail.history.map((item) => [item.nodeId, item.action, item.targetNodeId])).toEqual([
      ['approve_1', 'approve', null],
      ['approve_2', 'reject', 'approve_1'],
      ['approve_1', 'approve', null],
      ['approve_2', 'approve', null],
    ]);
    expect(detail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'approve_1', nodeName: '部门审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'approve_2', nodeName: '总监审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'done', multiMode: null },
    ]);
  });
});
