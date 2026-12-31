import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  connectFlowNodes,
  createUserWithPermissions,
  errorNotificationOf,
  fillEdgeButtonName,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openFlowDesignWindow,
  pickFrom,
  pickRemoteUserDialogOptions,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    menus: true,
    views: true,
    flows: true,
    forms: true,
    depts: true,
  });
});

interface SavedFlowBody {
  id: number;
  name: string;
  formId: number | null;
  definition: {
    version: number;
    nodes: Array<{
      id: string;
      type: string;
      name: string;
      approver?: { type: string; initiatorField?: string };
    }>;
  };
}

interface TodoBody {
  list: Array<{ taskId: number; formName: string; nodeId: string; recordTitle: string }>;
  total: number;
}

test.describe('发起人自选绑定表单用户字段（票 #92，Seam B）', () => {
  test('设计器仅列出绑定表单的 userPicker 字段并保存；提交时绑定字段不弹手动选人且待办按字段值生成', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);

    const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
    const approver = await createUserWithPermissions(request, token, {
      username: 't92_approver',
      name: '字段审批员',
      password: 't92-pass-123',
      roleName: '字段审批员角色',
      menuIds: [flowCenterMenuId],
    });
    expect(approver.id).toBeGreaterThan(0);

    const form = (await apiPost(request, token, '/api/forms', {
      name: '字段绑定表单',
      tableName: 'e2e_t92_initiator_field',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'approver', label: '审批人', type: 'userPicker' },
        { name: 'approvers', label: '会签审批人', type: 'userPicker', multiple: true },
        { name: 'dept', label: '部门', type: 'deptPicker' },
      ],
    })) as { id: number };
    // 关闭草稿：新建表单直接显示提交审批入口
    await apiPut(request, token, `/api/forms/${form.id}`, { draftEnabled: false });
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '字段绑定表单菜单',
      icon: '📝',
      sort: 262,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    // ---------- 1. 设计器：发起人自选绑定表单用户字段 ----------
    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('字段绑定流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '字段绑定表单');

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-name="开始"]')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-name="审批"]')).toBeVisible();

    await pickFrom(page, designWin.getByTestId('flow-approver-type-select'), '发起人自选');
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
    const fieldSelect = designWin.getByTestId('flow-initiator-field-select');
    await expect(fieldSelect).toBeVisible();

    // 字段下拉仅列出绑定表单的 userPicker 字段（含多选），不列出普通输入/部门字段
    await fieldSelect.click();
    const dropdown = page.locator('.el-select-dropdown:visible');
    await expect(dropdown).toHaveCount(1);
    const optionTexts = (await dropdown.locator('.el-select-dropdown__item').allTextContents()).map((text) =>
      text.trim(),
    );
    expect(optionTexts).toHaveLength(2);
    expect(new Set(optionTexts)).toEqual(new Set(['审批人', '会签审批人']));
    expect(optionTexts).not.toContain('标题');
    expect(optionTexts).not.toContain('部门');
    await dropdown
      .locator('.el-select-dropdown__item')
      .filter({ hasText: /^审批人$/ })
      .click();
    await expect(fieldSelect).toContainText('审批人');

    await designWin.getByTestId('flow-palette-end').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-name="结束"]')).toBeVisible();
    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '结束');
    await fillEdgeButtonName(designWin, '同意');

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-designer')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('字段绑定流程');

    const flows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const saved = flows.find((flow) => flow.name === '字段绑定流程')!;
    expect(saved).toBeTruthy();
    const approvalNode = saved.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.approver).toEqual({ type: 'initiatorSelect', initiatorField: 'approver' });

    // ---------- 2. 运行时：绑定字段不渲染手动选人；空值阻断提示；选值后提交生成待办 ----------
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dispatchEvent('dblclick');
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();

    // 绑定字段后不再渲染发起人自选手动触发器
    await expect(runtimeWin.locator('[data-testid^="runtime-approver-select-"]')).toHaveCount(0);
    await runtimeWin.getByTestId('runtime-field-title').fill('字段绑定记录');

    // 字段为空时提交被阻断并提示
    await runtimeWin.getByTestId('runtime-submit-approval').click();
    await expect(errorNotificationOf(page, '绑定的表单字段「审批人」为空')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-form-error')).toHaveCount(0);

    // 在表单绑定字段本身选人后提交
    await pickRemoteUserDialogOptions(page, runtimeWin.getByTestId('runtime-field-approver'), 'runtime-user-picker', [
      '字段审批员',
    ]);
    await expect(runtimeWin.getByTestId('runtime-field-approver')).toContainText('字段审批员');
    await runtimeWin.getByTestId('runtime-submit-approval').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('已提交审批');

    // 待办按绑定字段所选用户生成（节点为保存的审批节点）
    const approverToken = await loginToken(request, approver.username, approver.password);
    const todos = (await apiGet(request, approverToken, '/api/flow-center/todo')) as TodoBody;
    expect(todos.total).toBe(1);
    expect(todos.list[0]).toMatchObject({
      formName: '字段绑定表单',
      nodeId: approvalNode.id,
      recordTitle: '字段绑定记录',
    });
  });
});
