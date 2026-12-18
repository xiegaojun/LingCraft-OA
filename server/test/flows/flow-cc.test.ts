import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowDefinitionBody,
  type FlowDetailBody,
  type FlowInstanceBody,
} from './fixtures.ts';

/** 开始 → 审批(u) → 抄送(recipients) → 结束 */
function approvalThenCcDefinition(approverId: number, recipients: Record<string, unknown>): FlowDefinitionBody {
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
        approver: { type: 'user', userIds: [approverId] },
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
        approver: { type: 'user', userIds: [approverId] },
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
        definition: approvalThenCcDefinition(u1.id, { type: 'user', userIds: [u1.id, u2.id, u1.id] }),
      });
      const ccNode = usersFlow.definition.nodes.find((node) => node.type === 'cc');
      expect(ccNode).toBeDefined();
      expect(ccNode?.recipients).toEqual({ type: 'user', userIds: [u1.id, u2.id] });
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
            approver: { type: 'user', userIds: [approver.id] },
          },
          { id: 'cond_1', type: 'condition', name: '天数判断', x: 460, y: 160 },
          {
            id: 'cc_1',
            type: 'cc',
            name: '抄送备案',
            x: 640,
            y: 80,
            recipients: { type: 'user', userIds: [ccUser.id] },
          },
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
      const missing = approvalThenCcDefinition(approver.id, { type: 'user', userIds: [enabled.id] });
      delete (missing.nodes[2] as { recipients?: unknown }).recipients;
      await expectReject(missing, '缺少抄送人配置');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'deptLeader' }), '抄送人类型不合法');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'user', userIds: [] }), '抄送人不能为空');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [] }), '抄送角色不能为空');
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'user', userIds: ['x'] }), 'ID 不合法');

      // 指定成员不存在/已停用；指定角色不存在
      await expectReject(
        approvalThenCcDefinition(approver.id, { type: 'user', userIds: [999999] }),
        '抄送人不存在或已停用',
      );
      await expectReject(
        approvalThenCcDefinition(approver.id, { type: 'user', userIds: [disabled.id] }),
        '抄送人不存在或已停用',
      );
      await expectReject(approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [999999] }), '角色不存在');

      // 抄送节点无出线 / 多条出线
      const noOut = approvalThenCcDefinition(approver.id, { type: 'user', userIds: [enabled.id] });
      noOut.edges = noOut.edges.filter((edge) => edge.sourceNodeId !== 'cc_1');
      await expectReject(noOut, '抄送节点「抄送」必须有且仅有一条出线');

      const twoOut = approvalThenCcDefinition(approver.id, { type: 'user', userIds: [enabled.id] });
      twoOut.nodes.push({
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 700,
        y: 300,
        approver: { type: 'user', userIds: [approver.id] },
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
      unreachable.nodes[3].recipients = { type: 'user', userIds: [enabled.id] };
      unreachable.edges = [
        ...baseDefinition(approver.id).edges,
        { id: 'e_orpha', sourceNodeId: 'cc_orpha', targetNodeId: 'end' },
      ];
      await expectReject(unreachable, '不可达');

      // 退回线不能指向抄送节点，也不能从抄送节点出发
      const returnToCc = approvalThenCcDefinition(approver.id, { type: 'user', userIds: [enabled.id] });
      returnToCc.nodes.push({
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 650,
        y: 160,
        approver: { type: 'user', userIds: [approver.id] },
      });
      returnToCc.edges = [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cc_1' },
        { id: 'e3', sourceNodeId: 'cc_1', targetNodeId: 'approve_2' },
        { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'end' },
        { id: 'r1', sourceNodeId: 'approve_2', targetNodeId: 'cc_1', type: 'return' },
      ];
      await expectReject(returnToCc, '目标只能是更早的审批节点或开始节点');

      const returnFromCc = approvalThenCcDefinition(approver.id, { type: 'user', userIds: [enabled.id] });
      returnFromCc.edges.push({ id: 'r2', sourceNodeId: 'cc_1', targetNodeId: 'approve_1', type: 'return' });
      await expectReject(returnFromCc, '只能从审批节点出发');

      // 抄送节点出线不能带条件
      const conditionOut = approvalThenCcDefinition(approver.id, { type: 'user', userIds: [enabled.id] });
      conditionOut.edges[2].condition = { logic: 'and', rules: [{ field: 'days', operator: 'gte', value: 1 }] };
      await expectReject(conditionOut, '仅条件分支节点的出线可以配置条件');
    });
  });

  describe('流转到抄送节点：生成抄送记录并自动继续（不阻塞）', () => {
    async function ccRecordsOf(
      instanceId: number,
    ): Promise<Array<{ nodeId: string; nodeName: string; recipientId: number }>> {
      const rows = await queryRows<{ node_id: string; node_name: string; recipient_id: number }>(
        'SELECT node_id, node_name, recipient_id FROM flow_cc_record WHERE instance_id = ? ORDER BY id ASC',
        [instanceId],
      );
      return rows.map((row) => ({
        nodeId: row.node_id,
        nodeName: row.node_name,
        recipientId: Number(row.recipient_id),
      }));
    }

    test('审批通过后到达抄送节点：为指定成员生成抄送记录并自动流转至结束', async () => {
      const approver = await fx.createUserWithAccess('cc-flow-approver', { menuCodes: ['flow-center'] });
      const cc1 = await fx.createUserWithAccess('cc-flow-cc1', { menuCodes: ['flow-center'] });
      const cc2 = await fx.createUser('cc-flow-cc2');
      const form = await fx.createForm();
      await fx.createFlow({
        name: '审批后抄送',
        formId: form.id,
        definition: approvalThenCcDefinition(approver.id, { type: 'user', userIds: [cc1.id, cc2.id] }),
      });
      const record = await fx.createRecord(form.id, { reason: '年假', days: 3 });
      const submitted = await fx.submit(form.id, record.id);
      expect(submitted.status).toBe(200);
      const instance = submitted.body.data.instance as FlowInstanceBody;
      expect(instance.status).toBe('running');
      expect(instance.currentNodeId).toBe('approve_1');
      // 尚未到达抄送节点：无抄送记录
      expect(await ccRecordsOf(instance.id)).toEqual([]);

      const approverToken = approver.token;
      const todo = await fx.flowCenterGet('/todo', approverToken);
      const taskId = (todo.body.data.list[0] as { taskId: number }).taskId;
      const approved = await fx.approve(taskId, { token: approverToken, comment: '同意' });
      expect(approved.status).toBe(200);
      const finished = approved.body.data.instance as FlowInstanceBody;
      // 抄送不阻塞：实例直接通过，记录 flow_status = approved
      expect(finished.status).toBe('approved');
      expect(finished.currentNodeId).toBeNull();
      expect((await fx.getRecord(form.id, record.id)).flowStatus).toBe('approved');
      // 为每位抄送人生成一条抄送记录
      expect(await ccRecordsOf(instance.id)).toEqual([
        { nodeId: 'cc_1', nodeName: '抄送', recipientId: cc1.id },
        { nodeId: 'cc_1', nodeName: '抄送', recipientId: cc2.id },
      ]);
      // 抄送人无待办任务（无需处理）
      const cc1Token = cc1.token;
      expect((await fx.flowCenterGet('/todo', cc1Token)).body.data.list).toEqual([]);
      expect((await fx.flowCenterGet('/done', cc1Token)).body.data.list).toEqual([]);
      // 实例快照中的抄送节点已解析为指定成员
      const instRows = await queryRows<{ definition: unknown }>('SELECT definition FROM flow_instance WHERE id = ?', [
        instance.id,
      ]);
      const snapshot = (
        typeof instRows[0].definition === 'string' ? JSON.parse(instRows[0].definition) : instRows[0].definition
      ) as FlowDefinitionBody;
      expect(snapshot.nodes.find((node) => node.id === 'cc_1')?.recipients).toEqual({
        type: 'user',
        userIds: [cc1.id, cc2.id],
      });

      // 发起人查看详情：进度包含抄送节点且已完成
      const detail = await fx.flowCenterGet(`/instances/${instance.id}`);
      expect(detail.status).toBe(200);
      const progress = (detail.body.data as FlowDetailBody).progress;
      expect(progress.map((item) => [item.nodeId, item.nodeType, item.status])).toEqual([
        ['start', 'start', 'done'],
        ['approve_1', 'approval', 'done'],
        ['cc_1', 'cc', 'done'],
        ['end', 'end', 'done'],
      ]);
    });

    test('提交时先经过抄送节点：生成抄送记录后自动继续到审批节点', async () => {
      const approver = await fx.createUserWithAccess('cc-first-approver', { menuCodes: ['flow-center'] });
      const ccUser = await fx.createUser('cc-first-user');
      const form = await fx.createForm();
      const definition: FlowDefinitionBody = {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'cc_1',
            type: 'cc',
            name: '抄送通知',
            x: 280,
            y: 160,
            recipients: { type: 'user', userIds: [ccUser.id] },
          },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 460,
            y: 160,
            approver: { type: 'user', userIds: [approver.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 640, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'cc_1' },
          { id: 'e2', sourceNodeId: 'cc_1', targetNodeId: 'approve_1' },
          { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'end' },
        ],
      };
      await fx.createFlow({ name: '先抄送后审批', formId: form.id, definition });
      const record = await fx.createRecord(form.id, { reason: '事假', days: 1 });
      const submitted = await fx.submit(form.id, record.id);
      expect(submitted.status).toBe(200);
      const instance = submitted.body.data.instance as FlowInstanceBody;
      expect(instance.status).toBe('running');
      expect(instance.currentNodeId).toBe('approve_1');
      expect(await ccRecordsOf(instance.id)).toEqual([
        { nodeId: 'cc_1', nodeName: '抄送通知', recipientId: ccUser.id },
      ]);

      const approverToken = approver.token;
      const todo = await fx.flowCenterGet('/todo', approverToken);
      expect(todo.body.data.list).toHaveLength(1);
      const taskId = (todo.body.data.list[0] as { taskId: number }).taskId;
      const approved = await fx.approve(taskId, { token: approverToken });
      expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');
      // 审批结束后不重复生成抄送记录
      expect(await ccRecordsOf(instance.id)).toHaveLength(1);
    });

    test('角色抄送：解析为该角色下所有启用用户；停用用户与其他角色用户不产生抄送记录', async () => {
      const approver = await fx.createUserWithAccess('cc-role-approver', { menuCodes: ['flow-center'] });
      const role = await fx.createRole('管理层');
      const otherRole = await fx.createRole('其他角色');
      const cc1 = await fx.createUser('cc-role-1', [role.id]);
      const cc2 = await fx.createUser('cc-role-2', [role.id]);
      const disabled = await fx.createUser('cc-role-disabled', [role.id]);
      const other = await fx.createUser('cc-role-other', [otherRole.id]);
      const disabledRes = await fx.updateUser(disabled.id, { status: 'disabled' });
      expect(disabledRes.status).toBe(200);
      const form = await fx.createForm();
      await fx.createFlow({
        name: '角色抄送',
        formId: form.id,
        definition: approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [role.id] }),
      });
      const record = await fx.createRecord(form.id, { reason: '病假', days: 2 });
      const submitted = await fx.submit(form.id, record.id);
      expect(submitted.status).toBe(200);
      const instance = submitted.body.data.instance as FlowInstanceBody;
      const approverToken = approver.token;
      const todo = await fx.flowCenterGet('/todo', approverToken);
      const taskId = (todo.body.data.list[0] as { taskId: number }).taskId;
      await fx.approve(taskId, { token: approverToken });

      const records = await ccRecordsOf(instance.id);
      expect(records).toEqual([
        { nodeId: 'cc_1', nodeName: '抄送', recipientId: cc1.id },
        { nodeId: 'cc_1', nodeName: '抄送', recipientId: cc2.id },
      ]);
      expect(records.some((item) => item.recipientId === disabled.id || item.recipientId === other.id)).toBe(false);
    });

    test('角色下无启用用户或指定成员已停用：不阻塞流转，不生成抄送记录', async () => {
      const approver = await fx.createUserWithAccess('cc-empty-approver', { menuCodes: ['flow-center'] });
      const emptyRole = await fx.createRole('空角色');
      const transient = await fx.createUser('cc-transient');
      const form = await fx.createForm();
      await fx.createFlow({
        name: '空抄送',
        formId: form.id,
        definition: approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [emptyRole.id] }),
      });
      const record = await fx.createRecord(form.id, { reason: '空角色', days: 1 });
      const submitted = await fx.submit(form.id, record.id);
      expect(submitted.status).toBe(200);
      const first = submitted.body.data.instance as FlowInstanceBody;
      // 提交后停用成员抄送人：审批通过时跳过停用用户，流程仍自动结束
      await fx.createFlow({
        name: '停用抄送',
        formId: form.id,
        definition: approvalThenCcDefinition(approver.id, { type: 'user', userIds: [transient.id] }),
      });
      const transientDisable = await fx.updateUser(transient.id, { status: 'disabled' });
      expect(transientDisable.status).toBe(200);
      const approverToken = approver.token;
      const todo = await fx.flowCenterGet('/todo', approverToken);
      const taskId = (todo.body.data.list as Array<{ taskId: number; flowName: string }>).find(
        (item) => item.flowName === '空抄送',
      )!.taskId;
      const approved = await fx.approve(taskId, { token: approverToken });
      expect(approved.status).toBe(200);
      expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');
      expect(await ccRecordsOf(first.id)).toEqual([]);

      const record2 = await fx.createRecord(form.id, { reason: '停用', days: 1 });
      const submit2 = await fx.submit(form.id, record2.id, {
        flowId: (
          (await fx.get('/api/flows?pageSize=100')).body.data as { list: Array<{ id: number; name: string }> }
        ).list.find((f) => f.name === '停用抄送')!.id,
      });
      expect(submit2.status).toBe(200);
      const second = submit2.body.data.instance as FlowInstanceBody;
      // 禁用成员在提交时已解析掉：不生成抄送记录；流程仍停在审批节点
      expect(second.currentNodeId).toBe('approve_1');
      expect(await ccRecordsOf(second.id)).toEqual([]);
    });

    test('条件分支路由到抄送节点：命中分支生成抄送记录，未命中分支不生成', async () => {
      const approver = await fx.createUserWithAccess('cc-cond-approver', { menuCodes: ['flow-center'] });
      const ccUser = await fx.createUser('cc-cond-user');
      const form = await fx.createForm();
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
            approver: { type: 'user', userIds: [approver.id] },
          },
          { id: 'cond_1', type: 'condition', name: '天数判断', x: 460, y: 160 },
          {
            id: 'cc_1',
            type: 'cc',
            name: '抄送备案',
            x: 640,
            y: 80,
            recipients: { type: 'user', userIds: [ccUser.id] },
          },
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
      await fx.createFlow({ name: '条件抄送', formId: form.id, definition });
      const approverToken = approver.token;

      // 命中分支：days >= 3 → 抄送
      const longRecord = await fx.createRecord(form.id, { reason: '长假', days: 5 });
      const sub1 = await fx.submit(form.id, longRecord.id);
      const inst1 = sub1.body.data.instance as FlowInstanceBody;
      const todo1 = await fx.flowCenterGet('/todo', approverToken);
      const task1 = (todo1.body.data.list as Array<{ taskId: number; instanceId: number }>).find(
        (item) => item.instanceId === inst1.id,
      )!.taskId;
      const app1 = await fx.approve(task1, { token: approverToken });
      expect((app1.body.data.instance as FlowInstanceBody).status).toBe('approved');
      expect(await ccRecordsOf(inst1.id)).toEqual([{ nodeId: 'cc_1', nodeName: '抄送备案', recipientId: ccUser.id }]);

      // 未命中：走默认分支直达结束，不生成抄送记录
      const shortRecord = await fx.createRecord(form.id, { reason: '短假', days: 1 });
      const sub2 = await fx.submit(form.id, shortRecord.id);
      const inst2 = sub2.body.data.instance as FlowInstanceBody;
      const todo2 = await fx.flowCenterGet('/todo', approverToken);
      const task2 = (todo2.body.data.list as Array<{ taskId: number; instanceId: number }>).find(
        (item) => item.instanceId === inst2.id,
      )!.taskId;
      const app2 = await fx.approve(task2, { token: approverToken });
      expect((app2.body.data.instance as FlowInstanceBody).status).toBe('approved');
      expect(await ccRecordsOf(inst2.id)).toEqual([]);
    });
  });

  describe('流程中心「抄送我的」与详情可见性', () => {
    test('抄送人在「抄送我的」中可见抄送记录；非抄送人列表为空', async () => {
      const approver = await fx.createUserWithAccess('cc-list-approver', { menuCodes: ['flow-center'] });
      const cc1 = await fx.createUserWithAccess('cc-list-1', { menuCodes: ['flow-center'] });
      const cc2 = await fx.createUserWithAccess('cc-list-2', { menuCodes: ['flow-center'] });
      const outsider = await fx.createUserWithAccess('cc-list-outsider', { menuCodes: ['flow-center'] });
      const form = await fx.createForm();
      await fx.createFlow({
        name: '抄送列表流程',
        formId: form.id,
        definition: approvalThenCcDefinition(approver.id, { type: 'user', userIds: [cc1.id] }),
      });
      const record = await fx.createRecord(form.id, { reason: '年假', days: 2 });
      const submitted = await fx.submit(form.id, record.id);
      const instance = submitted.body.data.instance as FlowInstanceBody;
      const todo = await fx.flowCenterGet('/todo', approver.token);
      const taskId = (todo.body.data.list[0] as { taskId: number }).taskId;
      const approved = await fx.approve(taskId, { token: approver.token, comment: '同意' });
      expect(approved.status).toBe(200);

      // 抄送人列表：只包含抄送给自己的记录
      const cc1List = await fx.flowCenterGet('/cc', cc1.token);
      expect(cc1List.status).toBe(200);
      const list = cc1List.body.data.list as Array<Record<string, unknown>>;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        instanceId: instance.id,
        flowId: instance.flowId,
        flowName: '抄送列表流程',
        formId: form.id,
        formName: '请假单',
        recordId: record.id,
        recordTitle: instance.recordTitle,
        nodeId: 'cc_1',
        nodeName: '抄送',
        initiatorId: instance.initiatorId,
        initiatorName: '超级管理员',
      });
      expect(typeof list[0].id).toBe('number');
      expect(typeof list[0].createdAt).toBe('string');

      // 非抄送人（未被抄送的同事、审批人、发起人）列表为空
      expect((await fx.flowCenterGet('/cc', outsider.token)).body.data.list).toEqual([]);
      expect((await fx.flowCenterGet('/cc', approver.token)).body.data.list).toEqual([]);
      expect((await fx.flowCenterGet('/cc')).body.data.list).toEqual([]);
      expect((await fx.flowCenterGet('/cc', cc2.token)).body.data.list).toEqual([]);

      // 需要 flow-center 菜单权限
      const noAccess = await fx.createUserWithAccess('cc-list-noaccess');
      const forbidden = await fx.flowCenterGet('/cc', noAccess.token);
      expect(forbidden.status).toBe(403);
    });

    test('多位抄送人（含角色解析）各自仅看到抄送给自己的记录，按时间倒序', async () => {
      const approver = await fx.createUserWithAccess('cc-order-approver', { menuCodes: ['flow-center'] });
      const role = await fx.createRole('抄送组');
      const roleUser = await fx.createUserWithAccess('cc-order-role', { menuCodes: ['flow-center'] });
      // 将 flow-center 权限角色与抄送角色同时授予：新建角色并替换用户角色
      const centerMenuId = (
        (await fx.get('/api/menus?pageSize=100')).body.data as { list: Array<{ id: number; code: string | null }> }
      ).list.find((menu) => menu.code === 'flow-center')!.id;
      const combined = await fx.createRole('抄送组+流程中心', { menuIds: [centerMenuId] });
      // roleUser 同时拥有抄送角色与流程中心权限（重新授予两角色）
      const userUpdate = await fx.put(`/api/users/${roleUser.id}`, { roleIds: [role.id, combined.id] });
      expect(userUpdate.status).toBe(200);
      const direct = await fx.createUserWithAccess('cc-order-direct', { menuCodes: ['flow-center'] });
      const form = await fx.createForm();
      await fx.createFlow({
        name: '角色抄送列表',
        formId: form.id,
        definition: approvalThenCcDefinition(approver.id, { type: 'role', roleIds: [role.id] }),
      });
      const record = await fx.createRecord(form.id, { reason: '病假', days: 1 });
      const submitted = await fx.submit(form.id, record.id);
      const instance = submitted.body.data.instance as FlowInstanceBody;
      const todo = await fx.flowCenterGet('/todo', approver.token);
      const taskId = (todo.body.data.list[0] as { taskId: number }).taskId;
      await fx.approve(taskId, { token: approver.token });

      const roleList = await fx.flowCenterGet('/cc', roleUser.token);
      expect(roleList.status).toBe(200);
      expect(roleList.body.data.list).toHaveLength(1);
      expect(roleList.body.data.list[0]).toMatchObject({ instanceId: instance.id, nodeName: '抄送' });

      // 第二次流程：直接抄送 direct 与 roleUser；roleUser 的列表按时间倒序（新记录在前）
      await fx.put(
        `/api/flows/${((await fx.get('/api/flows?pageSize=100')).body.data as { list: Array<{ id: number }> }).list[0].id}`,
        {
          name: '角色抄送列表',
          formId: form.id,
          definition: approvalThenCcDefinition(approver.id, { type: 'user', userIds: [direct.id, roleUser.id] }),
        },
      );
      const record2 = await fx.createRecord(form.id, { reason: '事假', days: 1 });
      const submitted2 = await fx.submit(form.id, record2.id);
      const instance2 = submitted2.body.data.instance as FlowInstanceBody;
      const todo2 = await fx.flowCenterGet('/todo', approver.token);
      const task2 = (todo2.body.data.list as Array<{ taskId: number; instanceId: number }>).find(
        (item) => item.instanceId === instance2.id,
      )!.taskId;
      await fx.approve(task2, { token: approver.token });

      const directList = await fx.flowCenterGet('/cc', direct.token);
      expect(directList.body.data.list).toHaveLength(1);
      expect(directList.body.data.list[0]).toMatchObject({ instanceId: instance2.id });
      const roleList2 = await fx.flowCenterGet('/cc', roleUser.token);
      expect(roleList2.body.data.list.map((item: { instanceId: number }) => item.instanceId)).toEqual([
        instance2.id,
        instance.id,
      ]);
    });

    test('详情可见性：抄送人可只读查看业务数据与审批进度，非抄送人 403', async () => {
      const approver = await fx.createUserWithAccess('cc-detail-approver', { menuCodes: ['flow-center'] });
      const ccUser = await fx.createUserWithAccess('cc-detail-user', { menuCodes: ['flow-center'] });
      const outsider = await fx.createUserWithAccess('cc-detail-outsider', { menuCodes: ['flow-center'] });
      const form = await fx.createForm();
      const definition: FlowDefinitionBody = {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'cc_1',
            type: 'cc',
            name: '抄送通知',
            x: 280,
            y: 160,
            recipients: { type: 'user', userIds: [ccUser.id] },
          },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 460,
            y: 160,
            approver: { type: 'user', userIds: [approver.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 640, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'cc_1' },
          { id: 'e2', sourceNodeId: 'cc_1', targetNodeId: 'approve_1' },
          { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'end' },
        ],
      };
      await fx.createFlow({ name: '抄送详情流程', formId: form.id, definition });
      const record = await fx.createRecord(form.id, { reason: '探亲假', days: 7 });
      const submitted = await fx.submit(form.id, record.id);
      const instance = submitted.body.data.instance as FlowInstanceBody;

      // 审批中：抄送人可查看详情（业务数据只读 + 进度：抄送已完成、审批中）
      const runningDetail = await fx.flowCenterGet(`/instances/${instance.id}`, ccUser.token);
      expect(runningDetail.status).toBe(200);
      const running = runningDetail.body.data as FlowDetailBody;
      expect(running.record).toMatchObject({ id: record.id, reason: '探亲假' });
      expect(running.fields.map((field) => field.name)).toContain('reason');
      expect(running.progress.map((item) => [item.nodeId, item.status])).toEqual([
        ['start', 'done'],
        ['cc_1', 'done'],
        ['approve_1', 'current'],
        ['end', 'pending'],
      ]);
      // 抄送人不是审批人：待办为空，且无权处理审批任务
      expect(running.tasks).toHaveLength(1);
      const taskId = running.tasks[0].id;
      const approveAttempt = await fx.approve(taskId, { token: ccUser.token, comment: '越权' });
      expect(approveAttempt.status).toBe(403);

      // 非抄送人（无关用户）不可查看详情
      const denied = await fx.flowCenterGet(`/instances/${instance.id}`, outsider.token);
      expect(denied.status).toBe(403);

      // 审批通过后：抄送人仍可查看完整详情与审批历史
      await fx.approve(taskId, { token: approver.token, comment: '同意' });
      const finalDetail = await fx.flowCenterGet(`/instances/${instance.id}`, ccUser.token);
      expect(finalDetail.status).toBe(200);
      const final = finalDetail.body.data as FlowDetailBody;
      expect(final.instance.status).toBe('approved');
      expect(final.progress.map((item) => [item.nodeId, item.status])).toEqual([
        ['start', 'done'],
        ['cc_1', 'done'],
        ['approve_1', 'done'],
        ['end', 'done'],
      ]);
      expect(final.history.some((item) => item.action === 'approve' && item.comment === '同意')).toBe(true);
    });

    test('被撤回/驳回实例：已抄送过的节点在进度中显示已完成，抄送记录保留', async () => {
      const approver = await fx.createUserWithAccess('cc-withdraw-approver', { menuCodes: ['flow-center'] });
      const ccUser = await fx.createUserWithAccess('cc-withdraw-user', { menuCodes: ['flow-center'] });
      const form = await fx.createForm();
      const definition: FlowDefinitionBody = {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'cc_1',
            type: 'cc',
            name: '抄送通知',
            x: 260,
            y: 160,
            recipients: { type: 'user', userIds: [ccUser.id] },
          },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 440,
            y: 160,
            approver: { type: 'user', userIds: [approver.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 620, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'cc_1' },
          { id: 'e2', sourceNodeId: 'cc_1', targetNodeId: 'approve_1' },
          { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'end' },
        ],
      };
      await fx.createFlow({ name: '抄送撤回流程', formId: form.id, definition });
      const record = await fx.createRecord(form.id, { reason: '临时', days: 1 });
      const submitted = await fx.submit(form.id, record.id);
      const instance = submitted.body.data.instance as FlowInstanceBody;
      const withdraw = await fx.withdraw(instance.id, { comment: '撤回修改' });
      expect(withdraw.status).toBe(200);

      const detail = await fx.flowCenterGet(`/instances/${instance.id}`, ccUser.token);
      expect(detail.status).toBe(200);
      const body = detail.body.data as FlowDetailBody;
      expect(body.instance.status).toBe('withdrawn');
      expect(body.progress.map((item) => [item.nodeId, item.status])).toEqual([
        ['start', 'done'],
        ['cc_1', 'done'],
        ['approve_1', 'pending'],
        ['end', 'pending'],
      ]);
      // 撤回后抄送记录仍可见
      const list = await fx.flowCenterGet('/cc', ccUser.token);
      expect(list.body.data.list).toHaveLength(1);
      expect(list.body.data.list[0]).toMatchObject({ instanceId: instance.id });
    });
  });
});
