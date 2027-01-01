import { expect, test } from '@playwright/test';
import { adminToken, apiPost, cleanupTestData, loginAsAdmin, openWindowByIcon } from '../helpers';

/** 角色管理数据权限用例后清理测试角色（测试角色不被用户引用，可直接删除） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { roles: true });
});

test.describe('角色管理数据权限（方案 B）', () => {
  test('角色编辑子标签展示数据权限卡片：默认关闭、切换同步文案与状态、保存后回显', async ({ page }) => {
    test.setTimeout(120_000);
    await loginAsAdmin(page);
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    await expect(roleWin.getByTestId('role-table').locator('.el-table__body tbody tr')).toHaveCount(0);

    // 新增角色：数据权限卡片位于「备注」下方、「菜单与按钮权限」上方，默认关闭
    await roleWin.getByTestId('role-create-btn').click();
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    const card = roleWin.getByTestId('role-dp-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('数据权限');
    await expect(card).toContainText('默认关闭 · 全部业务数据');
    await expect(card).toContainText('开启后，引用该角色的用户仅能查看本人新建数据（任一角色开启即受限，即时生效）');
    await expect(card).toContainText(
      '不影响看板统计与自定义 API 视图；流程参与人仍可只读查看；沿用现有「编辑角色」权限',
    );
    const statusTag = roleWin.getByTestId('role-dp-status-tag');
    await expect(statusTag).toHaveText('未开启');
    const dpSwitch = roleWin.getByTestId('role-dp-switch');
    await expect(dpSwitch).not.toHaveClass(/is-checked/);

    // 布局：卡片在备注输入框下方、菜单与按钮权限区上方，并与表单内容区左对齐
    const layout = await roleWin.evaluate((win) => {
      const remark = win.querySelector('[data-testid="role-form-remark"]')!.getBoundingClientRect();
      const cardEl = win.querySelector('[data-testid="role-dp-card"]')!.getBoundingClientRect();
      const grant = win.querySelector('[data-testid="role-grant-options"]')!.getBoundingClientRect();
      return {
        remarkBottom: remark.bottom,
        cardTop: cardEl.top,
        cardBottom: cardEl.bottom,
        grantTop: grant.top,
        cardLeft: cardEl.left,
        grantLeft: grant.left,
      };
    });
    expect(layout.cardTop).toBeGreaterThanOrEqual(layout.remarkBottom);
    expect(layout.cardBottom).toBeLessThanOrEqual(layout.grantTop);
    expect(Math.abs(layout.cardLeft - layout.grantLeft)).toBeLessThanOrEqual(2);

    // 切换开关：副标、状态 tag 与开关状态同步变化
    await dpSwitch.click();
    await expect(dpSwitch).toHaveClass(/is-checked/);
    await expect(card).toContainText('已开启 · 仅本人新建数据');
    await expect(statusTag).toHaveText('已开启');

    // 保存：子标签关闭并刷新列表；重新打开角色回显最新 dataPermission 与引用人数说明
    await roleWin.getByTestId('role-form-name').fill('数据权限角色');
    await roleWin.getByTestId('role-form-submit').click();
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    const roleRow = roleWin
      .getByTestId('role-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '数据权限角色' });
    await expect(roleRow).toHaveCount(1);

    await roleRow.getByTestId('role-edit-btn').click();
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    await expect(card).toContainText('已开启 · 仅本人新建数据');
    await expect(statusTag).toHaveText('已开启');
    await expect(dpSwitch).toHaveClass(/is-checked/);
    await expect(card).toContainText(
      '开启后，引用该角色的 0 名用户仅能查看本人新建数据（任一角色开启即受限，即时生效）',
    );

    // 关闭并保存：恢复关闭状态，重新打开回显「未开启」
    await dpSwitch.click();
    await expect(statusTag).toHaveText('未开启');
    await expect(card).toContainText('默认关闭 · 全部业务数据');
    await roleWin.getByTestId('role-form-submit').click();
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    await roleRow.getByTestId('role-edit-btn').click();
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    await expect(statusTag).toHaveText('未开启');
    await expect(dpSwitch).not.toHaveClass(/is-checked/);
    await roleWin.getByTestId('role-form-cancel').click();
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
  });

  test('角色列表在备注列后展示数据权限列：开启显示已开启、关闭显示未开启，既有列与操作不回归', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    await apiPost(request, token, '/api/roles', {
      name: '列表开启角色',
      remark: '开启备注',
      dataPermission: true,
    });
    await apiPost(request, token, '/api/roles', { name: '列表关闭角色', remark: '关闭备注' });

    await loginAsAdmin(page);
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    const rows = roleWin.getByTestId('role-table').locator('.el-table__body tbody tr');
    const enabledRow = rows.filter({ hasText: '列表开启角色' });
    const disabledRow = rows.filter({ hasText: '列表关闭角色' });
    await expect(enabledRow).toHaveCount(1);
    await expect(disabledRow).toHaveCount(1);

    // 数据权限列状态：开启=琥珀「已开启」tag，关闭=灰色「未开启」tag
    const enabledTag = enabledRow.getByTestId('role-dp-tag');
    const disabledTag = disabledRow.getByTestId('role-dp-tag');
    await expect(enabledTag).toHaveText('已开启');
    await expect(enabledTag).toHaveClass(/el-tag--warning/);
    await expect(disabledTag).toHaveText('未开启');
    await expect(disabledTag).toHaveClass(/el-tag--info/);
    await expect
      .poll(() => enabledTag.evaluate((el) => getComputedStyle(el.closest('.cell')!).textAlign))
      .toBe('center');

    // 列位置：位于「备注」之后、「菜单权限」之前，宽度约 108px
    const headerCells = roleWin.getByTestId('role-table').locator('.el-table__header thead th');
    const headerTexts = (await headerCells.allInnerTexts()).map((text) => text.trim()).filter(Boolean);
    expect(headerTexts.indexOf('数据权限')).toBe(headerTexts.indexOf('备注') + 1);
    expect(headerTexts.indexOf('菜单权限')).toBe(headerTexts.indexOf('数据权限') + 1);
    const dpHeaderBox = await headerCells.filter({ hasText: '数据权限' }).boundingBox();
    expect(dpHeaderBox?.width).toBeGreaterThanOrEqual(100);
    expect(dpHeaderBox?.width).toBeLessThanOrEqual(116);

    // 既有列与操作按钮不回归
    await expect(enabledRow.getByTestId('role-menu-count')).toHaveText('0 个菜单');
    await expect(enabledRow.getByTestId('role-button-count')).toHaveText('0 个按钮');
    await expect(enabledRow.getByTestId('role-user-count')).toHaveText('0');
    await expect(enabledRow.getByTestId('role-edit-btn')).toBeVisible();
    await expect(enabledRow.getByTestId('role-delete-btn')).toBeVisible();

    // 列表进入编辑回显开启态：关闭保存后列表变为「未开启」，重新开启保存后恢复「已开启」
    await enabledRow.getByTestId('role-edit-btn').click();
    await expect(roleWin.getByTestId('role-form')).toBeVisible();
    await expect(roleWin.getByTestId('role-dp-status-tag')).toHaveText('已开启');
    await roleWin.getByTestId('role-dp-switch').click();
    await expect(roleWin.getByTestId('role-dp-status-tag')).toHaveText('未开启');
    await roleWin.getByTestId('role-form-submit').click();
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    await expect(enabledTag).toHaveText('未开启');
    await expect(enabledTag).toHaveClass(/el-tag--info/);

    await enabledRow.getByTestId('role-edit-btn').click();
    await expect(roleWin.getByTestId('role-dp-status-tag')).toHaveText('未开启');
    await roleWin.getByTestId('role-dp-switch').click();
    await expect(roleWin.getByTestId('role-dp-status-tag')).toHaveText('已开启');
    await roleWin.getByTestId('role-form-submit').click();
    await expect(roleWin.getByTestId('role-form')).toBeHidden();
    await expect(enabledTag).toHaveText('已开启');
    await expect(enabledTag).toHaveClass(/el-tag--warning/);
  });
});
