import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  singleApprovalDefinition,
  twoStepDefinition,
  type FlowInstanceBody,
} from './fixtures.ts';

describe('提交审批：实例创建、快照、状态回写与按钮权限（Seam A）', () => {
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

  test('提交审批：写入 flow_status=pending 与 flow_instance_id，创建实例并快照流程定义；重复提交被拒绝', async () => {
    const form = await fx.createForm();
    const approver1 = await fx.createUser('approver1');
    const approver2 = await fx.createUser('approver2');
    // approver1 授予流程中心菜单（可看待办）；approver2 不授予（应 403）
    await fx.grantMenus(approver1.id, ['flow-center']);
    const flow = await fx.createFlow({
      name: '请假审批',
      formId: form.id,
      definition: singleApprovalDefinition([approver1.id], '部门审批'),
    });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const otherMenu = await fx.createFormMenu(form.id, '请假申请二');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', days: 3 },
      { token: applicant.token, menuId: formMenu.id },
    );
    expect(record.flowStatus).toBe('none');
    expect(record.flowInstanceId).toBeNull();

    // 未携带 X-Menu-Id → 403
    const noHeader = await fx.submit(form.id, record.id, { token: applicant.token });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.message).toContain('X-Menu-Id');

    // 携带不合法 X-Menu-Id → 400
    const badHeader = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: 'abc' as unknown as number,
    });
    expect(badHeader.status).toBe(400);
    expect(badHeader.body.message).toContain('X-Menu-Id 不合法');

    // 携带无 submit 按钮权限的菜单（请假申请二没有授予该用户）→ 403
    const wrongMenu = await fx.submit(form.id, record.id, { token: applicant.token, menuId: otherMenu.id });
    expect(wrongMenu.status).toBe(403);

    // 有菜单权限但未授予按钮权限 → 403
    const noButtonUser = await fx.createUserWithAccess('nobutton', { menuIds: [formMenu.id] });
    const noButton = await fx.submit(form.id, record.id, { token: noButtonUser.token, menuId: formMenu.id });
    expect(noButton.status).toBe(403);
    expect(noButton.body.message).toContain(`menu:${formMenu.id}:submit`);

    // 正常提交：单流程无需指定 flowId
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance).toMatchObject({
      flowId: flow.id,
      flowName: '请假审批',
      formId: form.id,
      formName: '请假单',
      recordId: record.id,
      recordTitle: '年假',
      status: 'running',
      currentNodeId: 'approve_1',
      currentNodeName: '部门审批',
      initiatorId: applicant.id,
      initiatorName: 'applicant',
      finishedAt: null,
    });
    expect(instance.startedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    // 记录回写：flow_status = pending，flow_instance_id = 实例 id
    const afterSubmit = await fx.getRecord(form.id, record.id, applicant.token);
    expect(afterSubmit.flowStatus).toBe('pending');
    expect(afterSubmit.flowInstanceId).toBe(instance.id);

    // 快照：提交后修改流程定义（节点改名、审批人改为 approver2）与删除流程，不影响已创建实例
    const updatedDef = singleApprovalDefinition([approver2.id], '总监审批');
    const updatedFlow = await fx.put(`/api/flows/${flow.id}`, {
      name: '请假审批（改）',
      formId: form.id,
      definition: updatedDef,
    });
    expect(updatedFlow.status).toBe(200);
    await fx.del(`/api/flows/${flow.id}`);

    // 审批人任务：approver1 有 1 条 pending 任务，approver2 没有
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(1);
    const todoApprover1 = await fx.flowCenterGet('/todo', await fx.login('approver1'));
    expect(todoApprover1.status).toBe(200);
    expect(todoApprover1.body.data.list).toHaveLength(1);
    expect(todoApprover1.body.data.list[0]).toMatchObject({
      taskId: tasks[0],
      instanceId: instance.id,
      nodeId: 'approve_1',
      nodeName: '部门审批',
      flowName: '请假审批',
      recordTitle: '年假',
    });
    const todoApprover2 = await fx.flowCenterGet('/todo', await fx.login('approver2'));
    expect(todoApprover2.status).toBe(403); // approver2 未授予流程中心菜单权限

    // 同一记录处于 pending 时再次提交被拒绝（即使换流程/换用户）
    await fx.createFlow({
      name: '请假审批B',
      formId: form.id,
      definition: singleApprovalDefinition([approver2.id], '审批B'),
    });
    const resubmit = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(resubmit.status).toBe(400);
    expect(resubmit.body.message).toContain('正在审批中');
  });

  test('实例快照沿用连线锚点字段（运行时不使用，不影响流转）', async () => {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');
    await fx.grantMenus(approver.id, ['flow-center']);
    const definition = singleApprovalDefinition([approver.id], '部门审批');
    definition.edges[0].sourceAnchor = 'right';
    definition.edges[0].targetAnchor = 'top';
    definition.edges[1].sourceAnchor = 'bottom';
    definition.edges[1].targetAnchor = 'left';
    const flow = await fx.createFlow({ name: '锚点审批', formId: form.id, definition });
    expect(flow.id).toBeGreaterThan(0);
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('anchor_applicant', {
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', days: 1 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;

    // 实例快照沿用定义中的锚点字段
    const rows = await queryRows<{ definition: unknown }>('SELECT definition FROM flow_instance WHERE id = ?', [
      instance.id,
    ]);
    const raw = rows[0].definition;
    const snapshot = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
      edges: Array<{ id: string; sourceAnchor?: string; targetAnchor?: string }>;
    };
    const snapshotEdges = new Map(snapshot.edges.map((edge) => [edge.id, edge]));
    expect(snapshotEdges.get('e1')).toMatchObject({ sourceAnchor: 'right', targetAnchor: 'top' });
    expect(snapshotEdges.get('e2')).toMatchObject({ sourceAnchor: 'bottom', targetAnchor: 'left' });

    // 运行时不使用锚点：审批通过沿出线流转到结束节点，实例正常通过
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(1);
    const approved = await fx.approve(tasks[0], { token: await fx.login('approver1') });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');
  });

  test('多流程选择：未指定流程或指定未绑定流程返回 400；指定 flowId 发起对应流程；未绑定流程的表单不可提交', async () => {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');
    const flowA = await fx.createFlow({
      name: '流程A',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id], '审批A'),
    });
    const flowB = await fx.createFlow({
      name: '流程B',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id], '审批B'),
    });
    const otherForm = await fx.createForm('报销单');
    const otherFlow = await fx.createFlow({
      name: '报销审批',
      formId: otherForm.id,
      definition: singleApprovalDefinition([approver.id], '财务审批'),
    });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const record1 = await fx.createRecord(form.id, { reason: '事假' }, { token: applicant.token, menuId: formMenu.id });
    const record2 = await fx.createRecord(form.id, { reason: '病假' }, { token: applicant.token, menuId: formMenu.id });

    // 多个流程时未指定 flowId → 400
    const missingFlow = await fx.submit(form.id, record1.id, { token: applicant.token, menuId: formMenu.id });
    expect(missingFlow.status).toBe(400);
    expect(missingFlow.body.message).toContain('请选择');

    // 指定未绑定到该表单的流程 → 400
    const wrongFlow = await fx.submit(form.id, record1.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: otherFlow.id,
    });
    expect(wrongFlow.status).toBe(400);
    expect(wrongFlow.body.message).toContain('未绑定到该表单');

    // 指定不存在的流程 → 400
    const ghostFlow = await fx.submit(form.id, record1.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: 999999,
    });
    expect(ghostFlow.status).toBe(400);
    expect(ghostFlow.body.message).toContain('流程不存在');

    // 选择流程 A
    const submittedA = await fx.submit(form.id, record1.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: flowA.id,
    });
    expect(submittedA.status).toBe(200);
    const instanceA = submittedA.body.data.instance as FlowInstanceBody;
    expect(instanceA).toMatchObject({
      flowId: flowA.id,
      flowName: '流程A',
      currentNodeId: 'approve_1',
      currentNodeName: '审批A',
    });
    expect(instanceA.recordTitle).toBe('事假');

    // 选择流程 B
    const submittedB = await fx.submit(form.id, record2.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: flowB.id,
    });
    expect(submittedB.status).toBe(200);
    expect((submittedB.body.data.instance as FlowInstanceBody).flowId).toBe(flowB.id);

    // 未绑定流程的表单提交 → 400
    const unboundForm = await fx.createForm('未绑定表单');
    const unboundRecord = await fx.createRecord(unboundForm.id, { reason: 'x' }); // admin 创建（申请人无该表单入口菜单）
    const unbound = await fx.submit(unboundForm.id, unboundRecord.id, { token: applicant.token, menuId: formMenu.id });
    expect(unbound.status).toBe(400);
    expect(unbound.body.message).toContain('未绑定流程');

    // 绑定流程列表（仅需登录）：返回表单绑定的流程（按 id 升序）
    const bound = await fx.get(`/api/flows/bound?formId=${form.id}`, applicant.token);
    expect(bound.status).toBe(200);
    expect(bound.body.data.flows).toEqual([
      { id: flowA.id, name: '流程A', initiatorSelectNodes: [] },
      { id: flowB.id, name: '流程B', initiatorSelectNodes: [] },
    ]);
    // 其他表单返回其绑定的流程；未绑定流程的表单返回空列表；表单不存在 404
    const boundOther = await fx.get(`/api/flows/bound?formId=${otherForm.id}`, applicant.token);
    expect(boundOther.body.data.flows).toEqual([{ id: otherFlow.id, name: '报销审批', initiatorSelectNodes: [] }]);
    expect((await fx.get(`/api/flows/bound?formId=${unboundForm.id}`, applicant.token)).body.data.flows).toEqual([]);
    expect((await fx.get('/api/flows/bound?formId=999999', applicant.token)).status).toBe(404);

    // 记录不存在 / 表单不存在
    const ghostRecord = await fx.submit(form.id, 999999, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: flowA.id,
    });
    expect(ghostRecord.status).toBe(404);
    expect(ghostRecord.body.message).toContain('记录不存在');
    const ghostForm = await fx.submit(999999, record1.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: flowA.id,
    });
    expect(ghostForm.status).toBe(404);
  });

  test('审批期间允许编辑但不可删除：pending 记录可更新（由编辑入口按钮权限控制），删除仍被拒绝', async () => {
    const form = await fx.createForm();
    const approver = await fx.createUser('approver1');
    await fx.grantMenus(approver.id, ['flow-center']);
    await fx.createFlow({ name: '请假审批', formId: form.id, definition: singleApprovalDefinition([approver.id]) });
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

    // 审批期间（pending）：允许更新（#87 F3：编辑入口纯保存，由入口按钮权限控制）
    const allowedPendingUpdate = await fx.updateRecord(
      form.id,
      record.id,
      { reason: '审批中改事由' },
      { token: applicant.token, menuId: formMenu.id },
    );
    expect(allowedPendingUpdate.status).toBe(200);
    expect((allowedPendingUpdate.body.data as Record<string, unknown>).reason).toBe('审批中改事由');
    expect((await fx.getRecord(form.id, record.id, applicant.token)).reason).toBe('审批中改事由');

    // 审批期间（pending）：删除被拒绝
    const blockedDelete = await fx.deleteRecord(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(blockedDelete.status).toBe(400);
    expect(blockedDelete.body.message).toContain('审批中');

    // 审批人同意 → 记录 approved，之后可编辑
    const taskId = (await fx.taskIdsFor(instance.id))[0];
    const approved = await fx.approve(taskId, { token: await fx.login('approver1'), comment: '同意' });
    expect(approved.status).toBe(200);
    const afterApprove = await fx.getRecord(form.id, record.id, applicant.token);
    expect(afterApprove.flowStatus).toBe('approved');
    expect(afterApprove.flowInstanceId).toBe(instance.id);
    const allowedUpdate = await fx.updateRecord(
      form.id,
      record.id,
      { reason: '审批后补充' },
      { token: applicant.token, menuId: formMenu.id },
    );
    expect(allowedUpdate.status).toBe(200);
    expect((allowedUpdate.body.data as Record<string, unknown>).reason).toBe('审批后补充');
  });

  test('两节点审批链：同意后沿连线流转，最后一位同意后实例与记录变为 approved，审批历史完整', async () => {
    const form = await fx.createForm();
    const approver1 = await fx.createUser('approver1');
    const approver2 = await fx.createUser('approver2');
    const flow = await fx.createFlow({
      name: '请假两级审批',
      formId: form.id,
      definition: twoStepDefinition(approver1.id, approver2.id),
    });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    // approver1 / approver2 授予流程中心菜单（待办/同意无需按钮权限码，由任务处理人校验）
    await fx.grantMenus(approver1.id, ['flow-center']);
    await fx.grantMenus(approver2.id, ['flow-center']);
    const approver1Token = await fx.login('approver1');
    const approver2Token = await fx.login('approver2');

    const record = await fx.createRecord(
      form.id,
      { reason: '婚假', days: 5 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance.currentNodeId).toBe('approve_1');

    const [task1] = await fx.taskIdsFor(instance.id);

    // 非处理人（审批人二 / 发起人）不可处理任务 → 403
    const wrongApprover = await fx.approve(task1, { token: approver2Token, comment: '越权' });
    expect(wrongApprover.status).toBe(403);
    expect(wrongApprover.body.message).toContain('仅任务处理人');
    const initiatorTry = await fx.approve(task1, { token: applicant.token, comment: '自批' });
    expect(initiatorTry.status).toBe(403);
    // 不存在的任务 → 404
    const ghostTask = await fx.approve(999999, { token: approver1Token });
    expect(ghostTask.status).toBe(404);

    // 审批人一同意（带意见）→ 流转到总监审批
    const firstApprove = await fx.approve(task1, { token: approver1Token, comment: '部门同意' });
    expect(firstApprove.status).toBe(200);
    const afterFirst = firstApprove.body.data.instance as FlowInstanceBody;
    expect(afterFirst).toMatchObject({ status: 'running', currentNodeId: 'approve_2', currentNodeName: '总监审批' });
    expect(afterFirst.finishedAt).toBeNull();
    expect((await fx.getRecord(form.id, record.id, applicant.token)).flowStatus).toBe('pending');

    // 已处理的任务不能重复处理（幂等）→ 400
    const repeat = await fx.approve(task1, { token: approver1Token, comment: '再次同意' });
    expect(repeat.status).toBe(400);
    expect(repeat.body.message).toContain('已处理');

    // 新任务：审批人一不在待办中，审批人二有待办
    const todo1 = await fx.flowCenterGet('/todo', approver1Token);
    expect(todo1.body.data.list).toHaveLength(0);
    const todo2 = await fx.flowCenterGet('/todo', approver2Token);
    expect(todo2.body.data.list).toHaveLength(1);
    const [task2] = (todo2.body.data.list as Array<{ taskId: number }>).map((item) => item.taskId);
    expect(task2).not.toBe(task1);

    // 审批人二同意（无意见）→ 到达结束节点，实例与记录 approved
    const secondApprove = await fx.approve(task2, { token: approver2Token, comment: '' });
    expect(secondApprove.status).toBe(200);
    const finished = secondApprove.body.data.instance as FlowInstanceBody;
    expect(finished).toMatchObject({ status: 'approved', currentNodeId: null, currentNodeName: null });
    expect(finished.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const finalRecord = await fx.getRecord(form.id, record.id, applicant.token);
    expect(finalRecord.flowStatus).toBe('approved');
    expect(finalRecord.flowInstanceId).toBe(instance.id);

    // 流程详情（发起人可查看）：只读业务数据 + 进度 + 审批历史
    const detailRes = await fx.flowCenterGet(`/instances/${instance.id}`, applicant.token);
    expect(detailRes.status).toBe(200);
    const detail = detailRes.body.data;
    expect(detail.instance).toMatchObject({
      id: instance.id,
      flowName: '请假两级审批',
      formName: '请假单',
      recordTitle: '婚假',
      status: 'approved',
      initiatorId: applicant.id,
      initiatorName: 'applicant',
    });
    // 业务记录数据（只读）与表单字段元数据
    expect(detail.record).toMatchObject({
      id: record.id,
      reason: '婚假',
      days: 5,
      flowStatus: 'approved',
      flowInstanceId: instance.id,
    });
    expect(detail.fields.map((field: { name: string; label: string }) => [field.name, field.label])).toEqual([
      ['reason', '请假事由'],
      ['days', '天数'],
    ]);
    // 进度：全部节点已完成
    expect(detail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'approve_1', nodeName: '部门审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'approve_2', nodeName: '总监审批', nodeType: 'approval', status: 'done', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'done', multiMode: null },
    ]);
    // 审批历史：节点、操作人、动作、意见、时间
    expect(detail.history).toHaveLength(2);
    expect(detail.history[0]).toMatchObject({
      nodeId: 'approve_1',
      nodeName: '部门审批',
      operatorId: approver1.id,
      operatorName: '审批人一',
      action: 'approve',
      comment: '部门同意',
    });
    expect(detail.history[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(detail.history[1]).toMatchObject({
      nodeId: 'approve_2',
      nodeName: '总监审批',
      operatorId: approver2.id,
      operatorName: '审批人二',
      action: 'approve',
      comment: null,
    });

    // 审批人一（已办）也可查看详情；未参与且未被授权流程中心的用户不可查看
    expect((await fx.flowCenterGet(`/instances/${instance.id}`, approver1Token)).status).toBe(200);
    const observer = await fx.createUserWithAccess('observer', { menuCodes: ['flow-center'] });
    const observerDetail = await fx.flowCenterGet(`/instances/${instance.id}`, observer.token);
    expect(observerDetail.status).toBe(403);
    expect(observerDetail.body.message).toContain('无权查看');
    // observer 没有该实例的任务，也不能处理任务
    const observerApprove = await fx.approve(task2, { token: observer.token });
    expect(observerApprove.status).toBe(403);

    // 我的已办：审批人一 1 条（部门审批/同意/部门同意），审批人二 1 条
    const done1 = await fx.flowCenterGet('/done', approver1Token);
    expect(done1.status).toBe(200);
    expect(done1.body.data.list).toHaveLength(1);
    expect(done1.body.data.list[0]).toMatchObject({
      taskId: task1,
      instanceId: instance.id,
      flowName: '请假两级审批',
      formName: '请假单',
      recordTitle: '婚假',
      nodeId: 'approve_1',
      nodeName: '部门审批',
      action: 'approve',
      comment: '部门同意',
      operatorId: approver1.id,
    });
    const done2 = await fx.flowCenterGet('/done', approver2Token);
    expect(done2.body.data.list[0]).toMatchObject({ taskId: task2, nodeName: '总监审批', comment: null });

    // 我发起的：发起人 1 条，状态 approved
    const started = await fx.flowCenterGet('/started', applicant.token);
    expect(started.status).toBe(200);
    expect(started.body.data.list).toHaveLength(1);
    expect(started.body.data.list[0]).toMatchObject({
      id: instance.id,
      flowId: flow.id,
      flowName: '请假两级审批',
      formId: form.id,
      formName: '请假单',
      recordId: record.id,
      recordTitle: '婚假',
      status: 'approved',
      currentNodeId: null,
      initiatorId: applicant.id,
    });
    // 其他用户发起的列表为空
    const startedOther = await fx.flowCenterGet('/started', approver1Token);
    expect(startedOther.body.data.list).toHaveLength(0);

    // 流程中心接口需 flow-center 菜单权限：无该菜单权限的普通用户 403
    const noCenter = await fx.createUserWithAccess('nocenter', { menuIds: [formMenu.id] });
    expect((await fx.flowCenterGet('/todo', noCenter.token)).status).toBe(403);
    expect((await fx.flowCenterGet('/done', noCenter.token)).status).toBe(403);
    expect((await fx.flowCenterGet('/started', noCenter.token)).status).toBe(403);
    expect((await fx.flowCenterGet(`/instances/${instance.id}`, noCenter.token)).status).toBe(403);
    expect((await fx.approve(task1, { token: noCenter.token })).status).toBe(403);
  });

  test('指定多名审批人（会签 and）：每位审批人都有待办，全部同意后节点才流转', async () => {
    const form = await fx.createForm();
    const approver1 = await fx.createUser('approver1');
    const approver2 = await fx.createUser('approver2');
    const definition = singleApprovalDefinition([approver1.id, approver2.id]);
    definition.nodes[1].multiMode = 'and';
    await fx.createFlow({ name: '多人审批', formId: form.id, definition });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    // 审批人授予流程中心权限
    const menus = (
      (await fx.get('/api/menus?pageSize=100')).body.data as { list: Array<{ id: number; code: string | null }> }
    ).list;
    const centerMenuId = menus.find((menu) => menu.code === 'flow-center')!.id;
    const role = await fx.createRole('center', { menuIds: [centerMenuId] });
    const users = (
      (await fx.get('/api/users?pageSize=100')).body.data as { list: Array<{ id: number; username: string }> }
    ).list;
    for (const username of ['approver1', 'approver2']) {
      const user = users.find((item) => item.username === username)!;
      await fx.put(`/api/users/${user.id}`, { roleIds: [role.id] });
    }
    const approver1Token = await fx.login('approver1');
    const approver2Token = await fx.login('approver2');

    const record = await fx.createRecord(form.id, { reason: '年假' }, { token: applicant.token, menuId: formMenu.id });
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance.currentNodeId).toBe('approve_1');

    // 两位审批人各有一条待办
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(2);
    const todo1 = await fx.flowCenterGet('/todo', approver1Token);
    const todo2 = await fx.flowCenterGet('/todo', approver2Token);
    expect(todo1.body.data.list).toHaveLength(1);
    expect(todo2.body.data.list).toHaveLength(1);
    const taskOfApprover1 = (todo1.body.data.list[0] as { taskId: number }).taskId;
    const taskOfApprover2 = (todo2.body.data.list[0] as { taskId: number }).taskId;

    // 审批人一同意：节点仍需审批人二处理，实例仍在部门审批节点
    const first = await fx.approve(taskOfApprover1, { token: approver1Token, comment: '一同意' });
    expect(first.status).toBe(200);
    const stillRunning = first.body.data.instance as FlowInstanceBody;
    expect(stillRunning).toMatchObject({ status: 'running', currentNodeId: 'approve_1', currentNodeName: '部门审批' });
    expect((await fx.getRecord(form.id, record.id)).flowStatus).toBe('pending');
    expect((await fx.flowCenterGet('/todo', approver1Token)).body.data.list).toHaveLength(0);
    expect((await fx.flowCenterGet('/todo', approver2Token)).body.data.list).toHaveLength(1);

    // 审批人二同意 → 到达结束节点，实例与记录 approved
    const second = await fx.approve(taskOfApprover2, { token: approver2Token, comment: '二同意' });
    expect(second.status).toBe(200);
    expect((second.body.data.instance as FlowInstanceBody).status).toBe('approved');
    expect((await fx.getRecord(form.id, record.id)).flowStatus).toBe('approved');

    // 审批历史包含两条记录（同一节点两位操作人）
    const detail = (await fx.flowCenterGet(`/instances/${instance.id}`, applicant.token)).body.data;
    expect(
      (detail.history as Array<{ nodeId: string; operatorId: number; comment: string }>).map((item) => [
        item.nodeId,
        item.operatorId,
        item.comment,
      ]),
    ).toEqual([
      ['approve_1', approver1.id, '一同意'],
      ['approve_1', approver2.id, '二同意'],
    ]);
  });

  test('审批中实例进度：开始已完成、当前节点审批中、后续节点待处理', async () => {
    const form = await fx.createForm();
    const approver1 = await fx.createUser('approver1');
    const approver2 = await fx.createUser('approver2');
    await fx.grantMenus(approver1.id, ['flow-center']);
    await fx.createFlow({
      name: '两级审批',
      formId: form.id,
      definition: twoStepDefinition(approver1.id, approver2.id),
    });
    const record = await fx.createRecord(form.id, { reason: '进度测试' });
    const submitted = await fx.submit(form.id, record.id); // admin 提交：绕过按钮权限校验
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;

    const detail = (await fx.flowCenterGet(`/instances/${instance.id}`)).body.data;
    expect(detail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'approve_1', nodeName: '部门审批', nodeType: 'approval', status: 'current', multiMode: 'or' },
      { nodeId: 'approve_2', nodeName: '总监审批', nodeType: 'approval', status: 'pending', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'pending', multiMode: null },
    ]);
    expect(detail.history).toEqual([]);
    // 实例已存在但未经审批时：记录内容可读且为 pending
    expect(detail.record).toMatchObject({ id: record.id, reason: '进度测试', flowStatus: 'pending' });

    // 审批人一同意后进度更新：部门审批已完成、当前节点为总监审批
    const approver1Token = await fx.login('approver1');
    const [task1] = await fx.taskIdsFor(instance.id);
    const approve = await fx.approve(task1, { token: approver1Token, comment: '同意' });
    expect(approve.status).toBe(200);
    const detailAfter = (await fx.flowCenterGet(`/instances/${instance.id}`)).body.data;
    expect((detailAfter.progress as Array<{ status: string }>).map((item) => item.status)).toEqual([
      'done',
      'done',
      'current',
      'pending',
    ]);
    // 我发起的（admin）：审批中，当前节点为总监审批
    const started = await fx.flowCenterGet('/started');
    const entry = (started.body.data.list as Array<Record<string, unknown>>).find((item) => item.id === instance.id);
    expect(entry).toMatchObject({ status: 'running', currentNodeId: 'approve_2', currentNodeName: '总监审批' });
  });

  test('并发幂等：重复提交 / 同意 / 驳回 / 转交 / 撤回只有一个生效，不重复建实例、待办或审批历史', async () => {
    const form = await fx.createForm();
    const approver1 = await fx.createUser('approver1');
    const approver2 = await fx.createUser('approver2');
    const transferTarget = await fx.createUser('transfer_target');
    await fx.grantMenus(approver1.id, ['flow-center']);
    await fx.grantMenus(approver2.id, ['flow-center']);
    await fx.grantMenus(transferTarget.id, ['flow-center']);
    const concurrentDefinition = twoStepDefinition(approver1.id, approver2.id);
    concurrentDefinition.edges.push({
      id: 'e_back',
      sourceNodeId: 'approve_2',
      targetNodeId: 'approve_1',
      button: { name: '退回部门' },
    });
    await fx.createFlow({
      name: '并发测试',
      formId: form.id,
      definition: concurrentDefinition,
    });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const approver1Token = await fx.login('approver1');
    const approver2Token = await fx.login('approver2');
    const record = await fx.createRecord(form.id, { reason: '并发', days: 1 });

    async function countRows(sql: string, params: unknown[]): Promise<number> {
      const rows = await queryRows<{ cnt: number | string }>(sql, params);
      return Number(rows[0].cnt);
    }

    // 1) 重复提交（并发）：仅一个成功，另一个 400 重复提交；只创建 1 个实例与 1 条首个待办
    const submitResults = await Promise.all([
      fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id }),
      fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id }),
    ]);
    expect(submitResults.map((res) => res.status).sort()).toEqual([200, 400]);
    const submitRejected = submitResults.find((res) => res.status === 400)!;
    expect(submitRejected.body.message).toContain('该记录正在审批中，不能重复提交');
    expect(await countRows('SELECT COUNT(*) AS cnt FROM flow_instance WHERE record_id = ?', [record.id])).toBe(1);
    const instance = submitResults.find((res) => res.status === 200)!.body.data.instance as FlowInstanceBody;
    expect(instance.currentNodeId).toBe('approve_1');
    expect(await countRows('SELECT COUNT(*) AS cnt FROM flow_task WHERE instance_id = ?', [instance.id])).toBe(1);
    expect((await fx.getRecord(form.id, record.id)).flowStatus).toBe('pending');

    // 2) 同一待办重复同意（并发）：仅一个成功，另一个 400；只推进一次、只留 1 条审批历史与下节点 1 条待办
    const [task1] = await fx.taskIdsFor(instance.id);
    const approveResults = await Promise.all([
      fx.approve(task1, { token: approver1Token, comment: '并发同意' }),
      fx.approve(task1, { token: approver1Token, comment: '并发同意' }),
    ]);
    expect(approveResults.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(approveResults.find((res) => res.status === 400)!.body.message).toContain('该审批任务已处理，不能重复处理');
    expect(
      await countRows("SELECT COUNT(*) AS cnt FROM flow_approval_record WHERE task_id = ? AND action = 'approve'", [
        task1,
      ]),
    ).toBe(1);
    expect(
      await countRows("SELECT COUNT(*) AS cnt FROM flow_task WHERE instance_id = ? AND node_id = 'approve_2'", [
        instance.id,
      ]),
    ).toBe(1);
    const afterApprove = (await fx.flowCenterGet(`/instances/${instance.id}`)).body.data.instance as FlowInstanceBody;
    expect(afterApprove).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });

    // 3) 同一待办重复驳回（并发）：仅一个成功；只退回一次（默认退回上一审批节点），不重复建待办
    const pendingApprove2 = await queryRows<{ id: number }>(
      "SELECT id FROM flow_task WHERE instance_id = ? AND node_id = 'approve_2' AND status = 'pending'",
      [instance.id],
    );
    const task2 = Number(pendingApprove2[0].id);
    const rejectResults = await Promise.all([
      fx.reject(task2, { token: approver2Token, comment: '并发驳回', edgeId: 'e_back' }),
      fx.reject(task2, { token: approver2Token, comment: '并发驳回', edgeId: 'e_back' }),
    ]);
    expect(rejectResults.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(
      await countRows("SELECT COUNT(*) AS cnt FROM flow_approval_record WHERE task_id = ? AND action = 'reject'", [
        task2,
      ]),
    ).toBe(1);
    expect(
      await countRows(
        "SELECT COUNT(*) AS cnt FROM flow_task WHERE instance_id = ? AND node_id = 'approve_1' AND status = 'pending'",
        [instance.id],
      ),
    ).toBe(1);
    const afterReject = (await fx.flowCenterGet(`/instances/${instance.id}`)).body.data.instance as FlowInstanceBody;
    expect(afterReject).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });

    // 4) 同一待办重复转交（并发）：仅一个成功，目标用户只收到 1 条待办
    const pendingApprove1 = await queryRows<{ id: number }>(
      "SELECT id FROM flow_task WHERE instance_id = ? AND node_id = 'approve_1' AND status = 'pending'",
      [instance.id],
    );
    const task3 = Number(pendingApprove1[0].id);
    const transferResults = await Promise.all([
      fx.transfer(task3, { token: approver1Token, targetUserId: transferTarget.id, comment: '并发转交' }),
      fx.transfer(task3, { token: approver1Token, targetUserId: transferTarget.id, comment: '并发转交' }),
    ]);
    expect(transferResults.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(
      await countRows(
        "SELECT COUNT(*) AS cnt FROM flow_task WHERE instance_id = ? AND node_id = 'approve_1' AND assignee_id = ? AND status = 'pending'",
        [instance.id, transferTarget.id],
      ),
    ).toBe(1);
    expect(
      await countRows("SELECT COUNT(*) AS cnt FROM flow_approval_record WHERE task_id = ? AND action = 'transfer'", [
        task3,
      ]),
    ).toBe(1);

    // 5) 重复撤回（并发）：仅一个成功，另一个 400 已撤回；只记录 1 条撤回历史
    //    发起人撤回截止条件（#105）：前面步骤已使原实例当前节点有处理记录（同意 / 转交）→ 撤回被拒；
    //    改用同一表单的新记录重新提交（第一节点无人处理）验证并发撤回幂等
    const processedWithdraw = await fx.withdraw(instance.id, { token: applicant.token });
    expect(processedWithdraw.status).toBe(400);
    expect(processedWithdraw.body.message).toContain('已有处理记录');
    const withdrawRecord = await fx.createRecord(form.id, { reason: '并发撤回', days: 1 });
    const withdrawSubmit = await fx.submit(form.id, withdrawRecord.id, {
      token: applicant.token,
      menuId: formMenu.id,
    });
    expect(withdrawSubmit.status).toBe(200);
    const withdrawInstance = withdrawSubmit.body.data.instance as FlowInstanceBody;
    const withdrawResults = await Promise.all([
      fx.withdraw(withdrawInstance.id, { token: applicant.token, comment: '并发撤回' }),
      fx.withdraw(withdrawInstance.id, { token: applicant.token, comment: '并发撤回' }),
    ]);
    expect(withdrawResults.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(withdrawResults.find((res) => res.status === 400)!.body.message).toContain('流程实例已撤回，不能重复撤回');
    expect(
      await countRows(
        "SELECT COUNT(*) AS cnt FROM flow_approval_record WHERE instance_id = ? AND action = 'withdraw'",
        [withdrawInstance.id],
      ),
    ).toBe(1);
    expect((await fx.getRecord(form.id, withdrawRecord.id)).flowStatus).toBe('withdrawn');
  });
});
