import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type ButtonItemBody,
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

interface MultiBranchSetup {
  form: { id: number; name: string };
  u1: { id: number };
  u2: { id: number };
  applicant: { id: number; token: string };
  record: { id: number };
  instance: FlowInstanceBody;
  token1: string;
  token2: string;
  approveButton: ButtonItemBody;
  archiveButton: ButtonItemBody;
  todoTask: (token: string) => Promise<{ taskId: number; nodeId: string } | undefined>;
  detail: (token: string) => Promise<FlowDetailBody>;
}

/** 多出线人工分支流程：开始 → 部门审批(u1) →（转总监 e_approve）总监审批(u2) → 结束；部门审批 →（直接归档 e_archive）结束 */
function buttonBranchDefinition(
  u1: number,
  u2: number,
  approveButtonId: number,
  archiveButtonId: number,
  override: { approveLabel?: string } = {},
): FlowDefinitionBody {
  return {
    version: 1,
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
        button: { buttonId: approveButtonId, label: override.approveLabel ?? '转总监审批' },
      },
      {
        id: 'e_archive',
        sourceNodeId: 'approve_1',
        targetNodeId: 'end',
        button: { buttonId: archiveButtonId },
      },
      { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'end' },
    ],
  };
}

describe('出线按钮化：多出线人工分支、按钮配置与审批历史（Seam A）', () => {
  async function setupMultiBranch(approveLabel?: string): Promise<MultiBranchSetup> {
    const buttons = await fx.flowButtons();
    const approveButton = buttons.find((button) => button.code === 'action:approve')!;
    expect(approveButton, '内置标准按钮 action:approve 应存在').toBeTruthy();
    const archiveButton = await fx.createFlowButton('直接归档', `flow:archive:${Date.now()}`, 'FolderChecked');
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    await fx.grantMenus(u1.id, ['flow-center']);
    await fx.grantMenus(u2.id, ['flow-center']);
    const definition = buttonBranchDefinition(u1.id, u2.id, approveButton.id, archiveButton.id, { approveLabel });
    await fx.createFlow({ name: '按钮分支审批', formId: form.id, definition });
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
    expect(submitted.status, submitted.body.message).toBe(200);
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
    return { form, u1, u2, applicant, record, instance, token1, token2, approveButton, archiveButton, todoTask, detail };
  }

  test('保存校验：多条普通出线必须各自绑定按钮目录按钮；非法按钮/图标/显隐 400；合法定义保留规范化按钮配置', async () => {
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const buttons = await fx.flowButtons();
    const approveButton = buttons.find((button) => button.code === 'action:approve')!;
    const archiveButton = await fx.createFlowButton('直接归档', 'flow:archive:save', 'FolderChecked');

    // 审批节点多条普通出线（到结束与经抄送合并），未绑定按钮 → 400
    const branchToEnd: FlowDefinitionBody = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
        { id: 'approve_1', type: 'approval', name: '部门审批', x: 280, y: 160, approver: { type: 'user', userIds: [u1.id] } },
        { id: 'cc_1', type: 'cc', name: '抄送', x: 480, y: 220, recipients: { type: 'user', userIds: [u1.id] } },
        { id: 'end', type: 'end', name: '结束', x: 680, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
        { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'cc_1' },
        { id: 'e4', sourceNodeId: 'cc_1', targetNodeId: 'end' },
      ],
    };
    const unbound = await fx.post('/api/flows', { name: '缺少按钮绑定', formId: form.id, definition: branchToEnd });
    expect(unbound.status).toBe(400);
    expect(unbound.body.message).toContain('绑定按钮');

    const boundDefinition: FlowDefinitionBody = {
      ...branchToEnd,
      edges: branchToEnd.edges.map((edge) =>
        edge.id === 'e2'
          ? { ...edge, button: { buttonId: approveButton.id, label: '通过', icon: 'Check', visible: true } }
          : edge.id === 'e3'
            ? { ...edge, button: { buttonId: archiveButton.id, label: null, icon: null, visible: false } }
            : edge,
      ),
    };
    const saved = await fx.post('/api/flows', { name: '多出线按钮分支', formId: form.id, definition: boundDefinition });
    expect(saved.status, saved.body.message).toBe(200);
    const savedDefinition = saved.body.data.definition as FlowDefinitionBody;
    expect(savedDefinition.edges.find((edge) => edge.id === 'e2')?.button).toEqual({
      buttonId: approveButton.id,
      label: '通过',
      icon: 'Check',
      visible: true,
    });
    expect(savedDefinition.edges.find((edge) => edge.id === 'e3')?.button).toEqual({
      buttonId: archiveButton.id,
      label: null,
      icon: null,
      visible: false,
    });
    // 普通单出线未配置按钮：保持缺省（兼容旧流程）
    expect(savedDefinition.edges.find((edge) => edge.id === 'e1')?.button).toBeUndefined();

    const withInvalidButton = await fx.post('/api/flows', {
      name: '不存在按钮',
      formId: form.id,
      definition: {
        ...boundDefinition,
        edges: boundDefinition.edges.map((edge) =>
          edge.id === 'e2' ? { ...edge, button: { buttonId: 999999 } } : edge,
        ),
      },
    });
    expect(withInvalidButton.status).toBe(400);
    expect(withInvalidButton.body.message).toContain('按钮');

    const withInvalidIcon = await fx.post('/api/flows', {
      name: '非法图标',
      formId: form.id,
      definition: {
        ...boundDefinition,
        edges: boundDefinition.edges.map((edge) =>
          edge.id === 'e2' ? { ...edge, button: { buttonId: approveButton.id, icon: 'NotARealIcon' } } : edge,
        ),
      },
    });
    expect(withInvalidIcon.status).toBe(400);
    expect(withInvalidIcon.body.message).toContain('图标');

    const withInvalidVisible = await fx.post('/api/flows', {
      name: '非法显隐',
      formId: form.id,
      definition: {
        ...boundDefinition,
        edges: boundDefinition.edges.map((edge) =>
          edge.id === 'e2' ? { ...edge, button: { buttonId: approveButton.id, visible: 'yes' } } : edge,
        ),
      },
    });
    expect(withInvalidVisible.status).toBe(400);

    // 清理自定义按钮，避免影响其它用例
    await fx.del(`/api/buttons/${archiveButton.id}`);
  });

  test('多条出线人工分支：待办详情显示按钮组，点击按钮沿对应出线流转并记录审批历史按钮', async () => {
    const s = await setupMultiBranch();
    const firstTask = await s.todoTask(s.token1);
    expect(firstTask?.nodeId).toBe('approve_1');

    const before = await s.detail(s.token1);
    expect(before.actionButtons).toEqual([
      {
        edgeId: 'e_approve',
        targetNodeId: 'approve_2',
        targetNodeName: '总监审批',
        buttonId: s.approveButton.id,
        code: 'action:approve',
        label: '转总监审批',
        icon: 'CircleCheck',
        visible: true,
      },
      {
        edgeId: 'e_archive',
        targetNodeId: 'end',
        targetNodeName: '结束',
        buttonId: s.archiveButton.id,
        code: s.archiveButton.code,
        label: '直接归档',
        icon: 'FolderChecked',
        visible: true,
      },
    ]);

    // 多条出线时未指定按钮（edgeId）→ 400，任务仍待处理
    const missingEdge = await fx.approve(firstTask!.taskId, { token: s.token1 });
    expect(missingEdge.status).toBe(400);
    expect((await s.todoTask(s.token1))?.taskId).toBe(firstTask!.taskId);

    // 非法 edgeId（其它节点的出线 / 不存在）→ 400，任务仍待处理
    for (const badEdge of ['e1', 'e3', 'not-exist']) {
      const bad = await fx.approve(firstTask!.taskId, { token: s.token1, edgeId: badEdge });
      expect(bad.status, `edge ${badEdge}`).toBe(400);
    }
    expect((await s.todoTask(s.token1))?.taskId).toBe(firstTask!.taskId);

    // 点击「转总监审批」：沿 e_approve 流转到总监审批，历史记录所点按钮
    const approved = await fx.approve(firstTask!.taskId, { token: s.token1, edgeId: 'e_approve', comment: '请总监审批' });
    expect(approved.status, approved.body.message).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_2' });
    const afterFirst = await s.detail(s.applicant.token);
    expect(afterFirst.history).toHaveLength(1);
    expect(afterFirst.history[0]).toMatchObject({
      nodeId: 'approve_1',
      action: 'approve',
      comment: '请总监审批',
      buttonId: s.approveButton.id,
      buttonCode: 'action:approve',
      buttonLabel: '转总监审批',
    });

    // 总监审批单出线未配置按钮 → 默认「同意」按钮
    const secondTask = await s.todoTask(s.token2);
    expect(secondTask?.nodeId).toBe('approve_2');
    const secondDetail = await s.detail(s.token2);
    expect(secondDetail.actionButtons).toEqual([
      {
        edgeId: 'e3',
        targetNodeId: 'end',
        targetNodeName: '结束',
        buttonId: s.approveButton.id,
        code: 'action:approve',
        label: '同意',
        icon: 'CircleCheck',
        visible: true,
      },
    ]);
    const finalApproved = await fx.approve(secondTask!.taskId, { token: s.token2 });
    expect(finalApproved.status).toBe(200);
    expect(finalApproved.body.data.instance.status).toBe('approved');
    const finalDetail = await s.detail(s.applicant.token);
    expect(finalDetail.history.map((item) => item.action)).toEqual(['approve', 'approve']);
    expect(finalDetail.history[1]).toMatchObject({
      buttonId: s.approveButton.id,
      buttonCode: 'action:approve',
      buttonLabel: '同意',
    });

    await fx.del(`/api/buttons/${s.archiveButton.id}`);
  });

  test('点击另一出线按钮直接归档到结束：实例通过并记录自定义按钮标识与名称', async () => {
    const s = await setupMultiBranch();
    const firstTask = await s.todoTask(s.token1);
    const approved = await fx.approve(firstTask!.taskId, { token: s.token1, edgeId: 'e_archive' });
    expect(approved.status, approved.body.message).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    const detail = await s.detail(s.applicant.token);
    expect(detail.history[0]).toMatchObject({
      nodeId: 'approve_1',
      action: 'approve',
      buttonId: s.archiveButton.id,
      buttonCode: s.archiveButton.code,
      buttonLabel: '直接归档',
    });
    expect((await fx.getRecord(s.form.id, s.record.id, s.applicant.token)).flowStatus).toBe('approved');
    await fx.del(`/api/buttons/${s.archiveButton.id}`);
  });

  test('单出线旧流程兼容：默认显示「同意」按钮、不带 edgeId 可同意；单出线可改名/图标并记录历史', async () => {
    const buttons = await fx.flowButtons();
    const approveButton = buttons.find((button) => button.code === 'action:approve')!;
    const form = await fx.createForm();
    const u1 = await fx.createUser('approver1');
    const u2 = await fx.createUser('approver2');
    await fx.grantMenus(u1.id, ['flow-center']);
    await fx.grantMenus(u2.id, ['flow-center']);
    // 旧流程：单出线无按钮配置
    const legacy: FlowDefinitionBody = {
      version: 1,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
        { id: 'approve_1', type: 'approval', name: '部门审批', x: 280, y: 160, approver: { type: 'user', userIds: [u1.id] } },
        { id: 'end', type: 'end', name: '结束', x: 520, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
      ],
    };
    const flow = await fx.createFlow({ name: '旧单出线审批', formId: form.id, definition: legacy });
    const formMenu = await fx.createFormMenu(form.id);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', days: 1 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id, flowId: flow.id });
    expect(submitted.status, submitted.body.message).toBe(200);
    const instanceId = (submitted.body.data.instance as FlowInstanceBody).id;
    const token1 = await fx.login('approver1');
    const todo = await fx.flowCenterGet('/todo', token1);
    const taskId = todo.body.data.list[0].taskId as number;
    const detailBefore = await fx.flowCenterGet(`/instances/${instanceId}`, token1);
    expect(detailBefore.body.data.actionButtons).toEqual([
      {
        edgeId: 'e2',
        targetNodeId: 'end',
        targetNodeName: '结束',
        buttonId: approveButton.id,
        code: 'action:approve',
        label: '同意',
        icon: 'CircleCheck',
        visible: true,
      },
    ]);
    const approved = await fx.approve(taskId, { token: token1 });
    expect(approved.status, approved.body.message).toBe(200);
    const detailAfter = await fx.flowCenterGet(`/instances/${instanceId}`, token1);
    expect(detailAfter.body.data.history[0]).toMatchObject({
      action: 'approve',
      buttonId: approveButton.id,
      buttonCode: 'action:approve',
      buttonLabel: '同意',
    });

    // 单出线改名/图标（只配置本地覆盖，不选目录按钮 → 默认「同意」按钮覆盖）
    const renamed: FlowDefinitionBody = {
      ...legacy,
      edges: legacy.edges.map((edge) =>
        edge.id === 'e2' ? { ...edge, button: { label: '同意并归档', icon: 'Check' } } : edge,
      ),
    };
    const renamedFlow = await fx.createFlow({ name: '改名同意按钮', formId: form.id, definition: renamed });
    const record2 = await fx.createRecord(
      form.id,
      { reason: '病假', days: 2 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const submitted2 = await fx.submit(form.id, record2.id, {
      token: applicant.token,
      menuId: formMenu.id,
      flowId: renamedFlow.id,
    });
    expect(submitted2.status, submitted2.body.message).toBe(200);
    const instance2 = submitted2.body.data.instance as FlowInstanceBody;
    const todo2 = await fx.flowCenterGet('/todo', token1);
    const taskId2 = todo2.body.data.list[0].taskId as number;
    const detail2 = await fx.flowCenterGet(`/instances/${instance2.id}`, token1);
    expect(detail2.body.data.actionButtons).toEqual([
      {
        edgeId: 'e2',
        targetNodeId: 'end',
        targetNodeName: '结束',
        buttonId: approveButton.id,
        code: 'action:approve',
        label: '同意并归档',
        icon: 'Check',
        visible: true,
      },
    ]);
    const approved2 = await fx.approve(taskId2, { token: token1, edgeId: 'e2' });
    expect(approved2.status, approved2.body.message).toBe(200);
    const detail2After = await fx.flowCenterGet(`/instances/${instance2.id}`, token1);
    expect(detail2After.body.data.history[0]).toMatchObject({
      action: 'approve',
      buttonId: approveButton.id,
      buttonCode: 'action:approve',
      buttonLabel: '同意并归档',
    });
    void u2;
  });
});
