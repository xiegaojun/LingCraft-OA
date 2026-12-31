import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowDefinitionBody,
  type FlowDetailBody,
  type FlowInstanceBody,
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

interface BranchSetup {
  form: { id: number; name: string };
  u1: { id: number };
  u2: { id: number };
  applicant: { id: number; token: string };
  record: { id: number };
  instance: FlowInstanceBody;
  token1: string;
  token2: string;
  todoTask: (token: string) => Promise<{ taskId: number; nodeId: string } | undefined>;
  detail: (token?: string) => Promise<FlowDetailBody>;
}

/** v3 多按钮分支流程：开始 → 部门审批(u1) →（转总监 e_approve）总监审批(u2) → 结束；部门审批 →（直接归档 e_archive）结束 */
function branchDefinition(u1: number, u2: number): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 280,
        y: 160,
        approver: { type: 'user', userIds: [u1] },
      },
      {
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 520,
        y: 80,
        approver: { type: 'user', userIds: [u2] },
      },
      { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      {
        id: 'e_approve',
        sourceNodeId: 'approve_1',
        targetNodeId: 'approve_2',
        button: { name: '转总监审批', icon: 'User' },
      },
      {
        id: 'e_archive',
        sourceNodeId: 'approve_1',
        targetNodeId: 'end',
        button: { name: '直接归档', icon: 'FolderChecked' },
      },
      { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

describe('v3 连线即审批按钮：节点出线按钮快照、多按钮分支与审批历史（Seam A）', () => {
  async function setupBranch(): Promise<BranchSetup> {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    await fx.grantMenus(u1.id, ['flow-center']);
    await fx.grantMenus(u2.id, ['flow-center']);
    await fx.createFlow({ name: '按钮分支审批', formId: form.id, definition: branchDefinition(u1.id, u2.id) });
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
    const detail = async (token = applicant.token): Promise<FlowDetailBody> => {
      const res = await fx.flowCenterGet(`/instances/${instance.id}`, token);
      expect(res.status).toBe(200);
      return res.body.data as FlowDetailBody;
    };
    return { form, u1, u2, applicant, record, instance, token1, token2, todoTask, detail };
  }

  test('审批按钮接口返回节点出线快照（名称/图标/目标）；点击按钮沿对应出线流转并记录按钮名称', async () => {
    const s = await setupBranch();
    const task1 = await s.todoTask(s.token1);
    expect(task1?.nodeId).toBe('approve_1');

    // 审批按钮 = 当前节点全部出线快照：含 edgeId、名称（name/label）、图标、目标节点与目标类型；旧按钮目录字段为 null
    const detailAtA = await s.detail();
    expect(detailAtA.actionButtons).toEqual([
      {
        edgeId: 'e_approve',
        targetNodeId: 'approve_2',
        targetNodeName: '总监审批',
        targetNodeType: 'approval',
        buttonId: null,
        code: null,
        name: '转总监审批',
        label: '转总监审批',
        icon: 'User',
        visible: true,
        commentEnabled: false,
      },
      {
        edgeId: 'e_archive',
        targetNodeId: 'end',
        targetNodeName: '结束',
        targetNodeType: 'end',
        buttonId: null,
        code: null,
        name: '直接归档',
        label: '直接归档',
        icon: 'FolderChecked',
        visible: true,
        commentEnabled: false,
      },
    ]);
    expect(detailAtA.rejectButtons).toEqual([]);
    expect(detailAtA.rejectTargets).toEqual([]);

    // 多条出线：未指定 edgeId 400 且任务仍待处理；edgeId 不属于本节点出线 400
    const noEdge = await fx.approve(task1!.taskId, { token: s.token1, comment: '同意' });
    expect(noEdge.status).toBe(400);
    expect(noEdge.body.message).toContain('多个审批按钮');
    const wrongEdge = await fx.approve(task1!.taskId, { token: s.token1, edgeId: 'e3' });
    expect(wrongEdge.status).toBe(400);
    expect(wrongEdge.body.message).toContain('审批按钮不合法');
    expect((await s.todoTask(s.token1))?.taskId).toBe(task1!.taskId);

    // 点击「转总监审批」出线 → 流转到总监审批，历史记录所点按钮名称（buttonLabel）
    const moved = await fx.approve(task1!.taskId, { token: s.token1, comment: '转总监', edgeId: 'e_approve' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    const detailAtB = await s.detail();
    expect(detailAtB.history).toHaveLength(1);
    expect(detailAtB.history[0]).toMatchObject({
      nodeId: 'approve_1',
      nodeName: '部门审批',
      operatorId: s.u1.id,
      action: 'approve',
      comment: '转总监',
      targetNodeId: null,
      buttonId: null,
      buttonCode: null,
      buttonLabel: '转总监审批',
    });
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
    ]);
    expect(detailAtB.progress.map((item) => [item.nodeId, item.status])).toEqual([
      ['start', 'done'],
      ['approve_1', 'done'],
      ['approve_2', 'current'],
      ['end', 'pending'],
    ]);

    // 总监审批点击「同意」→ 结束节点 = 通过完成
    const task2 = await s.todoTask(s.token2);
    expect(task2?.nodeId).toBe('approve_2');
    const approved = await fx.approve(task2!.taskId, { token: s.token2, edgeId: 'e3' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');
    const finalDetail = await s.detail();
    expect(finalDetail.history.map((item) => item.buttonLabel)).toEqual(['转总监审批', '同意']);
    expect(finalDetail.actionButtons).toEqual([]);
    expect(finalDetail.progress.every((item) => item.status === 'done')).toBe(true);
  });

  test('分支出线指向结束节点：点击即通过完成（跳过后续审批）', async () => {
    const s = await setupBranch();
    const task1 = await s.todoTask(s.token1);
    const approved = await fx.approve(task1!.taskId, { token: s.token1, comment: '无需总监', edgeId: 'e_archive' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');
    expect(await s.todoTask(s.token2)).toBeUndefined();
    const detail = await s.detail();
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({
      nodeId: 'approve_1',
      action: 'approve',
      buttonLabel: '直接归档',
    });
    // 进度的实际路径：开始 → 部门审批 → 结束（未经过总监审批）
    expect(detail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'approve_1', nodeName: '部门审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'done', multiMode: null },
    ]);
  });

  test('多人会签节点：通过类按钮需全部同意才流转；退回类按钮立即完成节点并取消其余待办', async () => {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    await fx.grantMenus(u1.id, ['flow-center']);
    await fx.grantMenus(u2.id, ['flow-center']);
    const definition: FlowDefinitionBody = {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '会签审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: [u1.id, u2.id] },
          multiMode: 'and',
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        { id: 'e_back', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回发起人' } },
      ],
    };
    await fx.createFlow({ name: '会签审批', formId: form.id, definition });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const token1 = await fx.login('approver1');
    const token2 = await fx.login('approver2');
    const todoTask = async (token: string): Promise<{ taskId: number } | undefined> => {
      const res = await fx.flowCenterGet('/todo', token);
      expect(res.status).toBe(200);
      return res.body.data.list[0];
    };

    // 场景一：一人同意不够（仍停留在当前节点），另一人同意后才流转通过
    const record1 = await fx.createRecord(
      form.id,
      { reason: '会签通过', days: 2 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const sub1 = await fx.submit(form.id, record1.id, { token: applicant.token, menuId: formMenu.id });
    expect(sub1.status).toBe(200);
    const inst1 = sub1.body.data.instance as FlowInstanceBody;
    const task1 = await todoTask(token1);
    const firstApprove = await fx.approve(task1!.taskId, { token: token1, edgeId: 'e2' });
    expect(firstApprove.status).toBe(200);
    expect(firstApprove.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    const task2 = await todoTask(token2);
    const secondApprove = await fx.approve(task2!.taskId, { token: token2, edgeId: 'e2' });
    expect(secondApprove.status).toBe(200);
    expect(secondApprove.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    const detail1 = (await fx.flowCenterGet(`/instances/${inst1.id}`, applicant.token)).body.data as FlowDetailBody;
    expect(detail1.history.map((item) => item.buttonLabel)).toEqual(['同意', '同意']);
    expect(detail1.tasks.every((task) => task.status === 'approved')).toBe(true);

    // 场景二：退回类出线在会签节点立即生效：取消其余待办，实例置已驳回
    const record2 = await fx.createRecord(
      form.id,
      { reason: '会签退回', days: 2 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const sub2 = await fx.submit(form.id, record2.id, { token: applicant.token, menuId: formMenu.id });
    expect(sub2.status).toBe(200);
    const inst2 = sub2.body.data.instance as FlowInstanceBody;
    const backTask = await todoTask(token1);
    const backed = await fx.approve(backTask!.taskId, { token: token1, comment: '退回', edgeId: 'e_back' });
    expect(backed.status).toBe(200);
    expect(backed.body.data.instance).toMatchObject({ status: 'rejected', currentNodeId: null });
    expect((await fx.getRecord(form.id, record2.id, applicant.token)).flowStatus).toBe('rejected');
    expect(await todoTask(token2)).toBeUndefined();
    const detail2 = (await fx.flowCenterGet(`/instances/${inst2.id}`, applicant.token)).body.data as FlowDetailBody;
    expect(detail2.history.at(-1)).toMatchObject({
      action: 'reject',
      targetNodeId: 'start',
      buttonLabel: '退回发起人',
    });
    expect(detail2.tasks.find((task) => task.assigneeId === u2.id)?.status).toBe('cancelled');
  });
});
