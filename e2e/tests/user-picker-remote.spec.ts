import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  connectFlowNodes,
  fillEdgeButtonName,
  flowNode,
  loginAsAdmin,
  openFlowDesignWindow,
  pickFrom,
  pickRemoteUserDialogOptions,
  pickRemoteUserSelect,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    menus: true,
    views: true,
    flows: true,
    forms: true,
    users: true,
    roles: true,
    depts: true,
  });
});

test.describe('票 #69 切片 C2：选人统一远程虚拟选择、防卡死与带出回归（Seam B）', () => {
  test('流程设计器审批人 RemoteUserSelect：挂载 <2s、下拉走远程分页且 DOM 有界、选人写入 DSL 保存成功', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/forms', {
      name: '远程选人流程表单',
      tableName: 'e2e_c2_flow_form',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
    });
    const approver = (await apiPost(request, token, '/api/users', {
      username: 'remote_approver_c2',
      name: '远程审批员甲',
      password: 'approver-pass-123',
    })) as { id: number; name: string };

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();

    await designWin.getByTestId('flow-name-input').fill('远程审批人防卡死流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '远程选人流程表单');

    // 审批人控件必须为远程虚拟选择器，挂载本身不渲染上万个 option
    const t0 = await page.evaluate(() => performance.now());
    await designWin.getByTestId('flow-palette-approval').click();
    const approverSelect = designWin.getByTestId('flow-approver-select');
    await expect(approverSelect).toBeVisible();
    const mountElapsed = await page.evaluate((start) => performance.now() - start, t0);
    expect(mountElapsed, `审批节点配置挂载耗时 ${mountElapsed.toFixed(0)}ms`).toBeLessThan(2000);
    await expect(approverSelect).toHaveClass(/remote-user-select/);
    console.log(`[票69-C2] 审批节点配置挂载耗时: ${mountElapsed.toFixed(1)}ms`);

    // 展开下拉必须走 /api/users/search 分页接口，且可见 option DOM < 300
    const searchResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/users/search') && res.status() === 200,
    );
    await approverSelect.click();
    await searchResponsePromise;
    const visibleOptions = page.locator('.el-select-dropdown:visible .el-select-dropdown__item:visible');
    await expect(visibleOptions.first()).toBeVisible();
    const visibleOptionCount = await visibleOptions.count();
    expect(visibleOptionCount).toBeLessThan(300);
    console.log(`[票69-C2] 下拉可见 option DOM 数: ${visibleOptionCount}`);

    // 远程搜索指定审批人并选中
    await approverSelect.locator('input.el-select__input').first().fill('远程审批员甲');
    const targetOption = page
      .locator('.el-select-dropdown:visible .el-select-dropdown__item:visible')
      .filter({ hasText: /^远程审批员甲/ })
      .first();
    await expect(targetOption).toBeVisible();
    await targetOption.click();
    for (
      let attempt = 0;
      attempt < 3 && (await page.locator('.el-select-dropdown:visible').count()) > 0;
      attempt += 1
    ) {
      await page.keyboard.press('Escape');
    }
    await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);

    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-end').click();
    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '结束');
    await expect(flowNode(designWin.getByTestId('flow-canvas'), '结束')).toBeVisible();
    await fillEdgeButtonName(designWin, '同意');
    await designWin.getByTestId('flow-save-btn').click();

    await expect(designWin.getByTestId('flow-designer')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('远程审批人防卡死流程');
    const flows = await apiGetList<{
      name: string;
      definition: { nodes: Array<{ type: string; approver?: { type: string; userIds?: number[] } }> };
    }>(request, token, '/api/flows');
    const saved = flows.find((flow) => flow.name === '远程审批人防卡死流程');
    expect(saved).toBeTruthy();
    const approvalNode = saved!.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.approver).toEqual({ type: 'user', userIds: [approver.id] });
  });

  test('表单 userSelect/userPicker 远程接入：不拉 /form-options/users、远程弹窗带出字段与多选规则正确并保存', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token, adminId } = await adminSession(request);
    const dept = (await apiPost(request, token, '/api/depts', { name: '远程带出部', parentId: null })) as {
      id: number;
      name: string;
    };
    const role = (await apiPost(request, token, '/api/roles', { name: '远程带出角色' })) as { id: number };
    const targetUser = (await apiPost(request, token, '/api/users', {
      username: 'remote_carry_zs',
      name: '远程带出张三',
      password: 'carry-pass-123',
      deptId: dept.id,
      roleIds: [role.id],
      phone: '13911112222',
      email: 'remote-carry@example.com',
    })) as { id: number };

    const form = (await apiPost(request, token, '/api/forms', {
      name: '远程带出表单',
      tableName: 'e2e_c2_carry_form',
      fields: [
        { name: 'owner', label: '负责人', type: 'userSelect' },
        {
          name: 'radio_member',
          label: '圆点单选成员',
          type: 'userPicker',
          multiple: false,
        },
        {
          name: 'member',
          label: '成员选择',
          type: 'userPicker',
          multiple: false,
          carryOver: [
            { source: 'name', target: 'carry_name' },
            { source: 'phone', target: 'carry_phone' },
            { source: 'email', target: 'carry_email' },
            { source: 'dept', target: 'carry_dept' },
            { source: 'roles', target: 'carry_roles' },
            { source: 'username', target: 'carry_username' },
          ],
        },
        {
          name: 'members',
          label: '多选成员',
          type: 'userPicker',
          multiple: true,
          carryOver: [{ source: 'name', target: 'carry_multi' }],
        },
        { name: 'carry_name', label: '带出姓名', type: 'input' },
        { name: 'carry_phone', label: '带出手机', type: 'input' },
        { name: 'carry_email', label: '带出邮箱', type: 'input' },
        { name: 'carry_dept', label: '带出部门', type: 'input' },
        { name: 'carry_roles', label: '带出角色', type: 'input' },
        { name: 'carry_username', label: '带出账号', type: 'input' },
        { name: 'carry_multi', label: '带出多选姓名', type: 'input' },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '远程带出表单菜单',
      icon: '📝',
      sort: 260,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    const userOptionRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/form-options/users')) userOptionRequests.push(req.url());
    });

    await loginAsAdmin(page);
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dispatchEvent('dblclick');
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();

    // userSelect 改 RemoteUserSelect 并正常保存 id
    await expect(runtimeWin.getByTestId('runtime-field-owner')).toHaveClass(/remote-user-select/);
    await pickRemoteUserSelect(page, runtimeWin.getByTestId('runtime-field-owner'), ['超级管理员']);
    await expect(runtimeWin.getByTestId('runtime-field-owner')).toContainText('超级管理员');

    // 单选远程弹窗：直接点击选项内 .el-radio 圆圈只触发一次选中，confirm 返回该用户 id
    await runtimeWin.getByTestId('runtime-field-radio_member').click();
    const radioDialog = page.getByTestId('runtime-user-picker-dialog');
    await expect(radioDialog).toBeVisible();
    const radioSearchResp = page.waitForResponse(
      (res) => res.url().includes('/api/users/search') && res.url().includes('keyword=') && res.status() === 200,
    );
    await radioDialog.getByTestId('runtime-user-picker-search').fill('remote_carry_zs');
    await radioSearchResp;
    const radioRow = radioDialog.getByTestId(`runtime-user-picker-option-${targetUser.id}`);
    await expect(radioRow).toBeVisible();
    await radioRow.locator('.el-radio').click();
    await expect(radioRow).toHaveClass(/is-selected/);
    await expect(radioDialog.getByTestId('runtime-user-picker-selected-count')).toHaveText('1');
    await page.getByTestId('runtime-user-picker-confirm').click();
    await expect(radioDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-radio_member')).toContainText('远程带出张三');

    // userPicker 远程弹窗：单选带出 name/phone/email/dept/roles/username 全部字段
    await pickRemoteUserDialogOptions(page, runtimeWin.getByTestId('runtime-field-member'), 'runtime-user-picker', [
      '远程带出张三',
    ]);
    await expect(runtimeWin.getByTestId('runtime-field-member')).toContainText('远程带出张三');
    await expect(runtimeWin.getByTestId('runtime-field-carry_name')).toHaveValue('远程带出张三');
    await expect(runtimeWin.getByTestId('runtime-field-carry_phone')).toHaveValue('13911112222');
    await expect(runtimeWin.getByTestId('runtime-field-carry_email')).toHaveValue('remote-carry@example.com');
    await expect(runtimeWin.getByTestId('runtime-field-carry_dept')).toHaveValue('远程带出部');
    await expect(runtimeWin.getByTestId('runtime-field-carry_roles')).toHaveValue('远程带出角色');
    await expect(runtimeWin.getByTestId('runtime-field-carry_username')).toHaveValue('remote_carry_zs');

    // 多选 userPicker：选中 2 人，姓名按英文逗号拼接写入目标字段
    await pickRemoteUserDialogOptions(page, runtimeWin.getByTestId('runtime-field-members'), 'runtime-user-picker', [
      '超级管理员',
      '远程带出张三',
    ]);
    await expect(runtimeWin.getByTestId('runtime-field-carry_multi')).toHaveValue('超级管理员,远程带出张三');

    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    expect(userOptionRequests, '仅含 userSelect/userPicker 的表单不应请求全量用户选项').toEqual([]);

    const records = (await apiGet(request, token, `/api/forms/${form.id}/records`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      owner: adminId,
      radio_member: targetUser.id,
      member: targetUser.id,
      members: [adminId, targetUser.id],
      carry_name: '远程带出张三',
      carry_phone: '13911112222',
      carry_multi: '超级管理员,远程带出张三',
    });
  });

  test('视图搜索 user 控件改 RemoteUserSelect：保持单值筛选参数格式与结果过滤正确', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const userA = (await apiPost(request, token, '/api/users', {
      username: 'remote_view_a',
      name: '视图负责人甲',
      password: 'view-pass-123',
    })) as { id: number };
    const userB = (await apiPost(request, token, '/api/users', {
      username: 'remote_view_b',
      name: '视图负责人乙',
      password: 'view-pass-123',
    })) as { id: number };

    const form = (await apiPost(request, token, '/api/forms', {
      name: '远程视图筛选表单',
      tableName: 'e2e_c2_view_form',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'owner', label: '负责人', type: 'userSelect' },
      ],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '甲的记录', owner: userA.id });
    await apiPost(request, token, `/api/forms/${form.id}/records`, { title: '乙的记录', owner: userB.id });

    const view = (await apiPost(request, token, '/api/views', {
      name: '远程用户搜索视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
      searchItems: [{ field: 'owner', operator: 'eq', control: 'user' }],
      pageSize: 10,
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '远程用户搜索视图菜单',
      icon: '📋',
      sort: 261,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dispatchEvent('dblclick');
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('view-runtime-view')).toBeVisible();
    await expect(runtimeWin.getByTestId('view-runtime-table')).toContainText('甲的记录');
    await expect(runtimeWin.getByTestId('view-runtime-table')).toContainText('乙的记录');

    const userSearchControl = runtimeWin.getByTestId('view-search-user-owner');
    await expect(userSearchControl).toHaveClass(/remote-user-select/);
    await pickRemoteUserSelect(page, userSearchControl, ['视图负责人甲']);

    const dataRequestPromise = page.waitForRequest(
      (req) => req.url().includes(`/api/views/${view.id}/data`) && req.method() === 'GET',
    );
    await runtimeWin.getByTestId('view-search-btn').click();
    const dataRequest = await dataRequestPromise;
    const filtersRaw = new URL(dataRequest.url()).searchParams.get('filters');
    expect(filtersRaw).toBeTruthy();
    const filters = JSON.parse(filtersRaw!) as Array<{ field: string; operator: string; value: unknown }>;
    expect(filters).toContainEqual({ field: 'owner', operator: 'eq', value: userA.id });
    await expect(runtimeWin.getByTestId('view-runtime-table')).toContainText('甲的记录');
    await expect(runtimeWin.getByTestId('view-runtime-table')).not.toContainText('乙的记录');
  });
});
