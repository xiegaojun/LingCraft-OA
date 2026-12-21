import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  adminToken,
  apiGet,
  apiPost,
  cleanupTestData,
  createUserWithPermissions,
  fixedButtonConfigId,
  loginAs,
  loginAsAdmin,
  menuIdByCode,
  openWindowByIcon,
} from '../helpers';

function deptNodes(win: Locator): Locator {
  return win.locator('[data-testid="org-tree"] .dept-node');
}

function userRows(dialog: Locator): Locator {
  return dialog.getByTestId('org-users-table').locator('.el-table__body tbody tr');
}

/** 组织架构部门用户弹窗用例后清理：用户（解除角色引用）→ 角色 → 非总部部门 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
});

test.describe('组织架构「用户」弹窗（全局 UserTable，票 #49，Seam B）', () => {
  test('节点「用户」按钮弹出部门用户表格：按部门过滤（含兼任）、搜索分页、新增预填主部门、仅删除并刷新用户数', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootId = tree.find((node) => node.name === '总部')!.id;
    const rdDept = (await apiPost(request, token, '/api/depts', { name: '研发部', parentId: rootId })) as {
      id: number;
    };
    const marketDept = (await apiPost(request, token, '/api/depts', { name: '市场部', parentId: rootId })) as {
      id: number;
    };
    // zhang：主部门市场部 + 兼任研发部；li：主部门研发部；wang：主部门市场部
    await apiPost(request, token, '/api/users', {
      username: 'zhangsan',
      name: '张三',
      password: 'zs-pass-123',
      deptIds: [rdDept.id, marketDept.id],
      primaryDeptId: marketDept.id,
    });
    await apiPost(request, token, '/api/users', {
      username: 'lisi',
      name: '李四',
      password: 'ls-pass-123',
      deptIds: [rdDept.id],
      primaryDeptId: rdDept.id,
    });
    await apiPost(request, token, '/api/users', {
      username: 'wangwu',
      name: '王五',
      password: 'ww-pass-123',
      deptIds: [marketDept.id],
      primaryDeptId: marketDept.id,
    });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    await expect(win.getByTestId('org-manage-page')).toBeVisible();
    const rdNode = deptNodes(win).filter({ hasText: '研发部' });
    await expect(rdNode).toContainText('用户：2');
    await expect(rdNode.getByTestId('org-node-user')).toBeVisible();

    // 打开研发部用户弹窗：主部门或任一所属部门为研发部的用户（含兼任的 zhangsan），不含 wangwu 与总部 admin
    await rdNode.getByTestId('org-node-user').click();
    const dialog = page.getByTestId('org-users-dialog');
    await expect(dialog).toBeVisible();
    const rows = userRows(dialog);
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'zhangsan' })).toContainText('张三');
    await expect(rows.filter({ hasText: 'zhangsan' })).toContainText('市场部（主）');
    await expect(rows.filter({ hasText: 'zhangsan' })).toContainText('研发部');
    await expect(rows.filter({ hasText: 'lisi' })).toContainText('李四');
    await expect(rows.filter({ hasText: 'wangwu' })).toHaveCount(0);
    await expect(rows.filter({ hasText: 'admin' })).toHaveCount(0);

    // 行操作仅保留「删除」；无批量删除与勾选列
    await expect(dialog.getByTestId('org-users-edit-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-toggle-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-reset-pwd-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-delete-btn')).toHaveCount(2);
    await expect(dialog.getByTestId('org-users-batch-delete-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-table').locator('.el-table__body .el-checkbox')).toHaveCount(0);

    // 搜索与重置（弹窗内仍按部门范围过滤）
    await dialog.getByTestId('org-users-search-input').fill('李四');
    await dialog.getByTestId('org-users-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('lisi');
    await dialog.getByTestId('org-users-reset-btn').click();
    await expect(rows).toHaveCount(2);

    // 新增用户：打开用户表单预填该部门为主部门，保存后刷新弹窗列表与部门用户数
    await dialog.getByTestId('org-users-create-btn').click();
    const form = page.getByTestId('user-form');
    await expect(form).toBeVisible();
    await expect(page.getByTestId('user-form-dept')).toContainText('研发部（主）');
    await expect(page.getByTestId('user-form-primary-dept')).toContainText('研发部');
    await page.getByTestId('user-form-name').fill('赵六');
    await expect(page.getByTestId('user-form-username')).toHaveValue('zhaoliu');
    await page.getByTestId('user-form-password').fill('zl-pass-123');
    await page.getByTestId('user-form-submit').click();
    await expect(form).toBeHidden();
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: 'zhaoliu' })).toContainText('研发部（主）');
    await expect(deptNodes(win).filter({ hasText: '研发部' })).toContainText('用户：3');

    // 删除 lisi：确认后从列表移除，并刷新部门用户数
    await rows.filter({ hasText: 'lisi' }).getByTestId('org-users-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.el-message').filter({ hasText: '用户已删除' })).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'lisi' })).toHaveCount(0);
    await expect(deptNodes(win).filter({ hasText: '研发部' })).toContainText('用户：2');

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(deptNodes(win).filter({ hasText: '研发部' })).toContainText('用户：2');
    await win.getByTestId('window-close').click();
    await expect(win).toHaveCount(0);
  });

  test('「用户」按钮受组织架构固定按钮权限控制；仅有组织架构·用户权限可查看/新增但无删除入口', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const admin = await adminToken(request);
    const orgMenuId = await menuIdByCode(request, admin, 'org-manage');
    const orgUserConfigId = await fixedButtonConfigId(request, admin, 'org-manage', 'user');
    const tree = (await apiGet(request, admin, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootId = tree.find((node) => node.name === '总部')!.id;
    const rdDept = (await apiPost(request, admin, '/api/depts', { name: '研发部', parentId: rootId })) as {
      id: number;
    };
    await apiPost(request, admin, '/api/users', {
      username: 'dept-member',
      name: '部门成员',
      password: 'member-pass-1',
      deptIds: [rdDept.id],
      primaryDeptId: rdDept.id,
    });
    // 仅组织架构·用户权限（无用户管理权限）
    await createUserWithPermissions(request, admin, {
      username: 'e2e-org-user-dialog',
      name: '组织用户管理员',
      password: 'org-user-pass-1',
      roleName: '组织架构用户角色',
      menuIds: [orgMenuId],
      buttonConfigIds: [orgUserConfigId],
    });
    // 组织架构菜单权限但无任何按钮权限：不显示「用户」按钮
    await createUserWithPermissions(request, admin, {
      username: 'e2e-org-no-user-btn',
      name: '组织架构只读',
      password: 'org-read-pass-1',
      roleName: '组织架构只读角色',
      menuIds: [orgMenuId],
    });

    // 仅组织架构·用户权限：可打开部门用户弹窗、可新增（预填主部门），但不显示删除入口
    await loginAs(page, 'e2e-org-user-dialog', 'org-user-pass-1');
    const win = await openWindowByIcon(page, 'org-manage');
    const rdNode = deptNodes(win).filter({ hasText: '研发部' });
    await expect(rdNode.getByTestId('org-node-user')).toBeVisible();
    await rdNode.getByTestId('org-node-user').click();
    const dialog = page.getByTestId('org-users-dialog');
    await expect(dialog).toBeVisible();
    const rows = userRows(dialog);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('dept-member');
    await expect(dialog.getByTestId('org-users-delete-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-create-btn')).toBeVisible();

    await dialog.getByTestId('org-users-create-btn').click();
    const form = page.getByTestId('user-form');
    await expect(form).toBeVisible();
    await expect(page.getByTestId('user-form-dept')).toContainText('研发部（主）');
    await page.getByTestId('user-form-name').fill('钱七');
    await expect(page.getByTestId('user-form-username')).toHaveValue('qianqi');
    await page.getByTestId('user-form-password').fill('qq-pass-123');
    await page.getByTestId('user-form-submit').click();
    await expect(form).toBeHidden();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'qianqi' })).toContainText('研发部（主）');
    await expect(deptNodes(win).filter({ hasText: '研发部' })).toContainText('用户：2');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await win.getByTestId('window-close').click();
    await expect(win).toHaveCount(0);

    // 无「用户」按钮权限：组织架构节点不显示「用户」按钮
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await loginAs(page, 'e2e-org-no-user-btn', 'org-read-pass-1');
    const win2 = await openWindowByIcon(page, 'org-manage');
    await expect(deptNodes(win2).filter({ hasText: '研发部' })).toBeVisible();
    await expect(win2.getByTestId('org-node-user')).toHaveCount(0);
    await win2.getByTestId('window-close').click();
    await expect(win2).toHaveCount(0);
  });
});
