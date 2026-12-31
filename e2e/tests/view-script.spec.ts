import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  fillControl,
  loginAs,
  loginAsAdmin,
  openWindowByIcon,
  roleGrantButtonTestId,
  roleGrantMenuTestId,
  setRoleGrantNodeChecked,
  toastOf,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, forms: true });
});

interface ViewButtonBody {
  action: string | null;
  buttonId: number;
  key?: string;
  label: string;
  icon: string;
  position: string;
  visible: boolean;
  sort: number;
  templateUrl?: string;
  events?: Record<string, string>;
}

interface GrantButtonNode {
  configId: number;
  label: string;
  type: string;
  code: string;
}

interface GrantMenuNode {
  id: number;
  children: GrantButtonNode[];
}

test.describe('视图内联自定义按钮与事件配置（Seam B）', () => {
  test('设计器内联新增/编辑/删除自定义按钮与事件配置弹窗；运行时按 $inject{api,ctx} 执行点击脚本并捕获错误', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);

    const form = (await apiPost(request, token, '/api/forms', {
      name: '视图脚本表单',
      tableName: 'e2e_view_script_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number; name: string };
    for (const title of ['E2E 视图记录甲', 'E2E 视图记录乙', 'E2E 视图记录丙']) {
      await apiPost(request, token, `/api/forms/${form.id}/records`, { title });
    }
    const view = (await apiPost(request, token, '/api/views', {
      name: '视图脚本台账',
      formId: form.id,
    })) as { id: number };
    const otherView = (await apiPost(request, token, '/api/views', {
      name: '关联视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0 }],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '视图脚本台账菜单',
      icon: '📋',
      sort: 32,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };
    const otherMenu = (await apiPost(request, token, '/api/menus', {
      name: '关联视图菜单',
      icon: '📋',
      sort: 33,
      contentType: 'view',
      target: String(otherView.id),
    })) as { id: number };

    const summaryScript = [
      'async function onClick($inject) {',
      '  const api = $inject.api;',
      '  const ctx = $inject.ctx;',
      '  const rows = api.getSelectedRows();',
      "  const names = rows.map((row) => row.title).join(',');",
      "  const me = await api.callApi('/api/auth/me');",
      "  api.message('已选 ' + rows.length + ' 行: ' + names + ' 用户:' + me.username + ' 菜单:' + ctx.menuId);",
      `  const created = await api.callApi({ url: '/api/forms/${form.id}/records', method: 'POST', data: { title: '脚本新增' }, headers: { 'X-Menu-Id': String(ctx.menuId) } });`,
      "  api.message('已新增 ' + created.title);",
      '  await api.refresh();',
      '}',
    ].join('\n');

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const designWin = page.locator('[data-testid="window"][data-menu-code="view-design"]');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await expect(designWin.getByTestId('view-manage-page')).toBeVisible();
    const viewRows = designWin.getByTestId('view-table').locator('.el-table__body tbody tr');
    await viewRows.filter({ hasText: '视图脚本台账' }).getByTestId('view-edit-btn').click();
    const designer = designWin.getByTestId('view-designer');
    await expect(designer).toBeVisible();
    const buttonRows = designer.getByTestId('designer-button-table').locator('.el-table__body tbody tr');
    await expect(buttonRows).toHaveCount(4);

    // 新增内联自定义按钮 1：名称/图标 + 事件配置弹窗（语法错误保存被拒绝）
    await designer.getByTestId('view-custom-button-add-btn').click();
    await expect(buttonRows).toHaveCount(5);
    await expect(buttonRows.nth(4)).toContainText('自定义按钮（custom1）');
    await fillControl(buttonRows.nth(4).getByTestId('view-button-label'), '选中汇总');
    await fillControl(buttonRows.nth(4).getByTestId('view-button-icon'), 'Printer');
    await buttonRows.nth(4).getByTestId('view-button-events-btn').click();
    const eventDialog = page.getByTestId('event-config-dialog');
    await expect(eventDialog).toBeVisible();
    await expect(eventDialog.locator('.event-config-item')).toHaveCount(1);
    await expect(eventDialog.getByTestId('event-config-item-click')).toContainText('点击事件');
    await expect(eventDialog.getByTestId('event-config-item-click')).toContainText('click');
    await fillControl(eventDialog.getByTestId('event-config-editor'), 'function onClick($inject) {\n  const = ;\n}');
    await eventDialog.getByTestId('event-config-save').click();
    await expect(eventDialog).toBeVisible();
    await expect(eventDialog.getByTestId('event-config-error')).toContainText('语法错误');
    await fillControl(eventDialog.getByTestId('event-config-editor'), summaryScript);
    await eventDialog.getByTestId('event-config-save').click();
    await expect(eventDialog).toBeHidden();

    // 新增内联自定义按钮 2：插入模板 + openForm
    await designer.getByTestId('view-custom-button-add-btn').click();
    await expect(buttonRows).toHaveCount(6);
    await expect(buttonRows.nth(5)).toContainText('自定义按钮（custom2）');
    await fillControl(buttonRows.nth(5).getByTestId('view-button-label'), '打开新增表单');
    await fillControl(buttonRows.nth(5).getByTestId('view-button-icon'), 'Plus');
    await buttonRows.nth(5).getByTestId('view-button-events-btn').click();
    await expect(eventDialog).toBeVisible();
    await eventDialog.getByTestId('event-config-template').click();
    await expect(eventDialog.getByTestId('event-config-editor')).toHaveValue(/function onClick\(\$inject\)/);
    await fillControl(
      eventDialog.getByTestId('event-config-editor'),
      `function onClick($inject) {\n  $inject.api.openForm(${form.id});\n}`,
    );
    await eventDialog.getByTestId('event-config-save').click();
    await expect(eventDialog).toBeHidden();

    // 删除自定义按钮：新增后移除
    await designer.getByTestId('view-custom-button-add-btn').click();
    await expect(buttonRows).toHaveCount(7);
    await expect(buttonRows.nth(6)).toContainText('自定义按钮（custom3）');
    await buttonRows.nth(6).getByTestId('view-button-remove-btn').click();
    await expect(buttonRows).toHaveCount(6);

    await designer.getByTestId('designer-save-btn').click();
    await expect(designer).toBeHidden();

    // 保存结果核对：内联自定义按钮随视图保存（名称/图标/位置/事件）
    const saved = (await apiGet(request, token, `/api/views/${view.id}`)) as { buttons: ViewButtonBody[] };
    expect(saved.buttons.map((button) => button.action ?? button.key)).toEqual([
      'add',
      'edit',
      'delete',
      'view',
      'custom1',
      'custom2',
    ]);
    const summarySaved = saved.buttons.find((button) => button.key === 'custom1')!;
    expect(summarySaved).toMatchObject({
      action: null,
      buttonId: 0,
      label: '选中汇总',
      icon: 'Printer',
      position: 'toolbar',
      visible: true,
      templateUrl: '',
    });
    expect(summarySaved.events?.click).toBe(summaryScript);
    const openFormSaved = saved.buttons.find((button) => button.key === 'custom2')!;
    expect(openFormSaved).toMatchObject({ label: '打开新增表单', icon: 'Plus', position: 'toolbar', visible: true });
    expect(openFormSaved.events?.click).toContain(`api.openForm(${form.id})`);

    // 重新打开编辑：按钮与事件配置回显
    await viewRows.filter({ hasText: '视图脚本台账' }).getByTestId('view-edit-btn').click();
    await expect(designer).toBeVisible();
    const editRows = designer.getByTestId('designer-button-table').locator('.el-table__body tbody tr');
    await expect(editRows).toHaveCount(6);
    await expect(editRows.nth(4).getByTestId('view-button-label')).toHaveValue('选中汇总');
    await editRows.nth(4).getByTestId('view-button-events-btn').click();
    await expect(eventDialog).toBeVisible();
    await expect(eventDialog.getByTestId('event-config-editor')).toHaveValue(summaryScript);
    await eventDialog.getByTestId('event-config-cancel').click();
    await expect(eventDialog).toBeHidden();
    await designer.getByTestId('designer-cancel-btn').click();
    await expect(designer).toBeHidden();

    // 追加运行错误按钮与 openView 按钮（验证运行错误捕获提示不阻塞、openView 打开视图窗口）
    await apiPut(request, token, `/api/views/${view.id}`, {
      buttons: [
        ...saved.buttons,
        {
          action: null,
          buttonId: 0,
          key: 'broken',
          label: '出错的按钮',
          icon: '',
          position: 'toolbar',
          visible: true,
          sort: 70,
          templateUrl: '',
          events: { click: "function onClick($inject) {\n  throw new Error('脚本炸了');\n}" },
        },
        {
          action: null,
          buttonId: 0,
          key: 'openOther',
          label: '打开关联视图',
          icon: '',
          position: 'toolbar',
          visible: true,
          sort: 80,
          templateUrl: '',
          events: { click: `function onClick($inject) {\n  $inject.api.openView(${otherView.id});\n}` },
        },
      ],
    });
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 运行时：内联自定义按钮按视图配置渲染
    const viewIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(viewIcon).toBeVisible();
    await viewIcon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-runtime-name')).toHaveText('视图脚本台账');
    const summaryButtonEl = viewWin.getByTestId('view-custom-button-custom1');
    await expect(summaryButtonEl).toBeVisible();
    await expect(summaryButtonEl).toContainText('选中汇总');
    await expect(viewWin.getByTestId('view-custom-button-custom2')).toContainText('打开新增表单');
    await expect(viewWin.getByTestId('view-custom-button-broken')).toContainText('出错的按钮');
    await expect(viewWin.getByTestId('view-custom-button-openOther')).toContainText('打开关联视图');

    // 勾选前两行 → 执行事件脚本（$inject.api / $inject.ctx）：getSelectedRows / callApi（带认证与 X-Menu-Id）/ message / refresh
    const bodyRows = viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr');
    await expect(bodyRows).toHaveCount(3);
    await expect(viewWin.getByTestId('view-add-btn')).toBeVisible();
    const firstTitle = (await bodyRows.nth(0).getByTestId('view-cell-title').innerText()).trim();
    const secondTitle = (await bodyRows.nth(1).getByTestId('view-cell-title').innerText()).trim();
    await bodyRows.nth(0).locator('.el-checkbox').click();
    await bodyRows.nth(1).locator('.el-checkbox').click();
    await summaryButtonEl.click();
    const summaryToast = toastOf(page, '已选 2 行');
    await expect(summaryToast).toBeVisible();
    await expect(summaryToast).toContainText(`${firstTitle},${secondTitle}`);
    await expect(summaryToast).toContainText('用户:admin');
    await expect(summaryToast).toContainText(`菜单:${menu.id}`);
    await expect(toastOf(page, '已新增 脚本新增')).toBeVisible();
    await expect(bodyRows).toHaveCount(4);
    await expect(
      viewWin.getByTestId('view-runtime-table').locator('.el-table__body tbody tr').filter({ hasText: '脚本新增' }),
    ).toHaveCount(1);

    // openForm 走窗口内标签页机制：在当前窗口打开表单运行时子标签
    await viewWin.getByTestId('view-custom-button-custom2').click();
    await expect(viewWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(viewWin.getByTestId('runtime-form-name')).toHaveText('视图脚本表单');

    // 运行错误提示不阻塞：返回根标签后点击出错按钮，错误被捕获提示，列表仍可用
    await viewWin.getByTestId('window-tab-root').click();
    await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
    await viewWin.getByTestId('view-custom-button-broken').click();
    const errorToast = toastOf(page, '按钮「出错的按钮」执行失败');
    await expect(errorToast).toBeVisible();
    await expect(errorToast).toContainText('脚本炸了');
    await expect(bodyRows).toHaveCount(4);
    await expect(viewWin.getByTestId('view-custom-button-broken')).toBeEnabled();

    // openView 按视图对应菜单打开窗口
    await viewWin.getByTestId('view-custom-button-openOther').click();
    const otherWin = page.locator(`[data-testid="window"][data-menu-id="${otherMenu.id}"]`);
    await expect(otherWin).toBeVisible();
    await expect(otherWin.getByTestId('view-runtime-name')).toHaveText('关联视图');
  });

  test('权限：角色权限树展示视图自定义按钮并授权，运行时按权限码显隐', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '视图自定义按钮权限表单',
      tableName: 'e2e_view_custom_perm_form',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: '视图自定义按钮权限视图',
      formId: form.id,
      buttons: [
        {
          action: null,
          key: 'summary',
          label: '选中汇总',
          icon: 'Printer',
          position: 'toolbar',
          visible: true,
          sort: 10,
          events: { click: "function onClick($inject) {\n  $inject.api.message('summary');\n}" },
        },
        {
          action: null,
          key: 'secret',
          label: '保密按钮',
          icon: 'Lock',
          position: 'toolbar',
          visible: true,
          sort: 20,
          events: { click: "function onClick($inject) {\n  $inject.api.message('secret');\n}" },
        },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '视图自定义按钮权限菜单',
      icon: '📋',
      sort: 34,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    // 授权树 API：视图菜单下出现内联自定义按钮节点与 menu:<menuId>:custom:<key> 权限码
    const grant = (await apiGet(request, token, '/api/roles/grant-options')) as { tree: GrantMenuNode[] };
    const menuNode = grant.tree.find((node) => node.id === menu.id)!;
    const summaryNode = menuNode.children.find((child) => child.code === `menu:${menu.id}:custom:summary`)!;
    const secretNode = menuNode.children.find((child) => child.code === `menu:${menu.id}:custom:secret`)!;
    expect(summaryNode).toMatchObject({ label: '选中汇总', type: 'custom' });
    expect(secretNode).toMatchObject({ label: '保密按钮', type: 'custom' });

    // 角色管理 UI：权限树展示自定义按钮（标签 + 权限码 + 自定义），仅勾选「选中汇总」并保存
    await loginAsAdmin(page);
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    await roleWin.getByTestId('role-create-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    const menuGrantNode = page.getByTestId(roleGrantMenuTestId(menu.id));
    await expect(menuGrantNode).toContainText('视图自定义按钮权限菜单');
    await expect(menuGrantNode).toContainText('2 个按钮');
    const summaryGrantNode = page.getByTestId(roleGrantButtonTestId(menu.id, summaryNode.configId));
    await expect(summaryGrantNode).toContainText('选中汇总');
    await expect(summaryGrantNode).toContainText(`menu:${menu.id}:custom:summary`);
    await expect(summaryGrantNode).toContainText('自定义');
    const secretGrantNode = page.getByTestId(roleGrantButtonTestId(menu.id, secretNode.configId));
    await expect(secretGrantNode).toContainText('保密按钮');
    await expect(secretGrantNode).toContainText(`menu:${menu.id}:custom:secret`);
    await setRoleGrantNodeChecked(page, roleGrantButtonTestId(menu.id, summaryNode.configId), true);
    await page.getByTestId('role-form-name').fill('视图自定义按钮角色');
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form')).toBeHidden();
    const roleRow = roleWin
      .getByTestId('role-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '视图自定义按钮角色' });
    await expect(roleRow).toHaveCount(1);
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('1 个按钮');

    const roles = await apiGetList<{ id: number; name: string }>(request, token, '/api/roles');
    const role = roles.find((item) => item.name === '视图自定义按钮角色')!;
    await apiPost(request, token, '/api/users', {
      username: 'e2e-view-custom-user',
      name: 'e2e-view-custom-user',
      password: 'e2e-view-custom-pass',
      roleIds: [role.id],
    });

    // 切换普通用户：仅授权的自定义按钮可见（未授权的保密按钮不显示）
    await page.getByTestId('logout').click();
    // 等待登出落地，避免 goto('/') 在 token 清除前被重定向回 /desktop
    await page.waitForURL(/\/login(\?.*)?$/, { timeout: 30_000 });
    await loginAs(page, 'e2e-view-custom-user', 'e2e-view-custom-pass');
    const icon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(icon).toBeVisible();
    await icon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await expect(viewWin.getByTestId('view-custom-button-summary')).toContainText('选中汇总');
    await expect(viewWin.getByTestId('view-custom-button-secret')).toHaveCount(0);
  });
});
