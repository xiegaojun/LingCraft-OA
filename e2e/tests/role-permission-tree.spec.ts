import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  loginToken,
  openWindowByIcon,
  roleGrantButtonTestId,
  roleGrantMenuTestId,
  roleGrantNodeState,
  setRoleGrantNodeChecked,
} from '../helpers';

const SIMPLE_FIELDS = [{ name: 'title', label: '标题', type: 'input', required: true }];

interface MenuButtonConfig {
  id: number;
  buttonId: number;
  buttonCode: string;
  label: string;
}

interface RoleItemBody {
  id: number;
  name: string;
  menuIds: number[];
  buttonConfigIds: number[];
  buttonIds: number[];
}

async function listMenuConfigs(request: APIRequestContext, token: string, menuId: number): Promise<MenuButtonConfig[]> {
  const data = (await apiGet(request, token, `/api/menus/${menuId}/button-configs`)) as {
    configs: MenuButtonConfig[];
  };
  return data.configs;
}

async function createViewMenuFixture(
  request: APIRequestContext,
  token: string,
  suffix: string,
): Promise<{
  formId: number;
  menuId: number;
  configsByCode: Map<string, MenuButtonConfig>;
}> {
  const form = (await apiPost(request, token, '/api/forms', {
    name: `E2E权限树表单${suffix}`,
    fields: SIMPLE_FIELDS,
  })) as { id: number };
  const view = (await apiPost(request, token, '/api/views', {
    name: `E2E权限树视图${suffix}`,
    formId: form.id,
  })) as { id: number };
  const menu = (await apiPost(request, token, '/api/menus', {
    name: `E2E权限树台账${suffix}`,
    icon: '📋',
    sort: 60,
    contentType: 'view',
    target: String(view.id),
  })) as { id: number };
  const configs = await listMenuConfigs(request, token, menu.id);
  return {
    formId: form.id,
    menuId: menu.id,
    configsByCode: new Map(configs.map((config) => [config.buttonCode, config])),
  };
}

/** 角色权限树用例后清理测试数据：用户 → 角色 → 按钮 → 菜单 → 视图 → 表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    buttons: true,
    menus: true,
    views: true,
    forms: true,
  });
});

test.describe('角色权限树与按钮权限（Seam B 冒烟）', () => {
  test('角色编辑弹窗权限树：勾选按钮联动父菜单半选、菜单取消连带取消按钮、保存与回显正确', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const token = await adminToken(request);
    const fixture = await createViewMenuFixture(request, token, '树');
    const { menuId, configsByCode } = fixture;
    const addDef = configsByCode.get('action:add')!;
    const editDef = configsByCode.get('action:edit')!;
    const deleteDef = configsByCode.get('action:delete')!;
    const viewDef = configsByCode.get('action:view')!;
    // 自定义菜单按钮本地名称：权限树展示本地名称与按钮定义名称
    const updateMenu = await apiPut(request, token, `/api/menus/${menuId}`, {
      buttonConfigs: [
        { buttonId: addDef.buttonId, label: '新增订单' },
        { buttonId: editDef.buttonId, label: '编辑订单' },
        { buttonId: deleteDef.buttonId, label: '删除订单' },
        { buttonId: viewDef.buttonId, label: '查看订单' },
      ],
    });
    expect(updateMenu).toBeTruthy();
    const updatedConfigs = await listMenuConfigs(request, token, menuId);
    const addConfig = updatedConfigs.find((config) => config.buttonCode === 'action:add')!;
    const editConfig = updatedConfigs.find((config) => config.buttonCode === 'action:edit')!;
    const deleteConfig = updatedConfigs.find((config) => config.buttonCode === 'action:delete')!;
    const viewConfig = updatedConfigs.find((config) => config.buttonCode === 'action:view')!;

    const menuTestId = roleGrantMenuTestId(menuId);
    const addTestId = roleGrantButtonTestId(menuId, addConfig.id);
    const editTestId = roleGrantButtonTestId(menuId, editConfig.id);
    const deleteTestId = roleGrantButtonTestId(menuId, deleteConfig.id);
    const viewTestId = roleGrantButtonTestId(menuId, viewConfig.id);

    await loginAsAdmin(page);
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    await roleWin.getByTestId('role-create-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await page.getByTestId('role-form-name').fill('E2E权限树角色');
    await expect(page.getByTestId('role-grant-tree')).toBeVisible();

    // 菜单为父节点、按钮配置为子节点：显示本地名称/定义名称/有效权限码
    const menuNode = page.getByTestId(menuTestId);
    await expect(menuNode).toBeVisible();
    await expect(menuNode).toContainText('E2E权限树台账树');
    await expect(menuNode).toContainText('4 个按钮');
    const addNode = page.getByTestId(addTestId);
    await expect(addNode).toContainText('新增订单');
    await expect(addNode).toContainText('新增');
    await expect(addNode).toContainText(`menu:${menuId}:add`);
    await expect(addNode).toContainText('标准');

    // 勾选按钮：父菜单半选（indeterminate），其余未勾选按钮保持未选
    await setRoleGrantNodeChecked(page, addTestId, true);
    await expect.poll(() => roleGrantNodeState(page, menuTestId)).toBe('indeterminate');
    expect(await roleGrantNodeState(page, editTestId)).toBe('unchecked');
    await setRoleGrantNodeChecked(page, editTestId, true);
    await expect.poll(() => roleGrantNodeState(page, menuTestId)).toBe('indeterminate');

    // 点击父菜单（半选→全选）连带勾选全部按钮；再点击父菜单连带取消其下全部按钮
    await setRoleGrantNodeChecked(page, menuTestId, true);
    for (const testId of [addTestId, editTestId, deleteTestId, viewTestId]) {
      await expect.poll(() => roleGrantNodeState(page, testId)).toBe('checked');
    }
    await setRoleGrantNodeChecked(page, menuTestId, false);
    for (const testId of [addTestId, editTestId, deleteTestId, viewTestId]) {
      await expect.poll(() => roleGrantNodeState(page, testId)).not.toBe('checked');
    }
    await expect.poll(() => roleGrantNodeState(page, menuTestId)).toBe('unchecked');

    // 最终勾选 新增 + 编辑 两个按钮：父菜单半选，保存后回显
    await setRoleGrantNodeChecked(page, addTestId, true);
    await setRoleGrantNodeChecked(page, editTestId, true);
    await expect.poll(() => roleGrantNodeState(page, menuTestId)).toBe('indeterminate');
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form')).toBeHidden();

    const roleRows = roleWin.getByTestId('role-table').locator('.el-table__body tbody tr');
    const roleRow = roleRows.filter({ hasText: 'E2E权限树角色' });
    await expect(roleRow).toHaveCount(1);
    await expect(roleRow.getByTestId('role-menu-count')).toHaveText('1 个菜单');
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('2 个按钮');

    // 回显：已授权按钮勾选、未授权按钮未选、父菜单半选；父菜单权限（menuIds）同时保存
    await roleRow.getByTestId('role-edit-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await expect(page.getByTestId('role-form-name')).toHaveValue('E2E权限树角色');
    await expect.poll(() => roleGrantNodeState(page, addTestId)).toBe('checked');
    await expect.poll(() => roleGrantNodeState(page, editTestId)).toBe('checked');
    expect(await roleGrantNodeState(page, deleteTestId)).toBe('unchecked');
    expect(await roleGrantNodeState(page, viewTestId)).toBe('unchecked');
    await expect.poll(() => roleGrantNodeState(page, menuTestId)).toBe('indeterminate');

    const roles = await apiGetList<RoleItemBody>(request, token, '/api/roles');
    const savedRole = roles.find((role) => role.name === 'E2E权限树角色')!;
    expect(savedRole.menuIds).toEqual([menuId]);
    expect(savedRole.buttonConfigIds).toEqual([addConfig.id, editConfig.id].sort((a, b) => a - b));

    // 追加勾选删除按钮并保存，重新打开回显 3 个按钮仍半选
    await setRoleGrantNodeChecked(page, deleteTestId, true);
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form')).toBeHidden();
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('3 个按钮');
    await roleRow.getByTestId('role-edit-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await expect.poll(() => roleGrantNodeState(page, deleteTestId)).toBe('checked');
    await expect.poll(() => roleGrantNodeState(page, menuTestId)).toBe('indeterminate');
    await page.getByTestId('role-form-cancel').click();
    await expect(page.getByTestId('role-form')).toBeHidden();
    await roleWin.getByTestId('window-close').click();
    await expect(roleWin).toHaveCount(0);
  });

  test('按钮显隐：按按钮配置授予新增/编辑的普通用户可见对应按钮，未授权删除按钮隐藏且接口 403', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const token = await adminToken(request);
    const { formId, menuId, configsByCode } = await createViewMenuFixture(request, token, '显隐');
    const addConfig = configsByCode.get('action:add')!;
    const editConfig = configsByCode.get('action:edit')!;
    const record = (await apiPost(request, token, `/api/forms/${formId}/records`, { title: '现有订单' })) as {
      id: number;
    };

    await createUserWithPermissions(request, token, {
      username: 'e2e-tree-viewer',
      name: '权限树用户',
      password: 'e2e-tree-pass',
      roleName: 'E2E权限树按钮角色',
      menuIds: [menuId],
      buttonConfigIds: [addConfig.id, editConfig.id],
    });
    const userToken = await loginToken(request, 'e2e-tree-viewer', 'e2e-tree-pass');
    const me = (await apiGet(request, userToken, '/api/auth/me')) as { buttonCodes: string[] };
    expect(me.buttonCodes).toEqual([`menu:${menuId}:add`, `menu:${menuId}:edit`]);

    // 未授权删除按钮：携带视图菜单 X-Menu-Id 调用删除接口返回 403
    const deniedDelete = await request.delete(`/api/forms/${formId}/records/${record.id}`, {
      headers: { Authorization: `Bearer ${userToken}`, 'X-Menu-Id': String(menuId) },
    });
    expect(deniedDelete.status()).toBe(403);

    await loginAs(page, 'e2e-tree-viewer', 'e2e-tree-pass');
    const icon = page.locator('.desktop-icon').filter({ hasText: 'E2E权限树台账显隐' });
    await expect(icon).toBeVisible();
    const menuKey = await icon.getAttribute('data-menu-id');
    expect(menuKey).toBeTruthy();
    await icon.dblclick();
    const win = page.locator(`[data-testid="window"][data-menu-id="${menuKey}"]`);
    await expect(win).toBeVisible();
    await expect(win.getByTestId('view-runtime-name')).toHaveText('E2E权限树视图显隐');
    await expect(win.getByTestId('view-runtime-table').locator('.el-table__body tbody tr')).toHaveCount(1);
    await expect(win.getByTestId('view-add-btn')).toBeVisible();
    await expect(win.getByTestId('view-row-edit-btn')).toHaveCount(1);
    await expect(win.getByTestId('view-row-delete-btn')).toHaveCount(0);
  });
});
