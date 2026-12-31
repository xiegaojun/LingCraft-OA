import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  buttonDefinitionByCode,
  apiPost,
  apiPut,
  cleanupTestData,
  createApprovalFlowFixture,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openWindowByIcon,
  pickPageSize,
  resizeTableColumn,
  tableColumnWidth,
  windowFor,
} from '../helpers';

/** 工作台用例后清理测试数据：用户 → 角色 → 菜单 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, flows: true, forms: true });
});

interface DraftItemBody {
  recordId: number;
  formId: number;
  formName: string;
  recordTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
}

interface DraftPageBody {
  list: DraftItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface RecordBody {
  id: number;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

/** 直接经 API 创建一条草稿（?draft=1；admin 无需 X-Menu-Id，普通用户需 menuId） */
async function createDraftApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  data: Record<string, unknown>,
  menuId?: number,
): Promise<RecordBody> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (menuId !== undefined) headers['X-Menu-Id'] = String(menuId);
  const res = await request.post(`/api/forms/${formId}/records?draft=1`, { headers, data });
  expect(res.ok(), `POST /api/forms/${formId}/records?draft=1`).toBeTruthy();
  return (await res.json()).data as RecordBody;
}

/** 以指定用户提交审批（新建记录并提交，X-Menu-Id 为表单菜单 id） */
async function submitRecordApi(
  request: APIRequestContext,
  token: string,
  formId: number,
  menuId: number,
  data: Record<string, unknown>,
): Promise<{ recordId: number; instanceId: number }> {
  const headers = { Authorization: `Bearer ${token}`, 'X-Menu-Id': String(menuId) };
  const record = (await (await request.post(`/api/forms/${formId}/records`, { headers, data })).json()) as {
    code: number;
    data: { id: number };
  };
  expect(record.code).toBe(0);
  const res = await request.post('/api/flows/submit', {
    headers,
    data: { formId, recordId: record.data.id },
  });
  expect(res.ok(), `POST /api/flows/submit (form ${formId})`).toBeTruthy();
  const submitted = (await res.json()).data as { instance: { id: number } };
  return { recordId: record.data.id, instanceId: submitted.instance.id };
}

async function draftPageOf(request: APIRequestContext, token: string, query = ''): Promise<DraftPageBody> {
  return (await apiGet(request, token, `/api/flow-center/drafts${query}`)) as DraftPageBody;
}

/** 顶部搜索框输入元素（兼容 data-testid 落在 input 本身或外层容器两种渲染） */
async function searchInput(win: Locator): Promise<Locator> {
  const trigger = win.getByTestId('flow-center-search');
  const tag = await trigger.evaluate((el) => el.tagName.toLowerCase());
  return tag === 'input' ? trigger : trigger.locator('input').first();
}

/** 在搜索框输入关键字并按回车（立即查询当前页签） */
async function searchKeyword(win: Locator, keyword: string): Promise<void> {
  const input = await searchInput(win);
  await input.fill(keyword);
  await input.press('Enter');
}

/** 打开工作台窗口并最大化（等待页面就绪） */
async function openWorkbench(page: Page): Promise<Locator> {
  const win = await openWindowByIcon(page, 'flow-center');
  await win.getByTestId('window-maximize').click();
  await expect(win.getByTestId('flow-center-view')).toBeVisible();
  return win;
}

test.describe('工作台（#38）：改名、草稿页签与页签内搜索（Seam B）', () => {
  test('内置菜单显示为「工作台」，code/权限/接口不变；窗口含五个页签且草稿空态提示', async ({ page, request }) => {
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    // 菜单接口：code 仍为 flow-center，名称为「工作台」
    const myMenus = (await apiGet(request, token, '/api/menus/mine')) as Array<{
      id: number;
      name: string;
      code: string | null;
    }>;
    expect(myMenus.find((menu) => menu.id === flowCenterMenuId)).toMatchObject({ name: '工作台', code: 'flow-center' });

    await createUserWithPermissions(request, token, {
      username: 'wb_member',
      name: '工作台成员',
      password: 'wb_member-pass',
      roleName: 'wb-member-role',
      menuIds: [flowCenterMenuId],
    });

    await loginAs(page, 'wb_member', 'wb_member-pass');
    // 桌面图标名为「工作台」
    await expect(page.getByTestId('desktop-icon-flow-center').getByTestId('desktop-icon-label')).toHaveText('工作台');

    const win = await openWorkbench(page);
    await expect(win.getByTestId('window-titlebar')).toContainText('工作台');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
    await expect(win.getByTestId('flow-tab-done')).toContainText('我的已办（0）');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（0）');
    await expect(win.getByTestId('flow-tab-cc')).toContainText('抄送我的（0）');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（0）');

    // 草稿页签空态提示；接口兼容（flow-center 权限可访问草稿接口）
    await win.getByTestId('flow-tab-drafts').click();
    await expect(win.getByTestId('flow-drafts-table')).toBeVisible();
    await expect(win.getByTestId('flow-drafts-table')).toContainText('暂无草稿');
    expect(await draftPageOf(request, await loginToken(request, 'wb_member', 'wb_member-pass'))).toMatchObject({
      list: [],
      total: 0,
    });
  });

  test('表单保存草稿 → 工作台草稿页签可见 → 标签页打开继续保存/提交审批 → 草稿消失并进入我发起的', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const approver = await createUserWithPermissions(request, token, {
      username: 'wb_approver',
      name: '草稿审批人',
      password: 'wb_approver-pass',
      roleName: 'wb-approver-role',
      menuIds: [flowCenterMenuId],
    });
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '工作台草稿单',
      tableName: 'e2e_wb_draft',
      flowName: '草稿审批',
      nodeName: '主管审批',
      approverIds: [approver.id],
      draftEnabled: true,
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'note', label: '备注', type: 'input' },
      ],
    });
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '草稿申请单',
      icon: '📝',
      sort: 240,
      contentType: 'form',
      target: fixture.formId,
    })) as { id: number };
    const submitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${formMenu.id}:submit`,
    );
    const applicant = await createUserWithPermissions(request, token, {
      username: 'wb_applicant',
      name: '草稿申请人',
      password: 'wb_applicant-pass',
      roleName: 'wb-applicant-role',
      menuIds: [formMenu.id, flowCenterMenuId],
      buttonIds: [submitButton.id],
    });
    const applicantToken = await loginToken(request, applicant.username, applicant.password);

    // ---------- 1. 申请人：表单运行时保存草稿（不填必填标题也能保存） ----------
    await loginAs(page, applicant.username, applicant.password);
    await page.locator(`[data-testid="desktop-icon-menu-${formMenu.id}"]`).dblclick();
    const formWin = windowFor(page, `menu-${formMenu.id}`);
    await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
    await formWin.getByTestId('runtime-field-note').fill('草稿备注');
    await formWin.getByTestId('runtime-submit').click();
    await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await formWin.getByTestId('runtime-record-id').innerText())![1]);
    const savedDraft = (await apiGet(request, token, `/api/forms/${fixture.formId}/records/${recordId}`)) as RecordBody;
    expect(savedDraft).toMatchObject({ flowStatus: 'none', title: null, note: '草稿备注' });
    await formWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 工作台草稿页签：显示该草稿（标题/表单名/创建与更新时间） ----------
    const win = await openWorkbench(page);
    await win.getByTestId('flow-tab-drafts').click();
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(draftsTable).toContainText('草稿备注');
    await expect(draftsTable).toContainText('工作台草稿单');
    await expect(draftsTable.locator('thead')).toContainText('创建时间');
    await expect(draftsTable.locator('thead')).toContainText('更新时间');

    // ---------- 3. 打开编辑：窗口内表单子标签回填草稿；继续保存草稿后子标签关闭并刷新草稿 ----------
    await draftsTable.getByTestId('flow-draft-edit-btn').click();
    const formTab = win.getByTestId('window-tab');
    await expect(formTab).toHaveCount(1);
    await expect(formTab).toHaveAttribute('data-tab-kind', 'form');
    await expect(formTab).toContainText('编辑：工作台草稿单');
    await expect(win.getByTestId('form-runtime-view')).toBeVisible();
    await expect(win.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(win.getByTestId('runtime-field-note')).toHaveValue('草稿备注');
    await win.getByTestId('runtime-field-title').fill('补全标题');
    await win.getByTestId('runtime-submit').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(draftsTable).toContainText('补全标题');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    const updatedDraft = (await apiGet(
      request,
      token,
      `/api/forms/${fixture.formId}/records/${recordId}`,
    )) as RecordBody;
    expect(updatedDraft).toMatchObject({ flowStatus: 'none', title: '补全标题', note: '草稿备注' });
    expect((await draftPageOf(request, applicantToken)).list.map((item) => item.recordTitle)).toEqual(['补全标题']);

    // ---------- 4. 再次打开编辑并提交审批：子标签关闭、草稿消失、进入「我发起的」 ----------
    await draftsTable.getByTestId('flow-draft-edit-btn').click();
    await expect(win.getByTestId('form-runtime-view')).toBeVisible();
    await expect(win.getByTestId('runtime-field-title')).toHaveValue('补全标题');
    await expect(win.getByTestId('runtime-submit-approval')).toBeVisible();
    await win.getByTestId('runtime-submit-approval').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（0）');
    await expect(draftsTable).toContainText('暂无草稿');
    expect(await draftPageOf(request, applicantToken)).toMatchObject({ list: [], total: 0 });

    await win.getByTestId('flow-tab-started').click();
    const startedTable = win.getByTestId('flow-started-table');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（1）');
    await expect(startedTable).toContainText('草稿审批');
    await expect(startedTable).toContainText('工作台草稿单 / 补全标题');
    await expect(startedTable.getByTestId('flow-started-status')).toHaveText('审批中');
    const started = (await apiGet(request, applicantToken, '/api/flow-center/started')) as {
      list: Array<{ recordId: number; recordTitle: string; status: string }>;
    };
    expect(started.list).toHaveLength(1);
    expect(started.list[0]).toMatchObject({ recordId, recordTitle: '补全标题', status: 'running' });
    // 审批人的待办出现该记录
    const approverToken = await loginToken(request, approver.username, approver.password);
    const approverTodo = (await apiGet(request, approverToken, '/api/flow-center/todo')) as {
      list: Array<{ recordTitle: string; nodeName: string }>;
    };
    expect(approverTodo.list.some((item) => item.recordTitle === '补全标题')).toBe(true);
  });

  test('非管理员仅凭表单菜单保存的草稿：工作台打开可继续保存草稿并提交审批（菜单上下文由后端解析）', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const approver = await createUserWithPermissions(request, token, {
      username: 'wb_view_approver',
      name: '视图草稿审批人',
      password: 'wb_view_approver-pass',
      roleName: 'wb-view-approver-role',
      menuIds: [flowCenterMenuId],
    });
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '视图草稿单',
      tableName: 'e2e_wb_view_draft',
      flowName: '视图草稿审批',
      nodeName: '主管审批',
      approverIds: [approver.id],
      draftEnabled: true,
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'note', label: '备注', type: 'input' },
      ],
    });
    // 表单菜单 + v1 兼容默认提交按钮（menu:<menuId>:submit）；申请人只被授予该表单菜单（没有视图菜单）
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '视图草稿菜单',
      icon: '📋',
      sort: 245,
      contentType: 'form',
      target: fixture.formId,
    })) as { id: number };
    const submitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${formMenu.id}:submit`,
    );
    expect(submitButton).toBeTruthy();
    const applicant = await createUserWithPermissions(request, token, {
      username: 'wb_view_applicant',
      name: '视图草稿申请人',
      password: 'wb_view_applicant-pass',
      roleName: 'wb-view-applicant-role',
      menuIds: [formMenu.id, flowCenterMenuId],
      buttonIds: [submitButton.id],
    });
    const applicantToken = await loginToken(request, applicant.username, applicant.password);

    // ---------- 1. 申请人：经表单菜单保存草稿（X-Menu-Id 为表单菜单 id） ----------
    await loginAs(page, applicant.username, applicant.password);
    await page.locator(`[data-testid="desktop-icon-menu-${formMenu.id}"]`).dblclick();
    const formWin = windowFor(page, `menu-${formMenu.id}`);
    await expect(formWin.getByTestId('form-runtime-view')).toBeVisible();
    await formWin.getByTestId('runtime-field-note').fill('视图草稿备注');
    await formWin.getByTestId('runtime-submit').click();
    await expect(formWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const applicantDraftPage = await draftPageOf(request, applicantToken);
    expect(applicantDraftPage.list).toHaveLength(1);
    const recordId = applicantDraftPage.list[0].recordId;
    const savedDraft = (await apiGet(request, token, `/api/forms/${fixture.formId}/records/${recordId}`)) as RecordBody;
    expect(savedDraft).toMatchObject({ flowStatus: 'none', title: null, note: '视图草稿备注' });
    await formWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 工作台草稿页签：打开编辑并继续保存草稿（靠后端解析的表单菜单上下文，不再 403） ----------
    const win = await openWorkbench(page);
    await win.getByTestId('flow-tab-drafts').click();
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(draftsTable).toContainText('视图草稿备注');
    await expect(draftsTable).toContainText('视图草稿单');
    await draftsTable.getByTestId('flow-draft-edit-btn').click();
    const centerFormTab = win.getByTestId('window-tab');
    await expect(centerFormTab).toHaveCount(1);
    await expect(centerFormTab).toHaveAttribute('data-tab-kind', 'form');
    await expect(win.getByTestId('form-runtime-view')).toBeVisible();
    await expect(win.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(win.getByTestId('runtime-field-note')).toHaveValue('视图草稿备注');
    await win.getByTestId('runtime-field-title').fill('视图草稿标题');
    await win.getByTestId('runtime-submit').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(draftsTable).toContainText('视图草稿标题');
    const updatedDraft = (await apiGet(
      request,
      token,
      `/api/forms/${fixture.formId}/records/${recordId}`,
    )) as RecordBody;
    expect(updatedDraft).toMatchObject({ flowStatus: 'none', title: '视图草稿标题', note: '视图草稿备注' });

    // ---------- 3. 再打开并提交审批：表单菜单具备 submit 按钮权限 → 提交成功并进入「我发起的」 ----------
    await draftsTable.getByTestId('flow-draft-edit-btn').click();
    await expect(win.getByTestId('form-runtime-view')).toBeVisible();
    await expect(win.getByTestId('runtime-field-title')).toHaveValue('视图草稿标题');
    await expect(win.getByTestId('runtime-submit-approval')).toBeVisible();
    await win.getByTestId('runtime-submit-approval').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（0）');
    await expect(draftsTable).toContainText('暂无草稿');
    expect(await draftPageOf(request, applicantToken)).toMatchObject({ list: [], total: 0 });
    const started = (await apiGet(request, applicantToken, '/api/flow-center/started')) as {
      list: Array<{ recordId: number; recordTitle: string; status: string }>;
    };
    expect(started.list).toHaveLength(1);
    expect(started.list[0]).toMatchObject({ recordId, recordTitle: '视图草稿标题', status: 'running' });
  });

  test('草稿页签删除：确认后删除本人草稿并从列表与记录接口消失', async ({ page, request }) => {
    const { token, adminId } = await adminSession(request);
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '工作台删除单',
      tableName: 'e2e_wb_delete',
      flowName: '删除单审批',
      approverIds: [adminId],
    });
    const draft1 = await createDraftApi(request, token, fixture.formId, { title: '待删草稿一' });
    const draft2 = await createDraftApi(request, token, fixture.formId, { title: '保留草稿' });
    expect(await draftPageOf(request, token)).toMatchObject({ total: 2, page: 1, pageSize: 10 });

    await loginAsAdmin(page);
    const win = await openWorkbench(page);
    await win.getByTestId('flow-tab-drafts').click();
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（2）');
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(draftsTable).toContainText('待删草稿一');
    await expect(draftsTable).toContainText('保留草稿');
    await expect(win.getByTestId('flow-drafts-pagination')).toBeVisible();

    // 删除「待删草稿一」：二次确认后从列表消失
    await draftsTable
      .locator('.el-table__body tr')
      .filter({ hasText: '待删草稿一' })
      .getByTestId('flow-draft-delete-btn')
      .click();
    const confirmBox = page.locator('.el-message-box');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText('待删草稿一');
    await confirmBox.getByRole('button', { name: '删除' }).click();
    await expect(confirmBox).toBeHidden();
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    await expect(draftsTable).not.toContainText('待删草稿一');
    await expect(draftsTable).toContainText('保留草稿');

    // API 核对：草稿列表只剩保留草稿，被删记录软删（详情 404）
    const remaining = await draftPageOf(request, token);
    expect(remaining.total).toBe(1);
    expect(remaining.list.map((item) => item.recordId)).toEqual([draft2.id]);
    expect(remaining.list[0].recordTitle).toBe('保留草稿');
    const deletedDetail = await request.get(`/api/forms/${fixture.formId}/records/${draft1.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deletedDetail.status()).toBe(404);
  });

  test('顶部搜索作用于当前页签（标题/流程名称/节点名称），切换页签保留搜索词并重新查询', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    // 独立经办人（同时是发起人与审批人），避免其他用例遗留的 admin 数据干扰计数
    const actor = (await apiPost(request, token, '/api/users', {
      username: 'wb_actor',
      name: '工作台经办人',
      password: 'wb_actor-pass',
      roleIds: [],
    })) as { id: number };
    const leave = await createApprovalFlowFixture(request, token, {
      formName: '请假单',
      tableName: 'e2e_wb_leave',
      flowName: '请假审批',
      nodeName: '部门审批',
      approverIds: [actor.id],
    });
    const purchase = await createApprovalFlowFixture(request, token, {
      formName: '采购单',
      tableName: 'e2e_wb_purchase',
      flowName: '采购审批',
      nodeName: '财务审批',
      approverIds: [actor.id],
    });
    const leaveMenu = (await apiPost(request, token, '/api/menus', {
      name: '请假单入口',
      icon: '📝',
      sort: 242,
      contentType: 'form',
      target: leave.formId,
    })) as { id: number };
    const purchaseMenu = (await apiPost(request, token, '/api/menus', {
      name: '采购单入口',
      icon: '📝',
      sort: 243,
      contentType: 'form',
      target: purchase.formId,
    })) as { id: number };
    const leaveSubmitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${leaveMenu.id}:submit`,
    );
    const purchaseSubmitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${purchaseMenu.id}:submit`,
    );
    const actorRole = (await apiPost(request, token, '/api/roles', {
      name: 'wb-actor-role',
      menuIds: [flowCenterMenuId, leaveMenu.id, purchaseMenu.id],
      buttonIds: [leaveSubmitButton.id, purchaseSubmitButton.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${actor.id}`, { roleIds: [actorRole.id] });
    const actorToken = await loginToken(request, 'wb_actor', 'wb_actor-pass');
    await submitRecordApi(request, actorToken, leave.formId, leaveMenu.id, { title: '年假申请' });
    await submitRecordApi(request, actorToken, purchase.formId, purchaseMenu.id, { title: 'MacBook 采购' });
    await createDraftApi(request, actorToken, leave.formId, { title: '请假草稿' }, leaveMenu.id);
    await createDraftApi(request, actorToken, purchase.formId, { title: '采购草稿' }, purchaseMenu.id);

    await loginAs(page, 'wb_actor', 'wb_actor-pass');
    const win = await openWorkbench(page);

    // ---------- 1. 我的待办：按流程名称/节点名称/标题（忽略大小写）过滤 ----------
    const todoTable = win.getByTestId('flow-todo-table');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（2）');
    await expect(todoTable).toContainText('请假审批');
    await expect(todoTable).toContainText('采购审批');
    await searchKeyword(win, '财务审批');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
    await expect(todoTable).toContainText('采购审批');
    await expect(todoTable).toContainText('MacBook 采购');
    await expect(todoTable).not.toContainText('请假审批');
    await searchKeyword(win, '年假');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
    await expect(todoTable).toContainText('请假审批');
    await expect(todoTable).toContainText('年假申请');
    await expect(todoTable).not.toContainText('采购审批');
    await searchKeyword(win, 'macbook');
    await expect(todoTable).toContainText('MacBook 采购');
    await expect(todoTable).not.toContainText('年假申请');

    // ---------- 2. 切换页签保留搜索词并重新查询：我发起的按当前节点名称过滤 ----------
    await win.getByTestId('flow-tab-started').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('macbook');
    const startedTable = win.getByTestId('flow-started-table');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（1）');
    await expect(startedTable).toContainText('采购审批');
    await expect(startedTable).toContainText('MacBook 采购');
    await expect(startedTable).not.toContainText('请假审批');

    // 换成节点名称命中另一条流程
    await searchKeyword(win, '部门审批');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（1）');
    await expect(startedTable).toContainText('请假审批');
    await expect(startedTable).toContainText('年假申请');
    await expect(startedTable).not.toContainText('采购审批');

    // 清空搜索词：我发起的恢复两条；切换到草稿页签后关键字为空、显示全部草稿
    await searchKeyword(win, '');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（2）');
    await expect(startedTable).toContainText('请假审批');
    await expect(startedTable).toContainText('采购审批');

    // ---------- 3. 草稿页签搜索：按标题/表单名过滤；切换页签保留搜索词，切回后仍按搜索词查询 ----------
    await win.getByTestId('flow-tab-drafts').click();
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（2）');
    await expect(draftsTable).toContainText('请假草稿');
    await expect(draftsTable).toContainText('采购草稿');
    await searchKeyword(win, '请假');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    await expect(draftsTable).toContainText('请假草稿');
    await expect(draftsTable).not.toContainText('采购草稿');

    await win.getByTestId('flow-tab-done').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('请假');
    await expect(win.getByTestId('flow-tab-done')).toContainText('我的已办（0）');
    await expect(win.getByTestId('flow-done-table')).toContainText('暂无已办任务');

    await win.getByTestId('flow-tab-drafts').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('请假');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    await expect(draftsTable).toContainText('请假草稿');
    await expect(draftsTable).not.toContainText('采购草稿');
    await searchKeyword(win, '');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（2）');
    await expect(draftsTable).toContainText('请假草稿');
    await expect(draftsTable).toContainText('采购草稿');
  });

  test('顶部搜索/重置按钮：搜索按当前关键词查询当前页签，重置清空关键词并重新加载当前页签', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    // 独立经办人（同时是发起人与审批人），避免其他用例遗留的 admin 数据干扰计数
    const actor = (await apiPost(request, token, '/api/users', {
      username: 'wb_btn_actor',
      name: '按钮经办人',
      password: 'wb_btn_actor-pass',
      roleIds: [],
    })) as { id: number };
    const leave = await createApprovalFlowFixture(request, token, {
      formName: '按钮请假单',
      tableName: 'e2e_wb_btn_leave',
      flowName: '请假审批',
      nodeName: '部门审批',
      approverIds: [actor.id],
    });
    const purchase = await createApprovalFlowFixture(request, token, {
      formName: '按钮采购单',
      tableName: 'e2e_wb_btn_purchase',
      flowName: '采购审批',
      nodeName: '财务审批',
      approverIds: [actor.id],
    });
    const leaveMenu = (await apiPost(request, token, '/api/menus', {
      name: '按钮请假入口',
      icon: '📝',
      sort: 246,
      contentType: 'form',
      target: leave.formId,
    })) as { id: number };
    const purchaseMenu = (await apiPost(request, token, '/api/menus', {
      name: '按钮采购入口',
      icon: '📝',
      sort: 247,
      contentType: 'form',
      target: purchase.formId,
    })) as { id: number };
    const leaveSubmitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${leaveMenu.id}:submit`,
    );
    const purchaseSubmitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${purchaseMenu.id}:submit`,
    );
    const actorRole = (await apiPost(request, token, '/api/roles', {
      name: 'wb-btn-actor-role',
      menuIds: [flowCenterMenuId, leaveMenu.id, purchaseMenu.id],
      buttonIds: [leaveSubmitButton.id, purchaseSubmitButton.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${actor.id}`, { roleIds: [actorRole.id] });
    const actorToken = await loginToken(request, 'wb_btn_actor', 'wb_btn_actor-pass');
    await submitRecordApi(request, actorToken, leave.formId, leaveMenu.id, { title: '年假申请' });
    await submitRecordApi(request, actorToken, purchase.formId, purchaseMenu.id, { title: 'MacBook 采购' });
    await createDraftApi(request, actorToken, leave.formId, { title: '请假草稿' }, leaveMenu.id);
    await createDraftApi(request, actorToken, purchase.formId, { title: '采购草稿' }, purchaseMenu.id);

    await loginAs(page, 'wb_btn_actor', 'wb_btn_actor-pass');
    const win = await openWorkbench(page);
    const todoTable = win.getByTestId('flow-todo-table');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（2）');

    // 输入关键词后点击「搜索」按钮（不按回车）：按关键词查询当前页签
    const input = await searchInput(win);
    await input.fill('采购');
    await win.getByTestId('flow-center-search-btn').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('采购');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（1）');
    await expect(todoTable).toContainText('采购审批');
    await expect(todoTable).toContainText('MacBook 采购');
    await expect(todoTable).not.toContainText('请假审批');

    // 切换页签保留关键词并按当前关键词查询：草稿页签同样按「采购」过滤
    await win.getByTestId('flow-tab-drafts').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('采购');
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（1）');
    await expect(draftsTable).toContainText('采购草稿');
    await expect(draftsTable).not.toContainText('请假草稿');

    // 点击「重置」：清空关键词并立即重新加载当前页签（草稿恢复全部 2 条）
    await win.getByTestId('flow-center-reset-btn').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（2）');
    await expect(draftsTable).toContainText('请假草稿');
    await expect(draftsTable).toContainText('采购草稿');

    // 切回我的待办：关键词已清空（无残留过滤），显示全部 2 条
    await win.getByTestId('flow-tab-todo').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（2）');
    await expect(todoTable).toContainText('请假审批');
    await expect(todoTable).toContainText('采购审批');

    // 输入关键词后直接点「重置」（不点搜索）：同样清空关键词并重新加载当前页签
    await input.fill('年假');
    await win.getByTestId('flow-center-reset-btn').click();
    await expect(win.getByTestId('flow-center-search')).toHaveValue('');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（2）');
    await expect(todoTable).toContainText('请假审批');
    await expect(todoTable).toContainText('采购审批');
    // 稍候防抖计时未被重置逻辑遗留的空关键词查询覆盖：列表保持完整
    await page.waitForTimeout(400);
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（2）');
  });

  test('五页签服务端分页：默认每页 10 条、翻页/切换每页条数、处理待办与删除草稿后刷新当前页与计数', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const actor = (await apiPost(request, token, '/api/users', {
      username: 'wb_pager',
      name: '分页经办人',
      password: 'wb_pager-pass',
      roleIds: [],
    })) as { id: number };
    const form = (await apiPost(request, token, '/api/forms', {
      name: '分页单',
      tableName: 'e2e_wb_paging',
      draftEnabled: true,
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    await apiPost(request, token, '/api/flows', {
      name: '分页审批',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '批量审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [actor.id] },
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
            cc: { type: 'user', userIds: [actor.id] },
          },
        ],
      },
    });
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '分页单入口',
      icon: '📝',
      sort: 248,
      contentType: 'form',
      target: form.id,
    })) as { id: number };
    const formSubmitButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${formMenu.id}:submit`,
    );
    const actorRole = (await apiPost(request, token, '/api/roles', {
      name: 'wb-pager-role',
      menuIds: [flowCenterMenuId, formMenu.id],
      buttonIds: [formSubmitButton.id],
    })) as { id: number };
    await apiPut(request, token, `/api/users/${actor.id}`, { roleIds: [actorRole.id] });
    const actorToken = await loginToken(request, 'wb_pager', 'wb_pager-pass');
    for (let index = 1; index <= 12; index += 1) {
      const suffix = String(index).padStart(2, '0');
      await submitRecordApi(request, actorToken, form.id, formMenu.id, { title: `批量单-${suffix}` });
      await createDraftApi(request, actorToken, form.id, { title: `分页草稿-${suffix}` }, formMenu.id);
    }

    await loginAs(page, 'wb_pager', 'wb_pager-pass');
    const win = await openWorkbench(page);

    // ---------- 1. 我的待办：默认每页 10 条且按创建时间倒序（最新在前），翻页 / 切换每页条数 ----------
    const todoTable = win.getByTestId('flow-todo-table');
    const todoPagination = win.getByTestId('flow-todo-pagination');
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（12）');
    await expect(todoPagination).toBeVisible();
    await expect(todoTable.locator('.el-table__body tr')).toHaveCount(10);
    await expect(todoTable).toContainText('批量单-12');
    await expect(todoTable).not.toContainText('批量单-01');

    await todoPagination.locator('.el-pager li.number').filter({ hasText: /^2$/ }).click();
    await expect(todoTable.locator('.el-table__body tr')).toHaveCount(2);
    await expect(todoTable).toContainText('批量单-01');
    await expect(todoTable).toContainText('批量单-02');
    await expect(todoTable).not.toContainText('批量单-12');

    // 每页条数切到 20：回到第 1 页并显示全部 12 条
    await pickPageSize(page, todoPagination, 20);
    await expect(todoTable.locator('.el-table__body tr')).toHaveCount(12);
    await expect(todoTable).toContainText('批量单-01');
    await expect(todoTable).toContainText('批量单-12');

    // 切回每页 10 条并翻到第 2 页，准备在第 2 页处理一条待办
    await pickPageSize(page, todoPagination, 10);
    await expect(todoTable.locator('.el-table__body tr')).toHaveCount(10);
    await todoPagination.locator('.el-pager li.number').filter({ hasText: /^2$/ }).click();
    await expect(todoTable.locator('.el-table__body tr')).toHaveCount(2);

    // ---------- 2. 处理待办（记录只读详情子标签）后刷新当前页与计数：第 2 页剩 1 条，已办/抄送计数 +1 ----------
    await todoTable
      .locator('.el-table__body tr')
      .filter({ hasText: '批量单-02' })
      .getByTestId('flow-todo-handle-btn')
      .click();
    const detailPane = win.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(detailPane).toBeVisible();
    await expect(detailPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await detailPane.getByTestId('runtime-flow-action-btn').filter({ hasText: '同意' }).click();
    // 处理成功：只读详情子标签不关闭、原地刷新；经标签上下文通知工作台刷新当前页与计数
    await expect(detailPane.getByTestId('runtime-save-success')).toContainText('审批已通过');
    await expect(detailPane.getByTestId('runtime-flow-actions')).toHaveCount(0);
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（11）');
    await expect(todoTable.locator('.el-table__body tr')).toHaveCount(1);
    await expect(todoTable).toContainText('批量单-01');
    await expect(win.getByTestId('flow-tab-done')).toContainText('我的已办（1）');
    await expect(win.getByTestId('flow-tab-cc')).toContainText('抄送我的（1）');
    // 切回根标签继续后续页签用例
    await win.getByTestId('window-tab-root').click();

    // 其余 11 条经 API 同意（产生 12 条已办与 12 条抄送），随后切换页签加载最新数据
    const pending = (await apiGet(request, actorToken, '/api/flow-center/todo?pageSize=100')) as {
      list: Array<{ taskId: number }>;
    };
    expect(pending.list).toHaveLength(11);
    for (const task of pending.list) {
      await apiPost(request, actorToken, `/api/flow-center/tasks/${task.taskId}/approve`, { comment: '同意' });
    }

    // ---------- 3. 我的已办：12 条分页 + 每页条数切换 ----------
    await win.getByTestId('flow-tab-done').click();
    const doneTable = win.getByTestId('flow-done-table');
    const donePagination = win.getByTestId('flow-done-pagination');
    await expect(win.getByTestId('flow-tab-done')).toContainText('我的已办（12）');
    await expect(donePagination).toBeVisible();
    await expect(doneTable.locator('.el-table__body tr')).toHaveCount(10);
    await donePagination.locator('.el-pager li.number').filter({ hasText: /^2$/ }).click();
    await expect(doneTable.locator('.el-table__body tr')).toHaveCount(2);
    await pickPageSize(page, donePagination, 20);
    await expect(doneTable.locator('.el-table__body tr')).toHaveCount(12);

    // ---------- 4. 我发起的：12 条分页 ----------
    await win.getByTestId('flow-tab-started').click();
    const startedTable = win.getByTestId('flow-started-table');
    const startedPagination = win.getByTestId('flow-started-pagination');
    await expect(win.getByTestId('flow-tab-started')).toContainText('我发起的（12）');
    await expect(startedTable.locator('.el-table__body tr')).toHaveCount(10);
    await startedPagination.locator('.el-pager li.number').filter({ hasText: /^2$/ }).click();
    await expect(startedTable.locator('.el-table__body tr')).toHaveCount(2);

    // ---------- 5. 抄送我的：12 条分页 ----------
    await win.getByTestId('flow-tab-cc').click();
    const ccTable = win.getByTestId('flow-cc-table');
    const ccPagination = win.getByTestId('flow-cc-pagination');
    await expect(win.getByTestId('flow-tab-cc')).toContainText('抄送我的（12）');
    await expect(ccTable.locator('.el-table__body tr')).toHaveCount(10);
    await ccPagination.locator('.el-pager li.number').filter({ hasText: /^2$/ }).click();
    await expect(ccTable.locator('.el-table__body tr')).toHaveCount(2);

    // ---------- 6. 草稿：12 条分页；删除第 2 页全部草稿后回到第 1 页并刷新计数 ----------
    await win.getByTestId('flow-tab-drafts').click();
    const draftsTable = win.getByTestId('flow-drafts-table');
    const draftsPagination = win.getByTestId('flow-drafts-pagination');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（12）');
    await expect(draftsTable.locator('.el-table__body tr')).toHaveCount(10);
    await draftsPagination.locator('.el-pager li.number').filter({ hasText: /^2$/ }).click();
    await expect(draftsTable.locator('.el-table__body tr')).toHaveCount(2);
    await expect(draftsTable).toContainText('分页草稿-01');
    await expect(draftsTable).toContainText('分页草稿-02');

    const deleteDraftByTitle = async (title: string): Promise<void> => {
      await draftsTable
        .locator('.el-table__body tr')
        .filter({ hasText: title })
        .getByTestId('flow-draft-delete-btn')
        .click();
      const confirmBox = page.locator('.el-message-box');
      await expect(confirmBox).toBeVisible();
      await confirmBox.getByRole('button', { name: '删除' }).click();
      await expect(confirmBox).toBeHidden();
    };
    await deleteDraftByTitle('分页草稿-01');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（11）');
    await expect(draftsTable.locator('.el-table__body tr')).toHaveCount(1);
    await expect(draftsTable).toContainText('分页草稿-02');
    await deleteDraftByTitle('分页草稿-02');
    await expect(win.getByTestId('flow-tab-drafts')).toContainText('草稿（10）');
    await expect(draftsTable.locator('.el-table__body tr')).toHaveCount(10);
    await expect(draftsTable).toContainText('分页草稿-12');

    // 处理完所有待办后回到我的待办：列表为空、计数为 0
    await win.getByTestId('flow-tab-todo').click();
    await expect(win.getByTestId('flow-tab-todo')).toContainText('我的待办（0）');
    await expect(todoTable).toContainText('暂无待办任务');
  });

  test('五个页签表格本地偏好（票 #98 补 #75 覆盖缺口）：列宽拖拽与 pageSize 按页签独立记忆并在刷新后恢复', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token, adminId } = await adminSession(request);
    // 其它 spec 可能遗留 admin 的在途待办（软删流程保留在途属设计行为）：取当前待办总数为基线做相对断言
    const todoBaseline = (await apiGet(request, token, '/api/flow-center/todo?page=1&pageSize=10')) as {
      total: number;
    };
    const expectedTodoPageRows = Math.min(todoBaseline.total + 12, 20);
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '工作台偏好表单',
      tableName: 'e2e_flow_center_prefs',
      flowName: '工作台偏好流程',
      approverIds: [adminId],
    });
    // 12 条待办（提交审批后审批节点指派给 admin）+ 12 条草稿：两个页签都超过默认每页 10 条
    for (let index = 1; index <= 12; index += 1) {
      await fixture.submit(`偏好待办${index}`);
      await createDraftApi(request, token, fixture.formId, { title: `偏好草稿${index}` });
    }

    await loginAsAdmin(page);
    const win = await openWorkbench(page);
    const todoTable = win.getByTestId('flow-todo-table');
    const todoRows = todoTable.locator('.el-table__body tbody tr');
    await expect(todoRows).toHaveCount(10);

    // 我的待办：拖拽「流程名称」列 +80 → 本地列宽覆盖默认 min-width；pageSize 20 → 展示全部（基线+12，≤20）
    const todoBefore = await tableColumnWidth(todoTable, '流程名称');
    await resizeTableColumn(page, todoTable, '流程名称', 80);
    const todoDragged = await tableColumnWidth(todoTable, '流程名称');
    expect(todoDragged).toBeGreaterThan(todoBefore + 50);
    await pickPageSize(page, win.getByTestId('flow-todo-pagination'), 20);
    await expect(todoRows).toHaveCount(expectedTodoPageRows);

    // 草稿页签：pageSize 仍是默认 10（页签之间互不影响），各自拖拽自己的列
    await win.getByTestId('flow-tab-drafts').click();
    const draftsTable = win.getByTestId('flow-drafts-table');
    await expect(draftsTable.locator('.el-table__body tbody tr')).toHaveCount(10);
    await expect(win.getByTestId('flow-drafts-pagination').locator('.el-pagination__sizes')).toContainText('10');
    const draftsBefore = await tableColumnWidth(draftsTable, '标题');
    await resizeTableColumn(page, draftsTable, '标题', 60);
    const draftsDragged = await tableColumnWidth(draftsTable, '标题');
    expect(draftsDragged).toBeGreaterThan(draftsBefore + 40);

    // 切回我的待办：pageSize 与列宽保持本页签的偏好
    await win.getByTestId('flow-tab-todo').click();
    await expect(todoRows).toHaveCount(expectedTodoPageRows);
    const todoKept = await tableColumnWidth(todoTable, '流程名称');
    expect(Math.abs(todoKept - todoDragged)).toBeLessThan(10);

    // 关闭窗口后刷新重新打开：两个页签各自从本地恢复（列宽与 pageSize 都不串）
    await win.getByTestId('window-close').click();
    await page.reload();
    const win2 = await openWorkbench(page);
    const todoTable2 = win2.getByTestId('flow-todo-table');
    await expect(todoTable2.locator('.el-table__body tbody tr')).toHaveCount(expectedTodoPageRows);
    await expect(win2.getByTestId('flow-todo-pagination').locator('.el-pagination__sizes')).toContainText('20');
    const todoRestored = await tableColumnWidth(todoTable2, '流程名称');
    expect(Math.abs(todoRestored - todoDragged)).toBeLessThan(10);

    await win2.getByTestId('flow-tab-drafts').click();
    const draftsTable2 = win2.getByTestId('flow-drafts-table');
    await expect(draftsTable2.locator('.el-table__body tbody tr')).toHaveCount(10);
    await expect(win2.getByTestId('flow-drafts-pagination').locator('.el-pagination__sizes')).toContainText('10');
    const draftsRestored = await tableColumnWidth(draftsTable2, '标题');
    expect(Math.abs(draftsRestored - draftsDragged)).toBeLessThan(10);
  });
});
