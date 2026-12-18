import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowConditionBody,
  type FlowDefinitionBody,
  type FlowInstanceBody,
} from './fixtures.ts';

interface DetailBody {
  instance: FlowInstanceBody;
  progress: Array<{ nodeId: string; nodeName: string; nodeType: string; status: string; multiMode: string | null }>;
}

const BRANCH_FIELDS = [
  { name: 'reason', label: '请假事由', type: 'input' },
  { name: 'days', label: '天数', type: 'number' },
  { name: 'urgent', label: '是否紧急', type: 'switch' },
  {
    name: 'kind',
    label: '假别',
    type: 'select',
    options: [
      { label: '年假', value: 'annual' },
      { label: '病假', value: 'sick' },
    ],
  },
  {
    name: 'tags',
    label: '标签',
    type: 'multiSelect',
    options: [
      { label: '项目A', value: 'a' },
      { label: '项目B', value: 'b' },
    ],
  },
];

/** 开始 → 条件分支 →（条件命中）长假审批 /（默认）短假审批 → 结束 */
function branchDefinition(userA: number, userB: number, condition: FlowConditionBody): FlowDefinitionBody {
  return {
    version: 1,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
      { id: 'cond_1', type: 'condition', name: '条件分支', x: 260, y: 160 },
      {
        id: 'approve_a',
        type: 'approval',
        name: '长假审批',
        x: 460,
        y: 80,
        approver: { type: 'user', userIds: [userA] },
      },
      {
        id: 'approve_b',
        type: 'approval',
        name: '短假审批',
        x: 460,
        y: 240,
        approver: { type: 'user', userIds: [userB] },
      },
      { id: 'end', type: 'end', name: '结束', x: 680, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'cond_1' },
      { id: 'e2', sourceNodeId: 'cond_1', targetNodeId: 'approve_a', condition },
      { id: 'e3', sourceNodeId: 'cond_1', targetNodeId: 'approve_b' },
      { id: 'e4', sourceNodeId: 'approve_a', targetNodeId: 'end' },
      { id: 'e5', sourceNodeId: 'approve_b', targetNodeId: 'end' },
    ],
  };
}

describe('条件分支：结构化条件路由与保存校验（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let fx: ReturnType<typeof flowFixtures>;
  let seq = 0;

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
    seq = 0;
  });

  interface BranchCtx {
    formId: number;
    instanceOf: (id: number) => Promise<'a' | 'b' | 'none'>;
    submitRecord: (data: Record<string, unknown>) => Promise<FlowInstanceBody>;
    tokenA: string;
    tokenB: string;
    userA: number;
    userB: number;
  }

  async function setupBranched(condition: FlowConditionBody): Promise<BranchCtx> {
    const n = ++seq;
    const form = await fx.createForm(`分支单据${n}`, BRANCH_FIELDS);
    const userA = await fx.createUser(`approver1x${n}`);
    const userB = await fx.createUser(`approver2x${n}`);
    await fx.grantMenus(userA.id, ['flow-center']);
    await fx.grantMenus(userB.id, ['flow-center']);
    await fx.createFlow({
      name: `条件分支流程${n}`,
      formId: form.id,
      definition: branchDefinition(userA.id, userB.id, condition),
    });
    const tokenA = await fx.login(`approver1x${n}`);
    const tokenB = await fx.login(`approver2x${n}`);
    return {
      formId: form.id,
      tokenA,
      tokenB,
      userA: userA.id,
      userB: userB.id,
      async instanceOf(instanceId: number) {
        const todoA = (await fx.flowCenterGet('/todo', tokenA)).body.data.list as Array<{ instanceId: number }>;
        if (todoA.some((item) => item.instanceId === instanceId)) return 'a';
        const todoB = (await fx.flowCenterGet('/todo', tokenB)).body.data.list as Array<{ instanceId: number }>;
        if (todoB.some((item) => item.instanceId === instanceId)) return 'b';
        return 'none';
      },
      async submitRecord(data: Record<string, unknown>) {
        const record = await fx.createRecord(form.id, data);
        const submitted = await fx.submit(form.id, record.id);
        expect(submitted.status, submitted.body.message).toBe(200);
        return submitted.body.data.instance as FlowInstanceBody;
      },
    };
  }

  test('条件按记录字段值路由：命中走条件分支，无命中走默认分支；进度只展示实际路径', async () => {
    const ctx = await setupBranched({ logic: 'and', rules: [{ field: 'days', operator: 'gt', value: 3 }] });

    // 命中条件（days=5 > 3）→ 长假审批
    const instanceA = await ctx.submitRecord({ reason: '年假', days: 5 });
    expect(instanceA.currentNodeId).toBe('approve_a');
    expect(instanceA.currentNodeName).toBe('长假审批');
    expect(await ctx.instanceOf(instanceA.id)).toBe('a');
    // 无命中（days=1）→ 默认分支 短假审批
    const instanceB = await ctx.submitRecord({ reason: '事假', days: 1 });
    expect(instanceB.currentNodeId).toBe('approve_b');
    expect(instanceB.currentNodeName).toBe('短假审批');
    expect(await ctx.instanceOf(instanceB.id)).toBe('b');

    // 流程详情进度：只展示实际路径（开始 → 条件分支 → 长假审批 → 结束），未走的分支不出现
    const detail = (await fx.flowCenterGet(`/instances/${instanceA.id}`)).body.data as DetailBody;
    expect(detail.progress).toEqual([
      { nodeId: 'start', nodeName: '开始', nodeType: 'start', status: 'done', multiMode: null },
      { nodeId: 'cond_1', nodeName: '条件分支', nodeType: 'condition', status: 'done', multiMode: null },
      { nodeId: 'approve_a', nodeName: '长假审批', nodeType: 'approval', status: 'current', multiMode: 'or' },
      { nodeId: 'end', nodeName: '结束', nodeType: 'end', status: 'pending', multiMode: null },
    ]);

    // 审批人同意 → 实例通过；进度全部完成
    const todoA = (await fx.flowCenterGet('/todo', ctx.tokenA)).body.data.list as Array<{
      instanceId: number;
      taskId: number;
    }>;
    const task = todoA.find((item) => item.instanceId === instanceA.id)!;
    const approved = await fx.approve(task.taskId, { token: ctx.tokenA, comment: '同意' });
    expect(approved.status).toBe(200);
    expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');
    const doneDetail = (await fx.flowCenterGet(`/instances/${instanceA.id}`)).body.data as DetailBody;
    expect(doneDetail.progress.map((item) => [item.nodeId, item.status])).toEqual([
      ['start', 'done'],
      ['cond_1', 'done'],
      ['approve_a', 'done'],
      ['end', 'done'],
    ]);
  });

  test('条件支持 AND/OR 分组与多运算符（gt / contains / between / eq / ne / switch / 多选）', async () => {
    // OR 分组：days > 10 或 reason 包含「紧急」
    const orCtx = await setupBranched({
      logic: 'or',
      rules: [
        { field: 'days', operator: 'gt', value: 10 },
        { field: 'reason', operator: 'contains', value: '紧急' },
      ],
    });
    expect((await orCtx.submitRecord({ reason: '紧急处理', days: 2 })).currentNodeId).toBe('approve_a');
    expect((await orCtx.submitRecord({ reason: '普通事由', days: 11 })).currentNodeId).toBe('approve_a');
    expect((await orCtx.submitRecord({ reason: '普通事由', days: 2 })).currentNodeId).toBe('approve_b');
    // 记录字段值为空时条件不命中（包含 ne 在内）
    expect((await orCtx.submitRecord({ reason: '普通事由' })).currentNodeId).toBe('approve_b');

    // AND 分组：reason 包含「年」且 days 在 [2, 5]（含端点）
    const andCtx = await setupBranched({
      logic: 'and',
      rules: [
        { field: 'reason', operator: 'contains', value: '年' },
        { field: 'days', operator: 'between', value: [2, 5] },
      ],
    });
    expect((await andCtx.submitRecord({ reason: '年假申请', days: 3 })).currentNodeId).toBe('approve_a');
    expect((await andCtx.submitRecord({ reason: '年假申请', days: 6 })).currentNodeId).toBe('approve_b');
    expect((await andCtx.submitRecord({ reason: '事假', days: 3 })).currentNodeId).toBe('approve_b');
    expect((await andCtx.submitRecord({ reason: '年假', days: 2 })).currentNodeId).toBe('approve_a');
    expect((await andCtx.submitRecord({ reason: '年假', days: 5 })).currentNodeId).toBe('approve_a');
    expect((await andCtx.submitRecord({ reason: '年假', days: 1 })).currentNodeId).toBe('approve_b');

    // 选项 eq / 开关 eq / 多选 contains
    const eqCtx = await setupBranched({
      logic: 'and',
      rules: [
        { field: 'kind', operator: 'eq', value: 'annual' },
        { field: 'urgent', operator: 'eq', value: true },
        { field: 'tags', operator: 'contains', value: 'b' },
      ],
    });
    expect(
      (await eqCtx.submitRecord({ reason: 'x', kind: 'annual', urgent: true, tags: ['a', 'b'] })).currentNodeId,
    ).toBe('approve_a');
    expect(
      (await eqCtx.submitRecord({ reason: 'x', kind: 'annual', urgent: false, tags: ['a', 'b'] })).currentNodeId,
    ).toBe('approve_b');
    expect(
      (await eqCtx.submitRecord({ reason: 'x', kind: 'sick', urgent: true, tags: ['a', 'b'] })).currentNodeId,
    ).toBe('approve_b');
    expect((await eqCtx.submitRecord({ reason: 'x', kind: 'annual', urgent: true, tags: ['a'] })).currentNodeId).toBe(
      'approve_b',
    );

    // ne：假别不等于病假
    const neCtx = await setupBranched({
      logic: 'and',
      rules: [{ field: 'kind', operator: 'ne', value: 'sick' }],
    });
    expect((await neCtx.submitRecord({ reason: 'x', kind: 'annual' })).currentNodeId).toBe('approve_a');
    expect((await neCtx.submitRecord({ reason: 'x', kind: 'sick' })).currentNodeId).toBe('approve_b');
  });

  test('审批节点之后的条件分支：审批通过后按记录字段值路由到对应分支', async () => {
    const n = ++seq;
    const form = await fx.createForm(`分支单据${n}`, BRANCH_FIELDS);
    const first = await fx.createUser(`approver1x${n}`);
    const userA = await fx.createUser(`approver2x${n}`);
    const userB = await fx.createUser(`approver3x${n}`);
    for (const user of [first, userA, userB]) {
      await fx.grantMenus(user.id, ['flow-center']);
    }
    const condition: FlowConditionBody = {
      logic: 'and',
      rules: [{ field: 'days', operator: 'gte', value: 4 }],
    };
    await fx.createFlow({
      name: `先审批后分支${n}`,
      formId: form.id,
      definition: {
        version: 1,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 80, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '初审',
            x: 240,
            y: 160,
            approver: { type: 'user', userIds: [first.id] },
          },
          { id: 'cond_1', type: 'condition', name: '条件分支', x: 400, y: 160 },
          {
            id: 'approve_a',
            type: 'approval',
            name: '长假审批',
            x: 560,
            y: 80,
            approver: { type: 'user', userIds: [userA.id] },
          },
          {
            id: 'approve_b',
            type: 'approval',
            name: '短假审批',
            x: 560,
            y: 240,
            approver: { type: 'user', userIds: [userB.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'cond_1' },
          { id: 'e3', sourceNodeId: 'cond_1', targetNodeId: 'approve_a', condition },
          { id: 'e4', sourceNodeId: 'cond_1', targetNodeId: 'approve_b' },
          { id: 'e5', sourceNodeId: 'approve_a', targetNodeId: 'end' },
          { id: 'e6', sourceNodeId: 'approve_b', targetNodeId: 'end' },
        ],
      },
    });
    const firstToken = await fx.login(`approver1x${n}`);
    const tokenA = await fx.login(`approver2x${n}`);
    const tokenB = await fx.login(`approver3x${n}`);

    // days=6 → 初审同意后路由到长假审批
    const recordLong = await fx.createRecord(form.id, { reason: '年假', days: 6 });
    const submittedLong = await fx.submit(form.id, recordLong.id);
    expect(submittedLong.status).toBe(200);
    const longInstance = submittedLong.body.data.instance as FlowInstanceBody;
    expect(longInstance.currentNodeId).toBe('approve_1');
    const firstTask = (
      (await fx.flowCenterGet('/todo', firstToken)).body.data.list as Array<{
        instanceId: number;
        taskId: number;
      }>
    ).find((item) => item.instanceId === longInstance.id)!;
    const firstApproved = await fx.approve(firstTask.taskId, { token: firstToken, comment: '初审通过' });
    expect(firstApproved.status).toBe(200);
    const afterFirst = firstApproved.body.data.instance as FlowInstanceBody;
    expect(afterFirst).toMatchObject({ status: 'running', currentNodeId: 'approve_a', currentNodeName: '长假审批' });
    // 进度：初审已完成、条件分支已完成、长假审批审批中
    const midDetail = (await fx.flowCenterGet(`/instances/${longInstance.id}`)).body.data as DetailBody;
    expect(midDetail.progress.map((item) => [item.nodeId, item.status])).toEqual([
      ['start', 'done'],
      ['approve_1', 'done'],
      ['cond_1', 'done'],
      ['approve_a', 'current'],
      ['end', 'pending'],
    ]);
    expect(
      ((await fx.flowCenterGet('/todo', tokenA)).body.data.list as Array<{ instanceId: number }>).some(
        (item) => item.instanceId === longInstance.id,
      ),
    ).toBe(true);
    expect(
      ((await fx.flowCenterGet('/todo', tokenB)).body.data.list as Array<{ instanceId: number }>).some(
        (item) => item.instanceId === longInstance.id,
      ),
    ).toBe(false);

    // days=2 → 初审同意后走默认分支 短假审批
    const recordShort = await fx.createRecord(form.id, { reason: '事假', days: 2 });
    const shortInstance = (await fx.submit(form.id, recordShort.id)).body.data.instance as FlowInstanceBody;
    const firstTask2 = (
      (await fx.flowCenterGet('/todo', firstToken)).body.data.list as Array<{
        instanceId: number;
        taskId: number;
      }>
    ).find((item) => item.instanceId === shortInstance.id)!;
    const secondApproved = await fx.approve(firstTask2.taskId, { token: firstToken, comment: '初审通过' });
    expect(secondApproved.body.data.instance as FlowInstanceBody).toMatchObject({
      status: 'running',
      currentNodeId: 'approve_b',
      currentNodeName: '短假审批',
    });
    expect(
      ((await fx.flowCenterGet('/todo', tokenB)).body.data.list as Array<{ instanceId: number }>).some(
        (item) => item.instanceId === shortInstance.id,
      ),
    ).toBe(true);

    // 长假审批同意 → 实例通过
    const taskA = (
      (await fx.flowCenterGet('/todo', tokenA)).body.data.list as Array<{
        instanceId: number;
        taskId: number;
      }>
    ).find((item) => item.instanceId === longInstance.id)!;
    const finalApprove = await fx.approve(taskA.taskId, { token: tokenA, comment: '同意' });
    expect((finalApprove.body.data.instance as FlowInstanceBody).status).toBe('approved');
  });

  test('保存校验：条件分支缺出线 / 缺默认分支 / 多默认分支 / 无条件出线 / 非法条件 / 非条件节点带条件 / 环路', async () => {
    const form = await fx.createForm('校验表单');
    const approver = await fx.createUser('approver1');

    async function expectInvalid(definition: unknown, message: string): Promise<void> {
      const res = await fx.post('/api/flows', { name: '条件流程', formId: form.id, definition });
      expect(res.status, `expected 400 for: ${message}`).toBe(400);
      expect(res.body.message).toContain(message);
    }

    const start = { id: 's', type: 'start', name: '开始', x: 80, y: 120 };
    const cond = { id: 'c', type: 'condition', name: '条件分支', x: 240, y: 120 };
    const approvalA = {
      id: 'a1',
      type: 'approval',
      name: '审批A',
      x: 420,
      y: 60,
      approver: { type: 'user', userIds: [approver.id] },
    };
    const approvalB = {
      id: 'a2',
      type: 'approval',
      name: '审批B',
      x: 420,
      y: 180,
      approver: { type: 'user', userIds: [approver.id] },
    };
    const end = { id: 'e', type: 'end', name: '结束', x: 600, y: 120 };
    const validCondition = { logic: 'and', rules: [{ field: 'days', operator: 'gt', value: 3 }] };

    // 条件分支节点无出线
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          { id: 'e2', sourceNodeId: 'a1', targetNodeId: 'e' },
        ],
      },
      '条件分支节点「条件分支」至少需要一条出线',
    );
    // 只有默认分支、没有带条件的出线
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          { id: 'e2', sourceNodeId: 'c', targetNodeId: 'a1' },
          { id: 'e3', sourceNodeId: 'a1', targetNodeId: 'e' },
        ],
      },
      '条件分支节点「条件分支」至少需要一条带条件的出线',
    );
    // 缺默认分支（全部出线都带条件）
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          { id: 'e2', sourceNodeId: 'c', targetNodeId: 'a1', condition: validCondition },
          {
            id: 'e3',
            sourceNodeId: 'c',
            targetNodeId: 'a2',
            condition: { logic: 'and', rules: [{ field: 'days', operator: 'lte', value: 3 }] },
          },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '条件分支节点「条件分支」必须有一个默认分支',
    );
    // 多个默认分支
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          { id: 'e2', sourceNodeId: 'c', targetNodeId: 'a1', condition: validCondition },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'c', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e6', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '条件分支节点「条件分支」只能有一个默认分支',
    );
    // 非条件分支节点的出线带条件
    await expectInvalid(
      {
        version: 1,
        nodes: [start, approvalA, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'a1', condition: validCondition },
          { id: 'e2', sourceNodeId: 'a1', targetNodeId: 'e' },
        ],
      },
      '仅条件分支节点的出线可以配置条件',
    );
    // 条件逻辑非法
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          {
            id: 'e2',
            sourceNodeId: 'c',
            targetNodeId: 'a1',
            condition: { logic: 'xor', rules: [{ field: 'days', operator: 'gt', value: 3 }] },
          },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '条件逻辑不合法：xor',
    );
    // 条件规则为空
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          { id: 'e2', sourceNodeId: 'c', targetNodeId: 'a1', condition: { logic: 'and', rules: [] } },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '条件规则不能为空',
    );
    // 条件字段不存在于绑定表单
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          {
            id: 'e2',
            sourceNodeId: 'c',
            targetNodeId: 'a1',
            condition: { logic: 'and', rules: [{ field: 'ghost', operator: 'eq', value: 'x' }] },
          },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '字段「ghost」不存在于绑定表单中',
    );
    // 字段类型不支持的运算符（number 不支持 contains）
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          {
            id: 'e2',
            sourceNodeId: 'c',
            targetNodeId: 'a1',
            condition: { logic: 'and', rules: [{ field: 'days', operator: 'contains', value: '3' }] },
          },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '字段「天数」不支持运算符「contains」',
    );
    // 运算符不在白名单
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          {
            id: 'e2',
            sourceNodeId: 'c',
            targetNodeId: 'a1',
            condition: { logic: 'and', rules: [{ field: 'days', operator: 'like', value: '3' }] },
          },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '运算符不合法：like',
    );
    // 条件值不合法（number 字段传非数字）
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, approvalB, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          {
            id: 'e2',
            sourceNodeId: 'c',
            targetNodeId: 'a1',
            condition: { logic: 'and', rules: [{ field: 'days', operator: 'gt', value: 'abc' }] },
          },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a2' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e5', sourceNodeId: 'a2', targetNodeId: 'e' },
        ],
      },
      '必须是数字',
    );
    // 环路：条件分支 → 审批A → 条件分支
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'c' },
          { id: 'e2', sourceNodeId: 'c', targetNodeId: 'a1', condition: validCondition },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'e' },
          { id: 'e4', sourceNodeId: 'a1', targetNodeId: 'c' },
        ],
      },
      '流程存在环路',
    );
    // 不可达条件分支节点
    await expectInvalid(
      {
        version: 1,
        nodes: [start, cond, approvalA, end],
        edges: [
          { id: 'e1', sourceNodeId: 's', targetNodeId: 'a1' },
          { id: 'e2', sourceNodeId: 'a1', targetNodeId: 'e' },
          { id: 'e3', sourceNodeId: 'c', targetNodeId: 'a1', condition: validCondition },
          { id: 'e4', sourceNodeId: 'c', targetNodeId: 'e' },
        ],
      },
      '存在从开始节点不可达的节点：条件分支',
    );
  });

  test('条件分支的合法定义可保存并按原样回读（条件值已规范化）', async () => {
    const form = await fx.createForm('分支表单', BRANCH_FIELDS);
    const approver = await fx.createUser('approver1');
    const flow = await fx.createFlow({
      name: '合法条件流程',
      formId: form.id,
      definition: branchDefinition(approver.id, approver.id, {
        logic: 'and',
        rules: [
          { field: 'days', operator: 'between', value: ['2', '5'] },
          { field: 'urgent', operator: 'eq', value: true },
        ],
      }),
    });
    const condEdge = flow.definition.edges.find((edge) => edge.id === 'e2')!;
    expect(condEdge.condition).toEqual({
      logic: 'and',
      rules: [
        { field: 'days', operator: 'between', value: [2, 5] },
        { field: 'urgent', operator: 'eq', value: true },
      ],
    });
    // 默认分支（无条件出线）不携带 condition 字段
    const defaultEdge = flow.definition.edges.find((edge) => edge.id === 'e3')!;
    expect(defaultEdge.condition).toBeUndefined();
    // 条件分支节点原样回读
    const condNode = flow.definition.nodes.find((node) => node.id === 'cond_1')!;
    expect(condNode).toMatchObject({ id: 'cond_1', type: 'condition', name: '条件分支' });
  });

  test('扩展运算符条件规则：保存规范化（isNull/in/notContains 等）与非法组合/非法值被拒', async () => {
    const form = await fx.createForm('扩展条件表单', BRANCH_FIELDS);
    const approver = await fx.createUser('approver1');
    const flow = await fx.createFlow({
      name: '扩展条件流程',
      formId: form.id,
      definition: branchDefinition(approver.id, approver.id, {
        logic: 'and',
        rules: [
          { field: 'reason', operator: 'startsWith', value: '年' },
          // 兼容 v1 旧配置：文本类比较运算符仍被接受
          { field: 'reason', operator: 'gt', value: '年' },
          { field: 'reason', operator: 'between', value: ['年', '年假申请'] },
          { field: 'kind', operator: 'in', value: ['annual', 'sick'] },
          { field: 'tags', operator: 'notContains', value: 'b' },
          { field: 'days', operator: 'isNull', value: null },
          { field: 'urgent', operator: 'notNull', value: null },
        ],
      }),
    });
    expect(flow.definition.edges.find((edge) => edge.id === 'e2')!.condition).toEqual({
      logic: 'and',
      rules: [
        { field: 'reason', operator: 'startsWith', value: '年' },
        { field: 'reason', operator: 'gt', value: '年' },
        { field: 'reason', operator: 'between', value: ['年', '年假申请'] },
        { field: 'kind', operator: 'in', value: ['annual', 'sick'] },
        { field: 'tags', operator: 'notContains', value: 'b' },
        { field: 'days', operator: 'isNull', value: null },
        { field: 'urgent', operator: 'notNull', value: null },
      ],
    });

    const invalidCases: Array<{ rule: { field: string; operator: string; value: unknown }; message: string }> = [
      { rule: { field: 'days', operator: 'in', value: [1, 2] }, message: '字段「天数」不支持运算符「in」' },
      {
        rule: { field: 'urgent', operator: 'contains', value: 'x' },
        message: '字段「是否紧急」不支持运算符「contains」',
      },
      { rule: { field: 'kind', operator: 'in', value: [] }, message: '条件值不能为空' },
      { rule: { field: 'kind', operator: 'in', value: 'annual' }, message: '条件值必须是数组' },
      { rule: { field: 'kind', operator: 'in', value: ['ghost'] }, message: '值不在可选项中' },
      { rule: { field: 'tags', operator: 'notContains', value: 'z' }, message: '值不在可选项中' },
      { rule: { field: 'reason', operator: 'startsWith', value: '' }, message: '条件值不能为空' },
      { rule: { field: 'reason', operator: 'notIn', value: ['x', null] }, message: '条件值不能为空' },
    ];
    for (const item of invalidCases) {
      const res = await fx.post('/api/flows', {
        name: '非法条件流程',
        formId: form.id,
        definition: branchDefinition(approver.id, approver.id, { logic: 'and', rules: [item.rule] }),
      });
      expect(res.status, JSON.stringify(item.rule)).toBe(400);
      expect(res.body.message, JSON.stringify(item.rule)).toContain(item.message);
    }
  });

  test('扩展运算符求值：notContains/startsWith/endsWith/in/notIn/isNull/notNull 参与条件路由', async () => {
    // 文本：startsWith / endsWith / notContains / in / notIn
    const textCtx = await setupBranched({
      logic: 'and',
      rules: [
        { field: 'reason', operator: 'startsWith', value: '年' },
        { field: 'reason', operator: 'endsWith', value: '申请' },
        { field: 'reason', operator: 'notContains', value: '病' },
        { field: 'reason', operator: 'in', value: ['年假申请', '调休申请'] },
        { field: 'reason', operator: 'notIn', value: ['事假申请'] },
      ],
    });
    expect((await textCtx.submitRecord({ reason: '年假申请', days: 1 })).currentNodeId).toBe('approve_a');
    expect((await textCtx.submitRecord({ reason: '病假申请', days: 1 })).currentNodeId).toBe('approve_b');
    expect((await textCtx.submitRecord({ reason: '年假', days: 1 })).currentNodeId).toBe('approve_b');
    expect((await textCtx.submitRecord({ reason: '事假申请', days: 1 })).currentNodeId).toBe('approve_b');

    // 旧配置兼容：文本类比较运算符 gt / between 仍参与路由
    const legacyCtx = await setupBranched({
      logic: 'and',
      rules: [
        { field: 'reason', operator: 'gt', value: '年' },
        { field: 'reason', operator: 'between', value: ['年', '年假申请'] },
      ],
    });
    expect((await legacyCtx.submitRecord({ reason: '年假申请', days: 1 })).currentNodeId).toBe('approve_a');
    expect((await legacyCtx.submitRecord({ reason: '年假', days: 1 })).currentNodeId).toBe('approve_a');
    expect((await legacyCtx.submitRecord({ reason: '事假申请', days: 1 })).currentNodeId).toBe('approve_b');

    // 数字 / 选项 / 开关：isNull / notNull
    const isNullCtx = await setupBranched({ logic: 'and', rules: [{ field: 'days', operator: 'isNull' }] });
    expect((await isNullCtx.submitRecord({ reason: '无天数' })).currentNodeId).toBe('approve_a');
    expect((await isNullCtx.submitRecord({ reason: '有点数', days: 1 })).currentNodeId).toBe('approve_b');

    const notNullCtx = await setupBranched({
      logic: 'and',
      rules: [
        { field: 'days', operator: 'notNull' },
        { field: 'kind', operator: 'in', value: ['annual', 'sick'] },
      ],
    });
    expect((await notNullCtx.submitRecord({ reason: 'x', days: 2, kind: 'sick' })).currentNodeId).toBe('approve_a');
    expect((await notNullCtx.submitRecord({ reason: 'x', days: 2 })).currentNodeId).toBe('approve_b');

    const switchNullCtx = await setupBranched({ logic: 'and', rules: [{ field: 'urgent', operator: 'isNull' }] });
    expect((await switchNullCtx.submitRecord({ reason: 'x' })).currentNodeId).toBe('approve_a');
    expect((await switchNullCtx.submitRecord({ reason: 'x', urgent: false })).currentNodeId).toBe('approve_b');

    // 多选：in / notIn / notContains（空值不命中 notContains）
    const multiCtx = await setupBranched({
      logic: 'and',
      rules: [
        { field: 'tags', operator: 'in', value: ['a'] },
        { field: 'tags', operator: 'notIn', value: ['b'] },
      ],
    });
    expect((await multiCtx.submitRecord({ reason: 'x', tags: ['a'] })).currentNodeId).toBe('approve_a');
    expect((await multiCtx.submitRecord({ reason: 'x', tags: ['a', 'b'] })).currentNodeId).toBe('approve_b');
    expect((await multiCtx.submitRecord({ reason: 'x', tags: ['b'] })).currentNodeId).toBe('approve_b');

    const notContainsCtx = await setupBranched({
      logic: 'and',
      rules: [{ field: 'tags', operator: 'notContains', value: 'b' }],
    });
    expect((await notContainsCtx.submitRecord({ reason: 'x', tags: ['a'] })).currentNodeId).toBe('approve_a');
    expect((await notContainsCtx.submitRecord({ reason: 'x', tags: ['a', 'b'] })).currentNodeId).toBe('approve_b');
    expect((await notContainsCtx.submitRecord({ reason: 'x' })).currentNodeId).toBe('approve_b');
  });
});
