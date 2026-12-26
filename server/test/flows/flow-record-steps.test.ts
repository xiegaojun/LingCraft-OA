import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures, type FlowDefinitionBody } from './fixtures.ts';

interface NodePreviewBody {
  nodeId: string;
  outEdgeCount: number;
  nextNodeId: string | null;
  nextNodeName: string | null;
  approverSource: string | null;
  sourceNames: string[];
  approvers: Array<{ userId: number; name: string }>;
  unresolvedReason: string | null;
}

interface RecordDetailBody {
  progress: Array<{ nodeId: string; nodeName: string; status: string }>;
  nodePreviews: NodePreviewBody[];
}

describe('审批记录步骤条：未来节点预解析与分支标注数据（Seam A）', () => {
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

  async function builtinMenuId(code: string): Promise<number> {
    const menus = (
      (await fx.get('/api/menus?pageSize=100')).body.data as { list: Array<{ id: number; code: string | null }> }
    ).list;
    const menu = menus.find((item) => item.code === code);
    if (!menu) throw new Error(`builtin menu not found: ${code}`);
    return menu.id;
  }

  /** 开始 → 部门审批（多分支：同意 → 财务复核 / 退回 → 开始）→ 财务复核 → 结束 */
  function branchDefinition(options: {
    firstApproverIds: number[];
    secondApprover: Record<string, unknown>;
    secondName?: string;
  }): FlowDefinitionBody {
    return {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: options.firstApproverIds },
        },
        {
          id: 'approve_2',
          type: 'approval',
          name: options.secondName ?? '财务复核',
          x: 540,
          y: 160,
          approver: options.secondApprover as never,
        },
        { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'approve_2', button: { name: '同意' } },
        { id: 'e3', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回补正' } },
        { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'end', button: { name: '同意' } },
      ],
    };
  }

  async function submitRecord(
    definition: FlowDefinitionBody,
    approverSelections?: Record<string, number[]>,
  ): Promise<{ formId: number; recordId: number; flowId: number }> {
    const form = await fx.createForm();
    const flow = await fx.createFlow({ name: '步骤条流程', formId: form.id, definition });
    const record = await fx.createRecord(form.id, { reason: '年假', days: 3 });
    const submitted = await fx.submit(form.id, record.id, approverSelections ? { approverSelections } : {});
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    return { formId: form.id, recordId: record.id, flowId: flow.id };
  }

  async function recordDetail(formId: number, recordId: number): Promise<RecordDetailBody> {
    const res = await fx.get(`/api/flows/records/${formId}/${recordId}/detail`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.detail as RecordDetailBody;
  }

  test('未来节点按流程定义预解析：角色展开为名单，多分支节点给出生线条数', async () => {
    const centerMenuId = await builtinMenuId('flow-center');
    const role = await fx.createRole('财务复核岗', { menuIds: [centerMenuId] });
    const first = await fx.createUser('approver1');
    const second = await fx.createUser('approver2', [role.id]);
    const outsider = await fx.createUser('outsider');

    const ctx = await submitRecord(
      branchDefinition({
        firstApproverIds: [first.id],
        secondApprover: { type: 'role', roleIds: [role.id] },
      }),
    );
    const detail = await recordDetail(ctx.formId, ctx.recordId);

    // 未来节点在主路径上（只预览主路径）
    expect(detail.progress.map((item) => [item.nodeId, item.status])).toEqual([
      ['start', 'done'],
      ['approve_1', 'current'],
      ['approve_2', 'pending'],
      ['end', 'pending'],
    ]);

    const future = detail.nodePreviews.find((item) => item.nodeId === 'approve_2');
    expect(future).toBeTruthy();
    expect(future).toMatchObject({
      approverSource: 'role',
      sourceNames: ['财务复核岗'],
      unresolvedReason: null,
      outEdgeCount: 1,
      nextNodeId: 'end',
      nextNodeName: '结束',
    });
    expect(future!.approvers).toEqual([{ userId: second.id, name: '审批人二' }]);
    expect(future!.approvers.some((item) => item.userId === outsider.id)).toBe(false);

    // 多分支节点：出线条数 > 1（界面标注「按审批结果流转」），主路径取第一条出线
    const branch = detail.nodePreviews.find((item) => item.nodeId === 'approve_1');
    expect(branch).toMatchObject({ outEdgeCount: 2, nextNodeId: 'approve_2', nextNodeName: '财务复核' });

    // 非审批节点不预解析审批人
    const start = detail.nodePreviews.find((item) => item.nodeId === 'start');
    expect(start).toMatchObject({ approverSource: null, sourceNames: [], approvers: [], unresolvedReason: null });
  });

  test('发起人自选的未来节点：标注「提交时指定」而不预解析名单', async () => {
    const first = await fx.createUser('approver1');
    const picked = await fx.createUser('approver2');

    const ctx = await submitRecord(
      branchDefinition({
        firstApproverIds: [first.id],
        secondApprover: { type: 'initiatorSelect' },
        secondName: '安全总监加签',
      }),
      { approve_2: [picked.id] },
    );
    const detail = await recordDetail(ctx.formId, ctx.recordId);

    const future = detail.nodePreviews.find((item) => item.nodeId === 'approve_2');
    expect(future).toMatchObject({
      approverSource: 'initiatorSelect',
      approvers: [],
      unresolvedReason: '提交时指定',
    });
  });

  test('流程定义软删后回退实例快照预解析（不因定义缺失报错）', async () => {
    const first = await fx.createUser('approver1');
    const second = await fx.createUser('approver2');

    const ctx = await submitRecord(
      branchDefinition({
        firstApproverIds: [first.id],
        secondApprover: { type: 'user', userIds: [second.id] },
      }),
    );
    const removed = await fx.del(`/api/flows/${ctx.flowId}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);

    const detail = await recordDetail(ctx.formId, ctx.recordId);
    const future = detail.nodePreviews.find((item) => item.nodeId === 'approve_2');
    expect(future).toMatchObject({ approverSource: 'user', unresolvedReason: null });
    expect(future!.approvers).toEqual([{ userId: second.id, name: '审批人二' }]);
  });
});
