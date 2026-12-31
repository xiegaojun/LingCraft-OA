import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  approveTodoOfRecord,
  cleanupTestData,
  createApprovalFlowFixture,
  loginAsAdmin,
} from '../helpers';

/** 草稿矩阵（#88）用例后清理：菜单 → 视图 → 流程 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, views: true, flows: true, forms: true });
});

interface RecordBody {
  id: number;
  title: string | null;
  note?: string | null;
  flowStatus: string;
  flowInstanceId: number | null;
}

test.describe('表单运行时草稿矩阵（#88，Seam B）', () => {
  test('视图新增草稿：新建仅保存 → 保存后当前子标签原地转详情（保存+提交） → 提交校验并关闭刷新', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token, adminId } = await adminSession(request);
    // 不显式传 draftEnabled：验证新建表单默认开启草稿
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '草稿矩阵视图单',
      tableName: 'e2e_t88_view_draft',
      flowName: '草稿矩阵审批',
      nodeName: '主管审批',
      approverIds: [adminId],
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'note', label: '备注', type: 'input' },
      ],
    });
    const createdForm = (await apiGet(request, token, `/api/forms/${fixture.formId}`)) as {
      draftEnabled: boolean;
      [key: string]: unknown;
    };
    expect(createdForm.draftEnabled).toBe(true);
    expect('mergeSaveSubmit' in createdForm).toBe(false);

    const view = (await apiPost(request, token, '/api/views', {
      name: '草稿矩阵视图',
      formId: fixture.formId,
      columns: [
        { field: 'title', title: '标题', visible: true, order: 0, format: 'none' },
        { field: 'note', title: '备注', visible: true, order: 1, format: 'none' },
      ],
      searchItems: [],
      pageSize: 20,
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '草稿矩阵视图菜单',
      icon: '📋',
      sort: 288,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${viewMenu.id}"]`).dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();

    // 视图新增：窗口内打开表单子标签；开启草稿时新建只有「保存」，无「提交」「保存草稿」
    await viewWin.getByTestId('view-add-btn').click();
    const formTab = viewWin.getByTestId('window-tab');
    await expect(formTab).toHaveCount(1);
    await expect(formTab).toContainText('新增：草稿矩阵视图单');
    const pane = viewWin.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
    await expect(pane.getByTestId('runtime-mode')).toHaveText('新增记录');
    await expect(pane.getByTestId('runtime-submit')).toBeVisible();
    await expect(pane.getByTestId('runtime-submit')).toContainText('保存');
    await expect(pane.getByTestId('runtime-save-draft')).toHaveCount(0);
    await expect(pane.getByTestId('runtime-submit-approval')).toHaveCount(0);

    // 不填必填标题直接保存：草稿保存跳过必填校验，当前子标签原地转为详情（不新开标签、不关闭）
    await pane.getByTestId('runtime-field-note').fill('视图草稿备注');
    await pane.getByTestId('runtime-submit').click();
    await expect(pane.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(pane.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(pane.getByTestId('runtime-record-id')).toContainText('记录 ID：');
    const recordId = Number(/(\d+)/.exec(await pane.getByTestId('runtime-record-id').innerText())![1]);
    expect(recordId).toBeGreaterThan(0);
    // 原地转详情：仍只有 1 个子标签，标题更新为「编辑：…」，且出现「保存」+「提交」双按钮
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(1);
    await expect(formTab).toContainText('编辑：草稿矩阵视图单');
    await expect(pane.getByTestId('runtime-submit')).toBeVisible();
    await expect(pane.getByTestId('runtime-submit-approval')).toBeVisible();
    await expect(pane.getByTestId('runtime-save-draft')).toHaveCount(0);
    const draftRecord = (await apiGet(
      request,
      token,
      `/api/forms/${fixture.formId}/records/${recordId}`,
    )) as RecordBody;
    expect(draftRecord).toMatchObject({ title: null, note: '视图草稿备注', flowStatus: 'none' });

    // 草稿详情直接提交：必填未补齐时被前端拦截，仍为草稿且不发起流程
    await pane.getByTestId('runtime-submit-approval').click();
    await expect(pane.getByText('请输入标题')).toBeVisible();
    const stillDraft = (await apiGet(request, token, `/api/forms/${fixture.formId}/records/${recordId}`)) as RecordBody;
    expect(stillDraft).toMatchObject({ title: null, flowStatus: 'none', flowInstanceId: null });

    // 补齐必填后提交：提交前保存最新值并发起审批，子标签关闭并刷新视图列表
    await pane.getByTestId('runtime-field-title').fill('视图草稿提交');
    await pane.getByTestId('runtime-submit-approval').click();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    const rows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(rows.filter({ hasText: '视图草稿提交' })).toHaveCount(1);
    const submittedRecord = (await apiGet(
      request,
      token,
      `/api/forms/${fixture.formId}/records/${recordId}`,
    )) as RecordBody;
    expect(submittedRecord).toMatchObject({ title: '视图草稿提交', note: '视图草稿备注', flowStatus: 'pending' });
    expect(submittedRecord.flowInstanceId).toBeGreaterThan(0);
    // 清理待办，避免遗留 pending 任务影响其它用例的待办计数
    await approveTodoOfRecord(request, token, fixture.formId, recordId, '同意通过');
  });

  test('非视图表单菜单根入口：开启草稿新建仅保存，保存原地转详情显示保存+提交，再次保存仍为草稿，提交后只读', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token, adminId } = await adminSession(request);
    const fixture = await createApprovalFlowFixture(request, token, {
      formName: '草稿矩阵根入口单',
      tableName: 'e2e_t88_root_draft',
      flowName: '根入口草稿审批',
      nodeName: '主管审批',
      approverIds: [adminId],
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'note', label: '备注', type: 'input' },
      ],
    });
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '草稿矩阵根入口',
      icon: '📝',
      sort: 289,
      contentType: 'form',
      target: String(fixture.formId),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${formMenu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${formMenu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();

    // 根入口新建：仅「保存」
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');
    await expect(runtimeWin.getByTestId('runtime-submit')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-save-draft')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('runtime-submit-approval')).toHaveCount(0);

    // 保存草稿（不填必填）→ 原地转详情，出现「保存」+「提交」
    await runtimeWin.getByTestId('runtime-field-note').fill('根入口草稿备注');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(runtimeWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(page.getByTestId('window')).toHaveCount(1);
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    await expect(runtimeWin.getByTestId('runtime-submit')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-submit-approval')).toBeVisible();
    const draftRecord = (await apiGet(
      request,
      token,
      `/api/forms/${fixture.formId}/records/${recordId}`,
    )) as RecordBody;
    expect(draftRecord).toMatchObject({ title: null, note: '根入口草稿备注', flowStatus: 'none' });

    // 草稿详情再次「保存」：补齐字段后仍保存为草稿，不发起流程，仍保留双按钮
    await runtimeWin.getByTestId('runtime-field-title').fill('根入口草稿标题');
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText(`记录 ID：${recordId}`);
    await expect(runtimeWin.getByTestId('runtime-submit')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-submit-approval')).toBeVisible();
    const savedDraft = (await apiGet(request, token, `/api/forms/${fixture.formId}/records/${recordId}`)) as RecordBody;
    expect(savedDraft).toMatchObject({ title: '根入口草稿标题', note: '根入口草稿备注', flowStatus: 'none' });

    // 点击「提交」：保存最新值并发起审批，进入审批中只读，按钮隐藏
    await runtimeWin.getByTestId('runtime-submit-approval').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('已提交审批');
    await expect(runtimeWin.getByTestId('runtime-flow-status')).toHaveAttribute('data-flow-status', 'pending');
    await expect(runtimeWin.getByTestId('runtime-readonly-tip')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-submit')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('runtime-submit-approval')).toHaveCount(0);
    const submittedRecord = (await apiGet(
      request,
      token,
      `/api/forms/${fixture.formId}/records/${recordId}`,
    )) as RecordBody;
    expect(submittedRecord).toMatchObject({
      title: '根入口草稿标题',
      note: '根入口草稿备注',
      flowStatus: 'pending',
    });
    expect(submittedRecord.flowInstanceId).toBeGreaterThan(0);
    // 清理待办，避免遗留 pending 任务影响其它用例的待办计数
    await approveTodoOfRecord(request, token, fixture.formId, recordId, '同意通过');
  });
});
