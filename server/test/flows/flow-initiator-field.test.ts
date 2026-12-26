import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows } from '../helpers/database.ts';
import {
  approverDefinition,
  flowFixtures,
  resetFlowFixtures,
  type FlowDefinitionBody,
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

const INITIATOR_FORM_FIELDS = [
  { name: 'reason', label: '事由', type: 'input', required: true },
  { name: 'approver', label: '审批人', type: 'userPicker' },
  { name: 'approvers', label: '会签审批人', type: 'userPicker', multiple: true },
  { name: 'dept', label: '部门', type: 'deptPicker' },
];

async function setupApplicant(
  formId: number,
  username = 'applicant',
): Promise<{ id: number; token: string; menuId: number }> {
  const formMenu = await fx.createFormMenu(formId);
  const submitButton = await fx.defaultButton(formMenu.id, 'submit');
  const applicant = await fx.createUserWithAccess(username, {
    menuCodes: ['flow-center'],
    menuIds: [formMenu.id],
    buttonIds: [submitButton.id],
  });
  return { ...applicant, menuId: formMenu.id };
}

/** 提交审批并读取实例、任务处理人与实例快照 */
async function submitAndInspect(
  formId: number,
  applicant: { token: string; menuId: number },
  recordId: number,
  options: { approverSelections?: Record<string, number[]> } = {},
): Promise<{
  instance: FlowInstanceBody;
  tasks: Array<{ assigneeId: number; status: string }>;
  snapshot: FlowDefinitionBody;
}> {
  const submitted = await fx.submit(formId, recordId, {
    token: applicant.token,
    menuId: applicant.menuId,
    approverSelections: options.approverSelections,
  });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  const instance = submitted.body.data.instance as FlowInstanceBody;
  const detail = await fx.flowCenterGet(`/instances/${instance.id}`, applicant.token);
  expect(detail.status).toBe(200);
  const tasks = (detail.body.data.tasks as Array<{ assigneeId: number; status: string }>).map((task) => ({
    assigneeId: task.assigneeId,
    status: task.status,
  }));
  const rows = await queryRows<{ definition: unknown }>('SELECT definition FROM flow_instance WHERE id = ?', [
    instance.id,
  ]);
  const raw = rows[0].definition;
  const snapshot = (typeof raw === 'string' ? JSON.parse(raw) : raw) as FlowDefinitionBody;
  return { instance, tasks, snapshot };
}

describe('发起人自选绑定表单用户字段（Seam A）', () => {
  test('保存校验：仅允许绑定当前表单的用户弹窗选择器字段；空白视为未绑定；旧定义保持兼容', async () => {
    const form = await fx.createForm('绑定字段表单', INITIATOR_FORM_FIELDS);

    // 单选 / 多选用户字段均可绑定并原样保存
    for (const initiatorField of ['approver', 'approvers']) {
      const flow = await fx.createFlow({
        name: `绑定-${initiatorField}`,
        formId: form.id,
        definition: approverDefinition({ type: 'initiatorSelect', initiatorField }, { nodeName: '自选审批' }),
      });
      const saved = (await fx.get(`/api/flows/${flow.id}`)).body.data as { definition: FlowDefinitionBody };
      expect(saved.definition.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
        type: 'initiatorSelect',
        initiatorField,
      });
    }

    // 旧定义（无 initiatorField）与空白值均保存为未绑定（不写入 initiatorField 键）
    for (const approver of [{ type: 'initiatorSelect' }, { type: 'initiatorSelect', initiatorField: '  ' }]) {
      const flow = await fx.createFlow({
        name: `未绑定-${String((approver as { initiatorField?: string }).initiatorField ?? 'legacy')}`,
        formId: form.id,
        definition: approverDefinition(approver, { nodeName: '自选审批' }),
      });
      const saved = (await fx.get(`/api/flows/${flow.id}`)).body.data as { definition: FlowDefinitionBody };
      expect(saved.definition.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
        type: 'initiatorSelect',
      });
    }

    // 非法绑定一律 400
    const illegalCases: Array<{ approver: Record<string, unknown>; message: string }> = [
      {
        approver: { type: 'initiatorSelect', initiatorField: 'missing' },
        message: '审批节点「自选审批」绑定的表单字段不存在：missing',
      },
      {
        approver: { type: 'initiatorSelect', initiatorField: 'reason' },
        message: '审批节点「自选审批」绑定的表单字段「事由」必须为用户弹窗选择器',
      },
      {
        approver: { type: 'initiatorSelect', initiatorField: 'dept' },
        message: '审批节点「自选审批」绑定的表单字段「部门」必须为用户弹窗选择器',
      },
      {
        approver: { type: 'initiatorSelect', initiatorField: 123 },
        message: '审批节点「自选审批」的发起人自选绑定字段必须是字符串',
      },
      {
        approver: { type: 'initiatorSelect', initiatorField: 'a'.repeat(65) },
        message: '审批节点「自选审批」的发起人自选绑定字段过长',
      },
    ];
    for (const [index, item] of illegalCases.entries()) {
      const res = await fx.post('/api/flows', {
        name: `非法绑定-${index}`,
        formId: form.id,
        definition: approverDefinition(item.approver, { nodeName: '自选审批' }),
      });
      expect(res.status, `illegal case ${index}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(res.body.message).toContain(item.message);
    }

    // 更新流程同样校验非法绑定
    const existing = await fx.createFlow({
      name: '更新校验',
      formId: form.id,
      definition: approverDefinition({ type: 'initiatorSelect', initiatorField: 'approver' }, { nodeName: '自选审批' }),
    });
    const updated = await fx.put(`/api/flows/${existing.id}`, {
      name: '更新校验',
      formId: form.id,
      definition: approverDefinition({ type: 'initiatorSelect', initiatorField: 'dept' }, { nodeName: '自选审批' }),
    });
    expect(updated.status).toBe(400);
    expect(updated.body.message).toContain('必须为用户弹窗选择器');

    // 绑定流程列表返回 initiatorField（未绑定为 null）
    const listForm = await fx.createForm('绑定列表表单', INITIATOR_FORM_FIELDS);
    const flowBound = await fx.createFlow({
      name: '绑定审批',
      formId: listForm.id,
      definition: approverDefinition(
        { type: 'initiatorSelect', initiatorField: 'approvers' },
        { nodeName: '自选审批' },
      ),
    });
    const flowUnbound = await fx.createFlow({
      name: '手动审批',
      formId: listForm.id,
      definition: approverDefinition({ type: 'initiatorSelect' }, { nodeName: '手动审批' }),
    });
    const bound = await fx.get(`/api/flows/bound?formId=${listForm.id}`);
    expect(bound.status).toBe(200);
    expect(bound.body.data.flows).toEqual([
      {
        id: flowBound.id,
        name: '绑定审批',
        initiatorSelectNodes: [{ nodeId: 'approve_1', nodeName: '自选审批', initiatorField: 'approvers' }],
      },
      {
        id: flowUnbound.id,
        name: '手动审批',
        initiatorSelectNodes: [{ nodeId: 'approve_1', nodeName: '手动审批', initiatorField: null }],
      },
    ]);
  });

  test('绑定单选用人字段：提交时取字段值为审批人快照，忽略手传入参且后续修改字段不影响已发起流程', async () => {
    const form = await fx.createForm('绑定表单', INITIATOR_FORM_FIELDS);
    const picked = await fx.createUser('approver1');
    const other = await fx.createUser('approver2');
    await fx.grantMenus(picked.id, ['flow-center']);
    await fx.grantMenus(other.id, ['flow-center']);
    const flow = await fx.createFlow({
      name: '字段审批',
      formId: form.id,
      definition: approverDefinition({ type: 'initiatorSelect', initiatorField: 'approver' }, { nodeName: '自选审批' }),
    });
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', approver: picked.id, approvers: [], dept: null },
      { token: applicant.token, menuId: applicant.menuId },
    );

    // 即使手传了其他审批人，也以绑定字段值为准
    const { instance, tasks, snapshot } = await submitAndInspect(form.id, applicant, record.id, {
      approverSelections: { approve_1: [other.id] },
    });
    expect(instance.flowId).toBe(flow.id);
    expect(tasks.map((task) => task.assigneeId)).toEqual([picked.id]);
    expect(snapshot.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
      type: 'user',
      userIds: [picked.id],
    });

    // 审批期间修改表单字段值，不影响已生成的任务处理人
    const edited = await fx.updateRecord(
      form.id,
      record.id,
      { reason: '年假', approver: other.id, approvers: [], dept: null },
      { token: applicant.token, menuId: applicant.menuId },
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const detail = await fx.flowCenterGet(`/instances/${instance.id}`, applicant.token);
    const currentTasks = detail.body.data.tasks as Array<{ assigneeId: number; status: string }>;
    expect(currentTasks.map((task) => task.assigneeId)).toEqual([picked.id]);
    const otherTodos = (await fx.flowCenterGet('/todo', await fx.login('approver2'))).body.data.list;
    expect(otherTodos).toHaveLength(0);
  });

  test('绑定多选用人字段：展开全部所选用户为审批人（会签需全部同意）并去重', async () => {
    const form = await fx.createForm('多选绑定表单', INITIATOR_FORM_FIELDS);
    const user1 = await fx.createUser('approver1');
    const user2 = await fx.createUser('approver2');
    await fx.grantMenus(user1.id, ['flow-center']);
    await fx.grantMenus(user2.id, ['flow-center']);
    await fx.createFlow({
      name: '多选字段审批',
      formId: form.id,
      definition: approverDefinition(
        { type: 'initiatorSelect', initiatorField: 'approvers' },
        { nodeName: '多选自选审批', multiMode: 'and' },
      ),
    });
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '出差', approver: null, approvers: [user1.id, user2.id, user1.id], dept: null },
      { token: applicant.token, menuId: applicant.menuId },
    );

    const { tasks, snapshot } = await submitAndInspect(form.id, applicant, record.id);
    expect(tasks).toHaveLength(2);
    expect(new Set(tasks.map((task) => task.assigneeId))).toEqual(new Set([user1.id, user2.id]));
    expect(snapshot.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
      type: 'user',
      userIds: expect.arrayContaining([user1.id, user2.id]),
    });
    expect(
      (snapshot.nodes.find((node) => node.id === 'approve_1')?.approver as { userIds: number[] }).userIds,
    ).toHaveLength(2);

    const token1 = await fx.login('approver1');
    const token2 = await fx.login('approver2');
    const taskOf = async (token: string): Promise<number> => {
      const list = (await fx.flowCenterGet('/todo', token)).body.data.list as Array<{ taskId: number }>;
      expect(list).toHaveLength(1);
      return list[0].taskId;
    };
    const first = await fx.approve(await taskOf(token1), { token: token1 });
    expect(first.status).toBe(200);
    expect(first.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    const second = await fx.approve(await taskOf(token2), { token: token2 });
    expect(second.status).toBe(200);
    expect(second.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
  });

  test('绑定字段为空时阻断提交并提示，记录保持未提交状态', async () => {
    const form = await fx.createForm('空值表单', INITIATOR_FORM_FIELDS);
    const picked = await fx.createUser('approver1');
    await fx.createFlow({
      name: '单选字段审批',
      formId: form.id,
      definition: approverDefinition({ type: 'initiatorSelect', initiatorField: 'approver' }, { nodeName: '单选自选' }),
    });
    const applicant = await setupApplicant(form.id);
    const singleRecord = await fx.createRecord(
      form.id,
      { reason: '事假', approver: null, approvers: [], dept: null },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const singleRes = await fx.submit(form.id, singleRecord.id, {
      token: applicant.token,
      menuId: applicant.menuId,
      approverSelections: { approve_1: [picked.id] },
    });
    expect(singleRes.status).toBe(400);
    expect(singleRes.body.message).toContain('审批节点「单选自选」');
    expect(singleRes.body.message).toContain('审批人');
    expect(singleRes.body.message).toContain('为空');
    expect((await fx.getRecord(form.id, singleRecord.id, applicant.token)).flowStatus).toBe('none');
    const singleInstances = await queryRows<{ id: number }>(
      'SELECT id FROM flow_instance WHERE form_id = ? AND record_id = ?',
      [form.id, singleRecord.id],
    );
    expect(singleInstances).toHaveLength(0);

    // 多选字段为空数组同样阻断
    const multiForm = await fx.createForm('空多选表单', INITIATOR_FORM_FIELDS);
    await fx.createFlow({
      name: '多选字段审批',
      formId: multiForm.id,
      definition: approverDefinition(
        { type: 'initiatorSelect', initiatorField: 'approvers' },
        { nodeName: '多选自选' },
      ),
    });
    const multiApplicant = await setupApplicant(multiForm.id, 'applicant2');
    const multiRecord = await fx.createRecord(
      multiForm.id,
      { reason: '病假', approver: null, approvers: [], dept: null },
      { token: multiApplicant.token, menuId: multiApplicant.menuId },
    );
    const multiRes = await fx.submit(multiForm.id, multiRecord.id, {
      token: multiApplicant.token,
      menuId: multiApplicant.menuId,
    });
    expect(multiRes.status).toBe(400);
    expect(multiRes.body.message).toContain('审批节点「多选自选」');
    expect(multiRes.body.message).toContain('会签审批人');
    expect(multiRes.body.message).toContain('为空');
    expect((await fx.getRecord(multiForm.id, multiRecord.id, multiApplicant.token)).flowStatus).toBe('none');
  });

  test('旧定义兼容：未绑定字段仍走手动选人；缺失手动选择时阻断', async () => {
    const form = await fx.createForm('旧定义表单', INITIATOR_FORM_FIELDS);
    const picked = await fx.createUser('approver1');
    await fx.grantMenus(picked.id, ['flow-center']);
    const flow = await fx.createFlow({
      name: '旧自选审批',
      formId: form.id,
      definition: approverDefinition({ type: 'initiatorSelect' }, { nodeName: '自选审批' }),
    });
    const bound = await fx.get(`/api/flows/bound?formId=${form.id}`);
    expect(bound.body.data.flows).toEqual([
      {
        id: flow.id,
        name: '旧自选审批',
        initiatorSelectNodes: [{ nodeId: 'approve_1', nodeName: '自选审批', initiatorField: null }],
      },
    ]);
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', approver: picked.id, approvers: [], dept: null },
      { token: applicant.token, menuId: applicant.menuId },
    );

    // 未绑定字段：字段值不参与审批人解析，必须手传选择
    const missing = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toContain('请选择审批人');

    const { tasks } = await submitAndInspect(form.id, applicant, record.id, {
      approverSelections: { approve_1: [picked.id] },
    });
    expect(tasks.map((task) => task.assigneeId)).toEqual([picked.id]);
  });
});
