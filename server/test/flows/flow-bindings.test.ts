import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures, singleApprovalDefinition } from './fixtures.ts';

interface BindingFlowBody {
  id: number;
  name: string;
  formId: number | null;
  formName: string | null;
}

describe('表单绑定流程（Seam A）', () => {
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

  test('表单设置勾选绑定已有流程与解绑：formId 为唯一归属，绑定的流程可提交审批、解绑后不可提交', async () => {
    const fx = flowFixtures(app, adminToken);
    const approver = await fx.createUser('approver1');
    const definition = singleApprovalDefinition([approver.id]);
    const formA = await fx.createForm('表单甲');
    const formB = await fx.createForm('表单乙');
    const flow1 = await fx.createFlow({ name: '流程一', formId: formA.id, definition });
    const flow2 = await fx.createFlow({ name: '流程二', formId: formA.id, definition });

    // 绑定候选项：列出全部未删除流程及其归属表单
    const listed = await fx.get(`/api/flows/bindings?formId=${formA.id}`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const listedFlows = listed.body.data.flows as BindingFlowBody[];
    expect(listedFlows.map((flow) => flow.id)).toEqual([flow1.id, flow2.id]);
    expect(listedFlows[0]).toMatchObject({ id: flow1.id, name: '流程一', formId: formA.id, formName: '表单甲' });
    expect((await fx.get('/api/flows/bindings?formId=999999')).status).toBe(404);

    // 勾选把 flow1 改绑到表单乙：flow1 归属变为表单乙，表单甲原有的 flow2 归属不变
    const moved = await fx.put('/api/flows/bindings', { formId: formB.id, flowIds: [flow1.id] });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const movedFlows = moved.body.data.flows as BindingFlowBody[];
    expect(movedFlows.find((flow) => flow.id === flow1.id)).toMatchObject({ formId: formB.id, formName: '表单乙' });
    expect(movedFlows.find((flow) => flow.id === flow2.id)).toMatchObject({ formId: formA.id, formName: '表单甲' });

    // /api/flows/bound 与表单运行时提交审批随绑定关系变化
    const boundA = await fx.get(`/api/flows/bound?formId=${formA.id}`);
    expect((boundA.body.data.flows as Array<{ id: number }>).map((flow) => flow.id)).toEqual([flow2.id]);
    const boundB = await fx.get(`/api/flows/bound?formId=${formB.id}`);
    expect((boundB.body.data.flows as Array<{ id: number }>).map((flow) => flow.id)).toEqual([flow1.id]);

    // 解绑表单甲的全部流程（空勾选）：flow2 归属置空，/api/flows 兼容列出未绑定流程
    const cleared = await fx.put('/api/flows/bindings', { formId: formA.id, flowIds: [] });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect((cleared.body.data.flows as BindingFlowBody[]).find((flow) => flow.id === flow2.id)).toMatchObject({
      formId: null,
      formName: null,
    });
    const flowList = await fx.get('/api/flows?pageSize=100');
    const flowItems = flowList.body.data.list as BindingFlowBody[];
    expect(flowItems.find((flow) => flow.id === flow2.id)).toMatchObject({ formId: null, formName: null });
    expect(flowItems.find((flow) => flow.id === flow1.id)).toMatchObject({ formId: formB.id, formName: '表单乙' });

    // 解绑后的流程不可用于提交审批（显式指定与未绑定流程均拒绝）
    const recordA = await fx.createRecord(formA.id, { reason: '未绑定流程', days: 1 });
    const submitUnbound = await fx.submit(formA.id, recordA.id, { flowId: flow2.id });
    expect(submitUnbound.status).toBe(400);
    const submitNoFlow = await fx.submit(formA.id, recordA.id);
    expect(submitNoFlow.status).toBe(400);
    expect(String(submitNoFlow.body.message)).toContain('未绑定流程');

    // 重新勾选绑定 flow2 到表单甲后提交审批成功（flow1 仍归属表单乙不受影响）
    const rebound = await fx.put('/api/flows/bindings', { formId: formA.id, flowIds: [flow2.id] });
    expect(rebound.status, JSON.stringify(rebound.body)).toBe(200);
    const reboundFlows = rebound.body.data.flows as BindingFlowBody[];
    expect(reboundFlows.find((flow) => flow.id === flow2.id)).toMatchObject({ formId: formA.id, formName: '表单甲' });
    expect(reboundFlows.find((flow) => flow.id === flow1.id)).toMatchObject({ formId: formB.id, formName: '表单乙' });
    const submitted = await fx.submit(formA.id, recordA.id, { flowId: flow2.id });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect((await fx.getRecord(formA.id, recordA.id)).flowStatus).toBe('pending');

    // 解绑表单乙：flow1 置空，表单甲的 flow2 保持绑定
    const unbound = await fx.put('/api/flows/bindings', { formId: formB.id, flowIds: [] });
    expect(unbound.status, JSON.stringify(unbound.body)).toBe(200);
    const finalFlows = unbound.body.data.flows as BindingFlowBody[];
    expect(finalFlows.find((flow) => flow.id === flow1.id)).toMatchObject({ formId: null, formName: null });
    expect(finalFlows.find((flow) => flow.id === flow2.id)).toMatchObject({ formId: formA.id, formName: '表单甲' });
  });

  test('流程绑定校验与权限：需表单设计权限；flowIds 格式非法或流程不存在返回 400', async () => {
    const fx = flowFixtures(app, adminToken);
    const approver = await fx.createUser('approver1');
    const definition = singleApprovalDefinition([approver.id]);
    const form = await fx.createForm('权限表单');

    // 无表单设计菜单权限的用户不可读写绑定配置
    const outsider = await fx.createUserWithAccess('outsider', { menuCodes: [] });
    expect((await fx.get(`/api/flows/bindings?formId=${form.id}`, outsider.token)).status).toBe(403);
    expect((await fx.put('/api/flows/bindings', { formId: form.id, flowIds: [] }, outsider.token)).status).toBe(403);

    // flowIds 校验
    const badIds = await fx.put('/api/flows/bindings', { formId: form.id, flowIds: 'not-array' });
    expect(badIds.status).toBe(400);
    const badItem = await fx.put('/api/flows/bindings', { formId: form.id, flowIds: ['abc'] });
    expect(badItem.status).toBe(400);
    const zeroItem = await fx.put('/api/flows/bindings', { formId: form.id, flowIds: [0] });
    expect(zeroItem.status).toBe(400);
    const missing = await fx.put('/api/flows/bindings', { formId: form.id, flowIds: [999999] });
    expect(missing.status).toBe(400);
    expect(String(missing.body.message)).toContain('流程不存在');
    const missingForm = await fx.put('/api/flows/bindings', { formId: 999999, flowIds: [] });
    expect(missingForm.status).toBe(404);

    // 既有 /api/flows 新建/编辑接口保持不变：formId 仍必填且须为未删除表单
    const noForm = await fx.post('/api/flows', { name: '未选表单流程', definition });
    expect(noForm.status).toBe(400);
    const created = await fx.createFlow({ name: '既有流程', formId: form.id, definition });
    const updated = await fx.put(`/api/flows/${created.id}`, { name: '既有流程改', formId: form.id, definition });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({ name: '既有流程改', formId: form.id, formName: '权限表单' });
  });
});
