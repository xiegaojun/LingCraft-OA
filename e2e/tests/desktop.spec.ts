import { expect, test, type Locator, type Page } from '@playwright/test';

/** 11 个内置菜单，默认按菜单排序值排列（与种子一致） */
const DEFAULT_ORDER = [
  '应用管理',
  '用户管理',
  '组织架构',
  '角色管理',
  '按钮管理',
  '个人中心',
  '表单设计',
  '视图设计',
  '流程设计',
  '看板设计',
  '流程中心',
];

/** 按名称（中文拼音）排序后的顺序 */
const NAME_SORTED_ORDER = [
  '按钮管理',
  '表单设计',
  '个人中心',
  '角色管理',
  '看板设计',
  '流程设计',
  '流程中心',
  '视图设计',
  '应用管理',
  '用户管理',
  '组织架构',
];

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('123456');
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/desktop$/);
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

function iconLabels(page: Page): Locator {
  return page.getByTestId('desktop-icon-label');
}

function windowFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="window"][data-menu-code="${menuCode}"]`);
}

function dockItemFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="dock-item"][data-menu-code="${menuCode}"]`);
}

async function zIndexOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => Number(getComputedStyle(el as HTMLElement).zIndex));
}

async function rightClickBlankDesktop(page: Page): Promise<void> {
  const box = await page.getByTestId('desktop').boundingBox();
  if (!box) {
    throw new Error('desktop shell has no bounding box');
  }
  // 桌面右下方空白区域（避开左上角图标与底部 Dock）
  await page.mouse.click(box.x + box.width - 320, box.y + box.height - 260, { button: 'right' });
  await expect(page.getByTestId('desktop-context-menu')).toBeVisible();
}

async function dragWindowBy(page: Page, menuCode: string, dx: number, dy: number): Promise<void> {
  const titlebar = windowFor(page, menuCode).getByTestId('window-titlebar');
  const box = await titlebar.boundingBox();
  if (!box) {
    throw new Error(`titlebar of ${menuCode} has no bounding box`);
  }
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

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

test.describe('桌面壳与窗口管理器（Seam B 冒烟）', () => {
  test('登录后进入桌面：11 个内置菜单图标（默认按排序值）、底部 Dock 与桌面右键菜单', async ({ page }) => {
    await loginAsAdmin(page);

    await expect(iconLabels(page)).toHaveText(DEFAULT_ORDER);
    await expect(page.getByTestId('dock')).toBeVisible();
    await expect(page.getByTestId('dock-item')).toHaveCount(0);

    await rightClickBlankDesktop(page);
    const menu = page.getByTestId('desktop-context-menu');
    await expect(menu).toContainText('刷新');
    await expect(menu).toContainText('排序方式');
    await expect(menu).toContainText('显示方式');
    await expect(menu).toContainText('打开应用管理');
  });

  test('双击图标打开窗口：同一菜单单实例；最小化到 Dock 点击恢复；最大化/还原；关闭', async ({ page }) => {
    await loginAsAdmin(page);

    // 双击打开窗口
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const appWindow = windowFor(page, 'app-manage');
    await expect(appWindow).toBeVisible();
    await expect(appWindow.getByTestId('window-titlebar')).toContainText('应用管理');
    // 应用管理是真实页面（菜单管理），不是占位页面（#4 起）
    await expect(appWindow.getByTestId('menu-manage-page')).toBeVisible();

    // 同一菜单单实例：再次双击只聚焦已有窗口，不重复打开
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    await expect(page.getByTestId('window')).toHaveCount(1);

    // 最小化：收起到 Dock
    await appWindow.getByTestId('window-minimize').click();
    await expect(appWindow).toBeHidden();
    const dockItem = dockItemFor(page, 'app-manage');
    await expect(dockItem).toBeVisible();
    await expect(dockItem).toHaveAttribute('data-minimized', 'true');

    // 点击 Dock 恢复
    await dockItem.click();
    await expect(appWindow).toBeVisible();
    await expect(dockItem).toHaveAttribute('data-minimized', 'false');

    // 最大化占满桌面区域
    const normalBox = await appWindow.boundingBox();
    await appWindow.getByTestId('window-maximize').click();
    await expect(appWindow).toHaveAttribute('data-maximized', 'true');
    const maximizedBox = await appWindow.boundingBox();
    expect(maximizedBox!.width).toBeGreaterThan(normalBox!.width);
    expect(maximizedBox!.width).toBeGreaterThan(1300);

    // 还原
    await appWindow.getByTestId('window-maximize').click();
    await expect(appWindow).toHaveAttribute('data-maximized', 'false');
    const restoredBox = await appWindow.boundingBox();
    expect(Math.abs(restoredBox!.width - normalBox!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.height - normalBox!.height)).toBeLessThanOrEqual(2);

    // 关闭：窗口与 Dock 项一并移除
    await appWindow.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await expect(page.getByTestId('dock-item')).toHaveCount(0);
  });

  test('窗口刷新：重新加载组件并重置数据', async ({ page }) => {
    await loginAsAdmin(page);

    // 流程中心尚未接入（占位页面），用于验证窗口刷新重新挂载组件并重置内部数据
    await page.getByTestId('desktop-icon-flow-center').dblclick();
    const appWindow = windowFor(page, 'flow-center');
    await expect(appWindow).toBeVisible();

    await appWindow.getByTestId('placeholder-increment').click();
    await appWindow.getByTestId('placeholder-increment').click();
    await expect(appWindow.getByTestId('placeholder-count')).toContainText('2');

    await appWindow.getByTestId('window-refresh').click();
    await expect(appWindow.getByTestId('placeholder-count')).toContainText('0');
  });

  test('窗口 z-index 焦点栈：新开窗口置顶，点击窗口置顶', async ({ page }) => {
    await loginAsAdmin(page);

    await page.getByTestId('desktop-icon-user-manage').dblclick();
    const userWindow = windowFor(page, 'user-manage');
    await expect(userWindow).toBeVisible();
    // 把第一个窗口拖到桌面右下，腾出左上角图标区再打开第二个窗口
    await dragWindowBy(page, 'user-manage', 560, 260);

    await page.getByTestId('desktop-icon-role-manage').dblclick();
    const roleWindow = windowFor(page, 'role-manage');
    await expect(roleWindow).toBeVisible();

    expect(await zIndexOf(roleWindow)).toBeGreaterThan(await zIndexOf(userWindow));

    await userWindow.getByTestId('window-titlebar').click();
    expect(await zIndexOf(userWindow)).toBeGreaterThan(await zIndexOf(roleWindow));
  });

  test('窗口位置与状态按用户持久化：拖拽移动、缩放、最大化、最小化状态刷新页面后恢复', async ({ page }) => {
    await loginAsAdmin(page);

    // 打开表单设计并拖拽移动
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const formWindow = windowFor(page, 'form-design');
    await expect(formWindow).toBeVisible();
    const before = await formWindow.boundingBox();
    await dragWindowBy(page, 'form-design', 140, 70);
    const movedBeforeResize = await formWindow.boundingBox();
    expect(movedBeforeResize!.x - before!.x).toBeGreaterThan(100);
    expect(movedBeforeResize!.y - before!.y).toBeGreaterThan(40);

    // 从右下角缩放窗口（8 向缩放中的 se 方向）
    await resizeWindowBy(page, 'form-design', 'se', 120, 80);
    const resized = await formWindow.boundingBox();
    expect(resized!.width - movedBeforeResize!.width).toBeGreaterThan(100);
    expect(resized!.height - movedBeforeResize!.height).toBeGreaterThan(60);

    // 打开视图设计：最大化后最小化
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const viewWindow = windowFor(page, 'view-design');
    await expect(viewWindow).toBeVisible();
    await viewWindow.getByTestId('window-maximize').click();
    await expect(viewWindow).toHaveAttribute('data-maximized', 'true');
    await viewWindow.getByTestId('window-minimize').click();
    await expect(viewWindow).toBeHidden();

    // 刷新页面：窗口集合、位置/大小、最大化与最小化状态恢复
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(page.getByTestId('window')).toHaveCount(2);

    const restoredForm = windowFor(page, 'form-design');
    await expect(restoredForm).toBeVisible();
    const restoredBox = await restoredForm.boundingBox();
    expect(Math.abs(restoredBox!.x - resized!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.y - resized!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.width - resized!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.height - resized!.height)).toBeLessThanOrEqual(2);

    const restoredView = windowFor(page, 'view-design');
    await expect(restoredView).toBeHidden();
    await expect(restoredView).toHaveAttribute('data-minimized', 'true');
    await expect(restoredView).toHaveAttribute('data-maximized', 'true');
    const viewDockItem = dockItemFor(page, 'view-design');
    await expect(viewDockItem).toBeVisible();
    await expect(viewDockItem).toHaveAttribute('data-minimized', 'true');
    // 点击 Dock 恢复：仍保持最大化状态
    await viewDockItem.click();
    await expect(restoredView).toBeVisible();
    await expect(restoredView).toHaveAttribute('data-maximized', 'true');
  });

  test('桌面右键菜单：打开应用管理、排序方式、显示方式与刷新', async ({ page }) => {
    await loginAsAdmin(page);

    // 打开应用管理
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-open-app-manage').click();
    await expect(page.getByTestId('desktop-context-menu')).toBeHidden();
    await expect(windowFor(page, 'app-manage')).toBeVisible();
    await windowFor(page, 'app-manage').getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // 排序方式：按名称
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-name').click();
    await expect(iconLabels(page)).toHaveText(NAME_SORTED_ORDER);

    // 排序方式：按类型（内置菜单同为 builtin 类型，回落到排序值顺序）
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-type').click();
    await expect(iconLabels(page)).toHaveText(DEFAULT_ORDER);

    // 显示方式：大图标 / 小图标 / 列表
    const icons = page.getByTestId('desktop-icons');
    await expect(icons).toHaveAttribute('data-view-mode', 'large');
    const largeBox = await page.getByTestId('desktop-icon-app-manage').boundingBox();

    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-view').hover();
    await page.getByTestId('ctx-view-small').click();
    await expect(icons).toHaveAttribute('data-view-mode', 'small');
    const smallBox = await page.getByTestId('desktop-icon-app-manage').boundingBox();
    expect(smallBox!.width).toBeLessThan(largeBox!.width);

    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-view').hover();
    await page.getByTestId('ctx-view-list').click();
    await expect(icons).toHaveAttribute('data-view-mode', 'list');
    // 列表方式：图标纵向堆叠
    const first = await page.getByTestId('desktop-icon-app-manage').boundingBox();
    const second = await page.getByTestId('desktop-icon-user-manage').boundingBox();
    expect(Math.abs(first!.x - second!.x)).toBeLessThanOrEqual(2);
    expect(second!.y).toBeGreaterThan(first!.y + 10);

    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-view').hover();
    await page.getByTestId('ctx-view-large').click();
    await expect(icons).toHaveAttribute('data-view-mode', 'large');
    // 大图标方式：图标横向排列
    const firstGrid = await page.getByTestId('desktop-icon-app-manage').boundingBox();
    const secondGrid = await page.getByTestId('desktop-icon-user-manage').boundingBox();
    expect(secondGrid!.x).toBeGreaterThan(firstGrid!.x + 10);
    expect(Math.abs(firstGrid!.y - secondGrid!.y)).toBeLessThanOrEqual(2);

    // 刷新：重新拉取可见菜单并关闭右键菜单
    await rightClickBlankDesktop(page);
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/menus/mine') && res.status() === 200),
      page.getByTestId('ctx-refresh').click(),
    ]);
    expect(response.ok()).toBeTruthy();
    await expect(page.getByTestId('desktop-context-menu')).toBeHidden();
    await expect(iconLabels(page)).toHaveText(DEFAULT_ORDER);
  });
});
