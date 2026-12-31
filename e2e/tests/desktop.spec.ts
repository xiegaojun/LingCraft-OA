import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  adminToken,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupFileData,
  cleanupTestData,
  createUserWithPermissions,
  dragWindowBy,
  fillControl,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  selectElementIcon,
  windowFor,
} from '../helpers';

/** 用例后清理非内置菜单与表单（刷新/标签滚动用例会通过 API 创建临时数据），并恢复 admin 默认偏好（偏好存于服务端） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, forms: true });
  await cleanupFileData(request);
  const token = await adminToken(request);
  await apiPut(request, token, '/api/settings', {
    theme: 'dark',
    desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [], customOrder: [] },
    todoWidgetEnabled: true,
  });
});

/** 14 个内置菜单，默认按菜单排序值排列（与种子一致；v3 移除按钮管理、新增回收站；v4 新增发布管理） */
const DEFAULT_ORDER = [
  '应用管理',
  '用户管理',
  '组织架构',
  '角色管理',
  '发布管理',
  '个人中心',
  '表单设计',
  '视图设计',
  '流程设计',
  '看板设计',
  '工作台',
  '文件管理',
  '设置',
  '回收站',
];

/** 按名称（中文拼音）排序后的顺序 */
const NAME_SORTED_ORDER = [
  '表单设计',
  '发布管理',
  '个人中心',
  '工作台',
  '回收站',
  '角色管理',
  '看板设计',
  '流程设计',
  '设置',
  '视图设计',
  '文件管理',
  '应用管理',
  '用户管理',
  '组织架构',
];

function iconLabels(page: Page): Locator {
  return page.getByTestId('desktop-icon-label');
}

function taskbarItemFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="taskbar-item"][data-menu-code="${menuCode}"]`);
}

async function zIndexOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => Number(getComputedStyle(el as HTMLElement).zIndex));
}

async function rightClickBlankDesktop(page: Page): Promise<void> {
  const box = await page.getByTestId('desktop').boundingBox();
  if (!box) {
    throw new Error('desktop shell has no bounding box');
  }
  // 桌面右下方空白区域（避开左上角图标与底部任务栏）
  await page.mouse.click(box.x + box.width - 320, box.y + box.height - 260, { button: 'right' });
  await expect(page.getByTestId('desktop-context-menu')).toBeVisible();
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
  test('登录后进入桌面：14 个内置菜单图标（默认按排序值，无按钮管理）、底部任务栏与桌面右键菜单', async ({ page }) => {
    await loginAsAdmin(page);

    await expect(iconLabels(page)).toHaveText(DEFAULT_ORDER);
    await expect(page.getByTestId('taskbar')).toBeVisible();
    await expect(page.getByTestId('taskbar-item')).toHaveCount(0);

    await rightClickBlankDesktop(page);
    const menu = page.getByTestId('desktop-context-menu');
    await expect(menu).toContainText('刷新');
    await expect(menu).toContainText('排序方式');
    await expect(menu).toContainText('显示方式');
    await expect(menu).toContainText('打开应用管理');
  });

  test('双击图标打开窗口：同一菜单单实例；最小化到任务栏点击恢复；最大化/还原；关闭', async ({ page }) => {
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

    // 最小化：收起到任务栏
    await appWindow.getByTestId('window-minimize').click();
    await expect(appWindow).toBeHidden();
    const taskbarItem = taskbarItemFor(page, 'app-manage');
    await expect(taskbarItem).toBeVisible();
    await expect(taskbarItem).toHaveAttribute('data-minimized', 'true');

    // 点击任务栏恢复
    await taskbarItem.click();
    await expect(appWindow).toBeVisible();
    await expect(taskbarItem).toHaveAttribute('data-minimized', 'false');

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

    // 关闭：窗口与任务栏项一并移除
    await appWindow.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await expect(page.getByTestId('taskbar-item')).toHaveCount(0);
  });

  test('窗口刷新：重新加载组件并重置数据', async ({ page }) => {
    await loginAsAdmin(page);

    // 用户管理是真实页面（个人中心已接入真实页面）：搜索关键词属于组件内部状态，
    // 窗口刷新会重新挂载组件并重新拉取数据，关键词重置为空、用户列表恢复完整
    await page.getByTestId('desktop-icon-user-manage').dblclick();
    const appWindow = windowFor(page, 'user-manage');
    await expect(appWindow).toBeVisible();
    await expect(appWindow.getByTestId('user-manage-page')).toBeVisible();

    const search = appWindow.getByTestId('user-search-input');
    await search.fill('zzz-no-such-user');
    await appWindow.getByTestId('user-search-btn').click();
    await expect(appWindow.getByTestId('user-table')).toContainText('暂无匹配的用户');

    await appWindow.getByTestId('window-refresh').click();
    await expect(search).toHaveValue('');
    await expect(appWindow.getByTestId('user-table')).toContainText('admin');
    // 仅根标签：刷新后保持原标题栏，不出现标签栏
    await expect(appWindow.getByTestId('window-tabs')).toHaveCount(0);
    await expect(appWindow.getByTestId('window-tab-root')).toHaveCount(0);
  });

  test('窗口 z-index 焦点栈：新开窗口置顶，点击窗口置顶', async ({ page }) => {
    await loginAsAdmin(page);

    await page.getByTestId('desktop-icon-user-manage').dblclick();
    const userWindow = windowFor(page, 'user-manage');
    await expect(userWindow).toBeVisible();
    // 把第一个窗口拖到左下方，腾出图标区再打开第二个窗口
    await dragWindowBy(page, 'user-manage', -200, 260);

    await page.getByTestId('desktop-icon-role-manage').dblclick();
    const roleWindow = windowFor(page, 'role-manage');
    await expect(roleWindow).toBeVisible();

    expect(await zIndexOf(roleWindow)).toBeGreaterThan(await zIndexOf(userWindow));

    // 点击用户窗口标题栏左端（未被角色管理窗口遮挡的部分）置顶
    await userWindow.getByTestId('window-titlebar').click({ position: { x: 30, y: 20 } });
    expect(await zIndexOf(userWindow)).toBeGreaterThan(await zIndexOf(roleWindow));
  });

  test('新开窗口默认 1000×600 并居中；再次打开按层叠偏移；超出视口时夹紧', async ({ page }) => {
    await loginAsAdmin(page);
    const viewport = page.viewportSize()!;

    await page.getByTestId('desktop-icon-form-design').dblclick();
    const formWindow = windowFor(page, 'form-design');
    await expect(formWindow).toBeVisible();
    const box = await formWindow.boundingBox();
    expect(Math.abs(box!.width - 1000)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.height - 600)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.x - (viewport.width - box!.width) / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.y - (viewport.height - box!.height) / 2)).toBeLessThanOrEqual(2);

    // 第二个窗口按居中 + 层叠偏移放置
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const viewWindow = windowFor(page, 'view-design');
    await expect(viewWindow).toBeVisible();
    const second = await viewWindow.boundingBox();
    expect(Math.abs(second!.x - (box!.x + 28))).toBeLessThanOrEqual(2);
    expect(Math.abs(second!.y - (box!.y + 28))).toBeLessThanOrEqual(2);

    // 关闭窗口后缩小视口：无保存尺寸时按默认尺寸并夹紧到视口内
    await formWindow.getByTestId('window-close').click();
    await viewWindow.getByTestId('window-close').click();
    await page.setViewportSize({ width: 800, height: 500 });
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const clamped = await windowFor(page, 'form-design').boundingBox();
    expect(Math.abs(clamped!.width - 800)).toBeLessThanOrEqual(2);
    expect(Math.abs(clamped!.height - 500)).toBeLessThanOrEqual(2);
    await page.setViewportSize(viewport);
  });

  test('窗口状态持久化：宽高/最大化/打开集合恢复；x/y 仅页面会话保留；最小化状态持久化；关窗再开位置重置', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const viewport = page.viewportSize()!;

    // 打开表单设计：从 se 方向缩放后拖拽移动
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const formWindow = windowFor(page, 'form-design');
    await expect(formWindow).toBeVisible();
    await resizeWindowBy(page, 'form-design', 'se', 100, 80);
    const resized = await formWindow.boundingBox();
    expect(resized!.width - 1000).toBeGreaterThan(60);
    expect(resized!.height - 600).toBeGreaterThan(60);
    await dragWindowBy(page, 'form-design', 120, 60);
    const moved = await formWindow.boundingBox();
    expect(moved!.x - resized!.x).toBeGreaterThan(100);
    expect(moved!.y - resized!.y).toBeGreaterThan(40);

    // 打开视图设计：最大化后最小化
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const viewWindow = windowFor(page, 'view-design');
    await expect(viewWindow).toBeVisible();
    await viewWindow.getByTestId('window-maximize').click();
    await expect(viewWindow).toHaveAttribute('data-maximized', 'true');
    await viewWindow.getByTestId('window-minimize').click();
    await expect(viewWindow).toBeHidden();

    // 刷新页面：打开集合、宽高、最大化与 x/y（页面会话）恢复；最小化状态持久化 → 仍收纳在任务栏
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(page.getByTestId('window')).toHaveCount(2);

    const restoredForm = windowFor(page, 'form-design');
    await expect(restoredForm).toBeVisible();
    const restoredBox = await restoredForm.boundingBox();
    expect(Math.abs(restoredBox!.x - moved!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.y - moved!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.width - moved!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredBox!.height - moved!.height)).toBeLessThanOrEqual(2);

    const restoredView = windowFor(page, 'view-design');
    await expect(restoredView).toBeHidden();
    await expect(restoredView).toHaveAttribute('data-minimized', 'true');
    await expect(restoredView).toHaveAttribute('data-maximized', 'true');
    await expect(taskbarItemFor(page, 'view-design')).toHaveAttribute('data-minimized', 'true');

    // 点击任务栏恢复最小化窗口（保持最大化）
    await taskbarItemFor(page, 'view-design').click();
    await expect(restoredView).toBeVisible();
    await expect(restoredView).toHaveAttribute('data-minimized', 'false');

    // 关闭 form-design 再打开：沿用上次宽高，位置不沿用（居中 + 层叠偏移）
    // 先还原最大化视图（否则覆盖桌面图标），待重新打开表单设计后再恢复其最大化
    await restoredView.getByTestId('window-maximize').click();
    await expect(restoredView).toHaveAttribute('data-maximized', 'false');
    await taskbarItemFor(page, 'form-design').click();
    await restoredForm.getByTestId('window-close').click();
    await expect(restoredForm).toHaveCount(0);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const reopened = await formWindow.boundingBox();
    expect(Math.abs(reopened!.width - moved!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(reopened!.height - moved!.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(reopened!.x - ((viewport.width - reopened!.width) / 2 + 28))).toBeLessThanOrEqual(2);
    expect(Math.abs(reopened!.y - ((viewport.height - reopened!.height) / 2 + 28))).toBeLessThanOrEqual(2);
    expect(Math.abs(reopened!.x - moved!.x)).toBeGreaterThan(10);

    // 恢复视图最大化（置顶后点击最大化）
    await taskbarItemFor(page, 'view-design').click();
    await restoredView.getByTestId('window-maximize').click();
    await expect(restoredView).toHaveAttribute('data-maximized', 'true');

    // 模拟浏览器重启（会话存储清空）：x/y 不保留，窗口集合、宽高与最大化仍恢复
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await expect(page.getByTestId('window')).toHaveCount(2);
    const afterRestart = windowFor(page, 'form-design');
    await expect(afterRestart).toBeVisible();
    const restartedBox = await afterRestart.boundingBox();
    expect(Math.abs(restartedBox!.width - moved!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(restartedBox!.height - moved!.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(restartedBox!.x - ((viewport.width - restartedBox!.width) / 2 + 28))).toBeLessThanOrEqual(2);
    expect(Math.abs(restartedBox!.y - ((viewport.height - restartedBox!.height) / 2 + 28))).toBeLessThanOrEqual(2);
    const restartedView = windowFor(page, 'view-design');
    await expect(restartedView).toHaveAttribute('data-maximized', 'true');

    // 关闭应用重开：沿用上次宽高与最大化状态
    await restartedView.getByTestId('window-close').click();
    await expect(restartedView).toHaveCount(0);
    await page.getByTestId('desktop-icon-view-design').dblclick();
    const reopenedView = windowFor(page, 'view-design');
    await expect(reopenedView).toBeVisible();
    await expect(reopenedView).toHaveAttribute('data-maximized', 'true');
  });

  test('旧版本持久化数据：不沿用旧 x/y；宽高沿用；minimized 按持久化值还原', async ({ page }) => {
    await loginAsAdmin(page);
    const viewport = page.viewportSize()!;

    await page.getByTestId('desktop-icon-form-design').dblclick();
    const formWindow = windowFor(page, 'form-design');
    await expect(formWindow).toBeVisible();
    const menuId = await formWindow.getAttribute('data-menu-id');

    // 构造旧版（version 1，含 x/y/minimized）持久化数据并清空会话位置
    await page.evaluate(
      ({ id }) => {
        const key = Object.keys(localStorage).find((k) => /^lingcraft_oa_desktop_\d+$/.test(k));
        if (!key) {
          throw new Error('desktop storage key not found');
        }
        localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            windows: [
              {
                menuId: Number(id),
                x: 777,
                y: 333,
                width: 820,
                height: 420,
                maximized: false,
                minimized: true,
                zIndex: 1,
              },
            ],
          }),
        );
        sessionStorage.clear();
      },
      { id: menuId },
    );
    await page.reload();

    const restored = windowFor(page, 'form-design');
    await expect(restored).toBeHidden();
    await expect(restored).toHaveAttribute('data-minimized', 'true');
    await expect(taskbarItemFor(page, 'form-design')).toHaveAttribute('data-minimized', 'true');
    // 点击任务栏恢复后再校验宽高与居中位置（旧 x/y 不沿用，会话位置已清空）
    await taskbarItemFor(page, 'form-design').click();
    await expect(restored).toBeVisible();
    const box = await restored.boundingBox();
    expect(Math.abs(box!.width - 820)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.height - 420)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.x - (viewport.width - 820) / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.y - (viewport.height - 420) / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(box!.x - 777)).toBeGreaterThan(50);
  });

  test('刷新恢复最小化态：最小化窗口仍收纳在任务栏，点击任务栏恢复重建根标签（子标签不恢复）；关闭的窗口不复活', async ({
    page,
  }) => {
    await loginAsAdmin(page);

    // 打开表单设计并进入新建设计器（产生子标签），随后最小化
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const formWindow = windowFor(page, 'form-design');
    await expect(formWindow).toBeVisible();
    await formWindow.getByTestId('form-create-btn').click();
    await expect(formWindow.getByTestId('window-tab')).toHaveCount(1);
    await formWindow.getByTestId('window-minimize').click();
    await expect(formWindow).toBeHidden();
    await expect(taskbarItemFor(page, 'form-design')).toHaveAttribute('data-minimized', 'true');

    // 再打开视图设计保持显示：刷新后最小化与显示状态各自还原
    await page.getByTestId('desktop-icon-view-design').dblclick();
    await expect(windowFor(page, 'view-design')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(page.getByTestId('window')).toHaveCount(2);
    const restoredForm = windowFor(page, 'form-design');
    await expect(restoredForm).toBeHidden();
    await expect(restoredForm).toHaveAttribute('data-minimized', 'true');
    await expect(taskbarItemFor(page, 'form-design')).toHaveAttribute('data-minimized', 'true');
    const restoredView = windowFor(page, 'view-design');
    await expect(restoredView).toBeVisible();
    await expect(taskbarItemFor(page, 'view-design')).toHaveAttribute('data-minimized', 'false');

    // 点击任务栏恢复：重建根标签，子标签不恢复
    await taskbarItemFor(page, 'form-design').click();
    await expect(restoredForm).toBeVisible();
    await expect(restoredForm).toHaveAttribute('data-minimized', 'false');
    await expect(restoredForm.getByTestId('window-tab')).toHaveCount(0);
    await expect(restoredForm.getByTestId('window-tabs')).toHaveCount(0);
    await expect(restoredForm.getByTestId('form-table')).toBeVisible();

    // 关闭的窗口不复活：关闭表单设计后刷新，打开集合不含该窗口
    await restoredForm.getByTestId('window-close').click();
    await expect(restoredForm).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(page.getByTestId('window')).toHaveCount(1);
    await expect(windowFor(page, 'view-design')).toBeVisible();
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

    // 排序方式子菜单包含默认/手动/名称/类型四项
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await expect(page.getByTestId('ctx-sort-submenu').getByRole('menuitemradio')).toHaveCount(4);
    await expect(page.getByTestId('ctx-sort-default')).toContainText('默认排序');
    await expect(page.getByTestId('ctx-sort-default')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('ctx-sort-custom')).toContainText('手动排序');
    await expect(page.getByTestId('ctx-sort-name')).toContainText('名称');
    await expect(page.getByTestId('ctx-sort-type')).toContainText('类型');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('desktop-context-menu')).toBeHidden();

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

    // 显示方式：仅大图标 / 小图标（无「列表」选项）
    const icons = page.getByTestId('desktop-icons');
    await expect(icons).toHaveAttribute('data-view-mode', 'large');
    const largeBox = await page.getByTestId('desktop-icon-app-manage').boundingBox();

    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-view').hover();
    await expect(page.getByTestId('ctx-view-submenu')).toBeVisible();
    await expect(page.getByTestId('ctx-view-submenu')).not.toContainText('列表');
    await expect(page.getByTestId('ctx-view-list')).toHaveCount(0);
    await page.getByTestId('ctx-view-small').click();
    await expect(icons).toHaveAttribute('data-view-mode', 'small');
    const smallBox = await page.getByTestId('desktop-icon-app-manage').boundingBox();
    expect(smallBox!.width).toBeLessThan(largeBox!.width);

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

  test('桌面加载动效：登录进入桌面与右键刷新共用，刷新重新拉取菜单，失败保留错误重试态', async ({ page, request }) => {
    // 延迟 /api/menus/mine 响应以观察加载动效（仅首次与右键刷新各延迟一次）
    let pendingGate: Promise<void> | null = null;
    let menusRequests = 0;
    await page.route('**/api/menus/mine', async (route) => {
      menusRequests += 1;
      const wait = pendingGate;
      pendingGate = null;
      if (wait) {
        await wait;
      }
      await route.continue();
    });

    // ---------- 1. 登录进入桌面：显示加载动效（spinner 动画），完成后消失 ----------
    let releaseInitial!: () => void;
    pendingGate = new Promise<void>((resolve) => {
      releaseInitial = resolve;
    });
    await page.goto('/login');
    await page.getByTestId('login-username').fill('admin');
    await page.getByTestId('login-password').fill('123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/\/desktop$/);

    const loading = page.getByTestId('desktop-loading');
    const spinner = loading.getByTestId('desktop-loading-spinner');
    await expect(loading).toBeVisible();
    await expect(spinner).toBeVisible();
    const ring = spinner.locator('.desktop-loading-ring');
    await expect(ring).toBeVisible();
    expect(await ring.evaluate((el) => getComputedStyle(el).animationName)).not.toBe('none');
    await expect(page.getByTestId('desktop-icon-app-manage')).toHaveCount(0);

    releaseInitial();
    await expect(loading).toBeHidden();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    expect(menusRequests).toBe(1);

    // ---------- 2. 右键「刷新」：同一加载动效覆盖图标区，期间重新拉取菜单 ----------
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/menus', {
      name: 'E2E 刷新菜单',
      icon: '🧪',
      sort: 500,
      contentType: 'external',
      target: 'https://example.com/',
    })) as { id: number };
    await expect(page.locator('.desktop-icon', { hasText: 'E2E 刷新菜单' })).toHaveCount(0);

    let releaseRefresh!: () => void;
    pendingGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-refresh').click();
    await expect(page.getByTestId('desktop-context-menu')).toBeHidden();
    await expect(loading).toBeVisible();
    await expect(spinner).toBeVisible();

    // 动效覆盖桌面图标区（几何上包住已有图标）
    const overlayBox = await loading.boundingBox();
    const iconBox = await page.getByTestId('desktop-icon-app-manage').boundingBox();
    expect(overlayBox).not.toBeNull();
    expect(iconBox).not.toBeNull();
    expect(overlayBox!.x).toBeLessThanOrEqual(iconBox!.x);
    expect(overlayBox!.y).toBeLessThanOrEqual(iconBox!.y);
    expect(overlayBox!.x + overlayBox!.width).toBeGreaterThanOrEqual(iconBox!.x + iconBox!.width);
    expect(overlayBox!.y + overlayBox!.height).toBeGreaterThanOrEqual(iconBox!.y + iconBox!.height);

    releaseRefresh();
    await expect(loading).toBeHidden();
    await expect(page.getByTestId(`desktop-icon-menu-${created.id}`)).toBeVisible();
    expect(menusRequests).toBe(2);

    // ---------- 3. 刷新失败：显示错误重试态，点击重新加载恢复 ----------
    await page.route('**/api/menus/mine', (route) => route.abort('failed'), { times: 1 });
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-refresh').click();
    await expect(page.getByTestId('desktop-error')).toBeVisible();
    await expect(page.getByTestId('desktop-retry')).toBeVisible();
    await expect(loading).toBeHidden();
    await expect(page.getByTestId('desktop-icon-app-manage')).toHaveCount(0);

    await page.getByTestId('desktop-retry').click();
    await expect(page.getByTestId('desktop-error')).toHaveCount(0);
    await expect(page.getByTestId(`desktop-icon-menu-${created.id}`)).toBeVisible();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
  });

  test('窗口内标签页并入标题栏：仅根标签不显示标签栏，子标签与窗口按钮同行，根标签不可关闭，切换保态，窗口刷新仅重新挂载当前激活标签并保留全部标签', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const win = windowFor(page, 'form-design');
    await expect(win).toBeVisible();

    // 只有根标签：保持原标题栏样式，不显示标签栏与根标签
    await expect(win.getByTestId('window-titlebar')).toContainText('表单设计');
    await expect(win.getByTestId('window-tabs')).toHaveCount(0);
    await expect(win.getByTestId('window-tab-root')).toHaveCount(0);
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(win.getByTestId('form-table')).toBeVisible();

    // 进入新建设计器：标签与窗口控制按钮同一行显示，根标签不可关闭
    await win.getByTestId('form-create-btn').click();
    const tabs = win.getByTestId('window-tabs');
    await expect(tabs).toBeVisible();
    const rootTab = win.getByTestId('window-tab-root');
    await expect(rootTab).toContainText('表单设计');
    await expect(rootTab).toHaveAttribute('data-active', 'false');
    await expect(rootTab.getByTestId('window-tab-close')).toHaveCount(0);
    const child = win.getByTestId('window-tab');
    await expect(child).toHaveCount(1);
    await expect(child).toHaveAttribute('data-tab-kind', 'form-designer');
    await expect(child).toHaveAttribute('data-active', 'true');
    await expect(child).toContainText('新建表单');

    // 标题栏、标签栏与窗口控制按钮在同一行（垂直区间都在标题栏内，标签在按钮左侧）
    const titlebarBox = await win.getByTestId('window-titlebar').boundingBox();
    const tabsBox = await tabs.boundingBox();
    const actionsBox = await win.locator('.app-window-actions').boundingBox();
    expect(titlebarBox).not.toBeNull();
    expect(tabsBox).not.toBeNull();
    expect(actionsBox).not.toBeNull();
    expect(tabsBox!.y).toBeGreaterThanOrEqual(titlebarBox!.y - 1);
    expect(tabsBox!.y + tabsBox!.height).toBeLessThanOrEqual(titlebarBox!.y + titlebarBox!.height + 1);
    expect(actionsBox!.y).toBeGreaterThanOrEqual(titlebarBox!.y - 1);
    expect(actionsBox!.y + actionsBox!.height).toBeLessThanOrEqual(titlebarBox!.y + titlebarBox!.height + 1);
    expect(tabsBox!.x + tabsBox!.width).toBeLessThanOrEqual(actionsBox!.x + 1);

    const designer = win.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('E2E 标签状态表单');

    // 切换标签保持各自状态：切回根标签见列表，切回子标签输入值仍在
    await rootTab.click();
    await expect(win.getByTestId('form-table')).toBeVisible();
    await expect(designer).toBeHidden();
    await child.click();
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('designer-form-name')).toHaveValue('E2E 标签状态表单');

    // 手动关闭子标签：回到根标签，仅根标签时恢复原标题栏（不显示标签栏）
    await child.getByTestId('window-tab-close').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(win.getByTestId('window-tabs')).toHaveCount(0);
    await expect(win.getByTestId('window-titlebar')).toContainText('表单设计');
    await expect(designer).toHaveCount(0);
    await expect(win.getByTestId('form-table')).toBeVisible();

    // 再次打开子标签：记录子标签 id，切到根标签记录根标签状态（搜索词），再切回子标签填写内容
    await win.getByTestId('form-create-btn').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(1);
    await expect(win.getByTestId('window-tab')).toHaveAttribute('data-active', 'true');
    await expect(designer).toBeVisible();
    const childTabId = await win
      .locator('.app-window-tab-panel[data-tab-kind="form-designer"]')
      .getAttribute('data-tab-id');
    expect(childTabId).toBeTruthy();
    await rootTab.click();
    const formSearch = win.getByTestId('form-search-input');
    await formSearch.fill('E2E 保留的搜索词');
    await child.click();
    await designer.getByTestId('designer-form-name').fill('刷新前表单名');
    await expect(designer.getByTestId('designer-form-name')).toHaveValue('刷新前表单名');

    // 当前激活子标签时刷新：保留全部标签与当前激活标签 id，仅该子标签重新挂载并重置内容，根标签状态不变
    await win.getByTestId('window-refresh').click();
    await expect(win.getByTestId('window-tab-root')).toHaveCount(1);
    await expect(win.getByTestId('window-tab')).toHaveCount(1);
    await expect(win.getByTestId('window-tab')).toHaveAttribute('data-active', 'true');
    await expect(win.getByTestId('window-tab-root')).toHaveAttribute('data-active', 'false');
    await expect(win.getByTestId('window-tabs')).toBeVisible();
    await expect(win.locator('.app-window-tab-panel[data-tab-kind="form-designer"]')).toHaveAttribute(
      'data-tab-id',
      childTabId!,
    );
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('designer-form-name')).toHaveValue('');
    await rootTab.click();
    await expect(formSearch).toHaveValue('E2E 保留的搜索词');

    // 填写子标签内容后切回根标签；当前激活根标签时刷新：仅根标签重新挂载并重置搜索词，子标签保留且状态不变
    await child.click();
    await designer.getByTestId('designer-form-name').fill('根标签刷新保留的子标签状态');
    await rootTab.click();
    await win.getByTestId('window-refresh').click();
    await expect(formSearch).toHaveValue('');
    await expect(win.getByTestId('window-tab')).toHaveCount(1);
    await expect(win.getByTestId('window-tab')).toHaveAttribute('data-active', 'false');
    await expect(win.getByTestId('window-tab-root')).toHaveAttribute('data-active', 'true');
    await expect(win.getByTestId('window-tabs')).toBeVisible();
    await child.click();
    await expect(designer).toBeVisible();
    await expect(designer.getByTestId('designer-form-name')).toHaveValue('根标签刷新保留的子标签状态');

    // 关闭子标签回到仅根标签：刷新后不出现标签栏，标题栏保持原标题栏样式
    await child.getByTestId('window-tab-close').click();
    await expect(win.getByTestId('window-tab')).toHaveCount(0);
    await expect(win.getByTestId('window-tabs')).toHaveCount(0);
    await expect(designer).toHaveCount(0);
    await win.getByTestId('window-refresh').click();
    await expect(win.getByTestId('window-tabs')).toHaveCount(0);
    await expect(win.getByTestId('window-tab-root')).toHaveCount(0);
    await expect(win.getByTestId('window-titlebar')).toContainText('表单设计');
    await expect(win.getByTestId('form-table')).toBeVisible();
  });

  test('标题栏标签过多时横向滚动，标签栏空余区域仍可拖拽窗口', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const names = ['E2E 标签滚动表单甲', 'E2E 标签滚动表单乙', 'E2E 标签滚动表单丙'];
    for (const [index, name] of names.entries()) {
      await apiPost(request, token, '/api/forms', {
        name,
        tableName: `e2e_desktop_tab_form_${index}`,
        fields: [{ name: 'title', label: '标题', type: 'input' }],
      });
    }

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const win = windowFor(page, 'form-design');
    await expect(win.getByTestId('form-table')).toBeVisible();

    // 逐个编辑表单：在当前窗口打开 3 个设计器子标签（共 4 个标签）
    for (const name of names) {
      const row = win.getByTestId('form-table').locator('.el-table__body tbody tr').filter({ hasText: name });
      await row.getByTestId('form-edit-btn').click();
      await expect(win.getByTestId('window-tab').filter({ hasText: `编辑表单：${name}` })).toHaveCount(1);
      await expect(win.getByTestId('window-tab-root')).toBeVisible();
      await win.getByTestId('window-tab-root').click();
      await expect(win.getByTestId('form-table')).toBeVisible();
    }
    await expect(win.getByTestId('window-tab')).toHaveCount(3);
    // 编辑设计器自动最大化；还原为非最大化以便拖拽与缩放
    await win.getByTestId('window-maximize').click();
    await expect(win).toHaveAttribute('data-maximized', 'false');

    // 空余区域（标签右侧到窗口按钮之间的空白）仍可拖拽窗口
    const tabs = win.getByTestId('window-tabs');
    const actions = win.locator('.app-window-actions');
    const tabsBox = await tabs.boundingBox();
    const actionsBox = await actions.boundingBox();
    const lastTabBox = await win.getByTestId('window-tab').last().boundingBox();
    expect(tabsBox && actionsBox && lastTabBox).toBeTruthy();
    const emptyX = lastTabBox!.x + lastTabBox!.width + (actionsBox!.x - (lastTabBox!.x + lastTabBox!.width)) / 2;
    const dragY = tabsBox!.y + tabsBox!.height / 2;
    const beforeBox = await win.boundingBox();
    expect(beforeBox).not.toBeNull();
    await page.mouse.move(emptyX, dragY);
    await page.mouse.down();
    await page.mouse.move(emptyX - 120, dragY + 60, { steps: 8 });
    await page.mouse.up();
    const afterBox = await win.boundingBox();
    expect(afterBox).not.toBeNull();
    expect(afterBox!.x).toBeLessThan(beforeBox!.x - 60);
    expect(afterBox!.y).toBeGreaterThan(beforeBox!.y + 20);

    // 缩窄窗口使标签溢出：标签栏横向滚动（overflow-x auto，可滚动到最后一个标签）
    await resizeWindowBy(page, 'form-design', 'e', -560, 0);
    const metrics = await tabs.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowX: getComputedStyle(el).overflowX,
    }));
    expect(metrics.overflowX).toBe('auto');
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);
    await tabs.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const scrollLeft = await tabs.evaluate((el) => el.scrollLeft);
    expect(scrollLeft).toBeGreaterThan(0);
    // 滚动后最后一个标签位于标签栏可见区域内
    const lastTabAfter = await win.getByTestId('window-tab').last().boundingBox();
    const tabsBoxAfter = await tabs.boundingBox();
    expect(lastTabAfter!.x).toBeGreaterThanOrEqual(tabsBoxAfter!.x - 1);
    expect(lastTabAfter!.x + lastTabAfter!.width).toBeLessThanOrEqual(tabsBoxAfter!.x + tabsBoxAfter!.width + 1);
  });

  test('任务栏窗口项鼠标移入显示关闭按钮并可关闭窗口', async ({ page }) => {
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const appWindow = windowFor(page, 'app-manage');
    await expect(appWindow).toBeVisible();
    // 最小化到任务栏后操作任务栏项
    await appWindow.getByTestId('window-minimize').click();
    await expect(appWindow).toBeHidden();

    const taskbarItem = taskbarItemFor(page, 'app-manage');
    const closeBtn = page.locator('[data-testid="taskbar-item-close"][data-menu-code="app-manage"]');
    await expect(taskbarItem).toBeVisible();
    // 未移入时关闭按钮隐藏
    await expect(closeBtn).toBeHidden();

    await taskbarItem.hover();
    await expect(closeBtn).toBeVisible();
    await closeBtn.click();
    // 点击关闭按钮直接关闭窗口，不触发恢复/最小化
    await expect(page.getByTestId('window')).toHaveCount(0);
    await expect(page.getByTestId('taskbar-item')).toHaveCount(0);
    await expect(page.getByTestId('taskbar-item-close')).toHaveCount(0);
  });

  test('窗口最大化/还原按钮图标尺寸正常且垂直居中', async ({ page }) => {
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-app-manage').dblclick();
    const appWindow = windowFor(page, 'app-manage');
    await expect(appWindow).toBeVisible();
    const maximize = appWindow.getByTestId('window-maximize');

    const expectCenteredIcon = async (): Promise<void> => {
      const icon = maximize.locator('svg');
      await expect(icon).toBeVisible();
      const iconBox = await icon.boundingBox();
      const buttonBox = await maximize.boundingBox();
      expect(iconBox).not.toBeNull();
      expect(buttonBox).not.toBeNull();
      // 图标为正常尺寸（约 14px 见方），而非偏小的字体字形
      expect(iconBox!.width).toBeGreaterThanOrEqual(12);
      expect(iconBox!.width).toBeLessThanOrEqual(18);
      expect(iconBox!.height).toBeGreaterThanOrEqual(12);
      expect(iconBox!.height).toBeLessThanOrEqual(18);
      // 垂直与水平居中（容许 1px 取整误差）
      expect(Math.abs(iconBox!.y + iconBox!.height / 2 - (buttonBox!.y + buttonBox!.height / 2))).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(iconBox!.x + iconBox!.width / 2 - (buttonBox!.x + buttonBox!.width / 2))).toBeLessThanOrEqual(1);
    };

    await expectCenteredIcon();
    await maximize.click();
    await expect(appWindow).toHaveAttribute('data-maximized', 'true');
    await expectCenteredIcon();
    await maximize.click();
    await expect(appWindow).toHaveAttribute('data-maximized', 'false');
    await expectCenteredIcon();
  });

  test('任务栏退出按钮使用可见图标而非缺字字符', async ({ page }) => {
    await loginAsAdmin(page);

    const logout = page.getByTestId('logout');
    await expect(logout).toBeVisible();
    // 不再依赖字体中可能缺失的 ⏻ 字符
    await expect(logout).not.toContainText('⏻');
    const icon = logout.locator('svg');
    await expect(icon).toBeVisible();
    const box = await icon.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(10);
    expect(box!.height).toBeGreaterThanOrEqual(10);
  });

  test('任务栏菜单搜索：/ 聚焦、输入过滤、键盘与点击打开窗口、Esc 清空/关闭', async ({ page }) => {
    await loginAsAdmin(page);

    // 点击桌面空白处后按 / 聚焦搜索框，面板列出全部菜单
    await page.locator('[data-testid="desktop"]').click({ position: { x: 720, y: 360 } });
    await page.keyboard.press('/');
    const search = page.getByTestId('menu-search');
    await expect(search).toBeFocused();
    await expect(search).toHaveAttribute('role', 'combobox');
    await expect(page.getByRole('option')).toHaveCount(14);

    // 输入过滤 + 回车打开对应窗口
    await search.fill('表单');
    await expect(page.getByRole('option')).toHaveCount(1);
    await expect(page.getByRole('option')).toContainText('表单设计');
    await search.press('Enter');
    await expect(windowFor(page, 'form-design')).toBeVisible();
    await expect(taskbarItemFor(page, 'form-design')).toBeVisible();
    await expect(search).toHaveValue('');
    await expect(page.getByRole('listbox')).toBeHidden();

    // 无匹配提示；Esc 第一次清空查询、第二次收起面板
    await search.click();
    await search.fill('zzz');
    await expect(page.getByText('未找到匹配菜单')).toBeVisible();
    await expect(page.getByRole('option')).toHaveCount(0);
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(page.getByRole('option')).toHaveCount(14);
    await search.press('Escape');
    await expect(page.getByRole('listbox')).toBeHidden();

    // 点击结果打开对应窗口
    await search.click();
    await search.fill('用户');
    await expect(page.getByRole('option')).toHaveCount(1);
    await page.getByRole('option').click();
    await expect(windowFor(page, 'user-manage')).toBeVisible();
    await expect(search).toHaveValue('');
  });
});

/** 桌面分组：常用工具排序值 15（插在应用管理 10 与用户管理 20 之间） */
const GROUP_DEFAULT_ORDER = [
  '应用管理',
  '常用工具',
  '用户管理',
  '组织架构',
  '角色管理',
  '发布管理',
  '个人中心',
  '表单设计',
  '视图设计',
  '流程设计',
  '看板设计',
  '工作台',
  '文件管理',
  '设置',
  '回收站',
];

/** 按名称（中文拼音）排序：表单设计（biao）→ 常用工具（chang）→ 发布管理（fa）→ 个人中心（ge） */
const GROUP_NAME_SORTED_ORDER = [
  '表单设计',
  '常用工具',
  '发布管理',
  '个人中心',
  '工作台',
  '回收站',
  '角色管理',
  '看板设计',
  '流程设计',
  '设置',
  '视图设计',
  '文件管理',
  '应用管理',
  '用户管理',
  '组织架构',
];

function groupIcon(page: Page, name: string): Locator {
  return page.locator('.desktop-icon[data-group-id]').filter({ hasText: name });
}

interface StoredGroup {
  id: string;
  name?: string;
  icon?: string;
  iconType?: string;
  sort?: number;
  menuIds: number[];
}

interface SettingsGroupsBody {
  desktopPrefs: { groups: StoredGroup[] };
}

/** 读取 admin 当前保存的桌面分组（服务端用户设置） */
async function storedGroups(request: Parameters<typeof adminToken>[0]): Promise<StoredGroup[]> {
  const token = await adminToken(request);
  const settings = (await apiGet(request, token, '/api/settings')) as SettingsGroupsBody;
  return settings.desktopPrefs.groups;
}

/** 1x1 透明 PNG（分组图片图标上传夹具） */
const GROUP_ICON_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** 鼠标拖拽到指定屏幕坐标（HTML5 拖放：拖出分组面板到桌面空白区域） */
async function dragToPoint(page: Page, source: Locator, x: number, y: number): Promise<void> {
  const box = await source.boundingBox();
  if (!box) {
    throw new Error('drag source has no bounding box');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 12 });
  await page.mouse.up();
}

test.describe('桌面分组（Seam B）', () => {
  test('桌面右键新增分组：分组图标进入桌面网格并参与默认/名称/类型排序，刷新与重新登录后仍保留', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);

    // 桌面右键菜单含「新增分组」：弹窗填写名称/图标类型（文字）/图标/排序
    await rightClickBlankDesktop(page);
    await expect(page.getByTestId('desktop-context-menu')).toContainText('新增分组');
    await page.getByTestId('ctx-add-group').click();
    await expect(page.getByTestId('group-form')).toBeVisible();
    await expect(page.getByTestId('group-form-icon-type').locator('.el-radio-button.is-active')).toHaveText('文字');
    await page.getByTestId('group-form-name').fill('常用工具');
    await page.getByTestId('group-form-icon').fill('🧰');
    await fillControl(page.getByTestId('group-form-sort'), '15');
    await page.getByTestId('group-form-submit').click();
    await expect(page.getByTestId('group-form')).toBeHidden();

    // 分组图标出现在桌面网格（空分组允许存在），图标按类型渲染
    const group = groupIcon(page, '常用工具');
    await expect(group).toBeVisible();
    await expect(group).toHaveAttribute('data-group-id', /.+/);
    await expect(group.getByTestId('menu-icon')).toHaveAttribute('data-icon-type', 'text');
    await expect(group.getByTestId('menu-icon')).toHaveText('🧰');
    // 默认排序按排序值 15 与菜单一起排列
    await expect(iconLabels(page)).toHaveText(GROUP_DEFAULT_ORDER);

    // 持久化到服务端用户设置 desktopPrefs.groups（空分组 menuIds 为空）
    const token = await adminToken(request);
    const saved = (await apiGet(request, token, '/api/settings')) as {
      desktopPrefs: { groups: Array<Record<string, unknown>> };
    };
    expect(saved.desktopPrefs.groups).toEqual([
      { id: expect.any(String), name: '常用工具', icon: '🧰', iconType: 'text', sort: 15, menuIds: [] },
    ]);

    // 名称排序：分组与菜单一起按名称排列
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-name').click();
    await expect(iconLabels(page)).toHaveText(GROUP_NAME_SORTED_ORDER);

    // 类型排序：分组与内置菜单同属容器类，按排序值一起排列
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-type').click();
    await expect(iconLabels(page)).toHaveText(GROUP_DEFAULT_ORDER);

    // 刷新页面：分组仍保留
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(groupIcon(page, '常用工具')).toBeVisible();
    await expect(iconLabels(page)).toHaveText(GROUP_DEFAULT_ORDER);

    // 模拟另一台设备（清空本地缓存重新登录）：分组来自服务端设置仍保留
    await page.evaluate(() => localStorage.clear());
    await page.goto('/login');
    await page.getByTestId('login-username').fill('admin');
    await page.getByTestId('login-password').fill('123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/\/desktop$/);
    await expect(groupIcon(page, '常用工具')).toBeVisible();
    await expect(iconLabels(page)).toHaveText(GROUP_DEFAULT_ORDER);
  });

  test('拖应用入组与分组面板：桌面顶层隐藏、面板内双击打开应用、拖到另一分组即移动（单归属）', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const userManageId = await menuIdByCode(request, token, 'user-manage');
    await apiPut(request, token, '/api/settings', {
      desktopPrefs: {
        groups: [
          { id: 'g-office', name: '办公', icon: '🗂️', iconType: 'text', sort: 15, menuIds: [] },
          { id: 'g-admin', name: '管理', icon: '⚙️', iconType: 'text', sort: 25, menuIds: [] },
        ],
      },
    });
    await loginAsAdmin(page);

    // 把桌面应用图标拖到分组图标上：移入该分组并从桌面顶层消失
    await page.getByTestId('desktop-icon-user-manage').dragTo(page.getByTestId('desktop-group-g-office'));
    await expect(page.getByTestId('desktop-icon-user-manage')).toHaveCount(0);
    await expect
      .poll(async () => (await storedGroups(request)).map((item) => item.menuIds))
      .toEqual([[userManageId], []]);

    // 双击分组图标打开分组面板：显示组内应用
    await page.getByTestId('desktop-group-g-office').dblclick();
    const panel = page.getByTestId('desktop-group-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-group-id', 'g-office');
    await expect(panel.getByTestId('desktop-group-panel-title')).toHaveText('办公');
    await expect(panel.getByTestId('group-panel-icon-user-manage')).toBeVisible();
    await expect(panel.getByTestId('desktop-group-panel-empty')).toHaveCount(0);

    // 面板内双击打开应用：打开用户管理窗口，面板关闭
    await panel.getByTestId('group-panel-icon-user-manage').dblclick();
    const userWindow = windowFor(page, 'user-manage');
    await expect(userWindow).toBeVisible();
    await expect(userWindow.getByTestId('user-manage-page')).toBeVisible();
    await expect(panel).toBeHidden();
    await userWindow.getByTestId('window-close').click();
    await expect(userWindow).toHaveCount(0);

    // 再次打开面板：把应用拖到另一分组图标上即移动（原分组清空、新分组拥有该应用，同一应用只属于一个分组）
    await page.getByTestId('desktop-group-g-office').dblclick();
    await expect(panel).toBeVisible();
    await panel.getByTestId('group-panel-icon-user-manage').dragTo(page.getByTestId('desktop-group-g-admin'));
    await expect
      .poll(async () => (await storedGroups(request)).map((item) => item.menuIds))
      .toEqual([[], [userManageId]]);
    await expect(panel.getByTestId('group-panel-icon-user-manage')).toHaveCount(0);
    await expect(panel.getByTestId('desktop-group-panel-empty')).toBeVisible();

    // 关闭面板：应用仍不在桌面顶层（已属于管理分组）
    await panel.getByTestId('desktop-group-panel-close').click();
    await expect(panel).toBeHidden();
    await expect(page.getByTestId('desktop-icon-user-manage')).toHaveCount(0);

    // 打开管理分组面板：应用已在新分组中
    await page.getByTestId('desktop-group-g-admin').dblclick();
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-user-manage')).toBeVisible();
  });

  test('分组面板移出应用：拖出到桌面空白或右键「移出分组」后回到桌面顶层', async ({ page, request }) => {
    const token = await adminToken(request);
    const userManageId = await menuIdByCode(request, token, 'user-manage');
    const roleManageId = await menuIdByCode(request, token, 'role-manage');
    await apiPut(request, token, '/api/settings', {
      desktopPrefs: {
        groups: [
          {
            id: 'g-office',
            name: '办公',
            icon: '🗂️',
            iconType: 'text',
            sort: 15,
            menuIds: [userManageId, roleManageId],
          },
        ],
      },
    });
    await loginAsAdmin(page);
    await expect(page.getByTestId('desktop-icon-user-manage')).toHaveCount(0);
    await expect(page.getByTestId('desktop-icon-role-manage')).toHaveCount(0);

    // 双击分组图标打开面板：显示组内两个应用
    await page.getByTestId('desktop-group-g-office').dblclick();
    const panel = page.getByTestId('desktop-group-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-user-manage')).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-role-manage')).toBeVisible();

    // 右键组内应用 →「移出分组」：应用回到桌面顶层
    await panel.getByTestId('group-panel-icon-role-manage').click({ button: 'right' });
    await expect(page.getByTestId('group-panel-context-menu')).toBeVisible();
    await expect(page.getByTestId('group-panel-remove')).toContainText('移出分组');
    await page.getByTestId('group-panel-remove').click();
    await expect(page.getByTestId('group-panel-context-menu')).toBeHidden();
    await expect(page.getByTestId('desktop-icon-role-manage')).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-role-manage')).toHaveCount(0);
    await expect.poll(async () => (await storedGroups(request))[0].menuIds).toEqual([userManageId]);

    // 把面板内的应用拖出到桌面空白区域：回到桌面顶层
    const desktopBox = await page.getByTestId('desktop').boundingBox();
    expect(desktopBox).not.toBeNull();
    await dragToPoint(
      page,
      panel.getByTestId('group-panel-icon-user-manage'),
      desktopBox!.x + desktopBox!.width - 260,
      desktopBox!.y + desktopBox!.height - 200,
    );
    await expect(page.getByTestId('desktop-icon-user-manage')).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-user-manage')).toHaveCount(0);
    await expect(panel.getByTestId('desktop-group-panel-empty')).toBeVisible();
    await expect.poll(async () => (await storedGroups(request))[0].menuIds).toEqual([]);

    // 关闭面板：两个应用均在桌面顶层（菜单本身未被删除）
    await panel.getByTestId('desktop-group-panel-close').click();
    await expect(panel).toBeHidden();
    await expect(page.getByTestId('desktop-icon-role-manage')).toBeVisible();
    await expect(page.getByTestId('desktop-icon-user-manage')).toBeVisible();
  });

  test('无权限菜单在分组中自动隐藏：面板只显示当前用户可见的菜单，服务端分组数据不变', async ({ page, request }) => {
    const token = await adminToken(request);
    const settingsId = await menuIdByCode(request, token, 'settings');
    const userManageId = await menuIdByCode(request, token, 'user-manage');
    const user = await createUserWithPermissions(request, token, {
      username: 'e2e_group_user',
      name: '分组受限用户',
      password: 'e2e-group-pass-1',
      roleName: 'E2E 分组角色',
      menuIds: [settingsId],
    });
    const userToken = await loginToken(request, user.username, user.password);
    await apiPut(request, userToken, '/api/settings', {
      desktopPrefs: {
        groups: [
          {
            id: 'g-mixed',
            name: '混合分组',
            icon: '🔒',
            iconType: 'text',
            sort: 15,
            menuIds: [userManageId, settingsId],
          },
        ],
      },
    });

    await loginAs(page, user.username, user.password);
    // 桌面只有分组图标（设置已归入分组；无权限的应用管理不显示）
    await expect(page.getByTestId('desktop-group-g-mixed')).toBeVisible();
    await expect(page.getByTestId('desktop-icon-app-manage')).toHaveCount(0);
    await expect(page.getByTestId('desktop-icon-settings')).toHaveCount(0);

    // 面板只显示有权限的设置应用，无权限的用户管理自动隐藏
    await page.getByTestId('desktop-group-g-mixed').dblclick();
    const panel = page.getByTestId('desktop-group-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-settings')).toBeVisible();
    await expect(panel.getByTestId('group-panel-icon-user-manage')).toHaveCount(0);

    // 面板内可打开有权限的应用
    await panel.getByTestId('group-panel-icon-settings').dblclick();
    await expect(windowFor(page, 'settings')).toBeVisible();

    // 服务端分组数据保持不变（仅按当前用户权限隐藏无权限菜单）
    const stored = (await apiGet(request, userToken, '/api/settings')) as SettingsGroupsBody;
    expect(stored.desktopPrefs.groups[0].menuIds).toEqual([userManageId, settingsId]);
  });

  test('分组右键管理：打开/编辑（名称、图标类型、图标、排序）与删除（应用回桌面、菜单不变）；图片图标分组无底色、不支持嵌套', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const menu = (await apiPost(request, token, '/api/menus', {
      name: 'E2E 分组菜单',
      icon: '🧪',
      sort: 150,
      contentType: 'external',
      target: 'https://example.com/',
    })) as { id: number };
    await apiPut(request, token, '/api/settings', {
      desktopPrefs: {
        groups: [
          { id: 'g-manage', name: '待整理', icon: '🗂️', iconType: 'text', sort: 15, menuIds: [menu.id] },
          { id: 'g-other', name: '另一组', icon: '📦', iconType: 'text', sort: 25, menuIds: [] },
        ],
      },
    });
    await loginAsAdmin(page);
    const group = page.getByTestId('desktop-group-g-manage');
    await expect(group).toBeVisible();
    // 已归入分组的应用不在桌面顶层显示
    await expect(page.getByTestId(`desktop-icon-menu-${menu.id}`)).toHaveCount(0);

    // 右键分组图标：打开 / 编辑 / 删除；分组图标可拖动参与顶层排序（draggable=true）但不支持嵌套入其他分组
    await group.click({ button: 'right' });
    const groupMenu = page.getByTestId('desktop-group-context-menu');
    await expect(groupMenu).toBeVisible();
    await expect(groupMenu).toContainText('打开');
    await expect(groupMenu).toContainText('编辑');
    await expect(groupMenu).toContainText('删除');
    await expect(group).toHaveAttribute('draggable', 'true');
    const beforeNesting = await storedGroups(request);
    await group.dragTo(page.getByTestId('desktop-group-g-other'));
    expect(await storedGroups(request)).toEqual(beforeNesting);
    // 手动拖动分组会自动切为 custom 排序；切回「默认排序」以便后续按菜单 sort 断言
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-default').click();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'default');
    await expect(groupMenu).toBeHidden();

    // 右键「打开」：显示分组面板与组内应用
    await group.click({ button: 'right' });
    await page.getByTestId('group-ctx-open').click();
    const panel = page.getByTestId('desktop-group-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId(`group-panel-icon-menu-${menu.id}`)).toBeVisible();
    await panel.getByTestId('desktop-group-panel-close').click();
    await expect(panel).toBeHidden();

    // 右键「编辑」：回显名称/图标类型/图标/排序，改为 Element 图标并调整名称与排序
    await group.click({ button: 'right' });
    await page.getByTestId('group-ctx-edit').click();
    await expect(page.getByTestId('group-form')).toBeVisible();
    await expect(page.getByTestId('group-form-name')).toHaveValue('待整理');
    await expect(page.getByTestId('group-form-icon-type').locator('.el-radio-button.is-active')).toHaveText('文字');
    await expect(page.getByTestId('group-form-icon')).toHaveValue('🗂️');
    await expect(page.getByTestId('group-form-sort').locator('input')).toHaveValue('15');
    await page.getByTestId('group-form-name').fill('已整理');
    await page.getByTestId('group-form-icon-type').getByText('Element 图标', { exact: true }).click();
    await selectElementIcon(page, 'group-form', 'Setting');
    await fillControl(page.getByTestId('group-form-sort'), '5');
    await page.getByTestId('group-form-submit').click();
    await expect(page.getByTestId('group-form')).toBeHidden();

    // 编辑后：分组图标按 Element 图标渲染，名称/排序生效并参与桌面排序（组内应用保持不变）
    const edited = page.getByTestId('desktop-group-g-manage');
    await expect(edited.getByTestId('desktop-icon-label')).toHaveText('已整理');
    await expect(edited.getByTestId('menu-icon')).toHaveAttribute('data-icon-type', 'element');
    await expect(edited.getByTestId('menu-icon')).toHaveAttribute('data-icon-name', 'Setting');
    await expect(iconLabels(page)).toHaveText([
      '已整理',
      '应用管理',
      '用户管理',
      '另一组',
      '组织架构',
      '角色管理',
      '发布管理',
      '个人中心',
      '表单设计',
      '视图设计',
      '流程设计',
      '看板设计',
      '工作台',
      '文件管理',
      '设置',
      '回收站',
    ]);
    let groups = await storedGroups(request);
    expect(groups.find((item) => item.id === 'g-manage')).toEqual({
      id: 'g-manage',
      name: '已整理',
      icon: 'Setting',
      iconType: 'element',
      sort: 5,
      menuIds: [menu.id],
    });

    // 再次编辑：切换为上传图片图标，上传 PNG 后保存；分组图片图标无磁贴底色（大图标尺寸 48px / 圆角 11px）
    await edited.click({ button: 'right' });
    await page.getByTestId('group-ctx-edit').click();
    await expect(page.getByTestId('group-form')).toBeVisible();
    await page.getByTestId('group-form-icon-type').getByText('上传图片', { exact: true }).click();
    const fileInput = page.getByTestId('group-form-icon-editor').locator('input[type="file"]');
    await fileInput.setInputFiles({ name: 'group-icon.png', mimeType: 'image/png', buffer: GROUP_ICON_PNG });
    const preview = page.getByTestId('group-form-icon-preview').getByTestId('menu-icon');
    await expect(preview).toHaveAttribute('data-icon-type', 'image');
    await expect(preview).toHaveAttribute('src', /^\/files\/[0-9a-f-]{36}$/);
    const imageSrc = await preview.getAttribute('src');
    await page.getByTestId('group-form-submit').click();
    await expect(page.getByTestId('group-form')).toBeHidden();

    const imageGroup = page.getByTestId('desktop-group-g-manage');
    const imageIcon = imageGroup.getByTestId('menu-icon');
    await expect(imageIcon).toHaveAttribute('data-icon-type', 'image');
    await expect(imageIcon).toHaveAttribute('src', imageSrc!);
    await expect.poll(async () => imageIcon.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const glyphMetrics = await imageGroup.locator('.desktop-icon-glyph').evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        background: style.backgroundColor,
        width: style.width,
        height: style.height,
        radius: style.borderRadius,
      };
    });
    expect(glyphMetrics).toEqual({
      background: 'rgba(0, 0, 0, 0)',
      width: '48px',
      height: '48px',
      radius: '11px',
    });

    // 右键「删除」并确认：只删分组，组内应用回到桌面顶层，菜单与权限不变
    await imageGroup.click({ button: 'right' });
    await page.getByTestId('group-ctx-delete').click();
    const confirmBox = page.locator('.el-message-box');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText('已整理');
    await expect(confirmBox).toContainText('应用将回到桌面');
    await confirmBox.getByRole('button', { name: '删除' }).click();
    await expect(confirmBox).toBeHidden();
    await expect(page.getByTestId('desktop-group-g-manage')).toHaveCount(0);
    await expect(page.getByTestId(`desktop-icon-menu-${menu.id}`)).toBeVisible();
    groups = await storedGroups(request);
    expect(groups.map((item) => item.id)).toEqual(['g-other']);
    const menus = await apiGetList<{ id: number }>(request, token, '/api/menus');
    expect(menus.some((item) => item.id === menu.id)).toBe(true);
  });
});
