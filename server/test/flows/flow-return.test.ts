import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  threeStepDefinition,
  twoStepDefinition,
  twoStepWithReturnDefinition,
  type FlowDefinitionBody,
} from './fixtures.ts';

describe('退回线：保存校验（Seam A）', () => {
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
        { id: 'app1', type: 'approval', name: '部门审批', x: 320, y: 160, approver: { type: 'users', userIds: [u1.id] } },
        { id: 'cond', type: 'condition', name: '条件分支', x: 540, y: 160 },
        { id: 'app2', type: 'approval', name: '总监审批', x: 760, y: 160, approver: { type: 'users', userIds: [u2.id] } },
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
        { id: 'approve_1', type: 'approval', name: '部门审批', x: 320, y: 160, approver: { type: 'users', userIds: [u1.id] } },
        { id: 'approve_2', type: 'approval', name: '总监审批', x: 540, y: 160, approver: { type: 'users', userIds: [u2.id] } },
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
