import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import {
  flowFixtures,
  resetFlowFixtures,
  type FlowDefinitionBody,
  type FlowItemBody,
  type FormItemBody,
} from './fixtures.ts';

interface SortPageBody<T = Record<string, any>> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** v3 单审批节点流程 + 同意出线抄送：开始 → 审批(approverId) →（同意出线抄送 ccUserId）→ 结束 */
function approvalWithCcDefinition(approverId: number, nodeName: string, ccUserId: number): FlowDefinitionBody {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: nodeName,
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

describe('工作台五页签列排序：默认 createdAt 倒序、白名单字段排序、非法字段/方向 400（Seam A）', () => {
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

  async function pageOf<T = Record<string, any>>(path: string, token: string): Promise<SortPageBody<T>> {
    const res = await fx.flowCenterGet(path, token);
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
    return res.body.data as SortPageBody<T>;
  }

  async function titlesOf(path: string, token: string): Promise<string[]> {
    const page = await pageOf(path, token);
    return page.list.map((item) => String(item.recordTitle));
  }

  async function submitRecord(formId: number, title: string): Promise<{ recordId: number; instanceId: number }> {
    const record = await fx.createRecord(formId, { reason: title, days: 1 });
    const submitted = await fx.submit(formId, record.id);
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    return { recordId: record.id, instanceId: (submitted.body.data.instance as { id: number }).id };
  }

  async function taskIdByTitle(token: string, title: string): Promise<number> {
    const page = await pageOf('/todo?pageSize=100', token);
    const task = page.list.find((item) => item.recordTitle === title);
    expect(task, `todo task of "${title}"`).toBeTruthy();
    return Number(task!.taskId);
  }

  test('默认 createdAt 倒序（最新在前）；待办/已办/我发起的/抄送我的/草稿白名单字段升序/降序排序生效', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser1', { menuCodes: ['flow-center'] });
    const formA = await fx.createForm('Alpha单');
    const formB = await fx.createForm('Beta单');
    await fx.createFlow({
      name: 'Alpha审批',
      formId: formA.id,
      definition: approvalWithCcDefinition(approver.id, 'Alpha节点', ccUser.id),
    });
    await fx.createFlow({
      name: 'Beta审批',
      formId: formB.id,
      definition: approvalWithCcDefinition(approver.id, 'Beta节点', ccUser.id),
    });

    // 创建顺序：r1(Alpha单 / Charlie) → r2(Beta单 / Alpha) → r3(Alpha单 / Bravo)
    await submitRecord(formA.id, 'Charlie');
    await submitRecord(formB.id, 'Alpha');
    await submitRecord(formA.id, 'Bravo');
    // 草稿（同一表单内创建顺序 d1 → d2 → d3）
    await fx.createDraft(formA.id, { reason: 'Alpha草稿' });
    await fx.createDraft(formA.id, { reason: 'Bravo草稿' });
    await fx.createDraft(formA.id, { reason: 'Charlie草稿' });

    // ---------- 我的待办（approver） ----------
    // 默认按任务创建时间倒序（最新在前）；显式默认参数等价
    expect(await titlesOf('/todo', approver.token)).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(await titlesOf('/todo?sortField=createdAt&sortOrder=desc', approver.token)).toEqual([
      'Bravo',
      'Alpha',
      'Charlie',
    ]);
    // 业务记录标题（recordTitle）
    expect(await titlesOf('/todo?sortField=recordTitle&sortOrder=asc', approver.token)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ]);
    expect(await titlesOf('/todo?sortField=recordTitle&sortOrder=desc', approver.token)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    // 流程名称：Alpha审批(r1,r3 按 taskId 同向兜底) → Beta审批(r2)
    expect(await titlesOf('/todo?sortField=flowName&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    expect(await titlesOf('/todo?sortField=flowName&sortOrder=desc', approver.token)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ]);
    // 当前节点 / 表单名 / 系统字段 taskId
    expect(await titlesOf('/todo?sortField=nodeName&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    expect(await titlesOf('/todo?sortField=formName&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    expect(await titlesOf('/todo?sortField=taskId&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    // 发起时间：创建顺序单调递增；同秒按 taskId 同向兜底
    expect(await titlesOf('/todo?sortField=startedAt&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/todo?sortField=startedAt&sortOrder=desc', approver.token)).toEqual([
      'Bravo',
      'Alpha',
      'Charlie',
    ]);
    // 发起人（同一人 admin，按 taskId 同向兜底）
    expect(await titlesOf('/todo?sortField=initiatorName&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);

    // ---------- 我发起的（admin 为发起人） ----------
    expect(await titlesOf('/started', adminToken)).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(await titlesOf('/started?sortField=recordTitle&sortOrder=asc', adminToken)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ]);
    expect(await titlesOf('/started?sortField=flowName&sortOrder=asc', adminToken)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    expect(await titlesOf('/started?sortField=startedAt&sortOrder=asc', adminToken)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/started?sortField=startedAt&sortOrder=desc', adminToken)).toEqual([
      'Bravo',
      'Alpha',
      'Charlie',
    ]);
    expect(await titlesOf('/started?sortField=status&sortOrder=asc', adminToken)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/started?sortField=currentNodeName&sortOrder=asc', adminToken)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);

    // ---------- 我的已办：按创建顺序审批（r1 → r2 → r3），审批备注 z1/z2/z3 ----------
    const taskOfCharlie = await taskIdByTitle(approver.token, 'Charlie');
    const taskOfAlpha = await taskIdByTitle(approver.token, 'Alpha');
    const taskOfBravo = await taskIdByTitle(approver.token, 'Bravo');
    expect((await fx.approve(taskOfCharlie, { token: approver.token, comment: 'z1' })).status).toBe(200);
    expect((await fx.approve(taskOfAlpha, { token: approver.token, comment: 'z2' })).status).toBe(200);
    expect((await fx.approve(taskOfBravo, { token: approver.token, comment: 'z3' })).status).toBe(200);

    // 已办默认按任务创建时间倒序（最新在前）
    expect(await titlesOf('/done', approver.token)).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(await titlesOf('/done?sortField=recordTitle&sortOrder=asc', approver.token)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ]);
    expect(await titlesOf('/done?sortField=flowName&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    expect(await titlesOf('/done?sortField=nodeName&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Bravo',
      'Alpha',
    ]);
    expect(await titlesOf('/done?sortField=completedAt&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/done?sortField=completedAt&sortOrder=desc', approver.token)).toEqual([
      'Bravo',
      'Alpha',
      'Charlie',
    ]);
    expect(await titlesOf('/done?sortField=comment&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/done?sortField=comment&sortOrder=desc', approver.token)).toEqual([
      'Bravo',
      'Alpha',
      'Charlie',
    ]);
    expect(await titlesOf('/done?sortField=action&sortOrder=asc', approver.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/done?sortField=taskId&sortOrder=desc', approver.token)).toEqual([
      'Bravo',
      'Alpha',
      'Charlie',
    ]);

    // ---------- 抄送我的（ccUser）：同意时沿出线生成 3 条抄送记录 ----------
    expect(await titlesOf('/cc', ccUser.token)).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(await titlesOf('/cc?sortField=recordTitle&sortOrder=asc', ccUser.token)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ]);
    expect(await titlesOf('/cc?sortField=flowName&sortOrder=asc', ccUser.token)).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(await titlesOf('/cc?sortField=nodeName&sortOrder=asc', ccUser.token)).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(await titlesOf('/cc?sortField=createdAt&sortOrder=asc', ccUser.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);
    expect(await titlesOf('/cc?sortField=initiatorName&sortOrder=asc', ccUser.token)).toEqual([
      'Charlie',
      'Alpha',
      'Bravo',
    ]);

    // ---------- 草稿（admin，同一表单内创建顺序靠后在前） ----------
    expect(await titlesOf('/drafts', adminToken)).toEqual(['Charlie草稿', 'Bravo草稿', 'Alpha草稿']);
    expect(await titlesOf('/drafts?sortField=recordTitle&sortOrder=asc', adminToken)).toEqual([
      'Alpha草稿',
      'Bravo草稿',
      'Charlie草稿',
    ]);
    expect(await titlesOf('/drafts?sortField=recordTitle&sortOrder=desc', adminToken)).toEqual([
      'Charlie草稿',
      'Bravo草稿',
      'Alpha草稿',
    ]);
    expect(await titlesOf('/drafts?sortField=formName&sortOrder=asc', adminToken)).toEqual([
      'Alpha草稿',
      'Bravo草稿',
      'Charlie草稿',
    ]);
    expect(await titlesOf('/drafts?sortField=createdAt&sortOrder=asc', adminToken)).toEqual([
      'Alpha草稿',
      'Bravo草稿',
      'Charlie草稿',
    ]);
    expect(await titlesOf('/drafts?sortField=updatedAt&sortOrder=asc', adminToken)).toEqual([
      'Alpha草稿',
      'Bravo草稿',
      'Charlie草稿',
    ]);
    // 追加另一表单草稿后按表单名排序：Alpha单 → Beta单；同表单按记录 id 同向兜底
    await fx.createDraft(formB.id, { reason: 'Delta草稿' });
    expect(await titlesOf('/drafts?sortField=formName&sortOrder=asc', adminToken)).toEqual([
      'Alpha草稿',
      'Bravo草稿',
      'Charlie草稿',
      'Delta草稿',
    ]);
    expect(await titlesOf('/drafts?sortField=formName&sortOrder=desc', adminToken)).toEqual([
      'Delta草稿',
      'Charlie草稿',
      'Bravo草稿',
      'Alpha草稿',
    ]);
  });

  test('状态/处理结果/空值排序：已通过/已驳回/审批中、同意/驳回/转交、空备注与空完成时间按 SQL 语义排序', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const approver2 = await fx.createUserWithAccess('approver2', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser1', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('Mixed单');
    await fx.createFlow({
      name: '混合审批',
      formId: form.id,
      definition: approvalWithCcDefinition(approver.id, '混合节点', ccUser.id),
    });
    await submitRecord(form.id, 'A-record');
    await submitRecord(form.id, 'B-record');
    await submitRecord(form.id, 'C-record');
    await submitRecord(form.id, 'D-record');

    const taskA = await taskIdByTitle(approver.token, 'A-record');
    const taskB = await taskIdByTitle(approver.token, 'B-record');
    const taskC = await taskIdByTitle(approver.token, 'C-record');
    // A 同意（带备注）、B 驳回（无备注，实例 rejected）、C 转交（带备注，实例仍 running）、D 保持待办
    expect((await fx.approve(taskA, { token: approver.token, comment: 'a-note' })).status).toBe(200);
    expect((await fx.reject(taskB, { token: approver.token, comment: null })).status).toBe(200);
    expect(
      (await fx.transfer(taskC, { token: approver.token, targetUserId: approver2.id, comment: 'c-note' })).status,
    ).toBe(200);

    // 我的待办：转交后原审批人只剩 D 待办
    expect(await titlesOf('/todo', approver.token)).toEqual(['D-record']);

    // 我的已办：处理结果 action 升序（approve < reject < transfer）与降序
    expect(await titlesOf('/done?sortField=action&sortOrder=asc', approver.token)).toEqual([
      'A-record',
      'B-record',
      'C-record',
    ]);
    expect(await titlesOf('/done?sortField=action&sortOrder=desc', approver.token)).toEqual([
      'C-record',
      'B-record',
      'A-record',
    ]);
    // 审批备注：空值最低（升序在前 / 降序在后）
    expect(await titlesOf('/done?sortField=comment&sortOrder=asc', approver.token)).toEqual([
      'B-record',
      'A-record',
      'C-record',
    ]);
    expect(await titlesOf('/done?sortField=comment&sortOrder=desc', approver.token)).toEqual([
      'C-record',
      'A-record',
      'B-record',
    ]);
    // 处理时间：创建顺序单调递增；同秒按 taskId 同向兜底
    expect(await titlesOf('/done?sortField=completedAt&sortOrder=asc', approver.token)).toEqual([
      'A-record',
      'B-record',
      'C-record',
    ]);
    expect(await titlesOf('/done?sortField=completedAt&sortOrder=desc', approver.token)).toEqual([
      'C-record',
      'B-record',
      'A-record',
    ]);

    // 我发起的：状态 approved < rejected < running（同状态 running 按实例 id 同向兜底）
    expect(await titlesOf('/started?sortField=status&sortOrder=asc', adminToken)).toEqual([
      'A-record',
      'B-record',
      'C-record',
      'D-record',
    ]);
    expect(await titlesOf('/started?sortField=status&sortOrder=desc', adminToken)).toEqual([
      'D-record',
      'C-record',
      'B-record',
      'A-record',
    ]);
    // 当前节点：已完成实例为 null（最低），running 为节点名
    expect(await titlesOf('/started?sortField=currentNodeName&sortOrder=asc', adminToken)).toEqual([
      'A-record',
      'B-record',
      'C-record',
      'D-record',
    ]);
    expect(await titlesOf('/started?sortField=currentNodeName&sortOrder=desc', adminToken)).toEqual([
      'D-record',
      'C-record',
      'B-record',
      'A-record',
    ]);
    // 完成时间：null 最低（升序在前 / 降序在后，与 SQL NULL 排序语义一致）
    expect(await titlesOf('/started?sortField=finishedAt&sortOrder=asc', adminToken)).toEqual([
      'C-record',
      'D-record',
      'A-record',
      'B-record',
    ]);
    expect(await titlesOf('/started?sortField=finishedAt&sortOrder=desc', adminToken)).toEqual([
      'B-record',
      'A-record',
      'D-record',
      'C-record',
    ]);
    // 系统字段 id
    expect(await titlesOf('/started?sortField=id&sortOrder=asc', adminToken)).toEqual([
      'A-record',
      'B-record',
      'C-record',
      'D-record',
    ]);
  });

  test('服务端分页排序：默认最新在前、跨页显式排序、关键字/分页/总数叠加不变', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const form = await fx.createForm('Paged单');
    await fx.createFlow({
      name: '分页审批',
      formId: form.id,
      definition: approvalWithCcDefinition(approver.id, '分页节点', approver.id),
    });
    const titles = Array.from({ length: 12 }, (_, index) => `Batch-${String(index + 1).padStart(2, '0')}`);
    for (const title of titles) {
      await submitRecord(form.id, title);
    }

    // 默认 createdAt 倒序：第 1 页为最新 10 条 Batch-12..Batch-03，第 2 页为 Batch-02、Batch-01
    const defaultFirst = await pageOf('/todo', approver.token);
    expect(defaultFirst).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(defaultFirst.list.map((item) => item.recordTitle)).toEqual([...titles.slice(2)].reverse());
    const defaultSecond = await pageOf('/todo?page=2&pageSize=10', approver.token);
    expect(defaultSecond).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(defaultSecond.list.map((item) => item.recordTitle)).toEqual(titles.slice(0, 2).reverse());

    // 显式按标题升序作用于整个分页数据集（跨页）：
    const ascFirst = await pageOf('/todo?sortField=recordTitle&sortOrder=asc&page=1&pageSize=10', approver.token);
    expect(ascFirst).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(ascFirst.list.map((item) => item.recordTitle)).toEqual(titles.slice(0, 10));
    const ascSecond = await pageOf('/todo?sortField=recordTitle&sortOrder=asc&page=2&pageSize=10', approver.token);
    expect(ascSecond).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(ascSecond.list.map((item) => item.recordTitle)).toEqual(titles.slice(10));

    // 降序跨页
    const descFirst = await pageOf('/todo?sortField=recordTitle&sortOrder=desc&page=1&pageSize=10', approver.token);
    expect(descFirst.list.map((item) => item.recordTitle)).toEqual([...titles].reverse().slice(0, 10));
    const descSecond = await pageOf('/todo?sortField=recordTitle&sortOrder=desc&page=2&pageSize=10', approver.token);
    expect(descSecond.list.map((item) => item.recordTitle)).toEqual([...titles].reverse().slice(10));

    // pageSize=20 一次返回全部 12 条（默认最新在前）
    const all = await pageOf('/todo?page=1&pageSize=20', approver.token);
    expect(all).toMatchObject({ total: 12, page: 1, pageSize: 20 });
    expect(all.list.map((item) => item.recordTitle)).toEqual([...titles].reverse());

    // 关键字 + 排序叠加：Batch-1 命中 Batch-10/11/12，total 为过滤后总数
    const filteredAsc = await pageOf(
      `/todo?keyword=Batch-1&sortField=recordTitle&sortOrder=asc&page=1&pageSize=10`,
      approver.token,
    );
    expect(filteredAsc).toMatchObject({ total: 3, page: 1, pageSize: 10 });
    expect(filteredAsc.list.map((item) => item.recordTitle)).toEqual(['Batch-10', 'Batch-11', 'Batch-12']);
    const filteredDesc = await pageOf(
      `/todo?keyword=Batch-1&sortField=recordTitle&sortOrder=desc&page=1&pageSize=10`,
      approver.token,
    );
    expect(filteredDesc.list.map((item) => item.recordTitle)).toEqual(['Batch-12', 'Batch-11', 'Batch-10']);

    // 排序不影响非法分页参数校验（仍 400）
    expect((await fx.flowCenterGet('/todo?sortField=recordTitle&sortOrder=asc&page=0', approver.token)).status).toBe(
      400,
    );
    expect(
      (await fx.flowCenterGet('/todo?sortField=recordTitle&sortOrder=asc&pageSize=15', approver.token)).status,
    ).toBe(400);
  });

  test('非法排序字段（不存在/非本页签列/表单字段/SQL 片段）与非法方向返回 400；仅传字段或方向按默认补齐', async () => {
    const approver = await fx.createUserWithAccess('approver1', { menuCodes: ['flow-center'] });
    const ccUser = await fx.createUserWithAccess('ccuser1', { menuCodes: ['flow-center'] });
    const form: FormItemBody = await fx.createForm('校验单');
    const flow: FlowItemBody = await fx.createFlow({
      name: '校验审批',
      formId: form.id,
      definition: approvalWithCcDefinition(approver.id, '校验节点', ccUser.id),
    });
    expect(flow.name).toBe('校验审批');
    await submitRecord(form.id, 'First');
    await submitRecord(form.id, 'Second');
    await submitRecord(form.id, 'Third');
    const taskId = await taskIdByTitle(approver.token, 'Second');
    expect((await fx.approve(taskId, { token: approver.token, comment: 'ok' })).status).toBe(200);
    await fx.createDraft(form.id, { reason: '校验草稿' });

    interface BadCase {
      path: string;
      token: string;
      query: string;
      message: string;
    }
    const badCases: BadCase[] = [
      // 我的待办
      {
        path: '/todo',
        token: approver.token,
        query: '?sortField=ghost&sortOrder=asc',
        message: '不支持的排序字段「ghost」',
      },
      {
        path: '/todo',
        token: approver.token,
        query: '?sortField=status&sortOrder=asc',
        message: '不支持的排序字段「status」',
      },
      {
        path: '/todo',
        token: approver.token,
        query: '?sortField=reason&sortOrder=asc',
        message: '不支持的排序字段「reason」',
      },
      {
        path: '/todo',
        token: approver.token,
        query: `?sortField=${encodeURIComponent("x' OR 1=1 --")}&sortOrder=asc`,
        message: '不支持的排序字段',
      },
      {
        path: '/todo',
        token: approver.token,
        query: '?sortField=recordTitle&sortOrder=ASC',
        message: '不支持的排序方向',
      },
      {
        path: '/todo',
        token: approver.token,
        query: '?sortField=recordTitle&sortOrder=ascending',
        message: '不支持的排序方向',
      },
      {
        path: '/todo',
        token: approver.token,
        query: '?sortField=recordTitle&sortOrder=up',
        message: '不支持的排序方向',
      },
      // 我的已办
      {
        path: '/done',
        token: approver.token,
        query: '?sortField=ghost&sortOrder=asc',
        message: '不支持的排序字段「ghost」',
      },
      {
        path: '/done',
        token: approver.token,
        query: '?sortField=recordTitle&sortOrder=DESC',
        message: '不支持的排序方向',
      },
      // 我发起的
      {
        path: '/started',
        token: adminToken,
        query: '?sortField=ghost&sortOrder=asc',
        message: '不支持的排序字段「ghost」',
      },
      {
        path: '/started',
        token: adminToken,
        query: '?sortField=id&sortOrder=down',
        message: '不支持的排序方向',
      },
      // 抄送我的
      {
        path: '/cc',
        token: ccUser.token,
        query: '?sortField=ghost&sortOrder=asc',
        message: '不支持的排序字段「ghost」',
      },
      {
        path: '/cc',
        token: ccUser.token,
        query: '?sortField=createdAt&sortOrder=+1',
        message: '不支持的排序方向',
      },
      // 草稿
      {
        path: '/drafts',
        token: adminToken,
        query: '?sortField=ghost&sortOrder=asc',
        message: '不支持的排序字段「ghost」',
      },
      {
        path: '/drafts',
        token: adminToken,
        query: '?sortField=updatedAt&sortOrder=descend',
        message: '不支持的排序方向',
      },
    ];
    for (const item of badCases) {
      const res = await fx.flowCenterGet(`${item.path}${item.query}`, item.token);
      expect(res.status, `${item.path}${item.query}`).toBe(400);
      expect(res.body.code, `${item.path}${item.query}`).toBe(400);
      expect(res.body.message, `${item.path}${item.query}`).toContain(item.message);
    }
    // 原型链键（Object.prototype 属性）不是合法排序字段：五页签一律 400，不得命中原型链属性或 500
    const prototypeFieldPages: Array<{ path: string; token: string }> = [
      { path: '/todo', token: approver.token },
      { path: '/done', token: approver.token },
      { path: '/started', token: adminToken },
      { path: '/cc', token: ccUser.token },
      { path: '/drafts', token: adminToken },
    ];
    for (const field of ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      for (const page of prototypeFieldPages) {
        const res = await fx.flowCenterGet(`${page.path}?sortField=${field}&sortOrder=asc`, page.token);
        expect(res.status, `${page.path} sortField=${field}`).toBe(400);
        expect(res.body, `${page.path} sortField=${field}`).toEqual({
          code: 400,
          message: `不支持的排序字段「${field}」`,
          data: null,
        });
      }
    }
    // 空列表同样先做白名单校验：approver 没有发起过实例
    const emptyStarted = await fx.flowCenterGet('/started?sortField=ghost&sortOrder=asc', approver.token);
    expect(emptyStarted.status).toBe(400);

    // 空串参数视为未传（默认 createdAt 倒序；Second 已同意，待办剩 Third、First）
    const blank = await fx.flowCenterGet('/todo?sortField=&sortOrder=', approver.token);
    expect(blank.status).toBe(200);
    expect((blank.body.data.list as Array<{ recordTitle: string }>).map((item) => item.recordTitle)).toEqual([
      'Third',
      'First',
    ]);
    // 仅传方向：字段取默认 createdAt，方向按传入值（First 创建在先）
    const onlyOrder = await fx.flowCenterGet('/todo?sortOrder=asc', approver.token);
    expect(onlyOrder.status, JSON.stringify(onlyOrder.body)).toBe(200);
    expect((onlyOrder.body.data.list as Array<{ recordTitle: string }>).map((item) => item.recordTitle)).toEqual([
      'First',
      'Third',
    ]);
    // 仅传字段：方向取默认 desc
    const onlyField = await fx.flowCenterGet('/todo?sortField=recordTitle', approver.token);
    expect(onlyField.status).toBe(200);
    expect((onlyField.body.data.list as Array<{ recordTitle: string }>).map((item) => item.recordTitle)).toEqual([
      'Third',
      'First',
    ]);
  });
});
