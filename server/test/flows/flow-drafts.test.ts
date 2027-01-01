import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows } from '../helpers/database.ts';
import { insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  singleApprovalDefinition,
  type FlowDefinitionBody,
  type FlowInstanceBody,
} from './fixtures.ts';

interface DraftItemBody {
  recordId: number;
  formId: number;
  formName: string;
  recordTitle: string;
  createdAt: string;
  updatedAt: string;
  permissionMenuId: number | null;
  submitMenuId: number | null;
}

interface DraftPageBody {
  list: DraftItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

/** 开始 → 审批(approver) →（同意出线带抄送 ccUser）→ 结束（审批通过时生成抄送记录） */
function approvalThenCcDefinition(approverId: number, ccUserId: number): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '法务审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: [approverId] },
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
        cc: { type: 'user', userIds: [ccUserId] },
      },
    ],
  };
}

describe('工作台草稿页签与页签内搜索（Seam A）', () => {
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

  async function draftPage(query: string, token = adminToken): Promise<DraftPageBody> {
    const res = await fx.flowCenterGet(`/drafts${query}`, token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as DraftPageBody;
  }

  /** 跨表单唯一键（记录 id 仅在各自表单表内唯一，跨表单比较需带表单 id） */
  function draftKey(item: { formId: number; recordId: number }): string {
    return `${item.formId}:${item.recordId}`;
  }

  test('草稿列表：仅本人创建、所属表单绑定流程且 flow_status=none 的记录；标题按记录标题规则推导，按创建时间倒序', async () => {
    const form = await fx.createForm('请假单');
    const unboundForm = await fx.createForm('未绑定表单');
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    await fx.createFlow({
      name: '请假审批',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id], '部门审批'),
    });
    const formMenu = await fx.createFormMenu(form.id, '请假申请');
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const other = await fx.createUserWithAccess('other', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const noCenter = await fx.createUserWithAccess('nocenter', { menuIds: [formMenu.id] });

    // 全部不填必填字段也能保存草稿（草稿跳过必填校验）
    const draft1 = await fx.createDraft(
      form.id,
      { reason: '采购草稿' },
      { token: applicant.token, menuId: formMenu.id },
    );
    expect(draft1.flowStatus).toBe('none');
    const draft2 = await fx.createDraft(form.id, {}, { token: applicant.token, menuId: formMenu.id });
    // 普通保存但未提交的记录（flow_status 仍为 none）同样属于草稿
    const saved = await fx.createRecord(
      form.id,
      { reason: '已填未提交', days: 2 },
      { token: applicant.token, menuId: formMenu.id },
    );
    // 他人草稿、未绑定流程表单的记录都不应出现在申请人的草稿页签
    const otherDraft = await fx.createDraft(
      form.id,
      { reason: '他人草稿' },
      { token: other.token, menuId: formMenu.id },
    );
    const unboundDraft = await fx.createDraft(unboundForm.id, { reason: '未绑定草稿' });

    const page = await draftPage('', applicant.token);
    expect(page).toMatchObject({ total: 3, page: 1, pageSize: 10 });
    expect(page.list.map((item) => item.recordId)).toEqual([saved.id, draft2.id, draft1.id]);
    expect(page.list.find((item) => item.recordId === draft1.id)).toMatchObject({
      formId: form.id,
      formName: '请假单',
      recordTitle: '采购草稿',
      // 有表单菜单时：写记录与提交审批的入口菜单上下文均为该表单菜单
      permissionMenuId: formMenu.id,
      submitMenuId: formMenu.id,
    });
    // 没有任何可作标题的字段值时回退为「记录 #<记录id>」
    expect(page.list.find((item) => item.recordId === draft2.id)?.recordTitle).toBe(`记录 #${draft2.id}`);
    expect(page.list.find((item) => item.recordId === saved.id)?.recordTitle).toBe('已填未提交');
    for (const item of page.list) {
      expect(typeof item.createdAt).toBe('string');
      expect(typeof item.updatedAt).toBe('string');
    }
    expect(page.list.map((item) => item.recordId)).not.toContain(otherDraft.id);
    expect(page.list.map(draftKey)).not.toContain(draftKey({ formId: unboundForm.id, recordId: unboundDraft.id }));

    // 仅本人创建：他人只看到自己的草稿；admin 在未绑定流程表单中的草稿不显示
    const otherPage = await draftPage('', other.token);
    expect(otherPage.list.map((item) => item.recordId)).toEqual([otherDraft.id]);
    expect((await draftPage('', adminToken)).list).toEqual([]);
    expect((await draftPage('', approver.token)).list).toEqual([]);

    // 绑定流程后 admin 在未绑定表单的草稿出现；解绑（软删流程）后再次消失
    const unboundFlow = await fx.createFlow({
      name: '后绑定流程',
      formId: unboundForm.id,
      definition: singleApprovalDefinition([approver.id]),
    });
    expect((await draftPage('', adminToken)).list.map((item) => item.recordId)).toEqual([unboundDraft.id]);
    expect((await fx.del(`/api/flows/${unboundFlow.id}`)).status).toBe(200);
    expect((await draftPage('', adminToken)).list).toEqual([]);

    // 需要 flow-center 菜单权限
    expect((await fx.flowCenterGet('/drafts', noCenter.token)).status).toBe(403);
  });

  test('草稿 keyword 过滤（标题/表单名，忽略大小写）与统一分页形状', async () => {
    const approver = await fx.createUser('approver1');
    const purchaseForm = await fx.createForm('采购单');
    const leaveForm = await fx.createForm('请假单');
    await fx.createFlow({
      name: '采购审批',
      formId: purchaseForm.id,
      definition: singleApprovalDefinition([approver.id]),
    });
    await fx.createFlow({
      name: '请假审批',
      formId: leaveForm.id,
      definition: singleApprovalDefinition([approver.id]),
    });

    const p1 = await fx.createDraft(purchaseForm.id, { reason: '电脑采购' });
    const p2 = await fx.createDraft(purchaseForm.id, { reason: 'MacBook' });
    const p3 = await fx.createDraft(purchaseForm.id, { reason: '办公用品' });
    const l1 = await fx.createDraft(leaveForm.id, { reason: '年假申请' });
    const l2 = await fx.createDraft(leaveForm.id, { reason: '采购请假' });

    // 标题命中（电脑采购 / 采购请假）或表单名命中（采购单 → 采购单全部 3 条）共 4 条
    const byKeyword = await draftPage('?keyword=' + encodeURIComponent('采购'));
    expect(byKeyword.total).toBe(4);
    expect(byKeyword.list.map(draftKey).sort()).toEqual(
      [
        { formId: purchaseForm.id, recordId: p1.id },
        { formId: purchaseForm.id, recordId: p2.id },
        { formId: purchaseForm.id, recordId: p3.id },
        { formId: leaveForm.id, recordId: l2.id },
      ]
        .map(draftKey)
        .sort(),
    );
    // 表单名匹配不区分大小写：英文标题 macbook 命中 MacBook
    const byMac = await draftPage('?keyword=macbook');
    expect(byMac.list.map((item) => item.recordId)).toEqual([p2.id]);
    // 仅标题命中（表单名「请假单」不含「年假」）
    const byAnnual = await draftPage('?keyword=' + encodeURIComponent('年假'));
    expect(byAnnual.list.map(draftKey)).toEqual([draftKey({ formId: leaveForm.id, recordId: l1.id })]);
    // 空白关键字不过滤
    expect((await draftPage('?keyword=' + encodeURIComponent('  '))).total).toBe(5);
    expect((await draftPage('?keyword=' + encodeURIComponent('不存在'))).list).toEqual([]);

    // 追加 7 条草稿（共 12 条）验证分页：pageSize=10 → 第 1 页 10 条、第 2 页 2 条
    for (let index = 1; index <= 7; index += 1) {
      await fx.createDraft(leaveForm.id, { reason: `批量草稿${index}` });
    }
    const firstPage = await draftPage('?page=1&pageSize=10');
    expect(firstPage).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(firstPage.list).toHaveLength(10);
    const secondPage = await draftPage('?page=2&pageSize=10');
    expect(secondPage).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(secondPage.list).toHaveLength(2);
    const allKeys = [...firstPage.list, ...secondPage.list].map(draftKey);
    expect(new Set(allKeys).size).toBe(12);
    // 过滤与分页叠加：批量草稿共 7 条
    const filtered = await draftPage('?keyword=' + encodeURIComponent('批量') + '&page=1&pageSize=10');
    expect(filtered).toMatchObject({ total: 7, page: 1, pageSize: 10 });
    expect(filtered.list).toHaveLength(7);
    // 非法分页参数 400
    expect((await fx.flowCenterGet('/drafts?page=0')).status).toBe(400);
    expect((await fx.flowCenterGet('/drafts?pageSize=15')).status).toBe(400);
  });

  test('删除草稿：仅本人且 flow_status=none 的草稿可删；软删后从列表消失', async () => {
    const form = await fx.createForm('请假单');
    const approver = await fx.createUser('approver1');
    await fx.createFlow({ name: '请假审批', formId: form.id, definition: singleApprovalDefinition([approver.id]) });
    const formMenu = await fx.createFormMenu(form.id, '请假申请');
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const other = await fx.createUserWithAccess('other', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });
    const noCenter = await fx.createUserWithAccess('nocenter', { menuIds: [formMenu.id] });

    const draft = await fx.createDraft(
      form.id,
      { reason: '待删除草稿' },
      { token: applicant.token, menuId: formMenu.id },
    );

    // 无流程中心权限 403；非本人（其他用户与超管）403
    expect((await fx.deleteDraft(form.id, draft.id, noCenter.token)).status).toBe(403);
    const byOther = await fx.deleteDraft(form.id, draft.id, other.token);
    expect(byOther.status).toBe(403);
    expect(byOther.body.message).toContain('只能删除本人的草稿');
    expect((await fx.deleteDraft(form.id, draft.id)).status).toBe(403);

    // 不存在的记录 404
    expect((await fx.deleteDraft(form.id, 999999, applicant.token)).status).toBe(404);

    // 本人删除成功：软删并记录 updated_by；再次删除 404
    const removed = await fx.deleteDraft(form.id, draft.id, applicant.token);
    expect(removed.status).toBe(200);
    expect((await draftPage('', applicant.token)).total).toBe(0);
    expect((await fx.get(`/api/forms/${form.id}/records/${draft.id}`, applicant.token)).status).toBe(404);
    expect((await fx.deleteDraft(form.id, draft.id, applicant.token)).status).toBe(404);

    // 已提交审批（flow_status=pending）的记录不可按草稿删除
    const record = await fx.createRecord(
      form.id,
      { reason: '审批中记录', days: 1 },
      { token: applicant.token, menuId: formMenu.id },
    );
    const submitted = await fx.submit(form.id, record.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status).toBe(200);
    const pendingDelete = await fx.deleteDraft(form.id, record.id, applicant.token);
    expect(pendingDelete.status).toBe(400);
    expect(pendingDelete.body.message).toContain('仅草稿可删除');
    expect((await fx.getRecord(form.id, record.id, applicant.token)).flowStatus).toBe('pending');
  });

  test('各页签 keyword 过滤：按标题/流程名称/节点名称（待办/已办/我发起的/抄送我的）', async () => {
    const approver = await fx.createUserWithAccess('approver', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser', { menuCodes: ['flow-center'] });
    const leaveForm = await fx.createForm('请假单');
    await fx.createFlow({
      name: '请假审批',
      formId: leaveForm.id,
      definition: singleApprovalDefinition([approver.id], '部门审批'),
    });
    const purchaseForm = await fx.createForm('采购单');
    await fx.createFlow({
      name: '采购审批',
      formId: purchaseForm.id,
      definition: singleApprovalDefinition([approver.id], '财务审批'),
    });
    const sealForm = await fx.createForm('用印单');
    await fx.createFlow({
      name: '用印审批',
      formId: sealForm.id,
      definition: approvalThenCcDefinition(approver.id, ccUser.id),
    });

    const leaveRecord = await fx.createRecord(leaveForm.id, { reason: '年假申请', days: 3 });
    await fx.submit(leaveForm.id, leaveRecord.id);
    const purchaseRecord = await fx.createRecord(purchaseForm.id, { reason: 'MacBook 采购', days: 1 });
    await fx.submit(purchaseForm.id, purchaseRecord.id);
    const sealRecord = await fx.createRecord(sealForm.id, { reason: '合同用印', days: 1 });
    await fx.submit(sealForm.id, sealRecord.id);

    async function list(path: string, keyword: string | null, token = adminToken): Promise<any[]> {
      const query = keyword === null ? '' : `?keyword=${encodeURIComponent(keyword)}`;
      const res = await fx.flowCenterGet(`${path}${query}`, token);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data.list as any[];
    }
    const idsOf = (items: any[]): number[] => items.map((item) => item.recordId).sort((a, b) => a - b);
    const expected = (...records: Array<{ id: number }>): number[] =>
      records.map((item) => item.id).sort((a, b) => a - b);

    // 我的待办：标题 / 流程名称 / 节点名称 / 忽略大小写 / 无匹配 / 未传关键字
    expect(idsOf(await list('/todo', '年假', approver.token))).toEqual(expected(leaveRecord));
    expect(idsOf(await list('/todo', '采购审批', approver.token))).toEqual(expected(purchaseRecord));
    expect(idsOf(await list('/todo', '财务审批', approver.token))).toEqual(expected(purchaseRecord));
    expect(idsOf(await list('/todo', '法务', approver.token))).toEqual(expected(sealRecord));
    expect(idsOf(await list('/todo', 'macbook', approver.token))).toEqual(expected(purchaseRecord));
    expect(await list('/todo', '不存在的关键字', approver.token)).toEqual([]);
    expect(await list('/todo', null, approver.token)).toHaveLength(3);

    // 我发起的（admin 为发起人）：标题 / 流程名称 / 当前节点名称
    expect(idsOf(await list('/started', '请假', adminToken))).toEqual(expected(leaveRecord));
    expect(idsOf(await list('/started', 'MacBook', adminToken))).toEqual(expected(purchaseRecord));
    expect(idsOf(await list('/started', '部门审批', adminToken))).toEqual(expected(leaveRecord));
    expect(idsOf(await list('/started', '法务审批', adminToken))).toEqual(expected(sealRecord));
    expect(await list('/started', '不存在的关键字', adminToken)).toEqual([]);
    expect(await list('/started', null, adminToken)).toHaveLength(3);

    // 审批人同意用印单 → 流程到达抄送节点；抄送人的「抄送我的」支持 keyword
    const sealTask = (await list('/todo', '法务', approver.token))[0] as { taskId: number };
    expect((await fx.approve(sealTask.taskId, { token: approver.token, comment: '同意' })).status).toBe(200);
    expect(idsOf(await list('/cc', '法务审批', ccUser.token))).toEqual(expected(sealRecord));
    expect(idsOf(await list('/cc', '合同用印', ccUser.token))).toEqual(expected(sealRecord));
    expect(idsOf(await list('/cc', '用印审批', ccUser.token))).toEqual(expected(sealRecord));
    expect(await list('/cc', '年假', ccUser.token)).toEqual([]);
    expect(await list('/cc', null, ccUser.token)).toHaveLength(1);

    // 审批人再同意请假单 → 我的已办支持 keyword（标题 / 流程名称 / 节点名称）
    const leaveTask = (await list('/todo', '部门审批', approver.token))[0] as { taskId: number };
    expect((await fx.approve(leaveTask.taskId, { token: approver.token, comment: '同意' })).status).toBe(200);
    expect(idsOf(await list('/done', '部门审批', approver.token))).toEqual(expected(leaveRecord));
    expect(idsOf(await list('/done', '年假', approver.token))).toEqual(expected(leaveRecord));
    expect(idsOf(await list('/done', '用印', approver.token))).toEqual(expected(sealRecord));
    expect(await list('/done', '不存在的关键字', approver.token)).toEqual([]);
    expect(await list('/done', null, approver.token)).toHaveLength(2);
  });

  test('待办/已办/我发起的/抄送我的 四页签服务端分页：默认 10 条、total 为过滤后总数、翻页切片与非法参数 400', async () => {
    const approver = await fx.createUserWithAccess('approver', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('批量单');
    await fx.createFlow({
      name: '批量审批',
      formId: form.id,
      definition: approvalThenCcDefinition(approver.id, ccUser.id),
    });
    const titles = [
      ...Array.from({ length: 10 }, (_, index) => `常规单-${String(index + 1).padStart(2, '0')}`),
      '特殊单-01',
      '特殊单-02',
    ];
    const recordIds: number[] = [];
    for (const title of titles) {
      const record = await fx.createRecord(form.id, { reason: title, days: 1 });
      expect((await fx.submit(form.id, record.id)).status).toBe(200);
      recordIds.push(record.id);
    }

    interface PageBody {
      list: Array<Record<string, any>>;
      total: number;
      page: number;
      pageSize: number;
    }
    async function pageOf(path: string, token: string): Promise<PageBody> {
      const res = await fx.flowCenterGet(path, token);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data as PageBody;
    }

    // 我的待办：默认第 1 页每页 10 条（ADR-0026 按任务创建时间倒序，最新在前），total 为过滤后总数
    const todoDefault = await pageOf('/todo', approver.token);
    expect(todoDefault).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(todoDefault.list.map((item) => item.recordId)).toEqual(recordIds.slice(2).reverse());
    const todoSecond = await pageOf('/todo?page=2&pageSize=10', approver.token);
    expect(todoSecond).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(todoSecond.list.map((item) => item.recordId)).toEqual(recordIds.slice(0, 2).reverse());
    // pageSize 可选 20/50/100
    const todoAll = await pageOf('/todo?page=1&pageSize=20', approver.token);
    expect(todoAll).toMatchObject({ total: 12, page: 1, pageSize: 20 });
    expect(todoAll.list).toHaveLength(12);
    // 关键字 + 分页叠加：total 为关键字过滤后的总数，再按页切片
    const todoFiltered = await pageOf(
      `/todo?keyword=${encodeURIComponent('特殊单')}&page=1&pageSize=10`,
      approver.token,
    );
    expect(todoFiltered).toMatchObject({ total: 2, page: 1, pageSize: 10 });
    expect(todoFiltered.list.map((item) => item.recordTitle).sort()).toEqual(['特殊单-01', '特殊单-02']);
    const todoFilteredSecond = await pageOf(
      `/todo?keyword=${encodeURIComponent('特殊单')}&page=2&pageSize=10`,
      approver.token,
    );
    expect(todoFilteredSecond).toMatchObject({ total: 2, page: 2, pageSize: 10 });
    expect(todoFilteredSecond.list).toEqual([]);
    // 越界页返回空列表但 total 仍为总数
    const todoBeyond = await pageOf('/todo?page=5&pageSize=10', approver.token);
    expect(todoBeyond).toMatchObject({ total: 12, page: 5, pageSize: 10 });
    expect(todoBeyond.list).toEqual([]);

    // 我发起的（admin 为发起人）：按实例 id 倒序分页
    const startedDefault = await pageOf('/started', adminToken);
    expect(startedDefault).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(startedDefault.list).toHaveLength(10);
    const startedSecond = await pageOf('/started?page=2&pageSize=10', adminToken);
    expect(startedSecond).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(startedSecond.list).toHaveLength(2);
    const startedIds = [...startedDefault.list, ...startedSecond.list].map((item) => Number(item.id));
    expect(new Set(startedIds).size).toBe(12);
    expect(startedIds).toEqual([...startedIds].sort((a, b) => b - a));

    // 非法分页参数 400
    expect((await fx.flowCenterGet('/todo?page=0', approver.token)).status).toBe(400);
    expect((await fx.flowCenterGet('/todo?pageSize=15', approver.token)).status).toBe(400);
    expect((await fx.flowCenterGet('/started?page=abc', adminToken)).status).toBe(400);

    // 审批人同意全部 12 条 → 我的已办 / 抄送我的 各 12 条，同样按服务端分页返回
    const todoAllForApprove = await pageOf('/todo?page=1&pageSize=100', approver.token);
    for (const item of todoAllForApprove.list) {
      expect((await fx.approve(Number(item.taskId), { token: approver.token, comment: '同意' })).status).toBe(200);
    }
    expect(await pageOf('/todo', approver.token)).toMatchObject({ total: 0, page: 1, pageSize: 10, list: [] });

    const doneDefault = await pageOf('/done', approver.token);
    expect(doneDefault).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(doneDefault.list).toHaveLength(10);
    const doneSecond = await pageOf('/done?page=2&pageSize=10', approver.token);
    expect(doneSecond).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(doneSecond.list).toHaveLength(2);
    expect(new Set([...doneDefault.list, ...doneSecond.list].map((item) => Number(item.taskId))).size).toBe(12);
    const doneFiltered = await pageOf(`/done?keyword=${encodeURIComponent('特殊单')}`, approver.token);
    expect(doneFiltered).toMatchObject({ total: 2, page: 1, pageSize: 10 });

    const ccDefault = await pageOf('/cc', ccUser.token);
    expect(ccDefault).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(ccDefault.list).toHaveLength(10);
    const ccSecond = await pageOf('/cc?page=2&pageSize=10', ccUser.token);
    expect(ccSecond).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(ccSecond.list).toHaveLength(2);
    expect((await fx.flowCenterGet('/cc?pageSize=15', ccUser.token)).status).toBe(400);
    const ccFilteredAll = await pageOf(`/cc?keyword=${encodeURIComponent('特殊单')}&pageSize=100`, ccUser.token);
    expect(ccFilteredAll).toMatchObject({ total: 2, page: 1, pageSize: 100 });
    expect(ccFilteredAll.list.map((item) => item.recordTitle).sort()).toEqual(['特殊单-01', '特殊单-02']);
  });

  test('提交审批后草稿从草稿页签消失并进入「我发起的」', async () => {
    const form = await fx.createForm('请假单');
    const approver = await fx.createUser('approver1');
    await fx.createFlow({
      name: '请假审批',
      formId: form.id,
      definition: singleApprovalDefinition([approver.id], '部门审批'),
    });
    await fx.grantMenus(approver.id, ['flow-center']);
    const formMenu = await fx.createFormMenu(form.id, '请假申请');
    const submitButton = await fx.defaultButton(formMenu.id, 'submit');
    const applicant = await fx.createUserWithAccess('applicant', {
      menuCodes: ['flow-center'],
      menuIds: [formMenu.id],
      buttonIds: [submitButton.id],
    });

    const draft = await fx.createDraft(
      form.id,
      { reason: '差旅草稿', days: 2 },
      { token: applicant.token, menuId: formMenu.id },
    );
    expect((await draftPage('', applicant.token)).list.map((item) => item.recordId)).toEqual([draft.id]);
    expect((await fx.flowCenterGet('/started', applicant.token)).body.data.list).toEqual([]);

    const submitted = await fx.submit(form.id, draft.id, { token: applicant.token, menuId: formMenu.id });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const instance = submitted.body.data.instance as FlowInstanceBody;
    expect(instance).toMatchObject({ recordId: draft.id, recordTitle: '差旅草稿', status: 'running' });

    // 草稿页签不再显示；我发起的出现该实例
    const afterDrafts = await draftPage('', applicant.token);
    expect(afterDrafts).toMatchObject({ total: 0, list: [] });
    const started = (await fx.flowCenterGet('/started', applicant.token)).body.data.list as Array<
      Record<string, unknown>
    >;
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      id: instance.id,
      flowName: '请假审批',
      formName: '请假单',
      recordId: draft.id,
      recordTitle: '差旅草稿',
      status: 'running',
      currentNodeName: '部门审批',
    });
  });

  test('草稿菜单上下文：优先表单菜单；无表单菜单时按指向该表单的视图菜单及其按钮权限解析，无可用菜单为 null', async () => {
    const approver = await fx.createUser('approver1');
    const formA = await fx.createForm('视图草稿单A');
    const formB = await fx.createForm('视图草稿单B');
    await fx.createFlow({
      name: '视图草稿审批',
      formId: formA.id,
      definition: singleApprovalDefinition([approver.id]),
    });
    const viewA = await fx.post('/api/views', { name: '草稿视图A', formId: formA.id });
    expect(viewA.status, JSON.stringify(viewA.body)).toBe(200);
    const viewB = await fx.post('/api/views', { name: '草稿视图B', formId: formB.id });
    expect(viewB.status, JSON.stringify(viewB.body)).toBe(200);
    const catalog = (await fx.get('/api/buttons/catalog')).body.data as {
      buttons: Array<{ id: number; code: string }>;
    };
    const builtinId = (code: string): number => {
      const button = catalog.buttons.find((item) => item.code === code);
      if (!button) throw new Error(`builtin button not found: ${code}`);
      return button.id;
    };
    const createViewMenu = async (name: string, viewId: number, sort: number): Promise<number> => {
      const res = await fx.post('/api/menus', {
        name,
        icon: '📋',
        sort,
        contentType: 'view',
        target: viewId,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const menuId = (res.body.data as { id: number }).id;
      // 旧菜单按钮配置（历史数据只读兼容）：新增/编辑/提交
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: builtinId('action:add'),
        visible: true,
        sort: 1,
      });
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: builtinId('action:edit'),
        visible: true,
        sort: 2,
      });
      await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: builtinId('action:submit'),
        visible: true,
        sort: 3,
      });
      return menuId;
    };
    // 视图菜单 B 排序更靠前但指向其它表单，解析时不应误选
    const viewMenuA = await createViewMenu('草稿视图菜单A', (viewA.body.data as { id: number }).id, 220);
    const viewMenuB = await createViewMenu('草稿视图菜单B', (viewB.body.data as { id: number }).id, 210);
    const configsOf = async (menuId: number): Promise<Array<{ id: number; buttonId: number }>> => {
      return queryRows<{ id: number; buttonId: number }>(
        `SELECT id, button_id AS buttonId FROM sys_menu_button
         WHERE owner_type = 'menu' AND owner_id = ? ORDER BY sort, id`,
        [menuId],
      );
    };
    const configIdOf = (configs: Array<{ id: number; buttonId: number }>, code: string): number => {
      const config = configs.find((item) => item.buttonId === builtinId(code));
      if (!config) throw new Error(`menu button config not found: ${code}`);
      return config.id;
    };
    const menus = (await fx.get('/api/menus?pageSize=100')).body.data.list as Array<{
      id: number;
      code: string | null;
    }>;
    const flowCenterMenuId = menus.find((menu) => menu.code === 'flow-center')!.id;
    const configsA = await configsOf(viewMenuA);
    const configsB = await configsOf(viewMenuB);

    // 1) 仅视图菜单 + 新增/编辑/提交按钮权限：返回指向草稿表单的视图菜单；续写草稿与提交审批均成功
    const role = await fx.createRole('view-draft-role', {
      menuIds: [flowCenterMenuId, viewMenuA, viewMenuB],
      buttonConfigIds: [
        configIdOf(configsA, 'action:add'),
        configIdOf(configsA, 'action:edit'),
        configIdOf(configsA, 'action:submit'),
        configIdOf(configsB, 'action:edit'),
        configIdOf(configsB, 'action:submit'),
      ],
    });
    await fx.createUser('viewdraft', [role.id]);
    const applicantToken = await fx.login('viewdraft');
    const draft = await fx.createDraft(
      formA.id,
      { reason: '视图入口草稿' },
      { token: applicantToken, menuId: viewMenuA },
    );
    const page = await draftPage('', applicantToken);
    expect(page.list).toHaveLength(1);
    expect(page.list[0]).toMatchObject({
      formId: formA.id,
      recordId: draft.id,
      permissionMenuId: viewMenuA,
      submitMenuId: viewMenuA,
    });
    const updated = await fx.updateRecord(
      formA.id,
      draft.id,
      { reason: '视图入口草稿续写' },
      { token: applicantToken, menuId: page.list[0].permissionMenuId! },
    );
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const submitted = await fx.submit(formA.id, draft.id, {
      token: applicantToken,
      menuId: page.list[0].submitMenuId!,
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect((await draftPage('', applicantToken)).list).toEqual([]);

    // 2) 视图菜单仅授予新增/编辑（无 submit 按钮权限）：permissionMenuId 为视图菜单，submitMenuId 为 null
    const editOnlyRole = await fx.createRole('view-edit-role', {
      menuIds: [flowCenterMenuId, viewMenuA],
      buttonConfigIds: [configIdOf(configsA, 'action:add'), configIdOf(configsA, 'action:edit')],
    });
    await fx.createUser('vieweditor', [editOnlyRole.id]);
    const editorToken = await fx.login('vieweditor');
    const editDraft = await fx.createDraft(
      formA.id,
      { reason: '仅编辑草稿' },
      { token: editorToken, menuId: viewMenuA },
    );
    const editorPage = await draftPage('', editorToken);
    expect(editorPage.list).toHaveLength(1);
    expect(editorPage.list[0]).toMatchObject({
      recordId: editDraft.id,
      permissionMenuId: viewMenuA,
      submitMenuId: null,
    });
    const editorSave = await fx.updateRecord(
      formA.id,
      editDraft.id,
      { reason: '仅编辑草稿续写' },
      { token: editorToken, menuId: editorPage.list[0].permissionMenuId! },
    );
    expect(editorSave.status, JSON.stringify(editorSave.body)).toBe(200);
    // 无 submit 按钮权限时提交被拒 403（不绕过服务端校验）
    const editorSubmit = await fx.submit(formA.id, editDraft.id, { token: editorToken, menuId: viewMenuA });
    expect(editorSubmit.status).toBe(403);

    // 3) 用户没有任何指向该表单的可用菜单：两字段均为 null（历史草稿仍可见，保存/提交按权限自然拒绝 403）
    const noMenuRole = await fx.createRole('view-nomenu-role', { menuIds: [flowCenterMenuId] });
    const noMenuUser = await fx.createUser('viewnomenu', [noMenuRole.id]);
    const noMenuToken = await fx.login('viewnomenu');
    const formDetail = (await fx.get(`/api/forms/${formA.id}`)).body.data as { tableName: string };
    await executeSql(
      `INSERT INTO \`${formDetail.tableName}\` (reason, created_by, created_at, updated_at, is_deleted) ` +
        "VALUES ('无菜单草稿', ?, NOW(), NOW(), 0)",
      [noMenuUser.id],
    );
    const noMenuPage = await draftPage('', noMenuToken);
    expect(noMenuPage.list).toHaveLength(1);
    expect(noMenuPage.list[0]).toMatchObject({
      recordTitle: '无菜单草稿',
      permissionMenuId: null,
      submitMenuId: null,
    });
    const noMenuSave = await fx.updateRecord(
      formA.id,
      noMenuPage.list[0].recordId,
      { reason: '无权保存' },
      { token: noMenuToken },
    );
    expect(noMenuSave.status).toBe(403);
    const noMenuSubmit = await fx.submit(formA.id, noMenuPage.list[0].recordId, { token: noMenuToken });
    expect(noMenuSubmit.status).toBe(403);
  });
});
