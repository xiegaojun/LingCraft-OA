import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures, singleApprovalDefinition } from '../flows/fixtures.ts';

interface FlowDetailBody {
  instance: { id: number; status: string; flowName: string; formId: number; recordId: number };
  record: { id: number; flowStatus: string } | null;
  progress: Array<{ nodeId: string; nodeName: string; status: string }>;
  history: Array<{ action: string; nodeName: string; operatorId: number }>;
}

describe('审批记录业务组件（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetFlowFixtures();
  });

  test('布局节点：审批记录组件支持配置标题（默认「审批记录」），不引用业务字段；非法标题返回 400', async () => {
    const fx = flowFixtures(app, adminToken);
    const fields = [
      { name: 'title', label: '标题', type: 'input' },
      { name: 'note', label: '备注', type: 'textarea' },
    ];
    const created = await fx.post('/api/forms', {
      name: '审批记录布局单',
      fields,
      layout: [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'note' },
        { type: 'approvalRecord', title: ' 审批进度与历史 ' },
        { type: 'approvalRecord' },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const layout = created.body.data.layout as Array<Record<string, unknown>>;
    expect(layout).toHaveLength(4);
    expect(layout[2]).toEqual({ type: 'approvalRecord', title: '审批进度与历史' });
    expect(layout[3]).toEqual({ type: 'approvalRecord', title: '审批记录' });

    const badType = await fx.post('/api/forms', {
      name: '非法审批记录标题',
      fields,
      layout: [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'note' },
        { type: 'approvalRecord', title: 123 },
      ],
    });
    expect(badType.status).toBe(400);
    const tooLong = await fx.post('/api/forms', {
      name: '超长审批记录标题',
      fields,
      layout: [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'note' },
        { type: 'approvalRecord', title: '长'.repeat(65) },
      ],
    });
    expect(tooLong.status).toBe(400);
  });

  test('按记录读取流程进度与审批历史：无实例返回 null、提交/审批后展示；无 flow-center 菜单权限的表单用户也可读取', async () => {
    const fx = flowFixtures(app, adminToken);
    const approver = await fx.createUser('approver1');
    await fx.grantMenus(approver.id, ['flow-center']);
    const form = await fx.createForm('审批记录表单');
    const flow = await fx.createFlow({
      name: '审批记录流程',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id]),
    });
    const record = await fx.createRecord(form.id, { reason: '审批记录测试', days: 1 });

    // 仅拥有工作台（flow-center）菜单权限的用户：工作台/待办浮窗打开记录只读详情需读取表单定义（200）
    const workbenchOnly = await fx.createUserWithAccess('record_workbench', { menuCodes: ['flow-center'] });
    const formForWorkbench = await fx.get(`/api/forms/${form.id}`, workbenchOnly.token);
    expect(formForWorkbench.status, JSON.stringify(formForWorkbench.body)).toBe(200);
    // 无任何相关菜单权限的用户不可读取表单定义（403）
    const noAccess = await fx.createUserWithAccess('record_noaccess', { menuCodes: [] });
    expect((await fx.get(`/api/forms/${form.id}`, noAccess.token)).status).toBe(403);

    // 无流程实例 → detail 为 null（空态）
    const empty = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.data).toEqual({ detail: null });

    // 不存在的记录 / 表单 → 404
    expect((await fx.get(`/api/flows/records/${form.id}/999999/detail`)).status).toBe(404);
    expect((await fx.get(`/api/flows/records/999999/${record.id}/detail`)).status).toBe(404);

    // 提交审批（单流程自动选中）→ 进度含审批中节点，历史为空
    const submitted = await fx.submit(form.id, record.id, { flowId: flow.id });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instanceId = submitted.body.data.instance.id as number;
    const running = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
    expect(running.status, JSON.stringify(running.body)).toBe(200);
    const runningDetail = running.body.data.detail as FlowDetailBody;
    expect(runningDetail.instance).toMatchObject({
      id: instanceId,
      status: 'running',
      formId: form.id,
      recordId: record.id,
    });
    expect(runningDetail.progress.find((item) => item.nodeName === '部门审批')?.status).toBe('current');
    expect(runningDetail.history).toEqual([]);

    // 无 flow-center / form-design 菜单权限的普通表单用户：流程中心详情 403，但表单记录审批记录接口 200
    const plain = await fx.createUserWithAccess('record_reader', { menuCodes: [] });
    const denied = await fx.flowCenterGet(`/instances/${instanceId}`, plain.token);
    expect(denied.status).toBe(403);
    const readable = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`, plain.token);
    expect(readable.status, JSON.stringify(readable.body)).toBe(200);
    const plainDetail = readable.body.data.detail as FlowDetailBody;
    expect(plainDetail.instance.id).toBe(instanceId);
    expect(plainDetail.progress.length).toBeGreaterThan(0);
    // 普通用户不能读取不存在的记录（404）
    expect((await fx.get(`/api/flows/records/${form.id}/999999/detail`, plain.token)).status).toBe(404);

    // 审批人同意后：实例通过，进度全部完成，历史包含同意记录
    const tasks = await fx.taskIdsFor(instanceId);
    const approved = await fx.approve(tasks[0], { token: await fx.login('approver1'), comment: '同意' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const finished = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
    const finishedDetail = finished.body.data.detail as FlowDetailBody;
    expect(finishedDetail.instance.status).toBe('approved');
    expect(finishedDetail.progress.every((item) => item.status === 'done')).toBe(true);
    expect(finishedDetail.history).toHaveLength(1);
    expect(finishedDetail.history[0]).toMatchObject({
      action: 'approve',
      nodeName: '部门审批',
      operatorId: approver.id,
    });
  });

  test('记录重新提交审批（撤回后再次提交）时按最新实例展示进度与历史', async () => {
    const fx = flowFixtures(app, adminToken);
    const approver = await fx.createUser('approver1');
    const form = await fx.createForm('重新提交审批记录单');
    const flow = await fx.createFlow({
      name: '重新提交流程',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id]),
    });
    const record = await fx.createRecord(form.id, { reason: '撤回后重新提交', days: 2 });
    const first = await fx.submit(form.id, record.id, { flowId: flow.id });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const firstInstanceId = first.body.data.instance.id as number;
    const withdrawn = await fx.withdraw(firstInstanceId);
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);

    // 撤回后详情仍展示当前（最新）实例，含撤回历史
    const afterWithdraw = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
    const withdrawDetail = afterWithdraw.body.data.detail as FlowDetailBody;
    expect(withdrawDetail.instance.id).toBe(firstInstanceId);
    expect(withdrawDetail.instance.status).toBe('withdrawn');
    expect(withdrawDetail.history.some((item) => item.action === 'withdraw')).toBe(true);

    // 重新提交审批：记录 flow_instance_id 指向新实例，详情按最新实例展示
    const second = await fx.submit(form.id, record.id, { flowId: flow.id });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const secondInstanceId = second.body.data.instance.id as number;
    expect(secondInstanceId).not.toBe(firstInstanceId);
    const latest = await fx.get(`/api/flows/records/${form.id}/${record.id}/detail`);
    const latestDetail = latest.body.data.detail as FlowDetailBody;
    expect(latestDetail.instance.id).toBe(secondInstanceId);
    expect(latestDetail.instance.status).toBe('running');
    expect(latestDetail.history).toEqual([]);
  });
});
