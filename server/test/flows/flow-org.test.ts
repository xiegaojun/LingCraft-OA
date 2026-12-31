import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows } from '../helpers/database.ts';
import {
  approverDefinition,
  flowFixtures,
  resetFlowFixtures,
  type FlowCcItemBody,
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

async function putInDept(userId: number, deptIds: number[]): Promise<void> {
  const res = await fx.updateUser(userId, { deptIds });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** 提交审批并返回实例与任务处理人（经发起人可见的流程详情读取，避免为所有成员授予菜单权限） */
async function submitAndInspect(
  formId: number,
  approver: { id: number; token: string; menuId: number },
  payload: { reason?: string } = {},
): Promise<{
  instance: FlowInstanceBody;
  tasks: Array<{ assigneeId: number; status: string }>;
  snapshot: FlowDefinitionBody;
}> {
  const record = await fx.createRecord(
    formId,
    { reason: payload.reason ?? '年假', days: 2 },
    { token: approver.token, menuId: approver.menuId },
  );
  const submitted = await fx.submit(formId, record.id, { token: approver.token, menuId: approver.menuId });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  const instance = submitted.body.data.instance as FlowInstanceBody;
  const detail = await fx.flowCenterGet(`/instances/${instance.id}`, approver.token);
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

describe('审批/抄送「指定组织」（Seam A）', () => {
  test('审批指定组织（或签）：展开为所选部门直属启用成员，不含子部门与停用成员', async () => {
    const parent = await fx.createDept('研发部');
    const child = await fx.createDept('前端组', { parentId: parent.id });
    const outsiderDept = await fx.createDept('市场部');
    const user1 = await fx.createUser('approver1');
    const user2 = await fx.createUser('approver2');
    const childUser = await fx.createUser('childuser');
    const disabledUser = await fx.createUser('disabled1');
    const outsider = await fx.createUser('outsider');
    await putInDept(user1.id, [parent.id]);
    await putInDept(user2.id, [parent.id]);
    await putInDept(childUser.id, [child.id]);
    await putInDept(disabledUser.id, [parent.id]);
    await putInDept(outsider.id, [outsiderDept.id]);
    expect((await fx.updateUser(disabledUser.id, { status: 'disabled' })).status).toBe(200);
    await fx.grantMenus(user1.id, ['flow-center']);
    await fx.grantMenus(user2.id, ['flow-center']);

    const form = await fx.createForm('请假单');
    const flow = await fx.createFlow({
      name: '组织审批',
      formId: form.id,
      definition: approverDefinition({ type: 'dept', deptIds: [parent.id] }),
    });
    // 保存后原样保留指定组织配置（deptIds）
    const saved = (await fx.get(`/api/flows/${flow.id}`)).body.data as { definition: FlowDefinitionBody };
    expect(saved.definition.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
      type: 'dept',
      deptIds: [parent.id],
    });

    const applicant = await setupApplicant(form.id);
    const { instance, tasks, snapshot } = await submitAndInspect(form.id, applicant);
    expect(instance.currentNodeId).toBe('approve_1');
    expect(tasks.map((task) => task.assigneeId).sort((a, b) => a - b)).toEqual(
      [user1.id, user2.id].sort((a, b) => a - b),
    );
    // 实例快照中审批人解析为 user 类型（便于运行期按成员快照走完）
    expect(snapshot.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
      type: 'user',
      userIds: expect.arrayContaining([user1.id, user2.id]),
    });

    // 或签：任一成员同意即完成节点，实例通过
    const token1 = await fx.login('approver1');
    const todo1 = (await fx.flowCenterGet('/todo', token1)).body.data.list as Array<{ taskId: number }>;
    expect(todo1).toHaveLength(1);
    const approved = await fx.approve(todo1[0].taskId, { token: token1 });
    expect(approved.status).toBe(200);
    expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');
    // 子部门/停用/无关部门用户无待办
    const tokens = await Promise.all([
      fx.grantMenus(childUser.id, ['flow-center']).then(() => fx.login('childuser')),
      fx.grantMenus(outsider.id, ['flow-center']).then(() => fx.login('outsider')),
      fx.login('approver2'),
    ]);
    for (const token of tokens) {
      expect((await fx.flowCenterGet('/todo', token)).body.data.list).toHaveLength(0);
    }
  });

  test('审批指定组织（会签）：多部门合并去重后全部同意才通过', async () => {
    const deptA = await fx.createDept('研发部');
    const deptB = await fx.createDept('产品部');
    const user1 = await fx.createUser('approver1');
    const shared = await fx.createUser('shared');
    const user3 = await fx.createUser('approver2');
    await putInDept(user1.id, [deptA.id]);
    await putInDept(shared.id, [deptA.id, deptB.id]);
    await putInDept(user3.id, [deptB.id]);
    for (const user of [user1, shared, user3]) {
      await fx.grantMenus(user.id, ['flow-center']);
    }

    const form = await fx.createForm('报销单');
    await fx.createFlow({
      name: '组织会签',
      formId: form.id,
      definition: approverDefinition({ type: 'dept', deptIds: [deptA.id, deptB.id] }, { multiMode: 'and' }),
    });
    const applicant = await setupApplicant(form.id);
    const { instance, tasks, snapshot } = await submitAndInspect(form.id, applicant);
    // 同时属于两个所选部门的成员只出现一次
    const assignees = tasks.map((task) => task.assigneeId);
    expect(assignees).toHaveLength(3);
    expect(new Set(assignees)).toEqual(new Set([user1.id, shared.id, user3.id]));
    expect(snapshot.nodes.find((node) => node.id === 'approve_1')?.approver).toEqual({
      type: 'user',
      userIds: expect.arrayContaining([user1.id, shared.id, user3.id]),
    });

    const token1 = await fx.login('approver1');
    const sharedToken = await fx.login('shared');
    const token3 = await fx.login('approver2');
    const taskOf = async (token: string): Promise<number> => {
      const list = (await fx.flowCenterGet('/todo', token)).body.data.list as Array<{ taskId: number }>;
      expect(list).toHaveLength(1);
      return list[0].taskId;
    };
    const first = await fx.approve(await taskOf(token1), { token: token1 });
    expect(first.status).toBe(200);
    expect(first.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    const second = await fx.approve(await taskOf(sharedToken), { token: sharedToken });
    expect(second.status).toBe(200);
    expect(second.body.data.instance).toMatchObject({ status: 'running', currentNodeId: 'approve_1' });
    const third = await fx.approve(await taskOf(token3), { token: token3 });
    expect(third.status).toBe(200);
    expect(third.body.data.instance).toMatchObject({ status: 'approved', currentNodeId: null });
    expect(instance.id).toBe(third.body.data.instance.id);
  });

  test('审批指定组织：空部门（无启用直属成员）或部门不存在时提交被阻断并提示', async () => {
    const form = await fx.createForm('请假单');
    const emptyDept = await fx.createDept('空部门');
    const parent = await fx.createDept('总部直属');
    const child = await fx.createDept('子部门', { parentId: parent.id });
    const childUser = await fx.createUser('childuser');
    await putInDept(childUser.id, [child.id]);
    // 只有停用成员的部门也视为空部门
    const disabledOnly = await fx.createDept('停用部门');
    const disabledUser = await fx.createUser('disabled1');
    await putInDept(disabledUser.id, [disabledOnly.id]);
    expect((await fx.updateUser(disabledUser.id, { status: 'disabled' })).status).toBe(200);

    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '事假', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );

    for (const dept of [emptyDept, parent, disabledOnly]) {
      const flow = await fx.createFlow({
        name: `空部门审批-${dept.name}`,
        formId: form.id,
        definition: approverDefinition({ type: 'dept', deptIds: [dept.id] }),
      });
      const submitted = await fx.submit(form.id, record.id, {
        token: applicant.token,
        menuId: applicant.menuId,
        flowId: flow.id,
      });
      expect(submitted.status).toBe(400);
      expect(submitted.body.message).toContain('没有启用的直属成员');
      expect(submitted.body.message).toContain('部门审批');
      expect((await fx.getRecord(form.id, record.id, applicant.token)).flowStatus).toBe('none');
      expect(flow.id).toBeGreaterThan(0);
    }

    // 保存校验：指定部门不存在 / deptIds 为空或非法均返回 400
    const saveMissing = await fx.post('/api/flows', {
      name: '不存在部门配置',
      formId: form.id,
      definition: approverDefinition({ type: 'dept', deptIds: [999999] }),
    });
    expect(saveMissing.status).toBe(400);
    expect(saveMissing.body.message).toContain('部门不存在');

    // 提交时部门已不存在（保存后部门被删除）→ 提交阻断
    const tempDept = await fx.createDept('待删除部门');
    const tempFlow = await fx.createFlow({
      name: '部门已删除',
      formId: form.id,
      definition: approverDefinition({ type: 'dept', deptIds: [tempDept.id] }),
    });
    expect((await fx.del(`/api/depts/${tempDept.id}`)).status).toBe(200);
    const deletedDept = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: applicant.menuId,
      flowId: tempFlow.id,
    });
    expect(deletedDept.status).toBe(400);
    expect(deletedDept.body.message).toContain('部门不存在');
    expect((await fx.getRecord(form.id, record.id, applicant.token)).flowStatus).toBe('none');

    const emptyIds = await fx.post('/api/flows', {
      name: '空部门配置',
      formId: form.id,
      definition: approverDefinition({ type: 'dept', deptIds: [] }),
    });
    expect(emptyIds.status).toBe(400);
    expect(emptyIds.body.message).toContain('审批部门');
    const badIds = await fx.post('/api/flows', {
      name: '非法部门配置',
      formId: form.id,
      definition: approverDefinition({ type: 'dept', deptIds: ['x'] }),
    });
    expect(badIds.status).toBe(400);
  });

  test('抄送指定组织：提交时快照为所选部门直属启用成员（不含子部门），沿该线流转时生成抄送记录', async () => {
    const deptA = await fx.createDept('研发部');
    const child = await fx.createDept('前端组', { parentId: deptA.id });
    const deptB = await fx.createDept('产品部');
    const ccA = await fx.createUser('ccuser1');
    const disabledUser = await fx.createUser('ccdisabled');
    const childUser = await fx.createUser('ccchild');
    const ccB = await fx.createUser('ccuser2');
    const approver = await fx.createUser('approver1');
    await putInDept(ccA.id, [deptA.id]);
    await putInDept(disabledUser.id, [deptA.id]);
    await putInDept(childUser.id, [child.id]);
    await putInDept(ccB.id, [deptB.id]);
    expect((await fx.updateUser(disabledUser.id, { status: 'disabled' })).status).toBe(200);
    await fx.grantMenus(approver.id, ['flow-center']);
    await fx.grantMenus(ccA.id, ['flow-center']);
    await fx.grantMenus(ccB.id, ['flow-center']);

    const form = await fx.createForm('报销单');
    const flow = await fx.createFlow({
      name: '组织抄送审批',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [approver.id] },
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          {
            id: 'e2',
            sourceNodeId: 'approve_1',
            targetNodeId: 'end',
            button: { name: '同意' },
            cc: { type: 'dept', deptIds: [deptA.id, deptB.id] },
          },
        ],
      },
    });
    const saved = (await fx.get(`/api/flows/${flow.id}`)).body.data as { definition: FlowDefinitionBody };
    expect(saved.definition.edges.find((edge) => edge.id === 'e2')?.cc).toEqual({
      type: 'dept',
      deptIds: [deptA.id, deptB.id],
    });

    const applicant = await setupApplicant(form.id);
    const { instance, snapshot } = await submitAndInspect(form.id, applicant);
    // 实例快照的连线抄送已解析为 user 类型（仅直属启用成员，停用与子部门成员被排除）
    const edgeSnapshot = snapshot.edges.find((edge) => edge.id === 'e2');
    expect(edgeSnapshot?.cc?.type).toBe('user');
    expect(new Set(edgeSnapshot?.cc?.userIds ?? [])).toEqual(new Set([ccA.id, ccB.id]));
    // 抄送不阻塞：审批前无抄送记录
    expect((await fx.flowCenterGet('/cc', await fx.login('ccuser1'))).body.data.list).toHaveLength(0);

    // 提交后新增部门成员并停用原成员：快照口径固定为提交瞬间的启用直属成员
    const lateUser = await fx.createUser('cclate');
    await putInDept(lateUser.id, [deptA.id]);
    expect((await fx.updateUser(ccA.id, { status: 'disabled' })).status).toBe(200);

    const approverToken = await fx.login('approver1');
    const taskId = ((await fx.flowCenterGet('/todo', approverToken)).body.data.list[0] as { taskId: number }).taskId;
    const approved = await fx.approve(taskId, { token: approverToken });
    expect(approved.status).toBe(200);
    expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');

    // 仅提交时快照内的启用直属成员生成抄送记录（ccB 可通过抄送我的接口核对）
    const ccList = (await fx.flowCenterGet('/cc', await fx.login('ccuser2'))).body.data.list as FlowCcItemBody[];
    expect(ccList).toHaveLength(1);
    expect(ccList[0]).toMatchObject({
      instanceId: instance.id,
      recordId: instance.recordId,
      nodeId: 'approve_1',
      nodeName: '部门审批',
    });
    const rows = await queryRows<{ recipient_id: number }>(
      'SELECT recipient_id FROM flow_cc_record WHERE instance_id = ? ORDER BY recipient_id ASC',
      [instance.id],
    );
    expect(rows.map((row) => Number(row.recipient_id))).toEqual([ccA.id, ccB.id].sort((a, b) => a - b));
  });

  test('抄送指定组织：无可抄送成员不阻断；部门不存在时提交被阻断；配置空部门 ID 保存被拒', async () => {
    const dept = await fx.createDept('只有停用成员的部门');
    const child = await fx.createDept('子部门', { parentId: dept.id });
    const disabledUser = await fx.createUser('ccdisabled');
    const childUser = await fx.createUser('ccchild');
    await putInDept(disabledUser.id, [dept.id]);
    await putInDept(childUser.id, [child.id]);
    expect((await fx.updateUser(disabledUser.id, { status: 'disabled' })).status).toBe(200);
    const approver = await fx.createUser('approver1');
    await fx.grantMenus(approver.id, ['flow-center']);

    const form = await fx.createForm('用印单');
    const definition = (ccDeptIds: number[]): FlowDefinitionBody => ({
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: '部门审批',
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: [approver.id] },
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        {
          id: 'e2',
          sourceNodeId: 'approve_1',
          targetNodeId: 'end',
          button: { name: '同意' },
          cc: { type: 'dept', deptIds: ccDeptIds },
        },
      ],
    });

    const emptyCcConfig = await fx.post('/api/flows', {
      name: '空抄送部门配置',
      formId: form.id,
      definition: {
        ...definition([dept.id]),
        edges: definition([dept.id]).edges.map((edge) =>
          edge.id === 'e2' ? { ...edge, cc: { type: 'dept', deptIds: [] } } : edge,
        ),
      },
    });
    expect(emptyCcConfig.status).toBe(400);
    expect(emptyCcConfig.body.message).toContain('抄送部门');

    await fx.createFlow({ name: '组织抄送空成员', formId: form.id, definition: definition([dept.id]) });
    const applicant = await setupApplicant(form.id);
    const record = await fx.createRecord(
      form.id,
      { reason: '合同用印', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const approverToken = await fx.login('approver1');
    const taskId = ((await fx.flowCenterGet('/todo', approverToken)).body.data.list[0] as { taskId: number }).taskId;
    expect((await fx.approve(taskId, { token: approverToken })).status).toBe(200);
    const ccRows = await queryRows<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM flow_cc_record WHERE instance_id = ?',
      [instance.id],
    );
    expect(Number(ccRows[0].cnt)).toBe(0);

    // 抄送部门不存在 → 保存被拒（角色抄送同口径：须为存在的角色/部门）
    const saveMissingCc = await fx.post('/api/flows', {
      name: '抄送不存在部门配置',
      formId: form.id,
      definition: definition([999999]),
    });
    expect(saveMissingCc.status).toBe(400);
    expect(saveMissingCc.body.message).toContain('抄送部门不存在');

    // 保存后部门被删除 → 提交时抄送配置失效阻断
    const tempDept = await fx.createDept('待删除抄送部门');
    const missing = await fx.createFlow({
      name: '抄送不存在部门',
      formId: form.id,
      definition: definition([tempDept.id]),
    });
    expect((await fx.del(`/api/depts/${tempDept.id}`)).status).toBe(200);
    const record2 = await fx.createRecord(
      form.id,
      { reason: '合同用印2', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const blocked = await fx.submit(form.id, record2.id, {
      token: applicant.token,
      menuId: applicant.menuId,
      flowId: missing.id,
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toContain('抄送部门不存在');
  });

  test('设计器候选项包含部门树（flow-design 权限可读），供指定组织全局部门弹窗选择', async () => {
    const parent = await fx.createDept('研发部');
    const child = await fx.createDept('前端组', { parentId: parent.id });
    const dept = await fx.createDept('市场部');
    const designer = await fx.createUserWithAccess('designer', { menuCodes: ['flow-design'] });
    const res = await fx.get('/api/flows/options', designer.token);
    expect(res.status).toBe(200);
    const options = res.body.data as {
      depts: Array<{ id: number; name: string; children: Array<{ id: number; name: string; children: unknown[] }> }>;
    };
    const root = options.depts.find((item) => item.id === parent.id);
    expect(root).toMatchObject({ name: '研发部' });
    expect(root?.children).toEqual([expect.objectContaining({ id: child.id, name: '前端组' })]);
    expect(options.depts.some((item) => item.id === dept.id && item.name === '市场部')).toBe(true);
  });
});
