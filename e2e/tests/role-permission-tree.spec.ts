import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminToken,
  apiGet,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openWindowByIcon,
  roleGrantButtonTestId,
  roleGrantMenuTestId,
  roleGrantNodeState,
  setRoleGrantNodeChecked,
} from '../helpers';

interface GrantButtonNode {
  configId: number;
  code: string;
  label: string;
}

interface GrantMenuNode {
  id: number;
  code: string | null;
  children: GrantButtonNode[];
}

interface RoleItemBody {
  id: number;
  name: string;
  menuIds: number[];
  buttonConfigIds: number[];
}

async function fixedButtons(
  request: APIRequestContext,
  token: string,
  menuCode: string,
): Promise<{ menuId: number; buttons: GrantButtonNode[] }> {
  const data = (await apiGet(request, token, '/api/roles/grant-options')) as { tree: GrantMenuNode[] };
  const node = data.tree.find((item) => item.code === menuCode);
  expect(node, menuCode).toBeTruthy();
  return { menuId: node!.id, buttons: node!.children };
}

/** 角色权限树用例后清理测试数据：用户 → 角色 → 菜单（视图/表单无创建） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, forms: true });
});

test.describe('角色管理子标签与内置应用按钮显隐（Seam B 冒烟）', () => {
  test('角色新增/编辑在窗口内子标签打开：权限树含内置应用固定按钮（无设置/工作台/按钮管理），保存关闭并刷新，子标签可手动关闭', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const appManage = await fixedButtons(request, token, 'app-manage');
    const roleManage = await fixedButtons(request, token, 'role-manage');
    const settingsMenuId = await menuIdByCode(request, token, 'settings');
    const workbenchMenuId = await menuIdByCode(request, token, 'flow-center');

    await loginAsAdmin(page);
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    const roleRows = roleWin.getByTestId('role-table').locator('.el-table__body tbody tr');
    await expect(roleRows).toHaveCount(0);

    // 新增角色：在当前窗口打开角色编辑子标签（不再是弹窗）；只有一个子标签
    await roleWin.getByTestId('role-create-btn').click();
    const createTab = roleWin.getByTestId('window-tab');
    await expect(createTab).toHaveCount(1);
    await expect(createTab).toHaveAttribute('data-tab-kind', 'role-editor');
    await expect(createTab.locator('.app-window-tab-label')).toHaveText('新建角色');
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    await expect(roleWin.getByTestId('role-grant-tree')).toBeVisible();

    // 「菜单与按钮权限」label 单行不换行；权限区无固定 max-height 内部滚动且宽度铺满、无横向溢出
    const grantFormItem = roleWin.locator('.el-form-item', { hasText: '菜单与按钮权限' });
    const grantLabel = grantFormItem.locator('.el-form-item__label');
    const labelTextHeight = await grantLabel.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().height;
    });
    expect(labelTextHeight).toBeLessThan(28);
    await expect.poll(() => grantLabel.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap');
    const grantSection = roleWin.getByTestId('role-grant-options');
    await expect.poll(() => grantSection.evaluate((el) => getComputedStyle(el).maxHeight)).toBe('none');
    const grantLayout = await grantFormItem.evaluate((item) => {
      const content = item.querySelector('.el-form-item__content')!;
      const section = item.querySelector('.grant-section')!;
      return {
        sectionWidth: section.getBoundingClientRect().width,
        contentWidth: content.getBoundingClientRect().width,
        overflowX: section.scrollWidth - section.clientWidth,
      };
    });
    expect(grantLayout.sectionWidth).toBeGreaterThan(grantLayout.contentWidth - 2);
    expect(grantLayout.overflowX).toBeLessThanOrEqual(2);

    // 权限树聚合内置应用固定按钮：应用管理 3 个按钮、角色管理 3 个按钮；设置/工作台无按钮；无按钮管理应用
    const appNode = page.getByTestId(roleGrantMenuTestId(appManage.menuId));
    await expect(appNode).toBeVisible();
    await expect(appNode).toContainText('应用管理');
    await expect(appNode).toContainText('3 个按钮');
    await expect(page.getByTestId(roleGrantMenuTestId(roleManage.menuId))).toContainText('3 个按钮');
    await expect(page.getByTestId(roleGrantMenuTestId(settingsMenuId))).not.toContainText('个按钮');
    await expect(page.getByTestId(roleGrantMenuTestId(workbenchMenuId))).not.toContainText('个按钮');
    await expect(page.locator('[data-testid="role-grant-tree"] [data-menu-code="button-manage"]')).toHaveCount(0);
    const addNode = page.getByTestId(roleGrantButtonTestId(appManage.menuId, appManage.buttons[0].configId));
    await expect(addNode).toContainText('新增');
    await expect(addNode).toContainText(`menu:${appManage.menuId}:add`);
    await expect(addNode).toContainText('标准');

    // 勾选按钮联动父菜单半选/全选；取消菜单连带取消按钮
    await setRoleGrantNodeChecked(page, roleGrantButtonTestId(appManage.menuId, appManage.buttons[0].configId), true);
    await expect.poll(() => roleGrantNodeState(page, roleGrantMenuTestId(appManage.menuId))).toBe('indeterminate');
    await setRoleGrantNodeChecked(page, roleGrantMenuTestId(appManage.menuId), true);
    for (const button of appManage.buttons) {
      await expect
        .poll(() => roleGrantNodeState(page, roleGrantButtonTestId(appManage.menuId, button.configId)))
        .toBe('checked');
    }
    await setRoleGrantNodeChecked(page, roleGrantMenuTestId(appManage.menuId), false);
    for (const button of appManage.buttons) {
      await expect
        .poll(() => roleGrantNodeState(page, roleGrantButtonTestId(appManage.menuId, button.configId)))
        .not.toBe('checked');
    }

    // 最终勾选应用管理全部固定按钮并保存：子标签自动关闭，角色列表刷新并显示权限数
    await setRoleGrantNodeChecked(page, roleGrantMenuTestId(appManage.menuId), true);
    await roleWin.getByTestId('role-form-name').fill('应用管理角色');
    await page.getByTestId('role-form-submit').click();
    await expect(createTab).toHaveCount(0);
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    const roleRow = roleRows.filter({ hasText: '应用管理角色' });
    await expect(roleRow).toHaveCount(1);
    await expect(roleRow.getByTestId('role-menu-count')).toHaveText('1 个菜单');
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('3 个按钮');

    // 编辑角色：再次以子标签打开并回显勾选；手动关闭子标签不保存且列表不变
    await roleRow.getByTestId('role-edit-btn').click();
    const editTab = roleWin.getByTestId('window-tab');
    await expect(editTab).toHaveCount(1);
    await expect(editTab).toHaveAttribute('data-tab-kind', 'role-editor');
    await expect(editTab.locator('.app-window-tab-label')).toHaveText('编辑角色：应用管理角色');
    await expect(roleWin.getByTestId('role-form-name')).toHaveValue('应用管理角色');
    for (const button of appManage.buttons) {
      await expect
        .poll(() => roleGrantNodeState(page, roleGrantButtonTestId(appManage.menuId, button.configId)))
        .toBe('checked');
    }
    await expect.poll(() => roleGrantNodeState(page, roleGrantMenuTestId(appManage.menuId))).toBe('checked');
    await editTab.getByTestId('window-tab-close').click();
    await expect(editTab).toHaveCount(0);
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('3 个按钮');

    // 再次编辑：取消删除按钮并保存 → 子标签关闭、列表刷新为 2 个按钮，接口数据一致
    await roleRow.getByTestId('role-edit-btn').click();
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    await expect
      .poll(() => roleGrantNodeState(page, roleGrantButtonTestId(appManage.menuId, appManage.buttons[2].configId)))
      .toBe('checked');
    await setRoleGrantNodeChecked(page, roleGrantButtonTestId(appManage.menuId, appManage.buttons[2].configId), false);
    await page.getByTestId('role-form-submit').click();
    await expect(roleWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('2 个按钮');

    const roles = (await apiGet(request, token, '/api/roles?pageSize=100')) as { list: RoleItemBody[] };
    const savedRole = roles.list.find((role) => role.name === '应用管理角色')!;
    expect(savedRole.menuIds).toEqual([appManage.menuId]);
    expect(savedRole.buttonConfigIds).toEqual(
      [appManage.buttons[0].configId, appManage.buttons[1].configId].sort((a, b) => a - b),
    );

    await roleWin.getByTestId('window-close').click();
    await expect(roleWin).toHaveCount(0);
  });

  test('非 admin 缺内置应用按钮权限时操作按钮隐藏，直接调用接口返回 403；admin 正常', async ({ page, request }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const appManage = await fixedButtons(request, token, 'app-manage');
    const addConfig = appManage.buttons.find((button) => button.code === `menu:${appManage.menuId}:add`)!;

    // 普通角色：仅应用管理菜单权限 + 新增按钮权限（无编辑/删除权限）
    await createUserWithPermissions(request, token, {
      username: 'e2e-app-adder',
      name: '应用新增员',
      password: 'e2e-app-adder-pass',
      roleName: '应用新增角色',
      menuIds: [appManage.menuId],
      buttonConfigIds: [addConfig.configId],
    });
    const userToken = await loginToken(request, 'e2e-app-adder', 'e2e-app-adder-pass');
    const me = (await apiGet(request, userToken, '/api/auth/me')) as { buttonCodes: string[] };
    expect(me.buttonCodes).toEqual([`menu:${appManage.menuId}:add`]);

    // 直接调用未授权接口返回 403（编辑/删除/批量删除）
    const deniedEdit = await request.put(`/api/menus/${appManage.menuId}`, {
      headers: { Authorization: `Bearer ${userToken}` },
      data: { name: '无权编辑' },
    });
    expect(deniedEdit.status()).toBe(403);
    expect((await deniedEdit.json()).message).toContain('缺少按钮权限');
    const deniedDelete = await request.delete(`/api/menus/${appManage.menuId}`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(deniedDelete.status()).toBe(403);
    const deniedBatch = await request.post('/api/menus/batch-delete', {
      headers: { Authorization: `Bearer ${userToken}` },
      data: { ids: [appManage.menuId] },
    });
    expect(deniedBatch.status()).toBe(403);
    // 未授权菜单管理接口仍 403
    const deniedRoleList = await request.get('/api/roles', { headers: { Authorization: `Bearer ${userToken}` } });
    expect(deniedRoleList.status()).toBe(403);

    // 页面按钮按权限显隐：仅显示「新增菜单」，编辑/删除/批量删除与勾选列隐藏
    await loginAs(page, 'e2e-app-adder', 'e2e-app-adder-pass');
    const win = await openWindowByIcon(page, 'app-manage');
    await expect(win.getByTestId('menu-manage-page')).toBeVisible();
    await expect(win.getByTestId('menu-create-btn')).toBeVisible();
    await expect(win.getByTestId('menu-batch-delete-btn')).toHaveCount(0);
    await expect(win.getByTestId('menu-edit-btn')).toHaveCount(0);
    await expect(win.getByTestId('menu-delete-btn')).toHaveCount(0);
    await expect(win.getByTestId('menu-table').locator('.el-table__body .el-checkbox')).toHaveCount(0);
    // 只读列表仍可见（应用管理菜单权限）
    await expect(win.getByTestId('menu-table').locator('.el-table__body tbody tr')).toHaveCount(10);
    await win.getByTestId('window-close').click();
    await expect(win).toHaveCount(0);

    // admin 正常：全部操作按钮可见
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await loginAsAdmin(page);
    const adminWin = await openWindowByIcon(page, 'app-manage');
    await expect(adminWin.getByTestId('menu-create-btn')).toBeVisible();
    await expect(adminWin.getByTestId('menu-batch-delete-btn')).toBeVisible();
    await expect(adminWin.getByTestId('menu-edit-btn').first()).toBeVisible();
    await expect(adminWin.getByTestId('menu-delete-btn').first()).toBeVisible();
    await adminWin.getByTestId('window-close').click();
  });
});
