import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures, legacyCcNodeDefinition, type FlowDetailBody } from './fixtures.ts';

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

/** 直接在测试库写入在途旧流程实例（发起时快照为 DSL v1）与待办任务，并回写业务记录流程状态 */
async function insertInFlightInstance(params: {
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  definition: unknown;
  currentNodeId: string | null;
  initiatorId: number;
  flowName?: string;
  flowId?: number;
  status?: string;
  tasks?: Array<{ nodeId: string; nodeName: string; assigneeId: number; status?: string }>;
}): Promise<number> {
  await queryRows(
    'INSERT INTO flow_instance ' +
      '(flow_id, flow_name, form_id, form_name, record_id, record_title, definition, status, current_node_id, initiator_id, started_at, finished_at, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NULL, NOW(), NOW())',
    [
      params.flowId ?? 1,
      params.flowName ?? '旧在途流程',
      params.formId,
      params.formName,
      params.recordId,
      params.recordTitle,
      JSON.stringify(params.definition),
      params.status ?? 'running',
      params.currentNodeId,
      params.initiatorId,
    ],
  );
  const rows = await queryRows<{ id: number }>(
    'SELECT id FROM flow_instance WHERE record_id = ? ORDER BY id DESC LIMIT 1',
    [params.recordId],
  );
  const instanceId = Number(rows[0].id);
  for (const task of params.tasks ?? []) {
    await queryRows(
      'INSERT INTO flow_task (instance_id, node_id, node_name, assignee_id, status, comment, created_at, completed_at) VALUES (?, ?, ?, ?, ?, NULL, NOW(), NULL)',
      [instanceId, task.nodeId, task.nodeName, task.assigneeId, task.status ?? 'pending'],
    );
  }
  await executeSql(
    `UPDATE \`lc_form_${params.formId}\` SET flow_status = 'pending', flow_instance_id = ? WHERE id = ?`,
    [instanceId, params.recordId],
  );
  return instanceId;
}

describe('旧流程定义与在途实例兼容（Seam A）', () => {
  test('旧流程定义读取带重构提示；不可发起新实例（400 提示按新模型重新设计）', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser', { menuCodes: ['flow-center'] });
    const form = await fx.createForm();
    const legacyDefinition = legacyCcNodeDefinition(approver.id, [ccUser.id]);
    await executeSql(
      'INSERT INTO flow_def (name, form_id, definition, is_deleted, created_at, updated_at) VALUES (?, ?, ?, 0, NOW(), NOW())',
      ['旧抄送流程', form.id, JSON.stringify(legacyDefinition)],
    );
    const flowRows = await queryRows<{ id: number }>("SELECT id FROM flow_def WHERE name = '旧抄送流程'");
    const legacyFlowId = Number(flowRows[0].id);

    const detailRes = await fx.get(`/api/flows/${legacyFlowId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.legacy).toBe(true);
    expect(detailRes.body.data.legacyMessage).toContain('重新设计');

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
    const submitted = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: legacyFlowId,
    });
    expect(submitted.status).toBe(400);
    expect(submitted.body.message).toContain('重新设计');
    const recordAfter = await fx.getRecord(form.id, record.id, applicant.token);
    expect(recordAfter.flowStatus).toBe('none');
    expect(recordAfter.flowInstanceId).toBeNull();
    const instances = await queryRows<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM flow_instance WHERE form_id = ?', [
      form.id,
    ]);
    expect(Number(instances[0].cnt)).toBe(0);
  });

  test('在途旧实例（条件分支 + 抄送节点快照）：审批时按快照求值条件、生成抄送并走完', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser', { menuCodes: ['flow-center'] });
    const form = await fx.createForm();
    const snapshot = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 0, y: 0 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          x: 0,
          y: 0,
          approver: { type: 'user', userIds: [approver.id] },
          multiMode: 'or',
        },
        { id: 'cond_1', type: 'condition', name: '天数判断', x: 0, y: 0 },
        { id: 'cc_1', type: 'cc', name: '备案抄送', x: 0, y: 0, recipients: { type: 'user', userIds: [ccUser.id] } },
        { id: 'end', type: 'end', name: '结束', x: 0, y: 0 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cond_1' },
        {
          id: 'e3',
          sourceNodeId: 'cond_1',
          targetNodeId: 'cc_1',
          condition: { logic: 'and', rules: [{ field: 'days', operator: 'gt', value: 3 }] },
        },
        { id: 'e4', sourceNodeId: 'cond_1', targetNodeId: 'end' },
        { id: 'e5', sourceNodeId: 'cc_1', targetNodeId: 'end' },
      ],
    };

    // 记录一（days = 5）：命中条件 → 经过抄送节点 → 结束
    const longRecord = await fx.createRecord(form.id, { reason: '长事假', days: 5 });
    const longInstanceId = await insertInFlightInstance({
      formId: form.id,
      formName: form.name,
      recordId: longRecord.id,
      recordTitle: '长事假',
      definition: snapshot,
      currentNodeId: 'approve_1',
      initiatorId: approver.id,
      flowName: '旧条件流程',
      tasks: [{ nodeId: 'approve_1', nodeName: '部门审批', assigneeId: approver.id }],
    });
    const approverToken = await fx.login('approver1');
    const todo = await fx.flowCenterGet('/todo', approverToken);
    expect(todo.status).toBe(200);
    const todoList = todo.body.data.list as Array<{ taskId: number; instanceId: number }>;
    expect(todoList.map((item) => item.instanceId)).toContain(longInstanceId);
    const taskId = todoList.find((item) => item.instanceId === longInstanceId)!.taskId;
    const approved = await fx.approve(taskId, { token: approverToken, comment: '同意' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ id: longInstanceId, status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(form.id, longRecord.id)).flowStatus).toBe('approved');

    // 抄送记录来自旧快照抄送节点（nodeId/nodeName 取抄送节点）
    const ccList = (await fx.flowCenterGet('/cc', ccUser.token)).body.data.list as Array<{
      instanceId: number;
      recordId: number;
      nodeId: string;
      nodeName: string;
    }>;
    expect(ccList).toHaveLength(1);
    expect(ccList[0]).toMatchObject({
      instanceId: longInstanceId,
      recordId: longRecord.id,
      nodeId: 'cc_1',
      nodeName: '备案抄送',
    });
    // 旧实例详情按旧快照返回进度（含条件节点与抄送节点）与默认按钮
    const detailRes = await fx.flowCenterGet(`/instances/${longInstanceId}`, approverToken);
    expect(detailRes.status).toBe(200);
    const detail = detailRes.body.data as FlowDetailBody;
    expect(detail.progress.map((item) => [item.nodeId, item.nodeType, item.status])).toEqual([
      ['start', 'start', 'done'],
      ['approve_1', 'approval', 'done'],
      ['cond_1', 'condition', 'done'],
      ['cc_1', 'cc', 'done'],
      ['end', 'end', 'done'],
    ]);
    expect(detail.history[0]).toMatchObject({ action: 'approve', buttonLabel: '同意' });

    // 记录二（days = 1）：不命中条件 → 默认分支直接到结束，不产生抄送
    const shortRecord = await fx.createRecord(form.id, { reason: '短事假', days: 1 });
    const shortInstanceId = await insertInFlightInstance({
      formId: form.id,
      formName: form.name,
      recordId: shortRecord.id,
      recordTitle: '短事假',
      definition: snapshot,
      currentNodeId: 'approve_1',
      initiatorId: approver.id,
      flowName: '旧条件流程',
      tasks: [{ nodeId: 'approve_1', nodeName: '部门审批', assigneeId: approver.id }],
    });
    const shortTodo = await fx.flowCenterGet('/todo', approverToken);
    const shortTask = (shortTodo.body.data.list as Array<{ taskId: number; instanceId: number }>).find(
      (item) => item.instanceId === shortInstanceId,
    );
    expect(shortTask).toBeTruthy();
    const shortApproved = await fx.approve(shortTask!.taskId, { token: approverToken });
    expect(shortApproved.status, JSON.stringify(shortApproved.body)).toBe(200);
    expect(shortApproved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    const shortCc = await queryRows<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM flow_cc_record WHERE instance_id = ?',
      [shortInstanceId],
    );
    expect(Number(shortCc[0].cnt)).toBe(0);
    const shortDetailRes = await fx.flowCenterGet(`/instances/${shortInstanceId}`, approverToken);
    expect((shortDetailRes.body.data as FlowDetailBody).progress.map((item) => item.nodeId)).toEqual([
      'start',
      'approve_1',
      'cond_1',
      'end',
    ]);
  });

  test('在途旧实例（退回线与旧按钮配置快照）：按旧语义同意、驳回并走完', async () => {
    const u1 = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const u2 = await fx.createUserWithAccess('approver2', { menuCodes: ['flow-center'] });
    const token1 = await fx.login('approver1');
    const token2 = await fx.login('approver2');
    const form = await fx.createForm();
    const snapshot = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 0, y: 0 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          x: 0,
          y: 0,
          approver: { type: 'user', userIds: [u1.id] },
          multiMode: 'or',
        },
        {
          id: 'approve_2',
          type: 'approval',
          name: '总监审批',
          x: 0,
          y: 0,
          approver: { type: 'user', userIds: [u2.id] },
          multiMode: 'or',
        },
        { id: 'end', type: 'end', name: '结束', x: 0, y: 0 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        {
          id: 'e2',
          sourceNodeId: 'approve_1',
          targetNodeId: 'approve_2',
          button: { buttonId: null, label: '报总监审批', icon: null, visible: true },
        },
        {
          id: 'e3',
          sourceNodeId: 'approve_2',
          targetNodeId: 'end',
          button: { buttonId: null, label: '总监同意', icon: null, visible: true },
        },
        { id: 'r_approve1', sourceNodeId: 'approve_2', targetNodeId: 'approve_1', type: 'return' },
        { id: 'r_start', sourceNodeId: 'approve_2', targetNodeId: 'start', type: 'return' },
      ],
    };

    // 实例一：总监审批详情返回旧版按钮组/退回目标/退回按钮；点击默认审批按钮沿旧按钮配置流转通过
    const recordA = await fx.createRecord(form.id, { reason: '旧实例甲', days: 2 });
    const instanceA = await insertInFlightInstance({
      formId: form.id,
      formName: form.name,
      recordId: recordA.id,
      recordTitle: '旧实例甲',
      definition: snapshot,
      currentNodeId: 'approve_2',
      initiatorId: u1.id,
      flowName: '旧退回流程',
      tasks: [{ nodeId: 'approve_2', nodeName: '总监审批', assigneeId: u2.id }],
    });
    await executeSql(
      'INSERT INTO flow_approval_record (instance_id, node_id, node_name, task_id, operator_id, action, comment, target_node_id, target_node_name, target_user_id, button_id, button_code, button_label, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NOW())',
      [instanceA, 'approve_1', '部门审批', u1.id, 'approve', '先同意'],
    );
    const detailRes = await fx.flowCenterGet(`/instances/${instanceA}`, token2);
    expect(detailRes.status).toBe(200);
    const detail = detailRes.body.data as FlowDetailBody;
    expect(detail.actionButtons).toHaveLength(1);
    expect(detail.actionButtons[0]).toMatchObject({
      edgeId: 'e3',
      targetNodeId: 'end',
      targetNodeName: '结束',
      label: '总监同意',
      name: '总监同意',
      code: 'action:approve',
      // 旧快照连线按钮未显式配 icon = 真无图标（不回退按钮目录/默认按钮图标）
      icon: '',
      visible: true,
    });
    expect(detail.rejectTargets).toEqual([
      { nodeId: 'approve_1', nodeName: '部门审批' },
      { nodeId: 'start', nodeName: '开始' },
    ]);
    expect(
      detail.rejectButtons.map((button) => [button.edgeId, button.targetNodeId, button.label, button.icon]),
    ).toEqual([
      ['r_approve1', 'approve_1', '驳回', ''],
      ['r_start', 'start', '驳回', ''],
    ]);

    const taskA = (
      (await fx.flowCenterGet('/todo', token2)).body.data.list as Array<{ taskId: number; instanceId: number }>
    ).find((item) => item.instanceId === instanceA)!;
    const approvedA = await fx.approve(taskA.taskId, { token: token2, comment: '总监通过' });
    expect(approvedA.status, JSON.stringify(approvedA.body)).toBe(200);
    expect(approvedA.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(form.id, recordA.id)).flowStatus).toBe('approved');
    const detailA = (await fx.flowCenterGet(`/instances/${instanceA}`, token2)).body.data as FlowDetailBody;
    expect(detailA.history.at(-1)).toMatchObject({
      nodeId: 'approve_2',
      action: 'approve',
      comment: '总监通过',
      buttonLabel: '总监同意',
    });

    // 实例二：旧退回线退回部门审批 → 重新生成待办 → 部门（旧按钮配置）→ 总监同意 → 通过
    const recordB = await fx.createRecord(form.id, { reason: '旧实例乙', days: 2 });
    const instanceB = await insertInFlightInstance({
      formId: form.id,
      formName: form.name,
      recordId: recordB.id,
      recordTitle: '旧实例乙',
      definition: snapshot,
      currentNodeId: 'approve_2',
      initiatorId: u1.id,
      flowName: '旧退回流程',
      tasks: [{ nodeId: 'approve_2', nodeName: '总监审批', assigneeId: u2.id }],
    });
    const taskB = (
      (await fx.flowCenterGet('/todo', token2)).body.data.list as Array<{ taskId: number; instanceId: number }>
    ).find((item) => item.instanceId === instanceB)!;
    const rejected = await fx.reject(taskB.taskId, { token: token2, comment: '退回复核', edgeId: 'r_approve1' });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.data.instance).toMatchObject({
      id: instanceB,
      status: 'running',
      currentNodeId: 'approve_1',
    });
    expect((await fx.getRecord(form.id, recordB.id)).flowStatus).toBe('pending');
    // 部门审批重新收到待办；总监待办消失
    const todo1 = (await fx.flowCenterGet('/todo', token1)).body.data.list as Array<{
      taskId: number;
      instanceId: number;
      nodeId: string;
    }>;
    const deptTask = todo1.find((item) => item.instanceId === instanceB);
    expect(deptTask?.nodeId).toBe('approve_1');
    const todo2 = (await fx.flowCenterGet('/todo', token2)).body.data.list as Array<{ instanceId: number }>;
    expect(todo2.find((item) => item.instanceId === instanceB)).toBeUndefined();

    const deptApproved = await fx.approve(deptTask!.taskId, { token: token1, comment: '复核同意' });
    expect(deptApproved.status, JSON.stringify(deptApproved.body)).toBe(200);
    expect(deptApproved.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    const directorTask = (
      (await fx.flowCenterGet('/todo', token2)).body.data.list as Array<{ taskId: number; instanceId: number }>
    ).find((item) => item.instanceId === instanceB)!;
    const finalApprove = await fx.approve(directorTask.taskId, { token: token2 });
    expect(finalApprove.status).toBe(200);
    expect(finalApprove.body.data.instance).toMatchObject({ id: instanceB, status: 'approved' });
    expect((await fx.getRecord(form.id, recordB.id)).flowStatus).toBe('approved');

    const detailB = (await fx.flowCenterGet(`/instances/${instanceB}`, token1)).body.data as FlowDetailBody;
    expect(detailB.history.map((item) => [item.action, item.nodeId, item.targetNodeId, item.buttonLabel])).toEqual([
      ['reject', 'approve_2', 'approve_1', '驳回'],
      ['approve', 'approve_1', null, '报总监审批'],
      ['approve', 'approve_2', null, '总监同意'],
    ]);
    expect(detailB.progress.every((item) => item.status === 'done')).toBe(true);
  });
});
