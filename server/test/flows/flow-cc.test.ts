import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowCcItemBody,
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

async function menuIdOf(code: string): Promise<number> {
  const menus = (
    (await fx.get('/api/menus?pageSize=100')).body.data as { list: Array<{ id: number; code: string | null }> }
  ).list;
  const menu = menus.find((item) => item.code === code);
  if (!menu) throw new Error(`builtin menu not found: ${code}`);
  return menu.id;
}

type CcBody = { type: string; userIds?: number[]; roleIds?: number[] };

/** v3 单审批节点流程：开始 → 审批(u1) → 结束；审批出线可配置抄送 */
function edgeCcDefinition(
  approverId: number,
  cc: CcBody | null,
  options: { startCc?: CcBody | null; backCc?: CcBody | null } = {},
): FlowDefinitionBody {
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
        approver: { type: 'user', userIds: [approverId] },
      },
      { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
    ],
    edges: [
      {
        id: 'e1',
        sourceNodeId: 'start',
        targetNodeId: 'approve_1',
        ...(options.startCc ? { cc: options.startCc } : {}),
      },
      {
        id: 'e2',
        sourceNodeId: 'approve_1',
        targetNodeId: 'end',
        button: { name: '同意' },
        ...(cc ? { cc } : {}),
      },
      ...(options.backCc
        ? [
            {
              id: 'e_back',
              sourceNodeId: 'approve_1',
              targetNodeId: 'start',
              button: { name: '退回发起人' },
              cc: options.backCc,
            },
          ]
        : []),
    ],
  };
}

describe('v3 沿边抄送：沿该线流转时为收件人生成抄送记录、不阻塞（Seam A）', () => {
  async function setupApplicant(formId: number): Promise<{ id: number; token: string; menuId: number }> {
    const formMenu = await fx.createFormMenu(formId);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    return { ...applicant, menuId: formMenu.id };
  }

  test('审批出线配置抄送（指定成员）：沿该线流转时生成抄送记录、不阻塞；停用成员提交时被跳过', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser1 = await fx.createUserWithAccess('ccuser1', { menuCodes: ['flow-center'] });
    const ccUser2 = await fx.createUserWithAccess('ccuser2', { menuCodes: ['flow-center'] });
    const outsider = await fx.createUserWithAccess('outsider', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('请假单');
    await fx.createFlow({
      name: '抄送审批',
      formId: form.id,
      definition: edgeCcDefinition(approver.id, {
        type: 'user',
        userIds: [ccUser1.id, ccUser2.id],
      }),
    });
    // 提交前停用 ccUser2 → 提交时解析快照跳过停用用户（不阻塞）
    const disabled = await fx.updateUser(ccUser2.id, { status: 'disabled' });
    expect(disabled.status).toBe(200);
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '年假申请', days: 3 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance.currentNodeId).toBe('approve_1');

    // 抄送不阻塞：审批前无抄送记录，审批人待办正常
    expect((await fx.flowCenterGet('/cc', ccUser1.token)).body.data.list).toHaveLength(0);
    const todo = await fx.flowCenterGet('/todo', approver.token);
    const taskId = (todo.body.data.list[0] as { taskId: number }).taskId;
    // 抄送人不产生待办
    expect((await fx.flowCenterGet('/todo', ccUser1.token)).body.data.list).toHaveLength(0);

    // 审批人点击「同意」出线 → 沿该线流转到结束（不阻塞），同时生成抄送记录
    const approved = await fx.approve(taskId, { token: approver.token, comment: '同意' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect((await fx.getRecord(form.id, record.id, applicant.token)).flowStatus).toBe('approved');

    // ccUser1 收到抄送记录；停用的 ccUser2 没有
    const cc1 = await fx.flowCenterGet('/cc', ccUser1.token);
    expect(cc1.status).toBe(200);
    const list1 = cc1.body.data.list as FlowCcItemBody[];
    expect(list1).toHaveLength(1);
    expect(list1[0]).toMatchObject({
      instanceId: instance.id,
      flowId: instance.flowId,
      flowName: '抄送审批',
      formId: form.id,
      recordId: record.id,
      recordTitle: '年假申请',
      nodeId: 'approve_1',
      nodeName: '部门审批',
      initiatorId: applicant.id,
    });
    // 停用的 ccUser2 未被写入抄送记录（已停用用户无法登录，直接核对抄送记录表）
    const cc2Rows = await queryRows<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM flow_cc_record WHERE instance_id = ? AND recipient_id = ?',
      [instance.id, ccUser2.id],
    );
    expect(Number(cc2Rows[0].cnt)).toBe(0);

    // 「抄送我的」只返回抄送给当前用户的记录，支持 keyword（标题 / 流程名称 / 节点名称）
    expect((await fx.flowCenterGet('/cc', approver.token)).body.data.list).toHaveLength(0);
    expect(
      ((await fx.flowCenterGet('/cc?keyword=年假', ccUser1.token)).body.data.list as FlowCcItemBody[]).map(
        (item) => item.id,
      ),
    ).toEqual([list1[0].id]);
    expect((await fx.flowCenterGet('/cc?keyword=抄送审批', ccUser1.token)).body.data.list).toHaveLength(1);
    expect((await fx.flowCenterGet('/cc?keyword=部门审批', ccUser1.token)).body.data.list).toHaveLength(1);
    expect((await fx.flowCenterGet('/cc?keyword=不存在', ccUser1.token)).body.data.list).toHaveLength(0);

    // 抄送人可只读查看流程详情；既非参与人又非抄送人（outsider）403
    const ccDetail = await fx.flowCenterGet(`/instances/${instance.id}`, ccUser1.token);
    expect(ccDetail.status).toBe(200);
    expect((ccDetail.body.data as FlowDetailBody).instance.id).toBe(instance.id);
    const outsiderDetail = await fx.flowCenterGet(`/instances/${instance.id}`, outsider.token);
    expect(outsiderDetail.status).toBe(403);
  });

  test('审批出线配置抄送（指定角色）：提交时解析为角色下启用用户，停用用户不生成抄送记录', async () => {
    const centerMenuId = await menuIdOf('flow-center');
    const role = await fx.createRole('备案角色', { menuIds: [centerMenuId] });
    const ccUser1 = await fx.createUser('ccrole1', [role.id]);
    const ccUser2 = await fx.createUser('ccrole2', [role.id]);
    const disabledUser = await fx.createUser('ccroledisabled', [role.id]);
    expect((await fx.updateUser(disabledUser.id, { status: 'disabled' })).status).toBe(200);
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('报销单');
    await fx.createFlow({
      name: '角色抄送审批',
      formId: form.id,
      definition: edgeCcDefinition(approver.id, { type: 'role', roleIds: [role.id] }),
    });
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '差旅报销', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const taskId = ((await fx.flowCenterGet('/todo', approver.token)).body.data.list[0] as { taskId: number }).taskId;
    expect((await fx.approve(taskId, { token: approver.token })).status).toBe(200);

    const token1 = await fx.login('ccrole1');
    const token2 = await fx.login('ccrole2');
    expect((await fx.flowCenterGet('/cc', token1)).body.data.list).toHaveLength(1);
    expect((await fx.flowCenterGet('/cc', token2)).body.data.list).toHaveLength(1);
    expect((await fx.flowCenterGet('/cc', token1)).body.data.list[0]).toMatchObject({
      instanceId: instance.id,
      recordId: record.id,
    });
    expect(ccUser1.id).not.toBe(ccUser2.id);
  });

  test('开始节点出线抄送：提交时即生成抄送记录且不阻塞首个审批节点', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('用印单');
    await fx.createFlow({
      name: '提交即抄送',
      formId: form.id,
      definition: edgeCcDefinition(approver.id, null, { startCc: { type: 'user', userIds: [ccUser.id] } }),
    });
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '合同用印', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance.status).toBe('running');
    expect(instance.currentNodeId).toBe('approve_1');
    // 抄送人在提交后立即收到抄送记录（节点取开始节点快照）；审批人待办正常
    const ccList = (await fx.flowCenterGet('/cc', ccUser.token)).body.data.list as FlowCcItemBody[];
    expect(ccList).toHaveLength(1);
    expect(ccList[0]).toMatchObject({
      instanceId: instance.id,
      nodeId: 'start',
      nodeName: '开始',
      recordId: record.id,
    });
    const todo = await fx.flowCenterGet('/todo', approver.token);
    expect(todo.body.data.list).toHaveLength(1);
    expect((todo.body.data.list[0] as { nodeId: string }).nodeId).toBe('approve_1');
  });

  test('退回发起人出线上的抄送：点击指向开始节点的出线流转时同样生成抄送记录', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('请假单');
    await fx.createFlow({
      name: '退回抄送',
      formId: form.id,
      definition: edgeCcDefinition(approver.id, null, { backCc: { type: 'user', userIds: [ccUser.id] } }),
    });
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '事假', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const taskId = ((await fx.flowCenterGet('/todo', approver.token)).body.data.list[0] as { taskId: number }).taskId;
    const rejected = await fx.approve(taskId, { token: approver.token, comment: '退回', edgeId: 'e_back' });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.data.instance).toMatchObject({ status: 'rejected', currentNodeId: null });
    const ccList = (await fx.flowCenterGet('/cc', ccUser.token)).body.data.list as FlowCcItemBody[];
    expect(ccList).toHaveLength(1);
    expect(ccList[0]).toMatchObject({ instanceId: instance.id, recordId: record.id, nodeId: 'approve_1' });
  });
});
