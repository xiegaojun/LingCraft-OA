import { expect, test, type Locator, type Page } from '@playwright/test';

const TOKEN_STORAGE_KEY = 'lingcraft_oa_token';

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
}

async function loginAsAdmin(page: Page): Promise<void> {
  await login(page, 'admin', '123456');
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

function windowFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="window"][data-menu-code="${menuCode}"]`);
}

async function openWindowByIcon(page: Page, menuCode: string): Promise<Locator> {
  await page.getByTestId(`desktop-icon-${menuCode}`).dblclick();
  const win = windowFor(page, menuCode);
  await expect(win).toBeVisible();
  return win;
}

async function closeWindow(page: Page, menuCode: string): Promise<void> {
  await windowFor(page, menuCode).getByTestId('window-close').click();
  await expect(windowFor(page, menuCode)).toHaveCount(0);
}

/** 当前打开的下拉框中点选指定文本的选项 */
async function pickSelectOption(page: Page, selectTestId: string, optionText: string): Promise<void> {
  await page.getByTestId(selectTestId).click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
}

function roleRows(win: Locator): Locator {
  return win.getByTestId('role-table').locator('.el-table__body tbody tr');
}

/**
 * 每个用例后通过 HTTP API 清理测试数据：先删非内置用户（解除角色引用），再删全部角色，
 * 保证角色基线与用户基线（仅 admin）不被破坏。
 */
test.afterEach(async ({ request }) => {
  const loginRes = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  if (!loginRes.ok()) return;
  const token = (await loginRes.json()).data.token as string;
  const headers = { Authorization: `Bearer ${token}` };

  const usersRes = await request.get('/api/users', { headers });
  if (usersRes.ok()) {
    for (const user of (await usersRes.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!user.isBuiltin) {
        await request.delete(`/api/users/${user.id}`, { headers });
      }
    }
  }

  const rolesRes = await request.get('/api/roles', { headers });
  if (rolesRes.ok()) {
    for (const role of (await rolesRes.json()).data as Array<{ id: number }>) {
      await request.delete(`/api/roles/${role.id}`, { headers });
    }
  }
});

test.describe('角色管理与权限生效（Seam B 冒烟）', () => {
  test('管理员建角色授权 → 分配用户 → 该用户登录仅见授权菜单图标且被拒绝访问未授权接口', async ({ page, request }) => {
    await loginAsAdmin(page);

    // ---------- 角色管理：新增角色并只勾选「用户管理」菜单权限 ----------
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    await expect(roleRows(roleWin)).toHaveCount(0);

    await roleWin.getByTestId('role-create-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await page.getByTestId('role-form-name').fill('用户管理员');
    await page.getByTestId('role-form-remark').fill('仅能维护用户');
    await page.getByTestId('role-menu-user-manage').click();
    // 未授权其他菜单：其余菜单复选框保持未选中
    await expect(page.getByTestId('role-menu-role-manage')).not.toHaveClass(/is-checked/);
    await expect(page.getByTestId('role-menu-app-manage')).not.toHaveClass(/is-checked/);
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form')).toBeHidden();

    const roleRow = roleRows(roleWin).filter({ hasText: '用户管理员' });
    await expect(roleRow).toHaveCount(1);
    await expect(roleRow).toContainText('仅能维护用户');
    await expect(roleRow.getByTestId('role-menu-count')).toHaveText('1 个菜单');
    await expect(roleRow.getByTestId('role-button-count')).toHaveText('0 个按钮');
    await expect(roleRow.getByTestId('role-user-count')).toHaveText('0');

    // 名称唯一：重复创建在对话框内明确报错
    await roleWin.getByTestId('role-create-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await page.getByTestId('role-form-name').fill('用户管理员');
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form-error')).toContainText('角色名称「用户管理员」已存在');
    await page.getByTestId('role-form-cancel').click();
    await expect(page.getByTestId('role-form')).toBeHidden();

    // 编辑角色：追加「个人中心」菜单权限并保存，再取消；菜单权限勾选状态可回显
    await roleRow.getByTestId('role-edit-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await expect(page.getByTestId('role-form-name')).toHaveValue('用户管理员');
    await expect(page.getByTestId('role-menu-user-manage')).toHaveClass(/is-checked/);
    await page.getByTestId('role-menu-profile').click();
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form')).toBeHidden();
    await expect(roleRow.getByTestId('role-menu-count')).toHaveText('2 个菜单');

    await roleRow.getByTestId('role-edit-btn').click();
    await expect(page.getByTestId('role-form')).toBeVisible();
    await expect(page.getByTestId('role-menu-profile')).toHaveClass(/is-checked/);
    await page.getByTestId('role-menu-profile').click();
    await page.getByTestId('role-form-submit').click();
    await expect(page.getByTestId('role-form')).toBeHidden();
    await expect(roleRow.getByTestId('role-menu-count')).toHaveText('1 个菜单');

    await closeWindow(page, 'role-manage');

    // ---------- 用户管理：新增用户并分配角色「用户管理员」 ----------
    const userWin = await openWindowByIcon(page, 'user-manage');
    await expect(userWin.getByTestId('user-manage-page')).toBeVisible();
    const userRows = userWin.getByTestId('user-table').locator('.el-table__body tbody tr');

    await userWin.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-username').fill('zhangsan');
    await page.getByTestId('user-form-name').fill('张三');
    await page.getByTestId('user-form-password').fill('zs-pass-123');
    await pickSelectOption(page, 'user-form-roles', '用户管理员');
    // 填充手机号以收起多选下拉，再提交表单
    await page.getByTestId('user-form-phone').fill('13800000009');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();

    const zsRow = userRows.filter({ hasText: 'zhangsan' });
    await expect(zsRow).toHaveCount(1);
    await expect(zsRow.getByTestId('user-roles-cell')).toContainText('用户管理员');
    await closeWindow(page, 'user-manage');

    // 角色被用户引用时不可删除并给出明确提示
    const roleWinAgain = await openWindowByIcon(page, 'role-manage');
    const roleRowAgain = roleRows(roleWinAgain).filter({ hasText: '用户管理员' });
    await expect(roleRowAgain.getByTestId('role-user-count')).toHaveText('1');
    await roleRowAgain.getByTestId('role-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(
      page.locator('.el-message').filter({ hasText: '角色「用户管理员」已分配给用户，无法删除，请先取消用户的该角色' }),
    ).toBeVisible();
    await expect(roleRowAgain).toHaveCount(1);
    await closeWindow(page, 'role-manage');

    // ---------- 退出 admin，以 zhangsan 登录：桌面只显示有菜单权限的图标 ----------
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await login(page, 'zhangsan', 'zs-pass-123');

    await expect(page.getByTestId('current-user')).toContainText('张三');
    await expect(page.getByTestId('desktop-icon-user-manage')).toBeVisible();
    await expect(page.getByTestId('desktop-icon-label')).toHaveCount(1);
    await expect(page.getByTestId('desktop-icon-label')).toHaveText('用户管理');
    await expect(page.getByTestId('desktop-icon-app-manage')).toHaveCount(0);
    await expect(page.getByTestId('desktop-icon-role-manage')).toHaveCount(0);
    await expect(page.getByTestId('desktop-icon-profile')).toHaveCount(0);
    await expect(page.getByTestId('desktop-icon-flow-center')).toHaveCount(0);

    // 被授权的用户管理窗口可正常打开并加载数据；未授权接口返回 403
    const token = await page.evaluate((key) => localStorage.getItem(key), TOKEN_STORAGE_KEY);
    expect(token).toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };

    const myMenus = await request.get('/api/menus/mine', { headers });
    expect(myMenus.status()).toBe(200);
    expect(((await myMenus.json()).data as Array<{ code: string | null }>).map((item) => item.code)).toEqual([
      'user-manage',
    ]);
    const me = await request.get('/api/auth/me', { headers });
    expect(me.status()).toBe(200);
    expect((await me.json()).data).toMatchObject({ username: 'zhangsan', menuCodes: ['user-manage'] });

    for (const url of ['/api/roles', '/api/menus', '/api/depts/tree', '/api/buttons', '/api/forms']) {
      const denied = await request.get(url, { headers });
      expect(denied.status(), url).toBe(403);
      expect((await denied.json()).code).toBe(403);
    }
    const allowedUsers = await request.get('/api/users', { headers });
    expect(allowedUsers.status()).toBe(200);

    const zhangsanUserWin = await openWindowByIcon(page, 'user-manage');
    await expect(zhangsanUserWin.getByTestId('user-manage-page')).toBeVisible();
    const rowsForZhang = zhangsanUserWin.getByTestId('user-table').locator('.el-table__body tbody tr');
    await expect(rowsForZhang).toHaveCount(2);
    await expect(rowsForZhang.filter({ hasText: 'zhangsan' })).toContainText('张三');
    await closeWindow(page, 'user-manage');
  });
});
