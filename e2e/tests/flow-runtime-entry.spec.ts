import { expect, test, type Page } from '@playwright/test';
import { adminSession, apiPost, cleanupTestData, loginAsAdmin, windowFor } from '../helpers';

/**
 * v5-E1（#87）：表单运行时宽度自适应 + 视图入口语义（编辑纯保存 / 详情按身份显示流程按钮）。
 * - 宽窗/窄窗下 .runtime-form 随窗口内容区自适应且无横向溢出；
 * - openEdit（编辑入口）= 纯保存：无任何流程按钮，审批中仍可编辑（由视图编辑按钮权限控制）；
 * - openView（查看/双击行只读详情）= 按当前用户身份显示流程按钮：
 *   当前待办审批人 → 当前节点出线审批按钮（开启审批备注先弹备注框，可留空跳过）；
 *   发起人审批中 → 撤回，已驳回/已撤回 → 重新提交；其他人员（含抄送人）→ 无流程按钮；
 * - 只读详情不可编辑、不可保存。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

async function resizeWindowBy(page: Page, menuCode: string, dir: string, dx: number, dy: number): Promise<void> {
  const handle = windowFor(page, menuCode).locator(`[data-resize="${dir}"]`);
  const box = await handle.boundingBox();
  if (!box) {
    throw new Error(`resize handle ${dir} of ${menuCode} has no bounding box`);
  }
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

test.describe('表单运行时宽度自适应（#87 F2，Seam B）', () => {
  test('宽窗填满内容区、窄窗随内容区收缩且无横向溢出', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '宽度自适应测试单',
      tableName: 'e2e_t87_width',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '宽度自适应菜单',
      icon: '📝',
      sort: 301,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    const view = runtimeWin.getByTestId('form-runtime-view');

    const measure = async (): Promise<{
      viewWidth: number;
      formWidth: number;
      viewScrollWidth: number;
      viewClientWidth: number;
      windowScrollWidth: number;
      windowClientWidth: number;
    }> =>
      view.evaluate((el) => {
        const parent = el as HTMLElement;
        const form = parent.querySelector('[data-testid="form-runtime-form"]') as HTMLElement;
        const body = parent.closest('.app-window-body') as HTMLElement;
        return {
          viewWidth: parent.getBoundingClientRect().width,
          formWidth: form.getBoundingClientRect().width,
          viewScrollWidth: parent.scrollWidth,
          viewClientWidth: parent.clientWidth,
          windowScrollWidth: body.scrollWidth,
          windowClientWidth: body.clientWidth,
        };
      });

    // 宽窗（最大化）：去 760px 上限，表单随内容区自适应
    await runtimeWin.getByTestId('window-maximize').click();
    await expect.poll(async () => (await measure()).viewWidth).toBeGreaterThan(1200);
    const wide = await measure();
    expect(wide.formWidth).toBeGreaterThan(1100);
    expect(wide.formWidth).toBeLessThanOrEqual(wide.viewWidth);
    expect(wide.windowScrollWidth).toBeLessThanOrEqual(wide.windowClientWidth + 1);

    // 窄窗：还原后拖窄窗口，表单跟随收缩且无横向溢出
    await runtimeWin.getByTestId('window-maximize').click();
    await resizeWindowBy(page, `menu-${menu.id}`, 'e', -520, 0);
    await expect.poll(async () => (await measure()).viewWidth).toBeLessThan(700);
    const narrow = await measure();
    expect(narrow.formWidth).toBeGreaterThan(0);
    expect(narrow.formWidth).toBeLessThanOrEqual(narrow.viewWidth);
    expect(narrow.viewScrollWidth).toBeLessThanOrEqual(narrow.viewClientWidth + 1);
    expect(narrow.windowScrollWidth).toBeLessThanOrEqual(narrow.windowClientWidth + 1);
  });
});
