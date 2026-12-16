import { expect, test, type Locator, type Page } from '@playwright/test';

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('123456');
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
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

/** 当前打开的下拉框中点选指定文本的选项 */
async function pickSelectOption(page: Page, selectTestId: string, optionText: string): Promise<void> {
  await page.getByTestId(selectTestId).click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
}

function deptNodes(win: Locator): Locator {
  return win.locator('[data-testid="org-tree"] .dept-node');
}

function userRows(win: Locator): Locator {
  return win.getByTestId('user-table').locator('.el-table__body tbody tr');
}

/**
 * 每个用例后通过 HTTP API 清理测试数据：
 * 删除非内置用户与非「总部」部门（先删子部门），保证组织基线（仅 admin 与总部）不被破坏。
 */
test.afterEach(async ({ request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: '123456' } });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = { Authorization: `Bearer ${token}` };

  const usersRes = await request.get('/api/users', { headers });
  if (usersRes.ok()) {
    for (const user of (await usersRes.json()).data as Array<{ id: number; isBuiltin: boolean }>) {
      if (!user.isBuiltin) {
        await request.delete(`/api/users/${user.id}`, { headers });
      }
    }
  }

  interface TreeItem {
    id: number;
    name: string;
    children?: TreeItem[];
  }
  const removeDepts = async (nodes: TreeItem[]): Promise<void> => {
    for (const node of nodes) {
      await removeDepts(node.children ?? []);
      if (node.name !== '总部') {
        await request.delete(`/api/depts/${node.id}`, { headers });
      }
    }
  };
  const treeRes = await request.get('/api/depts/tree', { headers });
  if (treeRes.ok()) {
    await removeDepts((await treeRes.json()).data as TreeItem[]);
  }
});

test.describe('组织架构与用户管理（Seam B 冒烟）', () => {
  test('组织架构：新增多级部门、调整上级、排序、设置负责人与删除保护', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    await expect(win.getByTestId('org-manage-page')).toBeVisible();

    // 默认根部门「总部」：admin 归属总部，负责人未设置
    const rootNode = deptNodes(win).filter({ hasText: '总部' }).first();
    await expect(rootNode).toContainText('排序 10');
    await expect(rootNode).toContainText('负责人：未设置');
    await expect(rootNode).toContainText('用户：1');

    // 在总部下新增子部门「研发部」
    await rootNode.getByTestId('org-node-add').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await page.getByTestId('org-form-name').fill('研发部');
    const addSort = page.getByTestId('org-form-sort').locator('input');
    await addSort.fill('20');
    await addSort.press('Tab');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();

    const rdNode = deptNodes(win).filter({ hasText: '研发部' });
    await expect(rdNode).toHaveCount(1);
    await expect(rdNode).toContainText('排序 20');
    await expect(rdNode).toContainText('负责人：未设置');
    await expect(rdNode).toContainText('用户：0');

    // 研发部下新增子部门「前端组」
    await rdNode.getByTestId('org-node-add').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await page.getByTestId('org-form-name').fill('前端组');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    await expect(deptNodes(win).filter({ hasText: '前端组' })).toHaveCount(1);

    // 工具栏「新增部门」：默认顶级部门，新增「分公司」
    await win.getByTestId('org-create-btn').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await page.getByTestId('org-form-name').fill('分公司');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    await expect(win.getByTestId('org-summary')).toContainText('共 4 个部门');

    // 编辑研发部：改名「研发中心」、负责人设为 admin、排序改为 5
    await rdNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await page.getByTestId('org-form-name').fill('研发中心');
    await pickSelectOption(page, 'org-form-leader', '超级管理员');
    const editSort = page.getByTestId('org-form-sort').locator('input');
    await editSort.fill('5');
    await editSort.press('Tab');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();

    const centerNode = deptNodes(win).filter({ hasText: '研发中心' });
    await expect(centerNode).toContainText('排序 5');
    await expect(centerNode).toContainText('负责人：超级管理员');

    // 删除保护：存在子部门时删除被拒绝并给出明确提示
    await centerNode.getByTestId('org-node-delete').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.el-message').filter({ hasText: '该部门下存在子部门，无法删除' })).toBeVisible();
    await expect(deptNodes(win).filter({ hasText: '研发中心' })).toHaveCount(1);

    // 调整上级：把前端组从研发中心移到总部
    const feNode = deptNodes(win).filter({ hasText: '前端组' });
    await feNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await pickSelectOption(page, 'org-form-parent', '总部');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();

    // 前端组移走后，研发中心已无子部门，可以删除（证明调整上级已生效）
    const centerNodeAfterMove = deptNodes(win).filter({ hasText: '研发中心' });
    await centerNodeAfterMove.getByTestId('org-node-delete').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.el-message').filter({ hasText: '部门已删除' })).toBeVisible();
    await expect(deptNodes(win).filter({ hasText: '研发中心' })).toHaveCount(0);

    // 删除其余测试部门，恢复仅剩「总部」
    for (const name of ['前端组', '分公司']) {
      const node = deptNodes(win).filter({ hasText: name });
      await node.getByTestId('org-node-delete').click();
      await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
      await expect(deptNodes(win).filter({ hasText: name })).toHaveCount(0);
    }
    await expect(win.getByTestId('org-summary')).toContainText('共 1 个部门');
    await expect(deptNodes(win)).toHaveCount(1);

    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
  });

  test('用户管理：新增用户、重复账号校验、搜索、编辑、停用无法登录、重置密码、删除与部门删除保护', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);

    // 先在组织架构中创建「研发部」
    const orgWin = await openWindowByIcon(page, 'org-manage');
    await expect(orgWin.getByTestId('org-manage-page')).toBeVisible();
    await deptNodes(orgWin)
      .filter({ hasText: '总部' })
      .first()
      .getByTestId('org-node-add')
      .click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await page.getByTestId('org-form-name').fill('研发部');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    await expect(deptNodes(orgWin).filter({ hasText: '研发部' })).toHaveCount(1);
    await orgWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 打开用户管理：列表仅有内置 admin（归属总部），不可删除、不可停用
    const win = await openWindowByIcon(page, 'user-manage');
    await expect(win.getByTestId('user-manage-page')).toBeVisible();
    const rows = userRows(win);
    await expect(rows).toHaveCount(1);
    const adminRow = rows.filter({ hasText: 'admin' });
    await expect(adminRow).toContainText('超级管理员');
    await expect(adminRow).toContainText('总部');
    await expect(adminRow.getByTestId('user-status-tag')).toHaveText('启用');
    await expect(adminRow.getByTestId('user-delete-btn')).toBeDisabled();
    await expect(adminRow.getByTestId('user-toggle-btn')).toBeDisabled();

    // 新增用户 zhangsan（归属研发部）
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-username').fill('zhangsan');
    await page.getByTestId('user-form-name').fill('张三');
    await page.getByTestId('user-form-password').fill('zs-pass-123');
    await pickSelectOption(page, 'user-form-dept', '研发部');
    await page.getByTestId('user-form-phone').fill('13800000001');
    await page.getByTestId('user-form-email').fill('zhangsan@example.com');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(rows).toHaveCount(2);
    const zsRow = rows.filter({ hasText: 'zhangsan' });
    await expect(zsRow).toContainText('张三');
    await expect(zsRow).toContainText('研发部');
    await expect(zsRow).toContainText('13800000001');
    await expect(zsRow.getByTestId('user-status-tag')).toHaveText('启用');

    // 账号唯一：重复账号被拒绝并在对话框内明确报错
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-username').fill('zhangsan');
    await page.getByTestId('user-form-name').fill('重名用户');
    await page.getByTestId('user-form-password').fill('other-pass-1');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form-error')).toContainText('账号「zhangsan」已存在');
    await page.getByTestId('user-form-cancel').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(rows).toHaveCount(2);

    // 再建一个用户 lisi（不分配部门）
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-username').fill('lisi');
    await page.getByTestId('user-form-name').fill('李四');
    await page.getByTestId('user-form-password').fill('ls-pass-123');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(rows).toHaveCount(3);

    // 搜索过滤：按姓名与部门
    await win.getByTestId('user-search-input').fill('李四');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('lisi');
    await win.getByTestId('user-search-input').fill('研发部');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('zhangsan');
    await win.getByTestId('user-search-input').fill('');
    await expect(rows).toHaveCount(3);

    // 编辑 zhangsan：修改姓名与手机
    await rows.filter({ hasText: 'zhangsan' }).getByTestId('user-edit-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-name').fill('张三（改）');
    await page.getByTestId('user-form-phone').fill('13700000003');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    const editedRow = rows.filter({ hasText: 'zhangsan' });
    await expect(editedRow).toContainText('张三（改）');
    await expect(editedRow).toContainText('13700000003');

    // 停用 zhangsan
    await editedRow.getByTestId('user-toggle-btn').click();
    await expect(editedRow.getByTestId('user-status-tag')).toHaveText('停用');

    // 关闭窗口并退出登录；停用用户无法登录
    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await page.getByTestId('login-username').fill('zhangsan');
    await page.getByTestId('login-password').fill('zs-pass-123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toContainText('账号已停用');
    await expect(page).toHaveURL(/\/login(\?.*)?$/);

    // 重新以 admin 登录，打开用户管理：zhangsan 仍为停用，重新启用
    await page.getByTestId('login-username').fill('admin');
    await page.getByTestId('login-password').fill('123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/\/desktop$/);
    await expect(page.getByTestId('desktop-icon-user-manage')).toBeVisible();

    const win2 = await openWindowByIcon(page, 'user-manage');
    const rows2 = userRows(win2);
    const zsRow2 = rows2.filter({ hasText: 'zhangsan' });
    await expect(zsRow2.getByTestId('user-status-tag')).toHaveText('停用');
    await zsRow2.getByTestId('user-toggle-btn').click();
    await expect(zsRow2.getByTestId('user-status-tag')).toHaveText('启用');

    // 重置密码：短密码被拒绝；合法新密码重置成功，旧密码失效、新密码可登录
    await zsRow2.getByTestId('user-reset-pwd-btn').click();
    await expect(page.getByTestId('reset-pwd-form')).toBeVisible();
    await page.getByTestId('reset-pwd-input').fill('123');
    await page.getByTestId('reset-pwd-submit').click();
    await expect(page.getByTestId('reset-pwd-error')).toContainText('密码长度需为 6-64 个字符');
    await page.getByTestId('reset-pwd-input').fill('new-pass-123');
    await page.getByTestId('reset-pwd-submit').click();
    await expect(page.getByTestId('reset-pwd-form')).toBeHidden();

    const newLogin = await request.post('/api/auth/login', {
      data: { username: 'zhangsan', password: 'new-pass-123' },
    });
    expect(newLogin.ok()).toBeTruthy();
    const oldLogin = await request.post('/api/auth/login', {
      data: { username: 'zhangsan', password: 'zs-pass-123' },
    });
    expect(oldLogin.status()).toBe(401);

    // 删除 lisi：确认后从列表移除
    await rows2.filter({ hasText: 'lisi' }).getByTestId('user-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows2).toHaveCount(2);
    await expect(rows2.filter({ hasText: 'lisi' })).toHaveCount(0);

    await win2.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 组织架构：研发部下仍有用户 zhangsan → 删除被拒绝并给出明确提示
    const orgWin2 = await openWindowByIcon(page, 'org-manage');
    const rdNode = deptNodes(orgWin2).filter({ hasText: '研发部' });
    await expect(rdNode).toContainText('用户：1');
    await rdNode.getByTestId('org-node-delete').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.el-message').filter({ hasText: '该部门下存在用户，无法删除' })).toBeVisible();
    await expect(deptNodes(orgWin2).filter({ hasText: '研发部' })).toHaveCount(1);
  });
});
