import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { approverDefinition, flowFixtures, resetFlowFixtures, type FlowInstanceBody } from './fixtures.ts';

describe('审批人类型：角色 / 部门负责人 / 发起人自选（Seam A）', () => {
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

  /** 申请人用户：拥有表单菜单（含提交审批按钮）与流程中心权限 */
  async function createApplicant(
    formId: number,
    username = 'applicant',
  ): Promise<{ id: number; token: string; menuId: number }> {
    const formMenu = await fx.createFormMenu(formId, `${username}-表单菜单`);
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const user = await fx.createUserWithAccess(username, {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    return { ...user, menuId: formMenu.id };
  }

  test('指定角色：解析为该角色下所有启用用户；停用用户与其他角色用户不产生任务', async () => {
    const centerMenuId = await builtinMenuId('flow-center');
    const role = await fx.createRole('经理角色', { menuIds: [centerMenuId] });
    const approver1 = await fx.createUser('approver1', [role.id]);
    const approver2 = await fx.createUser('approver2', [role.id]);
    const disabled = await fx.createUser('disabled1', [role.id]);
    const disabledRes = await fx.updateUser(disabled.id, { status: 'disabled' });
    expect(disabledRes.status).toBe(200);
    await fx.createUser('outsider');

    const form = await fx.createForm();
    await fx.createFlow({
      name: '角色审批',
      formId: form.id,
      definition: approverDefinition({ type: 'role', roleIds: [role.id] }, { multiMode: 'and' }),
    });
    const record = await fx.createRecord(form.id, { reason: '年假', days: 3 });
    const submitted = await fx.submit(form.id, record.id);
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance.currentNodeId).toBe('approve_1');

    // 仅两位启用且拥有该角色的用户有待办任务（停用用户与无关用户无任务）
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(2);
    const approver1Token = await fx.login('approver1');
    const approver2Token = await fx.login('approver2');
    const todo1 = await fx.flowCenterGet('/todo', approver1Token);
    expect(todo1.body.data.list).toHaveLength(1);
    expect(todo1.body.data.list[0]).toMatchObject({
      instanceId: instance.id,
      nodeId: 'approve_1',
      nodeName: '部门审批',
    });
    const todo2 = await fx.flowCenterGet('/todo', approver2Token);
    expect(todo2.body.data.list).toHaveLength(1);

    // 解析结果已写入实例快照：按任务处理人校验，二人依次同意后实例通过
    const task1 = (todo1.body.data.list[0] as { taskId: number }).taskId;
    const task2 = (todo2.body.data.list[0] as { taskId: number }).taskId;
    const first = await fx.approve(task1, { token: approver1Token, comment: '同意' });
    expect(first.status).toBe(200);
    expect((first.body.data.instance as FlowInstanceBody).status).toBe('running');
    const second = await fx.approve(task2, { token: approver2Token, comment: '同意' });
    expect(second.status).toBe(200);
    expect((second.body.data.instance as FlowInstanceBody).status).toBe('approved');
    expect(approver2.id).not.toBe(approver1.id);
  });

  test('发起人部门负责人：解析为发起人所属部门负责人；缺失部门或负责人时提交被阻断并提示', async () => {
    const form = await fx.createForm();
    await fx.createFlow({
      name: '部门负责人审批',
      formId: form.id,
      definition: approverDefinition({ type: 'deptLeader' }),
    });
    const applicant = await createApplicant(form.id);
    const leader = await fx.createUser('approver1');
    await fx.grantMenus(leader.id, ['flow-center']);
    const leaderToken = await fx.login('approver1');

    // 发起人归属某部门且部门设置了负责人 → 负责人有待办
    const dept = await fx.createDept('研发部', { leaderId: leader.id });
    expect((await fx.updateUser(applicant.id, { deptId: dept.id })).status).toBe(200);
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', days: 2 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(1);
    const todo = await fx.flowCenterGet('/todo', leaderToken);
    expect(todo.body.data.list).toHaveLength(1);
    expect(todo.body.data.list[0]).toMatchObject({ instanceId: instance.id, nodeId: 'approve_1' });
    const approved = await fx.approve(tasks[0], { token: leaderToken });
    expect(approved.status).toBe(200);
    expect((approved.body.data.instance as FlowInstanceBody).status).toBe('approved');

    // 部门未设置负责人 → 提交被阻断并提示
    const noLeaderDept = await fx.createDept('市场部');
    const applicant2 = await createApplicant(form.id, 'applicant2');
    expect((await fx.updateUser(applicant2.id, { deptId: noLeaderDept.id })).status).toBe(200);
    const record2 = await fx.createRecord(
      form.id,
      { reason: '病假' },
      { token: applicant2.token, menuId: applicant2.menuId },
    );
    const blockedNoLeader = await fx.submit(form.id, record2.id, {
      token: applicant2.token,
      menuId: applicant2.menuId,
    });
    expect(blockedNoLeader.status).toBe(400);
    expect(blockedNoLeader.body.message).toContain('未设置负责人');
    expect(blockedNoLeader.body.message).toContain('部门审批');
    expect((await fx.getRecord(form.id, record2.id, applicant2.token)).flowStatus).toBe('none');

    // 发起人未归属部门 → 提交被阻断并提示
    const applicant3 = await createApplicant(form.id, 'applicant3');
    const record3 = await fx.createRecord(
      form.id,
      { reason: '事假' },
      { token: applicant3.token, menuId: applicant3.menuId },
    );
    const blockedNoDept = await fx.submit(form.id, record3.id, { token: applicant3.token, menuId: applicant3.menuId });
    expect(blockedNoDept.status).toBe(400);
    expect(blockedNoDept.body.message).toContain('未归属部门');
    expect((await fx.getRecord(form.id, record3.id, applicant3.token)).flowStatus).toBe('none');
  });

  test('发起人部门负责人：首位负责人被软删进入回收站时自动顺延到其他未删除负责人', async () => {
    const form = await fx.createForm();
    await fx.createFlow({
      name: '部门负责人审批',
      formId: form.id,
      definition: approverDefinition({ type: 'deptLeader' }),
    });
    const applicant = await createApplicant(form.id);
    const leaderA = await fx.createUser('leaderA');
    const leaderB = await fx.createUser('leaderB');
    await fx.grantMenus(leaderB.id, ['flow-center']);
    const dept = await fx.createDept('软删负责人部', { leaderId: leaderA.id });
    const setLeaders = await fx.put(`/api/depts/${dept.id}`, { leaderIds: [leaderA.id, leaderB.id] });
    expect(setLeaders.status).toBe(200);
    expect((await fx.updateUser(applicant.id, { deptId: dept.id })).status).toBe(200);

    // 软删首位负责人（进入回收站）：审批解析视同不存在，自动顺延到剩余负责人 leaderB
    expect((await fx.del(`/api/users/${leaderA.id}`)).status).toBe(200);
    const record = await fx.createRecord(
      form.id,
      { reason: '年假', days: 1 },
      { token: applicant.token, menuId: applicant.menuId },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: applicant.menuId });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(1);
    const leaderBToken = await fx.login('leaderB');
    const todo = await fx.flowCenterGet('/todo', leaderBToken);
    expect(todo.body.data.list).toHaveLength(1);
    expect(todo.body.data.list[0]).toMatchObject({ instanceId: instance.id, nodeId: 'approve_1' });
  });

  test('发起人自选：提交时按节点传入审批人后生效；缺失或非法选择被拒绝；流程绑定信息包含自选节点', async () => {
    const form = await fx.createForm();
    const flow = await fx.createFlow({
      name: '自选审批',
      formId: form.id,
      definition: approverDefinition({ type: 'initiatorSelect' }, { nodeName: '自选审批' }),
    });
    const applicant = await createApplicant(form.id);
    const picked1 = await fx.createUser('approver1');
    const picked2 = await fx.createUser('approver2');
    await fx.grantMenus(picked1.id, ['flow-center']);
    await fx.grantMenus(picked2.id, ['flow-center']);
    const disabled = await fx.createUser('disabled1');
    await fx.updateUser(disabled.id, { status: 'disabled' });

    // 表单绑定的流程列表包含发起人自选节点（供运行时渲染选人控件）
    const bound = await fx.get(`/api/flows/bound?formId=${form.id}`);
    expect(bound.status).toBe(200);
    expect(bound.body.data.flows).toEqual([
      {
        id: flow.id,
        name: '自选审批',
        initiatorSelectNodes: [{ nodeId: 'approve_1', nodeName: '自选审批', initiatorField: null }],
      },
    ]);

    const menu = applicant.menuId;
    const record = await fx.createRecord(
      form.id,
      { reason: '年假' },
      { token: applicant.token, menuId: applicant.menuId },
    );

    // 未传选择 → 400 阻断并提示
    const missing = await fx.submit(form.id, record.id, { token: applicant.token, menuId: menu });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toContain('发起人自选');
    expect(missing.body.message).toContain('自选审批');

    // 传空选择 → 400
    const empty = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: menu,
      approverSelections: { approve_1: [] },
    });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('请选择审批人');

    // 选择不存在 / 停用的用户 → 400
    const ghost = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: menu,
      approverSelections: { approve_1: [999999] },
    });
    expect(ghost.status).toBe(400);
    expect(ghost.body.message).toContain('审批人不存在或已停用');
    const useDisabled = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: menu,
      approverSelections: { approve_1: [disabled.id] },
    });
    expect(useDisabled.status).toBe(400);
    expect(useDisabled.body.message).toContain('审批人不存在或已停用');

    // 合法选择 → 仅所选用户有待办任务（去重）
    const submitted = await fx.submit(form.id, record.id, {
      token: applicant.token,
      menuId: menu,
      approverSelections: { approve_1: [picked1.id, picked2.id, picked1.id] },
    });
    expect(submitted.status).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance.currentNodeId).toBe('approve_1');
    const tasks = await fx.taskIdsFor(instance.id);
    expect(tasks).toHaveLength(2);
    const todo1 = await fx.flowCenterGet('/todo', await fx.login('approver1'));
    const todo2 = await fx.flowCenterGet('/todo', await fx.login('approver2'));
    expect(todo1.body.data.list).toHaveLength(1);
    expect(todo2.body.data.list).toHaveLength(1);
    expect((todo1.body.data.list[0] as { instanceId: number }).instanceId).toBe(instance.id);
  });
});
