import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminSession, apiGet, apiPost, apiPut, cleanupTestData, loginAsAdmin, openWindowByIcon } from '../helpers';

/**
 * 用户管理数据权限（票 #134，Seam B，方案 B）：
 * - 编辑/新增用户弹窗在邮箱下方展示「数据权限」卡片：状态 tag、自身开关、当前实际生效、生效来源 chips、豁免摘要；
 * - 切换自身开关时 tag / 生效行 / 继承提示即时更新；保存后回显并在列表数据权限列展示；
 * - 角色或部门开关开启（自身未开）时显示琥珀继承提示与高亮来源 chip；admin 开关禁用并显示超管豁免。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
});

function elHeader(table: Locator, label: string): Locator {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return table.locator('.el-table__header th').filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
}

function waitUsersReload(page: Page): Promise<unknown> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && response.url().includes('/api/users?') && response.status() === 200,
  );
}

async function openUserEdit(page: Page, row: Locator): Promise<void> {
  await row.getByTestId('user-edit-btn').click();
  await expect(page.getByTestId('user-form')).toBeVisible();
}

test.describe('用户管理数据权限（方案 B，Seam B）', () => {
  test('新增/编辑用户弹窗数据权限卡片与自身开关即时联动，保存 payload 与回显并更新列表数据权限列', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootDept = tree.find((dept) => dept.name === '总部')!;
    const dept = (await apiPost(request, token, '/api/depts', {
      name: '数据权限测试部',
      parentId: rootDept.id,
    })) as { id: number };
    const role = (await apiPost(request, token, '/api/roles', { name: '数据权限角色甲' })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'dp-zhang',
      name: '数据权限甲',
      password: 'dp-pass-123',
      deptIds: [dept.id],
      primaryDeptId: dept.id,
      roleIds: [role.id],
    });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'user-manage');
    const table = win.getByTestId('user-table');
    const rows = table.locator('.el-table__body tbody tr');
    const zhangRow = (): Locator => rows.filter({ hasText: 'dp-zhang' });

    // 列表「角色」列后新增「数据权限」列（不可排序）；不受限显示灰色「全部」，admin 显示超管豁免小字
    await expect(elHeader(table, '数据权限')).toBeVisible();
    await expect(elHeader(table, '数据权限').locator('.caret-wrapper')).toHaveCount(0);
    const headerTexts = await table.locator('.el-table__header th').allInnerTexts();
    const roleIndex = headerTexts.findIndex((text) => text.trim() === '角色');
    const dataPermIndex = headerTexts.findIndex((text) => text.trim() === '数据权限');
    expect(dataPermIndex).toBeGreaterThan(roleIndex);
    await expect(zhangRow().getByTestId('user-data-permission-tag')).toHaveText('全部');
    await expect(zhangRow().getByTestId('user-data-permission-src')).toHaveCount(0);
    const adminRow = rows.filter({ hasText: '超级管理员' });
    await expect(adminRow.getByTestId('user-data-permission-tag')).toHaveText('全部');
    await expect(adminRow.getByTestId('user-data-permission-src')).toHaveText('超管豁免');

    // 编辑用户弹窗：卡片位于邮箱下方，初始不受限（全部数据）
    await openUserEdit(page, zhangRow());
    const card = page.getByTestId('user-form-dp-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('数据权限');
    await expect(card).toContainText('仅查看本人新建数据');
    const stateTag = page.getByTestId('user-form-dp-tag');
    const switchInput = page.getByTestId('user-form-dp-switch').locator('input');
    const effect = page.getByTestId('user-form-dp-effect');
    const noneInline = page.getByTestId('user-form-dp-none');
    const chips = page.getByTestId('user-form-dp-source-chip');
    const warning = page.getByTestId('user-form-dp-inherit-warning');
    await expect(stateTag).toHaveText('全部数据');
    await expect(switchInput).toHaveAttribute('aria-checked', 'false');
    await expect(effect).toHaveText('不受限：可查看全部数据');
    await expect(noneInline).toHaveText('未开启任何限制');
    await expect(warning).toHaveCount(0);
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toHaveText('自身开关（未开）');
    await expect(chips.nth(1)).toHaveText('角色：数据权限角色甲（未开）');
    await expect(chips.nth(2)).toHaveText('部门：数据权限测试部（未开）');
    await expect(card).toContainText('不影响看板统计；参与审批/被抄送的流程记录仍可查看');

    // 切换自身开关：状态 tag、当前实际生效、未开启提示与来源 chip 即时变化
    await page.getByTestId('user-form-dp-switch').click();
    await expect(switchInput).toHaveAttribute('aria-checked', 'true');
    await expect(stateTag).toHaveText('仅本人');
    await expect(effect).toHaveText('受限：仅可查看本人新建的数据');
    await expect(noneInline).toHaveCount(0);
    await expect(chips.nth(0)).toHaveText('自身开关（已开）');
    await expect(chips.nth(0)).toHaveClass(/is-on/);
    await expect(chips.nth(1)).not.toHaveClass(/is-on/);
    await expect(warning).toHaveCount(0);

    // 关闭再打开：即时回退与重新受限（最终以开启保存）
    await page.getByTestId('user-form-dp-switch').click();
    await expect(stateTag).toHaveText('全部数据');
    await expect(effect).toHaveText('不受限：可查看全部数据');
    await expect(noneInline).toBeVisible();
    await page.getByTestId('user-form-dp-switch').click();
    await expect(stateTag).toHaveText('仅本人');

    // 保存：payload 含 dataPermission=true，关闭弹窗并刷新列表（仅本人 + 自身）
    const saveReqPromise = page.waitForRequest(
      (req) => req.method() === 'PUT' && /\/api\/users\/\d+$/.test(new URL(req.url()).pathname),
    );
    const reloadAfterSave = waitUsersReload(page);
    await page.getByTestId('user-form-submit').click();
    const saveReq = await saveReqPromise;
    expect(saveReq.postDataJSON()).toMatchObject({ dataPermission: true });
    await expect(page.getByTestId('user-form')).toBeHidden();
    await reloadAfterSave;
    await expect(zhangRow().getByTestId('user-data-permission-tag')).toHaveText('仅本人');
    await expect(zhangRow().getByTestId('user-data-permission-src')).toHaveText('自身');

    // 重新打开回显为最新值（开关开启、受限），关闭后保存恢复不受限
    await openUserEdit(page, zhangRow());
    await expect(switchInput).toHaveAttribute('aria-checked', 'true');
    await expect(stateTag).toHaveText('仅本人');
    await expect(effect).toHaveText('受限：仅可查看本人新建的数据');
    await expect(chips.nth(0)).toHaveText('自身开关（已开）');
    await expect(chips.nth(0)).toHaveClass(/is-on/);
    await page.getByTestId('user-form-dp-switch').click();
    const closeReqPromise = page.waitForRequest(
      (req) => req.method() === 'PUT' && /\/api\/users\/\d+$/.test(new URL(req.url()).pathname),
    );
    const reloadAfterClose = waitUsersReload(page);
    await page.getByTestId('user-form-submit').click();
    expect((await closeReqPromise).postDataJSON()).toMatchObject({ dataPermission: false });
    await expect(page.getByTestId('user-form')).toBeHidden();
    await reloadAfterClose;
    await expect(zhangRow().getByTestId('user-data-permission-tag')).toHaveText('全部');
    await expect(zhangRow().getByTestId('user-data-permission-src')).toHaveCount(0);

    // 新增用户弹窗：默认关闭仅展示自身开关来源；填写并开启后保存 payload 含 dataPermission=true
    await win.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    await expect(card).toBeVisible();
    await expect(stateTag).toHaveText('全部数据');
    await expect(switchInput).toHaveAttribute('aria-checked', 'false');
    await expect(effect).toHaveText('不受限：可查看全部数据');
    await expect(noneInline).toBeVisible();
    await expect(chips).toHaveCount(1);
    await expect(chips.nth(0)).toHaveText('自身开关（未开）');
    await page.getByTestId('user-form-name').fill('数据权限乙');
    await page.getByTestId('user-form-username').fill('dp-yi');
    await page.getByTestId('user-form-password').fill('dp-pass-123');
    await page.getByTestId('user-form-dp-switch').click();
    await expect(stateTag).toHaveText('仅本人');
    await expect(chips.nth(0)).toHaveText('自身开关（已开）');
    const createReqPromise = page.waitForRequest(
      (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/users',
    );
    const reloadAfterCreate = waitUsersReload(page);
    await page.getByTestId('user-form-submit').click();
    const createReq = await createReqPromise;
    expect(createReq.postDataJSON()).toMatchObject({ username: 'dp-yi', dataPermission: true });
    await expect(page.getByTestId('user-form')).toBeHidden();
    await reloadAfterCreate;
    await expect(rows.filter({ hasText: 'dp-yi' }).getByTestId('user-data-permission-tag')).toHaveText('仅本人');
    await expect(rows.filter({ hasText: 'dp-yi' }).getByTestId('user-data-permission-src')).toHaveText('自身');
  });

  test('角色/部门开启而自身未开时显示琥珀继承提示与高亮来源 chip，admin 开关禁用并显示超管豁免', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const tree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootDept = tree.find((dept) => dept.name === '总部')!;
    const dept = (await apiPost(request, token, '/api/depts', {
      name: '继承测试部',
      parentId: rootDept.id,
    })) as { id: number };
    const role = (await apiPost(request, token, '/api/roles', { name: '继承测试角色' })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'dp-ji',
      name: '继承用户',
      password: 'dp-pass-123',
      deptIds: [dept.id],
      primaryDeptId: dept.id,
      roleIds: [role.id],
    });
    // 仅开启角色开关：用户自身开关未开仍受限
    await apiPut(request, token, `/api/roles/${role.id}`, { dataPermission: true });

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'user-manage');
    const table = win.getByTestId('user-table');
    const rows = table.locator('.el-table__body tbody tr');
    const jiRow = (): Locator => rows.filter({ hasText: 'dp-ji' });
    await expect(jiRow().getByTestId('user-data-permission-tag')).toHaveText('仅本人');
    await expect(jiRow().getByTestId('user-data-permission-src')).toHaveText('角色');

    await openUserEdit(page, jiRow());
    const stateTag = page.getByTestId('user-form-dp-tag');
    const switchControl = page.getByTestId('user-form-dp-switch');
    const switchInput = switchControl.locator('input');
    const effect = page.getByTestId('user-form-dp-effect');
    const chips = page.getByTestId('user-form-dp-source-chip');
    const warning = page.getByTestId('user-form-dp-inherit-warning');
    await expect(stateTag).toHaveText('仅本人');
    await expect(switchInput).toHaveAttribute('aria-checked', 'false');
    await expect(effect).toHaveText('受限：仅可查看本人新建的数据');
    await expect(page.getByTestId('user-form-dp-none')).toHaveCount(0);
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toHaveText('自身开关（未开）');
    await expect(chips.nth(0)).not.toHaveClass(/is-on/);
    await expect(chips.nth(1)).toHaveText('角色：继承测试角色（已开）');
    await expect(chips.nth(1)).toHaveClass(/is-on/);
    await expect(chips.nth(2)).toHaveText('部门：继承测试部（未开）');
    await expect(chips.nth(2)).not.toHaveClass(/is-on/);
    await expect(warning).toHaveText('提示：自身开关未开，因所属角色或部门已开启，该用户当前仍受数据权限限制');

    // 自身开关打开后继承提示即时消失，关闭后重新显示
    await switchControl.click();
    await expect(switchInput).toHaveAttribute('aria-checked', 'true');
    await expect(warning).toHaveCount(0);
    await expect(chips.nth(0)).toHaveText('自身开关（已开）');
    await switchControl.click();
    await expect(switchInput).toHaveAttribute('aria-checked', 'false');
    await expect(warning).toBeVisible();
    await page.getByTestId('user-form-cancel').click();
    await expect(page.getByTestId('user-form')).toBeHidden();

    // 再开启部门开关并刷新列表：来源小字合并为「角色、部门」，卡片两来源均高亮
    await apiPut(request, token, `/api/depts/${dept.id}`, { dataPermission: true });
    const refreshAfterDept = waitUsersReload(page);
    await win.getByTestId('user-search-btn').click();
    await refreshAfterDept;
    await expect(jiRow().getByTestId('user-data-permission-src')).toHaveText('角色、部门');
    await openUserEdit(page, jiRow());
    await expect(chips.nth(1)).toHaveText('角色：继承测试角色（已开）');
    await expect(chips.nth(2)).toHaveText('部门：继承测试部（已开）');
    await expect(chips.nth(2)).toHaveClass(/is-on/);
    await expect(warning).toBeVisible();

    // 自身也开启并保存：来源小字按类型去重排序「自身、角色、部门」，重开不再显示继承提示
    await switchControl.click();
    await expect(warning).toHaveCount(0);
    const saveReqPromise = page.waitForRequest(
      (req) => req.method() === 'PUT' && /\/api\/users\/\d+$/.test(new URL(req.url()).pathname),
    );
    const reloadAfterSave = waitUsersReload(page);
    await page.getByTestId('user-form-submit').click();
    expect((await saveReqPromise).postDataJSON()).toMatchObject({ dataPermission: true });
    await expect(page.getByTestId('user-form')).toBeHidden();
    await reloadAfterSave;
    await expect(jiRow().getByTestId('user-data-permission-tag')).toHaveText('仅本人');
    await expect(jiRow().getByTestId('user-data-permission-src')).toHaveText('自身、角色、部门');
    await openUserEdit(page, jiRow());
    await expect(switchInput).toHaveAttribute('aria-checked', 'true');
    await expect(warning).toHaveCount(0);
    await expect(chips.nth(0)).toHaveText('自身开关（已开）');
    await page.getByTestId('user-form-cancel').click();
    await expect(page.getByTestId('user-form')).toBeHidden();

    // 内置超管 admin：开关禁用、显示超管豁免，点击不会开启
    const adminRow = rows.filter({ hasText: '超级管理员' });
    await openUserEdit(page, adminRow);
    await expect(stateTag).toHaveText('全部数据');
    await expect(effect).toHaveText('超管豁免：admin 可查看全部数据');
    await expect(switchInput).toBeDisabled();
    await expect(switchInput).toHaveAttribute('aria-checked', 'false');
    await expect(warning).toHaveCount(0);
    await expect(page.getByTestId('user-form-dp-none')).toHaveCount(0);
    await switchControl.locator('.el-switch__core').click({ force: true });
    await expect(switchInput).toHaveAttribute('aria-checked', 'false');
    await expect(stateTag).toHaveText('全部数据');
    await page.getByTestId('user-form-cancel').click();
    await expect(page.getByTestId('user-form')).toBeHidden();
    await expect(adminRow.getByTestId('user-data-permission-tag')).toHaveText('全部');
    await expect(adminRow.getByTestId('user-data-permission-src')).toHaveText('超管豁免');
  });
});
