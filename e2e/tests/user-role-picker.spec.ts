import { expect, test } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiPost,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  menuIdByCode,
  openWindowByIcon,
} from '../helpers';

interface GrantButtonNode {
  configId: number;
  code: string;
}

interface GrantMenuNode {
  id: number;
  code: string | null;
  children: GrantButtonNode[];
}

/** 读取内置应用固定按钮的按钮配置 id（角色权限树） */
async function fixedConfigId(
  request: Parameters<typeof adminToken>[0],
  token: string,
  menuCode: string,
  action: string,
): Promise<number> {
  const data = (await apiGet(request, token, '/api/roles/grant-options')) as { tree: GrantMenuNode[] };
  const node = data.tree.find((item) => item.code === menuCode);
  expect(node, menuCode).toBeTruthy();
  const child = node!.children.find((item) => item.code === `menu:${node!.id}:${action}`);
  expect(child, `${menuCode}/${action}`).toBeTruthy();
  return child!.configId;
}

/** 选角色弹窗用例后清理：用户（解除角色引用）→ 角色 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true });
});

test.describe('用户管理选角色弹窗：内嵌全局 RoleTable（票 #49，Seam B）', () => {
  test('弹窗内表格多选与表单同步回填；隐藏批量删除；弹窗内新增/编辑/删除角色刷新角色表与已选角色；被引用角色不可删', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const roleA = (await apiPost(request, token, '/api/roles', { name: '角色甲', remark: '可复用角色' })) as {
      id: number;
    };
    await apiPost(request, token, '/api/roles', { name: '角色乙' });
    await apiPost(request, token, '/api/roles', { name: '角色丙' });
    // 角色甲被用户引用：选角色弹窗中仍可勾选（可分配），但不可删除
    await apiPost(request, token, '/api/users', {
      username: 'role-holder-49',
      name: '占位用户',
      password: 'holder-pass-1',
      roleIds: [roleA.id],
    });

    await loginAsAdmin(page);
    const userWin = await openWindowByIcon(page, 'user-manage');
    await userWin.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-name').fill('张三');
    await page.getByTestId('user-form-password').fill('zs-pass-123');

    // 打开选角色弹窗：内嵌角色表格（列与角色管理一致），隐藏批量删除，保留新增角色
    await page.getByTestId('user-form-roles').click();
    const pickerDialog = page.getByTestId('user-role-picker-dialog');
    await expect(pickerDialog).toBeVisible();
    const table = pickerDialog.getByTestId('user-role-picker-table');
    const rows = table.locator('.el-table__body tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(pickerDialog.getByTestId('user-role-picker-batch-delete-btn')).toHaveCount(0);
    await expect(pickerDialog.getByTestId('user-role-picker-create-btn')).toBeVisible();
    const rowA = rows.filter({ hasText: '角色甲' });
    await expect(rowA.getByTestId('user-role-picker-menu-count')).toHaveText('0 个菜单');
    await expect(rowA.getByTestId('user-role-picker-button-count')).toHaveText('0 个按钮');
    await expect(rowA.getByTestId('user-role-picker-user-count')).toHaveText('1');
    // 被引用角色在选角色弹窗中不禁用勾选（可分配给其他用户）
    await expect(rowA.locator('.el-checkbox').first()).not.toHaveClass(/is-disabled/);

    // 多选勾选：角色甲（被引用）与角色乙
    await rowA.locator('.el-checkbox').first().click();
    const rowB = rows.filter({ hasText: '角色乙' });
    await rowB.locator('.el-checkbox').first().click();
    await expect(pickerDialog).toContainText('已选 2 个角色');

    // 弹窗内编辑已勾选角色：浮层宽弹窗（约 900px）复用角色编辑，保存后关闭并刷新角色表与已选角色
    await rowB.getByTestId('user-role-picker-edit-btn').click();
    const editorDialog = page.getByTestId('role-editor-dialog');
    await expect(editorDialog).toBeVisible();
    const editorBox = await editorDialog.boundingBox();
    expect(editorBox?.width ?? 0).toBeGreaterThan(820);
    await expect(editorDialog.getByTestId('role-form-name')).toHaveValue('角色乙');
    await editorDialog.getByTestId('role-form-name').fill('角色乙改');
    await editorDialog.getByTestId('role-form-submit').click();
    await expect(editorDialog).toBeHidden();
    const rowB2 = rows.filter({ hasText: '角色乙改' });
    await expect(rowB2).toHaveCount(1);
    await expect(rowB2.locator('.el-checkbox').first()).toHaveClass(/is-checked/);
    await expect(pickerDialog).toContainText('已选 2 个角色');

    // 弹窗内新增角色：保存后关闭并刷新角色表，新角色自动勾选并同步已选角色
    await pickerDialog.getByTestId('user-role-picker-create-btn').click();
    await expect(editorDialog).toBeVisible();
    await editorDialog.getByTestId('role-form-name').fill('角色丁');
    await editorDialog.getByTestId('role-form-submit').click();
    await expect(editorDialog).toBeHidden();
    await expect(rows).toHaveCount(4);
    const rowD = rows.filter({ hasText: '角色丁' });
    await expect(rowD.locator('.el-checkbox').first()).toHaveClass(/is-checked/);
    await expect(pickerDialog).toContainText('已选 3 个角色');

    // 删除已勾选角色（新增的 角色丁）：同步取消勾选并刷新角色表
    await rowD.getByTestId('user-role-picker-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.el-message').filter({ hasText: '角色已删除' })).toBeVisible();
    await expect(rows.filter({ hasText: '角色丁' })).toHaveCount(0);
    await expect(pickerDialog).toContainText('已选 2 个角色');

    // 被用户引用的角色不可删：服务端拒绝并提示，角色仍在且保持勾选
    await rowA.getByTestId('user-role-picker-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(
      page.locator('.el-message').filter({ hasText: '角色「角色甲」已分配给用户，无法删除，请先取消用户的该角色' }),
    ).toBeVisible();
    await expect(rows.filter({ hasText: '角色甲' })).toHaveCount(1);
    await expect(rowA.locator('.el-checkbox').first()).toHaveClass(/is-checked/);

    // 确定：所选角色回填到用户表单
    await page.getByTestId('user-role-picker-confirm').click();
    await expect(pickerDialog).toBeHidden();
    const rolesTrigger = page.getByTestId('user-form-roles');
    await expect(rolesTrigger).toContainText('角色甲');
    await expect(rolesTrigger).toContainText('角色乙改');
    await expect(rolesTrigger).not.toContainText('角色丁');

    // 再次打开弹窗：表单已选角色正确回填勾选（多选同步）
    await rolesTrigger.click();
    await expect(pickerDialog).toBeVisible();
    const reopenRows = page.getByTestId('user-role-picker-table').locator('.el-table__body tbody tr');
    await expect(reopenRows.filter({ hasText: '角色甲' }).locator('.el-checkbox').first()).toHaveClass(/is-checked/);
    await expect(reopenRows.filter({ hasText: '角色乙改' }).locator('.el-checkbox').first()).toHaveClass(/is-checked/);
    await expect(reopenRows.filter({ hasText: '角色丙' }).locator('.el-checkbox').first()).not.toHaveClass(
      /is-checked/,
    );
    await page.getByTestId('user-role-picker-cancel').click();
    await expect(pickerDialog).toBeHidden();

    // 保存用户：角色回填并展示在用户列表
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    const zsRow = userWin.getByTestId('user-table').locator('.el-table__body tbody tr').filter({ hasText: 'zhangsan' });
    await expect(zsRow.getByTestId('user-roles-cell')).toContainText('角色甲');
    await expect(zsRow.getByTestId('user-roles-cell')).toContainText('角色乙改');
    await userWin.getByTestId('window-close').click();
    await expect(userWin).toHaveCount(0);
  });

  test('弹窗内角色操作按钮按角色管理固定按钮权限显隐（无按钮时仍可查看与勾选角色）', async ({ page, request }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const userMenuId = await menuIdByCode(request, token, 'user-manage');
    const roleMenuId = await menuIdByCode(request, token, 'role-manage');
    const addConfigId = await fixedConfigId(request, token, 'user-manage', 'add');
    await apiPost(request, token, '/api/roles', { name: '只读角色' });
    await createUserWithPermissions(request, token, {
      username: 'e2e-role-picker-ro',
      name: '选角色只读',
      password: 'ro-pass-123',
      roleName: '用户新增含角色只读',
      menuIds: [userMenuId, roleMenuId],
      buttonConfigIds: [addConfigId],
    });

    await loginAs(page, 'e2e-role-picker-ro', 'ro-pass-123');
    const win = await openWindowByIcon(page, 'user-manage');
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-roles').click();
    const dialog = page.getByTestId('user-role-picker-dialog');
    await expect(dialog).toBeVisible();
    const rows = dialog.getByTestId('user-role-picker-table').locator('.el-table__body tbody tr');
    // 角色表含角色夹具「只读角色」与受限用户自身的角色
    await expect(rows).toHaveCount(2);
    const readonlyRow = rows.filter({ hasText: '只读角色' }).first();
    await expect(readonlyRow).toContainText('只读角色');

    // 无角色管理按钮权限：新增/编辑/删除（及批量删除）入口均不显示
    await expect(dialog.getByTestId('user-role-picker-create-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('user-role-picker-edit-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('user-role-picker-delete-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('user-role-picker-batch-delete-btn')).toHaveCount(0);

    // 选角色勾选仍可用
    await readonlyRow.locator('.el-table-column--selection .el-checkbox').click();
    await page.getByTestId('user-role-picker-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('user-form-roles')).toContainText('只读角色');
  });
});
