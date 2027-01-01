import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowDetailBody,
  type FlowDefinitionBody,
  type FlowTodoItemBody,
} from '../flows/fixtures.ts';

interface FlowDoneListItem {
  taskId: number;
  instanceId: number;
  recordId: number;
}

interface RecordBody {
  id: number;
  createdBy: number | null;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

interface RecordPageBody {
  list: RecordBody[];
  total: number;
  page: number;
  pageSize: number;
}

const FORM_FIELDS = [
  { name: 'reason', label: '请假事由', type: 'input', required: true },
  { name: 'days', label: '天数', type: 'number' },
];

interface FormUser {
  id: number;
  token: string;
  menuId: number;
}

/** v3 两步审批 + 第一步出线抄送：开始 → 部门审批(u1) → 总监审批(u2) → 结束；部门审批同意时抄送 ccUserIds */
function twoStepWithCcDefinition(user1: number, user2: number, ccUserIds: number[]): FlowDefinitionBody {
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
        approver: { type: 'user', userIds: [user1] },
      },
      {
        id: 'approve_2',
        type: 'approval',
        name: '总监审批',
        x: 540,
        y: 160,
        approver: { type: 'user', userIds: [user2] },
      },
      { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      {
        id: 'e2',
        sourceNodeId: 'approve_1',
        targetNodeId: 'approve_2',
        button: { name: '同意' },
        cc: { type: 'user', userIds: ccUserIds },
      },
      { id: 'e3', sourceNodeId: 'approve_2', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

/** v3 单审批节点可驳回流程：开始 → 部门审批(approverId) → 结束；含「同意」与「退回发起人」两条出线 */
function rejectableApprovalDefinition(approverId: number): FlowDefinitionBody {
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
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
      { id: 'e_back', sourceNodeId: 'approve_1', targetNodeId: 'start', button: { name: '退回发起人' } },
    ],
  };
}

describe('数据权限执行：表单记录、关联表单与流程参与人只读例外（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let fx: ReturnType<typeof flowFixtures>;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetFlowFixtures();
    await executeSql('UPDATE `sys_user` SET `data_permission` = 0');
    await executeSql('UPDATE `sys_dept` SET `data_permission` = 0');
    fx = flowFixtures(app, adminToken);
  });

  async function createFormWithMenu(name = '请假单'): Promise<{ formId: number; menuId: number }> {
    const form = await fx.createForm(name, FORM_FIELDS);
    const menu = await fx.createFormMenu(form.id, `${name}入口`);
    return { formId: form.id, menuId: menu.id };
  }

  /** 创建拥有该表单菜单入口（含 submit 按钮权限）与工作台菜单的用户；restricted=true 时开启其自身数据权限开关 */
  async function createFormUser(
    menuId: number,
    username: string,
    options: { restricted?: boolean; menuCodes?: string[] } = {},
  ): Promise<FormUser> {
    const submitButton = await fx.defaultButton(menuId, 'submit');
    const created = await fx.createUserWithAccess(username, {
      menuCodes: options.menuCodes ?? ['flow-center'],
      menuIds: [menuId],
      buttonIds: [submitButton.id],
    });
    if (options.restricted) {
      const updated = await fx.updateUser(created.id, { dataPermission: true });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    }
    return { ...created, menuId };
  }

  async function listRecords(formId: number, token: string, query = ''): Promise<RecordPageBody> {
    const res = await fx.get(`/api/forms/${formId}/records${query}`, token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecordPageBody;
  }

  describe('记录列表查看者过滤', () => {
    test('受限用户只返回本人创建记录，total 为过滤后数量且分页正确；非受限用户与管理员行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu();
      const restricted = await createFormUser(menuId, 'restr1', { restricted: true });
      const normal = await createFormUser(menuId, 'normal1');

      await fx.createRecord(formId, { reason: '管理员一', days: 1 });
      await fx.createRecord(formId, { reason: '管理员二', days: 2 });
      const own1 = await fx.createRecord(formId, { reason: '本人一', days: 1 }, { token: restricted.token, menuId });
      const own2 = await fx.createRecord(formId, { reason: '本人二', days: 2 }, { token: restricted.token, menuId });
      const own3 = await fx.createRecord(formId, { reason: '本人三', days: 3 }, { token: restricted.token, menuId });

      const restrictedAll = await listRecords(formId, restricted.token, '?page=1&pageSize=50');
      expect(restrictedAll.total).toBe(3);
      expect(restrictedAll.list.map((item) => item.id)).toEqual([own3.id, own2.id, own1.id]);
      expect(restrictedAll.list.every((item) => item.createdBy === restricted.id)).toBe(true);

      const page1 = await listRecords(formId, restricted.token, '?page=1&pageSize=2');
      expect(page1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(page1.list.map((item) => item.id)).toEqual([own3.id, own2.id]);
      const page2 = await listRecords(formId, restricted.token, '?page=2&pageSize=2');
      expect(page2).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(page2.list.map((item) => item.id)).toEqual([own1.id]);

      const normalAll = await listRecords(formId, normal.token, '?page=1&pageSize=50');
      expect(normalAll.total).toBe(5);
      const adminAll = await listRecords(formId, adminToken, '?page=1&pageSize=50');
      expect(adminAll.total).toBe(5);
    });
  });

  describe('记录详情、编辑与删除', () => {
    test('受限用户按 ID 读取非本人记录返回 404「记录不存在」，本人记录详情正常；非受限用户行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu();
      const restricted = await createFormUser(menuId, 'restr2', { restricted: true });
      const normal = await createFormUser(menuId, 'normal2');
      const adminRecord = await fx.createRecord(formId, { reason: '管理员记录', days: 5 });
      const ownRecord = await fx.createRecord(
        formId,
        { reason: '本人记录', days: 1 },
        { token: restricted.token, menuId },
      );

      const other = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, restricted.token);
      expect(other.status).toBe(404);
      expect(other.body.message).toBe('记录不存在');

      const own = await fx.get(`/api/forms/${formId}/records/${ownRecord.id}`, restricted.token);
      expect(own.status).toBe(200);
      expect(own.body.data).toMatchObject({ id: ownRecord.id, reason: '本人记录', createdBy: restricted.id });

      const normalOther = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, normal.token);
      expect(normalOther.status).toBe(200);
      expect(normalOther.body.data).toMatchObject({ id: adminRecord.id, reason: '管理员记录' });

      const missing = await fx.get(`/api/forms/${formId}/records/999999`, restricted.token);
      expect(missing.status).toBe(404);
      expect(missing.body.message).toBe('记录不存在');
    });

    test('受限用户编辑/删除非本人记录返回 404「记录不存在」，本人记录正常；非受限用户行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu();
      const restricted = await createFormUser(menuId, 'restr3', { restricted: true });
      const normal = await createFormUser(menuId, 'normal3');
      const adminRecord = await fx.createRecord(formId, { reason: '他人记录', days: 2 });
      const ownRecord = await fx.createRecord(
        formId,
        { reason: '本人记录', days: 1 },
        { token: restricted.token, menuId },
      );

      const updateOther = await fx.updateRecord(
        formId,
        adminRecord.id,
        { reason: '篡改' },
        { token: restricted.token, menuId },
      );
      expect(updateOther.status).toBe(404);
      expect(updateOther.body.message).toBe('记录不存在');

      const deleteOther = await fx.deleteRecord(formId, adminRecord.id, { token: restricted.token, menuId });
      expect(deleteOther.status).toBe(404);
      expect(deleteOther.body.message).toBe('记录不存在');

      // 他人记录未被改动或删除
      const untouched = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, adminToken);
      expect(untouched.status).toBe(200);
      expect(untouched.body.data).toMatchObject({ reason: '他人记录', days: 2 });

      // 畸形 body 访问非本人记录仍优先 404「记录不存在」（不泄露记录存在性）；本人记录保持 400 参数校验
      const malformedOther = await fx
        .withAuth(
          app.httpRequest().put(`/api/forms/${formId}/records/${adminRecord.id}`).set('X-Menu-Id', String(menuId)),
          restricted.token,
        )
        .send([1, 2]);
      expect(malformedOther.status).toBe(404);
      expect(malformedOther.body.message).toBe('记录不存在');
      const malformedOwn = await fx
        .withAuth(
          app.httpRequest().put(`/api/forms/${formId}/records/${ownRecord.id}`).set('X-Menu-Id', String(menuId)),
          restricted.token,
        )
        .send([1, 2]);
      expect(malformedOwn.status).toBe(400);
      expect(malformedOwn.body.message).toBe('请求参数格式错误');

      const updateOwn = await fx.updateRecord(
        formId,
        ownRecord.id,
        { reason: '修改本人记录' },
        { token: restricted.token, menuId },
      );
      expect(updateOwn.status).toBe(200);
      expect(updateOwn.body.data).toMatchObject({ reason: '修改本人记录', updatedBy: restricted.id });

      const deleteOwn = await fx.deleteRecord(formId, ownRecord.id, { token: restricted.token, menuId });
      expect(deleteOwn.status).toBe(200);
      const gone = await fx.get(`/api/forms/${formId}/records/${ownRecord.id}`, adminToken);
      expect(gone.status).toBe(404);

      // 非受限用户对他人记录的编辑/删除保持现有行为
      const updateByNormal = await fx.updateRecord(
        formId,
        adminRecord.id,
        { reason: '普通用户修改' },
        { token: normal.token, menuId },
      );
      expect(updateByNormal.status).toBe(200);
      const deleteByNormal = await fx.deleteRecord(formId, adminRecord.id, { token: normal.token, menuId });
      expect(deleteByNormal.status).toBe(200);
    });
  });

  describe('流程参与人只读例外与流程动作', () => {
    test('受限发起人/当前处理人/历史处理人/抄送人可读详情与审批记录，非参与人 404；参与人对他人记录只读', async () => {
      const { formId, menuId } = await createFormWithMenu('请假单A');
      const applicant = await createFormUser(menuId, 'applicant', { restricted: true });
      const approver1 = await createFormUser(menuId, 'approver1', { restricted: true });
      const approver2 = await createFormUser(menuId, 'approver2', { restricted: true });
      const ccuser = await createFormUser(menuId, 'ccuser', { restricted: true });
      const outsider = await createFormUser(menuId, 'outsider', { restricted: true });
      await fx.createFlow({
        name: '两步抄送审批',
        formId,
        definition: twoStepWithCcDefinition(approver1.id, approver2.id, [ccuser.id]),
      });
      // 记录由受限发起人本人创建（受限用户只能提交本人创建的记录），流程参与者（审批人/抄送人/旁观者）均为受限用户
      const record = await fx.createRecord(
        formId,
        { reason: '发起人本人的记录', days: 2 },
        { token: applicant.token, menuId },
      );
      expect(record.createdBy).toBe(applicant.id);

      const detailUrl = `/api/flows/records/${formId}/${record.id}/detail`;
      async function expectReadable(user: FormUser): Promise<FlowDetailBody> {
        const recordRes = await fx.get(`/api/forms/${formId}/records/${record.id}`, user.token);
        expect(recordRes.status, JSON.stringify(recordRes.body)).toBe(200);
        expect(recordRes.body.data).toMatchObject({ id: record.id, createdBy: applicant.id });
        const flowRes = await fx.get(detailUrl, user.token);
        expect(flowRes.status, JSON.stringify(flowRes.body)).toBe(200);
        const detail = flowRes.body.data.detail as FlowDetailBody;
        expect(detail.instance.recordId).toBe(record.id);
        return detail;
      }
      async function expectDenied(user: FormUser): Promise<void> {
        const recordRes = await fx.get(`/api/forms/${formId}/records/${record.id}`, user.token);
        expect(recordRes.status).toBe(404);
        expect(recordRes.body.message).toBe('记录不存在');
        const flowRes = await fx.get(detailUrl, user.token);
        expect(flowRes.status).toBe(404);
        expect(flowRes.body.message).toBe('记录不存在');
      }

      // 受限发起人提交本人创建的记录发起流程：正常
      const submitted = await fx.submit(formId, record.id, { token: applicant.token, menuId });
      expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);

      // 发起人（受限）与当前处理人（受限）可读；非参与人受限用户 404
      await expectReadable(applicant);
      await expectReadable(approver1);
      await expectDenied(outsider);

      // 受限审批人处理待办（同意）：不被数据权限阻断
      const approver1Todo = await fx.flowCenterGet('/todo', approver1.token);
      const task1 = (approver1Todo.body.data.list as FlowTodoItemBody[])[0];
      expect(task1.recordId).toBe(record.id);
      const approved1 = await fx.approve(task1.taskId, { token: approver1.token, comment: '同意' });
      expect(approved1.status, JSON.stringify(approved1.body)).toBe(200);

      // 流转后：历史处理人、当前处理人、抄送人均可读详情与审批记录
      await expectReadable(approver1);
      await expectReadable(approver2);
      const ccDetail = await expectReadable(ccuser);
      expect(ccDetail.history.some((item) => item.action === 'approve' && item.operatorId === approver1.id)).toBe(true);
      const ccList = await fx.flowCenterGet('/cc', ccuser.token);
      expect(ccList.status).toBe(200);
      expect((ccList.body.data.list as Array<{ recordId: number }>).some((item) => item.recordId === record.id)).toBe(
        true,
      );
      const doneList = await fx.flowCenterGet('/done', approver1.token);
      expect(doneList.status).toBe(200);
      expect((doneList.body.data.list as FlowDoneListItem[]).some((item) => item.recordId === record.id)).toBe(true);
      await expectDenied(outsider);

      // 流程参与人仅只读：对他人创建的记录编辑/删除仍被 404 拒绝
      const participantUpdate = await fx.updateRecord(
        formId,
        record.id,
        { reason: '参与人篡改' },
        { token: approver2.token, menuId },
      );
      expect(participantUpdate.status).toBe(404);
      expect(participantUpdate.body.message).toBe('记录不存在');
      const participantDelete = await fx.deleteRecord(formId, record.id, { token: approver2.token, menuId });
      expect(participantDelete.status).toBe(404);
      expect(participantDelete.body.message).toBe('记录不存在');
      const unchanged = await fx.get(`/api/forms/${formId}/records/${record.id}`, adminToken);
      expect(unchanged.status).toBe(200);
      expect(unchanged.body.data).toMatchObject({ reason: '发起人本人的记录', days: 2 });

      // 受限审批人转交任务给管理员（既有动作不被阻断），管理员同意后流程通过
      const approver2Todo = await fx.flowCenterGet('/todo', approver2.token);
      const task2 = (approver2Todo.body.data.list as FlowTodoItemBody[])[0];
      expect(task2.recordId).toBe(record.id);
      const transferred = await fx.transfer(task2.taskId, { token: approver2.token, targetUserId: adminId });
      expect(transferred.status, JSON.stringify(transferred.body)).toBe(200);
      const adminTodo = await fx.flowCenterGet('/todo', adminToken);
      const adminTask = (adminTodo.body.data.list as FlowTodoItemBody[]).find((item) => item.recordId === record.id);
      expect(adminTask).toBeDefined();
      const finalApprove = await fx.approve(adminTask!.taskId, { token: adminToken, comment: '同意' });
      expect(finalApprove.status, JSON.stringify(finalApprove.body)).toBe(200);
      await expectReadable(applicant);
      const finalRecord = await fx.get(`/api/forms/${formId}/records/${record.id}`, adminToken);
      expect(finalRecord.body.data).toMatchObject({ flowStatus: 'approved' });
    });

    test('受限用户对自己创建的记录发起流程并完成同意/驳回不被阻断；工作台待办/已办/我发起的/草稿列表不受影响', async () => {
      const { formId, menuId } = await createFormWithMenu('请假单B');
      const applicant = await createFormUser(menuId, 'applicantB', { restricted: true });
      const approver = await createFormUser(menuId, 'approverB', { restricted: true });
      await fx.createFlow({
        name: '单步可驳回审批',
        formId,
        definition: rejectableApprovalDefinition(approver.id),
      });

      // 草稿：受限用户自己的草稿在工作台草稿页签可见
      const draft = await fx.createDraft(formId, { reason: '草稿内容' }, { token: applicant.token, menuId });
      const drafts = await fx.flowCenterGet('/drafts', applicant.token);
      expect(drafts.status, JSON.stringify(drafts.body)).toBe(200);
      expect((drafts.body.data.list as Array<{ recordId: number }>).some((item) => item.recordId === draft.id)).toBe(
        true,
      );

      // 同意路径：受限用户新建本人记录 → 发起流程 → 受限审批人同意
      const recordOk = await fx.createRecord(
        formId,
        { reason: '本人申请一', days: 1 },
        { token: applicant.token, menuId },
      );
      expect(recordOk.createdBy).toBe(applicant.id);
      const submittedOk = await fx.submit(formId, recordOk.id, { token: applicant.token, menuId });
      expect(submittedOk.status, JSON.stringify(submittedOk.body)).toBe(200);
      const todoOk = await fx.flowCenterGet('/todo', approver.token);
      const taskOk = (todoOk.body.data.list as FlowTodoItemBody[]).find((item) => item.recordId === recordOk.id);
      expect(taskOk).toBeDefined();
      const approved = await fx.approve(taskOk!.taskId, { token: approver.token, comment: '同意', edgeId: 'e2' });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      const recordOkDetail = await fx.get(`/api/forms/${formId}/records/${recordOk.id}`, applicant.token);
      expect(recordOkDetail.status).toBe(200);
      expect(recordOkDetail.body.data).toMatchObject({ flowStatus: 'approved' });

      // 驳回路径：另一条本人记录发起后被受限审批人退回发起人
      const recordBack = await fx.createRecord(
        formId,
        { reason: '本人申请二', days: 2 },
        { token: applicant.token, menuId },
      );
      const submittedBack = await fx.submit(formId, recordBack.id, { token: applicant.token, menuId });
      expect(submittedBack.status, JSON.stringify(submittedBack.body)).toBe(200);
      const todoBack = await fx.flowCenterGet('/todo', approver.token);
      const taskBack = (todoBack.body.data.list as FlowTodoItemBody[]).find((item) => item.recordId === recordBack.id);
      expect(taskBack).toBeDefined();
      const rejected = await fx.reject(taskBack!.taskId, {
        token: approver.token,
        comment: '材料不全',
        edgeId: 'e_back',
      });
      expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
      const recordBackDetail = await fx.get(`/api/forms/${formId}/records/${recordBack.id}`, applicant.token);
      expect(recordBackDetail.status).toBe(200);
      expect(recordBackDetail.body.data).toMatchObject({ flowStatus: 'rejected' });
      const backFlowDetail = await fx.get(`/api/flows/records/${formId}/${recordBack.id}/detail`, applicant.token);
      expect(backFlowDetail.status).toBe(200);
      expect((backFlowDetail.body.data.detail as FlowDetailBody).instance.status).toBe('rejected');

      // 工作台列表不受影响：我发起的 2 条、审批人待办清空且已办含 2 条
      const started = await fx.flowCenterGet('/started', applicant.token);
      expect(started.status).toBe(200);
      expect(
        (started.body.data.list as Array<{ recordId: number }>).map((item) => item.recordId).sort((a, b) => a - b),
      ).toEqual([recordOk.id, recordBack.id].sort((a, b) => a - b));
      const approverTodoAfter = await fx.flowCenterGet('/todo', approver.token);
      expect(approverTodoAfter.body.data.list).toHaveLength(0);
      const approverDone = await fx.flowCenterGet('/done', approver.token);
      expect(
        (approverDone.body.data.list as FlowDoneListItem[]).map((item) => item.recordId).sort((a, b) => a - b),
      ).toEqual([recordOk.id, recordBack.id].sort((a, b) => a - b));
    });

    test('受限用户提交他人创建的记录返回 404「记录不存在」且流程状态不变；非受限用户提交他人记录行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu('请假单C');
      const restricted = await createFormUser(menuId, 'restrSubmit', { restricted: true });
      const normal = await createFormUser(menuId, 'normalSubmit');
      const approver = await createFormUser(menuId, 'approverC');
      await fx.createFlow({
        name: '提交权限校验流程',
        formId,
        definition: rejectableApprovalDefinition(approver.id),
      });

      const adminRecord = await fx.createRecord(formId, { reason: '管理员记录', days: 2 });
      expect(adminRecord.createdBy).toBe(adminId);

      // 受限用户拥有入口 submit 权限且即使曾参与他人记录的流程，也不能凭记录 ID 提交他人记录
      const denied = await fx.submit(formId, adminRecord.id, { token: restricted.token, menuId });
      expect(denied.status).toBe(404);
      expect(denied.body.message).toBe('记录不存在');
      const afterDenied = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, adminToken);
      expect(afterDenied.body.data).toMatchObject({ flowStatus: 'none', flowInstanceId: null });
      const restrictedStarted = await fx.flowCenterGet('/started', restricted.token);
      expect(
        (restrictedStarted.body.data.list as Array<{ recordId: number }>).some(
          (item) => item.recordId === adminRecord.id,
        ),
      ).toBe(false);

      // 非受限用户提交他人创建的记录行为保持不变（正常发起流程）
      const submittedByNormal = await fx.submit(formId, adminRecord.id, { token: normal.token, menuId });
      expect(submittedByNormal.status, JSON.stringify(submittedByNormal.body)).toBe(200);
      const afterNormal = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, adminToken);
      expect(afterNormal.body.data).toMatchObject({ flowStatus: 'pending' });
    });
  });

  describe('关联表单候选项', () => {
    test('受限用户只返回本人创建的记录候选项（按 id 倒序），非受限用户与管理员返回全部', async () => {
      const { formId, menuId } = await createFormWithMenu('被关联表单');
      const restricted = await createFormUser(menuId, 'restrOpt', { restricted: true });
      const normal = await createFormUser(menuId, 'normalOpt');
      const admin1 = await fx.createRecord(formId, { reason: '管理员一', days: 1 });
      const admin2 = await fx.createRecord(formId, { reason: '管理员二', days: 2 });
      const own1 = await fx.createRecord(formId, { reason: '本人一', days: 3 }, { token: restricted.token, menuId });
      const own2 = await fx.createRecord(formId, { reason: '本人二', days: 4 }, { token: restricted.token, menuId });

      const restrictedRes = await fx.get(`/api/form-options/records/${formId}`, restricted.token);
      expect(restrictedRes.status, JSON.stringify(restrictedRes.body)).toBe(200);
      expect(restrictedRes.body.data.records).toEqual([
        { id: own2.id, title: '本人二' },
        { id: own1.id, title: '本人一' },
      ]);

      const normalRes = await fx.get(`/api/form-options/records/${formId}`, normal.token);
      expect(normalRes.status).toBe(200);
      expect((normalRes.body.data.records as Array<{ id: number }>).map((item) => item.id)).toEqual([
        own2.id,
        own1.id,
        admin2.id,
        admin1.id,
      ]);
      const adminRes = await fx.get(`/api/form-options/records/${formId}`, adminToken);
      expect(adminRes.status).toBe(200);
      expect(adminRes.body.data.records).toHaveLength(4);
    });
  });

  describe('豁免边界回归', () => {
    test('受限用户回收站业务数据仍按删除人隔离（口径不变）', async () => {
      const { formId, menuId } = await createFormWithMenu('回收站表单');
      const restricted = await createFormUser(menuId, 'restrRecycle', {
        restricted: true,
        menuCodes: ['flow-center', 'recycle-bin'],
      });
      const adminRecord = await fx.createRecord(formId, { reason: '管理员待删', days: 1 });
      const ownRecord = await fx.createRecord(
        formId,
        { reason: '本人待删', days: 2 },
        { token: restricted.token, menuId },
      );
      expect((await fx.deleteRecord(formId, adminRecord.id, { token: adminToken })).status).toBe(200);
      expect((await fx.deleteRecord(formId, ownRecord.id, { token: restricted.token, menuId })).status).toBe(200);

      const restrictedRecycle = await fx.get('/api/recycle/records?pageSize=100', restricted.token);
      expect(restrictedRecycle.status, JSON.stringify(restrictedRecycle.body)).toBe(200);
      expect((restrictedRecycle.body.data.list as Array<{ recordId: number }>).map((item) => item.recordId)).toEqual([
        ownRecord.id,
      ]);
      const adminRecycle = await fx.get('/api/recycle/records?pageSize=100', adminToken);
      expect((adminRecycle.body.data.list as Array<{ recordId: number }>).map((item) => item.recordId)).toEqual([
        adminRecord.id,
      ]);
    });
  });
});
