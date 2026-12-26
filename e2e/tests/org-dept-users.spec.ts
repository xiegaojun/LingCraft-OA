import { expect, test, type APIRequestContext, type Locator } from '@playwright/test';
import {
  adminSession,
  adminToken,
  apiGet,
  apiGetAllPages,
  apiPost,
  apiPut,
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

async function createUsersBatch(
  request: APIRequestContext,
  token: string,
  items: Array<{ username: string; name: string; deptIds?: number[]; primaryDeptId?: number | null; status?: string }>,
): Promise<Array<{ id: number; username: string }>> {
  return Promise.all(
    items.map(
      (item) =>
        apiPost(request, token, '/api/users', {
          password: 'cand-pass-123',
          ...item,
        }) as Promise<{ id: number; username: string }>,
    ),
  );
}

async function fillPickerKeyword(
  page: import('@playwright/test').Page,
  prefix: string,
  keyword: string,
): Promise<void> {
  // 票 #77 起共壳弹窗的搜索为 300ms 防抖 + 服务端分页：必须等当次 /api/users/search 响应落地后再断言，
  // 否则条数断言可能命中上一批（未过滤）候选——未过滤首页同样是 10 行，会假通过并读到错误的行 id。
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes('/api/users/search') && res.url().includes('keyword=') && res.status() === 200,
  );
  await page.getByTestId(`${prefix}-search`).fill(keyword);
  await responsePromise;
}

async function gotoPickerPage(
  page: import('@playwright/test').Page,
  prefix: string,
  pageNumber: number,
): Promise<void> {
  await page
    .getByTestId(`${prefix}-pagination`)
    .locator('.el-pager li', { hasText: new RegExp(`^${pageNumber}$`) })
    .click();
}

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
});

test.describe('组织架构部门成员与远程负责人选择（票 #69，Seam B）', () => {
  test('部门「用户」弹窗：添加已有用户（分页/搜索/排除本部门/跨页勾选/不改主部门）、移除只解除关系不删账号', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootId = tree.find((node) => node.name === '总部')!.id;
    const rdDept = (await apiPost(request, token, '/api/depts', {
      name: '研发部',
      parentId: rootId,
      sort: 10,
    })) as { id: number };
    const marketDept = (await apiPost(request, token, '/api/depts', {
      name: '市场部',
      parentId: rootId,
      sort: 20,
    })) as { id: number };

    await apiPost(request, token, '/api/users', {
      username: 'zhangsan',
      name: '张三',
      password: 'zs-pass-123',
      deptIds: [rdDept.id, marketDept.id],
      primaryDeptId: marketDept.id,
    });
    const liUser = (await apiPost(request, token, '/api/users', {
      username: 'lisi',
      name: '李四',
      password: 'ls-pass-123',
      deptIds: [rdDept.id],
      primaryDeptId: rdDept.id,
    })) as { id: number };

    const candidates = await createUsersBatch(
      request,
      token,
      Array.from({ length: 25 }, (_, index) => ({
        username: `cross-pick-${String(index).padStart(2, '0')}`,
        name: `跨页候选${String(index).padStart(2, '0')}`,
        deptIds: [marketDept.id],
        primaryDeptId: marketDept.id,
      })),
    );

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    await expect(win.getByTestId('org-manage-page')).toBeVisible();
    const rdNode = deptNodes(win).filter({ hasText: '研发部' });
    await expect(rdNode).toContainText('用户：2');
    await rdNode.getByTestId('org-node-user').click();

    const dialog = page.getByTestId('org-users-dialog');
    await expect(dialog).toBeVisible();
    const rows = userRows(dialog);
    await expect(rows).toHaveCount(2);

    // 顶部「添加用户」，行内「移除」，绝无删账号按钮与批量勾选
    await expect(dialog.getByTestId('org-users-add-btn')).toHaveText('添加用户');
    await expect(dialog.getByTestId('org-users-create-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-delete-btn')).toHaveCount(0);
    await expect(dialog.getByTestId('org-users-remove-btn')).toHaveCount(2);
    await expect(dialog.getByTestId('org-users-batch-delete-btn')).toHaveCount(0);

    // 部门列表搜索/重置仍可用
    await dialog.getByTestId('org-users-search-input').fill('李四');
    await dialog.getByTestId('org-users-search-btn').click();
    await expect(rows).toHaveCount(1);
    await dialog.getByTestId('org-users-reset-btn').click();
    await expect(rows).toHaveCount(2);

    // 打开添加成员选择器（不传 options -> 远程模式）
    await dialog.getByTestId('org-users-add-btn').click();
    const picker = page.getByTestId('dept-member-picker-dialog');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('dept-member-picker-option-' + liUser.id)).toHaveCount(0);

    // excludeDeptId：本部门已有成员即便按关键字搜索也不出现
    await fillPickerKeyword(page, 'dept-member-picker', 'lisi');
    await expect(picker.getByTestId('dept-member-picker-empty')).toBeVisible();
    await fillPickerKeyword(page, 'dept-member-picker', 'cross-pick');
    await expect(picker.locator('.picker-option')).toHaveCount(10);
    await expect(picker.getByTestId('dept-member-picker-pagination')).toContainText('25');

    // 第 1 页选第 1 项、第 2 页选第 1 项（不依赖并发建档的自增 ID 顺序），已选标签跨页保留为 2
    const firstPageFirst = picker.locator('.picker-option').first();
    const firstPickedId = Number((await firstPageFirst.getAttribute('data-testid'))?.split('-').pop());
    await firstPageFirst.click();
    await expect(picker.getByTestId('dept-member-picker-selected-count')).toHaveText('1');
    await gotoPickerPage(page, 'dept-member-picker', 2);
    await expect(picker.locator('.picker-option')).toHaveCount(10);
    const secondPageFirst = picker.locator('.picker-option').first();
    const secondPickedId = Number((await secondPageFirst.getAttribute('data-testid'))?.split('-').pop());
    expect(secondPickedId).not.toBe(firstPickedId);
    await secondPageFirst.click();
    await expect(picker.getByTestId('dept-member-picker-selected-count')).toHaveText('2');
    await expect(picker.getByTestId(`dept-member-picker-selected-tag-${firstPickedId}`)).toBeVisible();
    await expect(picker.getByTestId(`dept-member-picker-selected-tag-${secondPickedId}`)).toBeVisible();

    await page.getByTestId('dept-member-picker-confirm').click();
    await expect(picker).toBeHidden();
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({ hasText: candidates[0].username.slice(0, 10) })).toHaveCount(2);
    await expect(deptNodes(win).filter({ hasText: '研发部' })).toContainText('用户：4');

    // 添加后候选原主部门未变（部门表标记市场部为主，研发部为兼任）
    const crossApi = (await apiGetAllPages<{
      id: number;
      username: string;
      primaryDeptId: number | null;
      deptIds: number[];
    }>(request, token, `/api/users?keyword=cross-pick&deptId=${rdDept.id}`)) as Array<{
      id: number;
      username: string;
      primaryDeptId: number | null;
      deptIds: number[];
    }>;
    expect(crossApi).toHaveLength(2);
    expect(crossApi.map((item) => item.id).sort((a, b) => a - b)).toEqual(
      [firstPickedId, secondPickedId].sort((a, b) => a - b),
    );
    for (const item of crossApi) {
      expect(item.primaryDeptId).toBe(marketDept.id);
      expect(item.deptIds.sort((a, b) => a - b)).toEqual([rdDept.id, marketDept.id].sort((a, b) => a - b));
      await expect(rows.filter({ hasText: item.username })).toContainText('市场部（主）');
    }

    // 移除李四：二次确认文案明确不删账号
    await rows.filter({ hasText: 'lisi' }).getByTestId('org-users-remove-btn').click();
    const messageBox = page.locator('.el-message-box');
    await expect(messageBox).toContainText('仅解除部门所属关系，不会删除用户账号');
    await messageBox.getByRole('button', { name: '移除', exact: true }).click();
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: 'lisi' })).toHaveCount(0);
    await expect(deptNodes(win).filter({ hasText: '研发部' })).toContainText('用户：3');

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await win.getByTestId('window-close').click();
    await expect(win).toHaveCount(0);

    // 用户管理窗口中李四仍可搜到，且 cross-pick-00 编辑表单确认主部门仍为市场部
    const userWin = await openWindowByIcon(page, 'user-manage');
    await expect(userWin.getByTestId('user-manage-page')).toBeVisible();
    await userWin.getByTestId('user-search-input').fill('lisi');
    await userWin.getByTestId('user-search-btn').click();
    const userManageRows = userWin.getByTestId('user-table').locator('.el-table__body tbody tr');
    await expect(userManageRows.filter({ hasText: 'lisi' })).toHaveCount(1);

    const firstPickedUser = (await apiGet(request, token, `/api/users/${firstPickedId}`)) as { username: string };
    await userWin.getByTestId('user-search-input').fill(firstPickedUser.username);
    await userWin.getByTestId('user-search-btn').click();
    await expect(userManageRows.filter({ hasText: firstPickedUser.username })).toHaveCount(1);
    await userManageRows.filter({ hasText: firstPickedUser.username }).getByTestId('user-edit-btn').click();
    const userForm = page.getByTestId('user-form');
    await expect(userForm).toBeVisible();
    await expect(page.getByTestId('user-form-dept')).toContainText('市场部（主）');
    await expect(page.getByTestId('user-form-primary-dept')).toContainText('市场部');
    await page.getByTestId('user-form-cancel').click();
    await expect(userForm).toBeHidden();
  });

  test('成员读写权限与 org:user 固定按钮一致：仅 org:user 无用户管理权限也可添加/移除；无 user 按钮不见入口', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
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
    const external = (await apiPost(request, admin, '/api/users', {
      username: 'outside-member',
      name: '外部成员',
      password: 'outside-pass-1',
      deptIds: [],
      primaryDeptId: null,
    })) as { id: number };

    await createUserWithPermissions(request, admin, {
      username: 'e2e-org-user-dialog',
      name: '组织成员管理员',
      password: 'org-user-pass-1',
      roleName: '组织架构用户角色',
      menuIds: [orgMenuId],
      buttonConfigIds: [orgUserConfigId],
    });
    await createUserWithPermissions(request, admin, {
      username: 'e2e-org-no-user-btn',
      name: '组织架构只读',
      password: 'org-read-pass-1',
      roleName: '组织架构只读角色',
      menuIds: [orgMenuId],
    });

    await loginAs(page, 'e2e-org-user-dialog', 'org-user-pass-1');
    await expect(page.getByTestId('desktop-icon-user-manage')).toHaveCount(0);
    const win = await openWindowByIcon(page, 'org-manage');
    const rdNode = deptNodes(win).filter({ hasText: '研发部' });
    await expect(rdNode.getByTestId('org-node-user')).toBeVisible();
    await rdNode.getByTestId('org-node-user').click();

    const dialog = page.getByTestId('org-users-dialog');
    const rows = userRows(dialog);
    await expect(rows).toHaveCount(1);
    await expect(dialog.getByTestId('org-users-add-btn')).toBeVisible();
    await expect(dialog.getByTestId('org-users-remove-btn')).toHaveCount(1);
    await expect(dialog.getByTestId('org-users-delete-btn')).toHaveCount(0);

    await dialog.getByTestId('org-users-add-btn').click();
    await expect(page.getByTestId('dept-member-picker-dialog')).toBeVisible();
    await fillPickerKeyword(page, 'dept-member-picker', 'outside-member');
    const option = page.getByTestId(`dept-member-picker-option-${external.id}`);
    await expect(option).toBeVisible();
    await option.click();
    await page.getByTestId('dept-member-picker-confirm').click();
    await expect(rows).toHaveCount(2);
    await expect(rdNode).toContainText('用户：2');

    await rows.filter({ hasText: 'outside-member' }).getByTestId('org-users-remove-btn').click();
    await page.locator('.el-message-box').getByRole('button', { name: '移除', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rdNode).toContainText('用户：1');

    // 移出外部成员后账号仍存在
    const stillExists = (await apiGet(request, admin, `/api/users/${external.id}`)) as { username: string };
    expect(stillExists.username).toBe('outside-member');

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await win.getByTestId('window-close').click();
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);

    await loginAs(page, 'e2e-org-no-user-btn', 'org-read-pass-1');
    const win2 = await openWindowByIcon(page, 'org-manage');
    await expect(deptNodes(win2).filter({ hasText: '研发部' })).toBeVisible();
    await expect(win2.getByTestId('org-node-user')).toHaveCount(0);
  });

  test('部门负责人远程选择：brief 姓名回填、停用已选标注可移除、默认勾选、跨页保留、表单标签单删、保存回显与无全量 options 请求', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const heavyDeptOptionUrls: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/depts/options')) heavyDeptOptionUrls.push(req.url());
    });

    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootId = tree.find((node) => node.name === '总部')!.id;
    const initLeader = (await apiPost(request, token, '/api/users', {
      username: 'leader-init',
      name: '初始负责人',
      password: 'leader-pass-1',
    })) as { id: number };
    const offLeader = (await apiPost(request, token, '/api/users', {
      username: 'leader-off',
      name: '停用负责人',
      password: 'leader-pass-2',
      status: 'disabled',
    })) as { id: number };
    const dept = (await apiPost(request, token, '/api/depts', {
      name: '负责人测试部',
      parentId: rootId,
      leaderIds: [initLeader.id, offLeader.id],
    })) as { id: number };
    await createUsersBatch(
      request,
      token,
      Array.from({ length: 25 }, (_, index) => ({
        username: `leader-cand-${String(index).padStart(2, '0')}`,
        name: `负责候选${String(index).padStart(2, '0')}`,
      })),
    );

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    const deptNode = deptNodes(win).filter({ hasText: '负责人测试部' });
    await expect(deptNode).toContainText('负责人：初始负责人、停用负责人');

    await deptNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await expect(page.getByTestId(`org-form-leader-tag-${initLeader.id}`)).toHaveText('初始负责人');
    await expect(page.getByTestId(`org-form-leader-tag-${offLeader.id}`)).toHaveText('停用负责人（已停用）');

    await page.getByTestId('org-form-leader').click();
    const picker = page.getByTestId('org-leader-picker-dialog');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('org-leader-picker-selected-count')).toHaveText('2');
    // 停用已选回填为「已停用」标签；候选搜索只返回启用用户
    await expect(picker.getByTestId(`org-leader-picker-selected-tag-${offLeader.id}`)).toContainText('已停用');
    await fillPickerKeyword(page, 'org-leader-picker', 'leader-off');
    await expect(picker.getByTestId(`org-leader-picker-option-${offLeader.id}`)).toHaveCount(0);

    // 已选启用负责人默认勾选回显
    await fillPickerKeyword(page, 'org-leader-picker', 'leader-init');
    const initOption = picker.getByTestId(`org-leader-picker-option-${initLeader.id}`);
    await expect(initOption).toBeVisible();
    await expect(initOption).toHaveClass(/is-selected/);

    // 跨页新选 2 人（已选保留），再在弹窗已选标签区移除 1 个停用已选
    await fillPickerKeyword(page, 'org-leader-picker', '负责候选');
    await expect(picker.locator('.picker-option')).toHaveCount(10);
    const cand1Row = picker.locator('.picker-option').first();
    const cand1Id = Number((await cand1Row.getAttribute('data-testid'))?.split('-').pop());
    await cand1Row.click();
    await expect(picker.getByTestId('org-leader-picker-selected-count')).toHaveText('3');
    const page2Resp = page.waitForResponse(
      (res) =>
        res.url().includes('/api/users/search') &&
        new URL(res.url()).searchParams.get('page') === '2' &&
        res.status() === 200,
    );
    await gotoPickerPage(page, 'org-leader-picker', 2);
    await page2Resp;
    const cand2Row = picker.locator('.picker-option').first();
    await expect(cand2Row).not.toHaveAttribute('data-testid', `org-leader-picker-option-${cand1Id}`);
    const cand2Id = Number((await cand2Row.getAttribute('data-testid'))?.split('-').pop());
    await cand2Row.click();
    await expect(picker.getByTestId('org-leader-picker-selected-count')).toHaveText('4');

    await picker.getByTestId(`org-leader-picker-selected-tag-${offLeader.id}`).locator('.el-tag__close').click();
    await expect(picker.getByTestId('org-leader-picker-selected-count')).toHaveText('3');
    await page.getByTestId('org-leader-picker-confirm').click();
    await expect(picker).toBeHidden();

    // 表单上标签点 × 立即移除一个且不会误弹选择弹窗
    await page.getByTestId(`org-form-leader-tag-${cand1Id}`).locator('.el-tag__close').click();
    await expect(page.getByTestId('org-leader-picker-dialog')).toBeHidden();
    await expect(page.getByTestId(`org-form-leader-tag-${cand1Id}`)).toHaveCount(0);
    await expect(page.getByTestId(`org-form-leader-tag-${initLeader.id}`)).toBeVisible();
    await expect(page.getByTestId(`org-form-leader-tag-${cand2Id}`)).toBeVisible();

    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    const expectedIds = [initLeader.id, cand2Id].sort((a, b) => a - b);

    // 保存后重新打开编辑：标签与弹窗预勾选与持久化 leaderIds 一致
    await expect
      .poll(async () => {
        const currentTree = (await apiGet(request, token, '/api/depts/tree')) as Array<{
          id: number;
          children: Array<{ id: number; leaderIds: number[] }>;
        }>;
        const node = currentTree.flatMap((item) => [item, ...item.children]).find((item) => item.id === dept.id);
        return [...(node?.leaderIds ?? [])].sort((a, b) => a - b);
      })
      .toEqual(expectedIds);

    await deptNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await expect(page.getByTestId('org-form-leader').locator('.el-tag')).toHaveCount(2);
    const cand2Brief = (await apiGet(request, token, `/api/users/brief?ids=${cand2Id}`)) as Array<{ name: string }>;
    await expect(page.getByTestId(`org-form-leader-tag-${cand2Id}`)).toContainText(cand2Brief[0].name);

    await page.getByTestId('org-form-leader').click();
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('org-leader-picker-selected-count')).toHaveText('2');
    await expect(picker.getByTestId(`org-leader-picker-selected-tag-${cand2Id}`)).toBeVisible();
    await page.getByTestId('org-leader-picker-cancel').click();
    await expect(picker).toBeHidden();
    await page.getByTestId('org-form-cancel').click();

    // 组织架构首屏、负责人选择与保存均未请求全量 /api/depts/options
    expect(heavyDeptOptionUrls).toEqual([]);
  });

  test('启用用户设为负责人后停用：编辑部门弹窗负责人标签显示「已停用」，启用用户标签不标注', async ({
    page,
    request,
  }) => {
    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootId = tree.find((node) => node.name === '总部')!.id;
    const laterDisabled = (await apiPost(request, token, '/api/users', {
      username: 'leader_disable_later',
      name: '后停用负责人',
      password: 'leader-pass-3',
    })) as { id: number };
    const activeLeader = (await apiPost(request, token, '/api/users', {
      username: 'leader_keep_active',
      name: '在岗负责人',
      password: 'leader-pass-4',
    })) as { id: number };
    const dept = (await apiPost(request, token, '/api/depts', {
      name: '负责人状态联动部',
      parentId: rootId,
      leaderIds: [laterDisabled.id, activeLeader.id],
    })) as { id: number };

    await apiPut(request, token, `/api/users/${laterDisabled.id}`, { status: 'disabled' });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    const deptNode = deptNodes(win).filter({ hasText: dept.name });
    await expect(deptNode).toBeVisible();
    await deptNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    await expect(page.getByTestId(`org-form-leader-tag-${laterDisabled.id}`)).toHaveText('后停用负责人（已停用）');
    await expect(page.getByTestId(`org-form-leader-tag-${activeLeader.id}`)).toHaveText('在岗负责人');

    // 移除停用标签逻辑不变
    await page.getByTestId(`org-form-leader-tag-${laterDisabled.id}`).locator('.el-tag__close').click();
    await expect(page.getByTestId(`org-form-leader-tag-${laterDisabled.id}`)).toHaveCount(0);
    await page.getByTestId('org-form-cancel').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
  });
});
