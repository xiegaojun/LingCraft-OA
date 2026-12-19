import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  loginAsAdmin,
  openWindowByIcon,
  pickDeptDialogOptions,
  pickDialogOptions,
  pickSelectOption,
} from '../helpers';

function deptNodes(win: Locator): Locator {
  return win.locator('[data-testid="org-tree"] .dept-node');
}

function userRows(win: Locator): Locator {
  return win.getByTestId('user-table').locator('.el-table__body tbody tr');
}

interface DeptTreeItem {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  leaderIds: number[];
  leaderNames: string[];
  children: DeptTreeItem[];
}

/** 通过 API 读取当前部门树 */
async function fetchDeptTreeViaApi(request: Parameters<typeof adminSession>[0], token: string): Promise<DeptTreeItem[]> {
  return (await apiGet(request, token, '/api/depts/tree')) as DeptTreeItem[];
}

function findDept(nodes: DeptTreeItem[], name: string): DeptTreeItem | null {
  for (const node of nodes) {
    if (node.name === name) {
      return node;
    }
    const found = findDept(node.children ?? [], name);
    if (found) {
      return found;
    }
  }
  return null;
}

/** 鼠标拖拽组织树节点：拖到节点中部 = 成为其子部门；拖到目标上/下边缘 = 同级前/后插入 */
async function dragDeptNode(
  page: Page,
  win: Locator,
  source: string,
  target: string,
  position: 'inner' | 'before' | 'after',
): Promise<void> {
  const src = deptNodes(win).filter({ hasText: source }).first();
  const dst = deptNodes(win).filter({ hasText: target }).first();
  const sBox = await src.boundingBox();
  const dBox = await dst.boundingBox();
  if (!sBox || !dBox) {
    throw new Error(`cannot resolve drag boxes for ${source} -> ${target}`);
  }
  const startX = sBox.x + Math.min(80, sBox.width / 3);
  const startY = sBox.y + sBox.height / 2;
  const endX = dBox.x + Math.min(120, dBox.width / 2);
  let endY = dBox.y + dBox.height / 2;
  if (position === 'before') {
    endY = dBox.y + 2;
  } else if (position === 'after') {
    endY = dBox.y + dBox.height - 2;
  }
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 12, startY + 6, { steps: 4 });
  await page.mouse.move(endX, endY, { steps: 18 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/**
 * 组织架构/用户用例后清理测试数据：
 * 删除非内置用户、角色与非「总部」部门（先删子部门），保证组织基线（仅 admin 与总部）不被破坏。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
});

test.describe('组织架构与用户管理（Seam B 冒烟）', () => {
  test('组织架构：新增多级部门、调整上级、排序、多负责人与删除保护', async ({ page }) => {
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

    // 编辑研发部：改名「研发中心」、负责人弹窗多选（admin + 超级管理员）、排序改为 5
    await rdNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await page.getByTestId('org-form-name').fill('研发中心');
    await pickDialogOptions(page, page.getByTestId('org-form-leader'), 'org-leader-picker', ['超级管理员']);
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

  test('用户管理：拼音联动、身份证/在线列、部门/角色弹窗多选、搜索、编辑、停用、重置密码与删除保护', async ({
    page,
    request,
  }) => {
    // 角色夹具（弹窗角色多选）
    const { token } = await adminSession(request);
    await apiPost(request, token, '/api/roles', { name: '角色甲' });
    await apiPost(request, token, '/api/roles', { name: '角色乙' });

    await loginAsAdmin(page);

    // 先在组织架构中创建「研发部」「市场部」
    const orgWin = await openWindowByIcon(page, 'org-manage');
    await expect(orgWin.getByTestId('org-manage-page')).toBeVisible();
    for (const deptName of ['研发部', '市场部']) {
      await deptNodes(orgWin)
        .filter({ hasText: '总部' })
        .first()
        .getByTestId('org-node-add')
        .click();
      await expect(page.getByTestId('org-form')).toBeVisible();
      await page.getByTestId('org-form-name').fill(deptName);
      await page.getByTestId('org-form-submit').click();
      await expect(page.getByTestId('org-form')).toBeHidden();
      await expect(deptNodes(orgWin).filter({ hasText: deptName })).toHaveCount(1);
    }
    await orgWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 打开用户管理：列表仅有内置 admin（归属总部，在线），不可删除、不可停用
    const win = await openWindowByIcon(page, 'user-manage');
    await expect(win.getByTestId('user-manage-page')).toBeVisible();
    const rows = userRows(win);
    await expect(rows).toHaveCount(1);
    const adminRow = rows.filter({ hasText: 'admin' });
    await expect(adminRow).toContainText('超级管理员');
    await expect(adminRow).toContainText('总部');
    await expect(adminRow.getByTestId('user-status-tag')).toHaveText('启用');
    await expect(adminRow.getByTestId('user-online-tag')).toHaveText('在线');
    await expect(adminRow.getByTestId('user-delete-btn')).toBeDisabled();
    await expect(adminRow.getByTestId('user-toggle-btn')).toBeDisabled();

    // 新增用户：姓名置顶，输入姓名自动填充账号拼音；部门/角色弹窗多选；身份证号与在线列
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-name').fill('张三');
    await expect(page.getByTestId('user-form-username')).toHaveValue('zhangsan');
    await page.getByTestId('user-form-password').fill('zs-pass-123');
    await page.getByTestId('user-form-idcard').fill('11010519491231002X');
    await pickDeptDialogOptions(page, page.getByTestId('user-form-dept'), 'user-dept-picker', ['研发部']);
    await pickDialogOptions(page, page.getByTestId('user-form-roles'), 'user-role-picker', ['角色甲', '角色乙']);
    await page.getByTestId('user-form-phone').fill('13800000001');
    await page.getByTestId('user-form-email').fill('zhangsan@example.com');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(rows).toHaveCount(2);
    const zsRow = rows.filter({ hasText: 'zhangsan' });
    await expect(zsRow).toContainText('张三');
    await expect(zsRow).toContainText('研发部（主）');
    await expect(zsRow).toContainText('角色甲');
    await expect(zsRow).toContainText('角色乙');
    await expect(zsRow).toContainText('13800000001');
    await expect(zsRow).toContainText('11010519491231002X');
    await expect(zsRow.getByTestId('user-status-tag')).toHaveText('启用');
    await expect(zsRow.getByTestId('user-online-tag')).toHaveText('离线');

    // 账号按拼音联动，但手动改过账号后停止联动；重复账号被拒绝并在对话框内明确报错
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-name').fill('重名用户');
    await expect(page.getByTestId('user-form-username')).toHaveValue('zhongmingyonghu');
    await page.getByTestId('user-form-username').fill('zhangsan');
    await page.getByTestId('user-form-name').fill('重名用户改');
    await expect(page.getByTestId('user-form-username')).toHaveValue('zhangsan');
    await page.getByTestId('user-form-password').fill('other-pass-1');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form-error')).toContainText('账号「zhangsan」已存在');
    await page.getByTestId('user-form-cancel').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(rows).toHaveCount(2);

    // 再建一个用户 lisi：非汉字跳过；非法身份证号被拒绝，清空后可保存
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await page.getByTestId('user-form-name').fill('李四A');
    await expect(page.getByTestId('user-form-username')).toHaveValue('lisi');
    await page.getByTestId('user-form-password').fill('ls-pass-123');
    await page.getByTestId('user-form-idcard').fill('110105194912310021');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form-error')).toContainText('身份证号格式不正确');
    await page.getByTestId('user-form-idcard').fill('');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(rows).toHaveCount(3);

    // 搜索过滤：按姓名与部门（点击搜索按钮生效），重置清空关键字
    await win.getByTestId('user-search-input').fill('李四A');
    await win.getByTestId('user-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('lisi');
    await win.getByTestId('user-search-input').fill('研发部');
    await win.getByTestId('user-search-btn').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('zhangsan');
    await win.getByTestId('user-reset-btn').click();
    await expect(rows).toHaveCount(3);

    // 编辑 zhangsan：增加市场部并设为主部门，修改姓名与手机
    await rows.filter({ hasText: 'zhangsan' }).getByTestId('user-edit-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await expect(page.getByTestId('user-form-name')).toHaveValue('张三');
    await page.getByTestId('user-form-name').fill('张三（改）');
    await page.getByTestId('user-form-phone').fill('13700000003');
    await pickDeptDialogOptions(page, page.getByTestId('user-form-dept'), 'user-dept-picker', ['市场部']);
    await pickSelectOption(page, 'user-form-primary-dept', '市场部');
    await page.getByTestId('user-form-submit').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    const editedRow = rows.filter({ hasText: 'zhangsan' });
    await expect(editedRow).toContainText('张三（改）');
    await expect(editedRow).toContainText('13700000003');
    await expect(editedRow).toContainText('市场部（主）');
    await expect(editedRow).toContainText('研发部');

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
    const newToken = (await newLogin.json()).data.token as string;
    const oldLogin = await request.post('/api/auth/login', {
      data: { username: 'zhangsan', password: 'zs-pass-123' },
    });
    expect(oldLogin.status()).toBe(401);

    // 在线列：zhangsan 登录后为在线，退出登录后置离线
    await win2.getByTestId('user-search-btn').click();
    await expect(zsRow2.getByTestId('user-online-tag')).toHaveText('在线');
    await request.post('/api/auth/logout', { headers: { Authorization: `Bearer ${newToken}` } });
    await win2.getByTestId('user-search-btn').click();
    await expect(zsRow2.getByTestId('user-online-tag')).toHaveText('离线');

    // 删除 lisi：确认后从列表移除
    await rows2.filter({ hasText: 'lisi' }).getByTestId('user-delete-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(rows2).toHaveCount(2);
    await expect(rows2.filter({ hasText: 'lisi' })).toHaveCount(0);

    await win2.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 组织架构：研发部下仍有用户 zhangsan（多部门关系亦计入）→ 删除被拒绝并给出明确提示
    const orgWin2 = await openWindowByIcon(page, 'org-manage');
    const rdNode = deptNodes(orgWin2).filter({ hasText: '研发部' });
    await expect(rdNode).toContainText('用户：1');
    await rdNode.getByTestId('org-node-delete').click();
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.el-message').filter({ hasText: '该部门下存在用户，无法删除' })).toBeVisible();
    await expect(deptNodes(orgWin2).filter({ hasText: '研发部' })).toHaveCount(1);
  });

  test('组织架构：多负责人弹窗多选 + 拖拽调整上级/同级排序 + 禁止拖入自身或下级', async ({ page, request }) => {
    const { token } = await adminSession(request);
    const tree = await fetchDeptTreeViaApi(request, token);
    const rootId = tree.find((node) => node.name === '总部')!.id;
    const userA = (await apiPost(request, token, '/api/users', {
      username: 'leader_a',
      name: '负责人甲',
      password: 'pass-123456',
    })) as { id: number };
    const userB = (await apiPost(request, token, '/api/users', {
      username: 'leader_b',
      name: '负责人乙',
      password: 'pass-123456',
    })) as { id: number };
    const rd = (await apiPost(request, token, '/api/depts', { name: '研发部', parentId: rootId, sort: 10 })) as {
      id: number;
    };
    const market = (await apiPost(request, token, '/api/depts', { name: '市场部', parentId: rootId, sort: 20 })) as {
      id: number;
    };
    const fe = (await apiPost(request, token, '/api/depts', { name: '前端组', parentId: rd.id, sort: 10 })) as {
      id: number;
    };

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    await expect(win.getByTestId('org-manage-page')).toBeVisible();

    // 多负责人：编辑研发部，弹窗多选负责人
    await deptNodes(win).filter({ hasText: '研发部' }).getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await pickDialogOptions(page, page.getByTestId('org-form-leader'), 'org-leader-picker', ['负责人甲', '负责人乙']);
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    const rdNode = deptNodes(win).filter({ hasText: '研发部' });
    await expect(rdNode).toContainText('负责人：负责人甲、负责人乙');
    let currentTree = await fetchDeptTreeViaApi(request, token);
    expect(findDept(currentTree, '研发部')?.leaderIds).toEqual([userA.id, userB.id]);

    // 拖到节点上：市场部成为研发部的子部门并排在末尾
    await dragDeptNode(page, win, '市场部', '研发部', 'inner');
    await expect
      .poll(async () => findDept(await fetchDeptTreeViaApi(request, token), '市场部')?.parentId)
      .toBe(rd.id);
    currentTree = await fetchDeptTreeViaApi(request, token);
    expect(findDept(currentTree, '研发部')?.children.map((node) => node.name)).toEqual(['前端组', '市场部']);
    await expect(deptNodes(win).filter({ hasText: '市场部' })).toContainText('排序 20');

    // 拖到节点间隙：市场部排到前端组之前（同级排序更新 sort）
    await dragDeptNode(page, win, '市场部', '前端组', 'before');
    await expect
      .poll(async () => {
        const treeNow = await fetchDeptTreeViaApi(request, token);
        return findDept(treeNow, '研发部')?.children.map((node) => node.name);
      })
      .toEqual(['市场部', '前端组']);
    currentTree = await fetchDeptTreeViaApi(request, token);
    const rdChildren = findDept(currentTree, '研发部')?.children ?? [];
    expect(rdChildren.map((node) => node.id)).toEqual([market.id, fe.id]);
    expect(rdChildren[0].sort).toBeLessThan(rdChildren[1].sort);

    // 禁止拖入自身或下级：把研发部拖到其下级前端组上 → 提示且结构不变
    await dragDeptNode(page, win, '研发部', '前端组', 'inner');
    await expect(
      page.locator('.el-message').filter({ hasText: '不能将部门拖入自身或其下级部门' }).first(),
    ).toBeVisible();
    currentTree = await fetchDeptTreeViaApi(request, token);
    expect(findDept(currentTree, '研发部')?.parentId).toBe(rootId);
    expect(findDept(currentTree, '前端组')?.parentId).toBe(rd.id);
  });
});
