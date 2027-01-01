import { expect, test } from '@playwright/test';
import { cleanupTestData, loginAsAdmin, openWindowByIcon } from '../helpers';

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
});
