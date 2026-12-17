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
  type FlowItemBody,
} from './fixtures.ts';

/** 开始 → 审批(u) → 抄送(recipients) → 结束 */
function approvalThenCcDefinition(
  approverId: number,
  recipients: Record<string, unknown>,
): FlowDefinitionBody {
  return {
    version: 1,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 300,
        y: 160,
        approver: { type: 'users', userIds: [approverId] },
      },
      { id: 'cc_1', type: 'cc', name: '抄送', x: 500, y: 160, recipients: recipients as never },
      { id: 'end', type: 'end', name: '结束', x: 700, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cc_1' },
      { id: 'e3', sourceNodeId: 'cc_1', targetNodeId: 'end' },
    ],
  };
}

/** 开始 → 审批(u) → 结束 基础流程（用于非法定义用例） */
function baseDefinition(approverId: number): FlowDefinitionBody {
  return {
    version: 1,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 300,
        y: 160,
        approver: { type: 'users', userIds: [approverId] },
      },
      { id: 'end', type: 'end', name: '结束', x: 500, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end' },
    ],
  };
}

describe('抄送节点与「抄送我的」（Seam A）', () => {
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

  describe('保存校验：抄送节点定义', () => {
    test('可保存指定成员与指定角色抄送节点，抄送人 ID 去重', async () => {
      const form = await fx.createForm();
      const u1 = await fx.createUser('cc1');
      const u2 = await fx.createUser('cc2');
      const role = await fx.createRole('抄送角色');

      const usersFlow = await fx.createFlow({
        name: '成员抄送',
        formId: form.id,
        definition: approvalThenCcDefinition(u1.id, { type: 'users', userIds: [u1.id, u2.id, u1.id] }),
      });
      const ccNode = usersFlow.definition.nodes.find((node) => node.type === 'cc');
      expect(ccNode).toBeDefined();
      expect(ccNode?.recipients).toEqual({ type: 'users', userIds: [u1.id, u2.id] });
      // 未知字段被忽略
      expect(Object.keys(ccNode ?? {}).sort()).toEqual(['id', 'name', 'recipients', 'type', 'x', 'y']);

      const roleFlow = await fx.createFlow({
        name: '角色抄送',
        formId: form.id,
        definition: approvalThenCcDefinition(u1.id, { type: 'role', roleIds: [role.id] }),
      });
      expect(roleFlow.definition.nodes.find((node) => node.type === 'cc')?.recipients).toEqual({
        type: 'role',
        roleIds: [role.id],
      });
    });

    test('条件分支可指向抄送节点（抄送节点一条出线）', async () => {
      const form = await fx.createForm();
      const approver = await fx.createUser('cc-approver');
      const ccUser = await fx.createUser('cc-branch');
      const definition: FlowDefinitionBody = {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 280,
            y: 160,
            approver: { type: 'users', userIds: [approver.id] },
          },
          { id: 'cond_1', type: 'condition', name: '天数判断', x: 460, y: 160 },
          { id: 'cc_1', type: 'cc', name: '抄送备案', x: 640, y: 80, recipients: { type: 'users', userIds: [ccUser.id] } },
          { id: 'end', type: 'end', name: '结束', x: 820, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cond_1' },
          {
            id: 'e3',
            sourceNodeId: 'cond_1',
            targetNodeId: 'cc_1',
            condition: { logic: 'and', rules: [{ field: 'days', operator: 'gte', value: 3 }] },
          },
          { id: 'e4', sourceNodeId: 'cond_1', targetNodeId: 'end' },
          { id: 'e5', sourceNodeId: 'cc_1', targetNodeId: 'end' },
        ],
      };
      const flow = await fx.createFlow({ name: '条件抄送', formId: form.id, definition });
      expect(flow.definition.nodes.find((node) => node.id === 'cc_1')?.type).toBe('cc');
    });

    test('非法抄送节点配置保存返回 400', async () => {
      const form = await fx.createForm();
      const approver = await fx.createUser('cc-bad-approver');
      const enabled = await fx.createUser('cc-bad-enabled');
      const disabled = await fx.createUser('cc-bad-disabled');
      const disabledRes = await fx.updateUser(disabled.id, { status: 'disabled' });
      expect(disabledRes.status).toBe(200);

      async function expectReject(definition: unknown, messagePart: string): Promise<void> {
        const res = await fx.post('/api/flows', { name: '非法抄送', formId: form.id, definition });
        expect(res.status, messagePart).toBe(400);
        expect(res.body.message).toContain(messagePart);
      }

      // 缺少抄送人配置 / 类型不合法 / 空列表
      const missing = approvalThenCcDefinition(approver.id, { type: 'users', userIds: [enabled.id] });
      delete (missing.nodes[2] as { recipients?: unknown }).recipients;
      await expectReject(missing, '缺少抄送人配置');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'deptLeader' }), '抄送人类型不合法');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'users', userIds: [] }), '抄送人不能为空');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [] }), '抄送角色不能为空');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'users', userIds: ['x'] }), 'ID 不合法');

      // 指定成员不存在/已停用；指定角色不存在
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'users', userIds: [999999] }), '抄送人不存在或已停用');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'users', userIds: [disabled.id] }), '抄送人不存在或已停用');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [999999] }), '角色不存在');

      // 抄送节点无出线 / 多条出线
      const noOut = approvalThenCcDefinition(approver.id, { type: 'users', userIds: [enabled.id] });
      noOut.edges = noOut.edges.filter((edge) => edge.sourceNodeId !== 'cc_1');
      await expectReject(noOut, '抄送节点「抄送」必须有且仅有一条出线');

      const twoOut = approvalThenCcDefinition(approver.id, { type: 'users', userIds: [enabled.id] });
      twoOut.nodes.push({
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 700,
        y: 300,
        approver: { type: 'users', userIds: [approver.id] },
      });
      twoOut.edges.push({ id: 'e4', sourceNodeId: 'cc_1', targetNodeId: 'approve_2' });
      twoOut.edges.push({ id: 'e5', sourceNodeId: 'approve_2', targetNodeId: 'end' });
      await expectReject(twoOut, '抄送节点「抄送」必须有且仅有一条出线');

      // 抄送节点不可达
      const unreachable: FlowDefinitionBody = {
        ...baseDefinition(approver.id),
        nodes: [
          ...baseDefinition(approver.id).nodes,
          { id: 'cc_orpha', type: 'cc', name: '孤立抄送', x: 400, y: 320, recipients: { type: 'role', roleIds: [] } },
        ],
      };
      unreachable.nodes[3].recipients = { type: 'users', userIds: [enabled.id] };
      unreachable.edges = [
        ...baseDefinition(approver.id).edges,
        { id: 'e_orpha', sourceNodeId: 'cc_orpha', targetNodeId: 'end' },
      ];
      await expectReject(unreachable, '不可达');

      // 退回线不能指向抄送节点，也不能从抄送节点出发
      const returnToCc = approvalThenCcDefinition(approver.id, { type: 'users', userIds: [enabled.id] });
      returnToCc.nodes.push({
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 650,
        y: 160,
        approver: { type: 'users', userIds: [approver.id] },
      });
      returnToCc.edges = [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cc_1' },
        { id: 'e3', sourceNodeId: 'cc_1', targetNodeId: 'approve_2' },
        { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'end' },
        { id: 'r1', sourceNodeId: 'approve_2', targetNodeId: 'cc_1', type: 'return' },
      ];
      await expectReject(returnToCc, '目标只能是更早的审批节点或开始节点');

      const returnFromCc = approvalThenCcDefinition(approver.id, { type: 'users', userIds: [enabled.id] });
      returnFromCc.edges.push({ id: 'r2', sourceNodeId: 'cc_1', targetNodeId: 'approve_1', type: 'return' });
      await expectReject(returnFromCc, '只能从审批节点出发');

      // 抄送节点出线不能带条件
      const conditionOut = approvalThenCcDefinition(approver.id, { type: 'users', userIds: [enabled.id] });
      conditionOut.edges[2].condition = { logic: 'and', rules: [{ field: 'days', operator: 'gte', value: 1 }] };
      await expectReject(conditionOut, '仅条件分支节点的出线可以配置条件');
    });
  });

  // 运行期 / 流程中心用例在后续切片补充
  void ({} as unknown as FlowItemBody);
  void ({} as unknown as FlowInstanceBody);
  void ({} as unknown as FlowDetailBody);
});
