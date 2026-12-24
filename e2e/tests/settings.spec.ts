import { expect, test, type Page } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
  adminToken,
  apiGet,
  apiPut,
  loginAsAdmin,
  openWindowByIcon,
  pickSelectOption,
  rightClickBlankDesktop,
  windowFor,
} from '../helpers';

interface SettingsResponse {
  theme: 'dark' | 'light';
  desktopPrefs: {
    sortBy: 'default' | 'custom' | 'name' | 'type';
    viewMode: 'large' | 'small';
    groups: unknown[];
    customOrder: string[];
  };
  todoWidgetEnabled: boolean;
}

const DEFAULT_SETTINGS = {
  theme: 'dark',
  desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [], customOrder: [] },
  todoWidgetEnabled: true,
};

/** 用例后恢复 admin 默认偏好（设置保存在服务端，避免影响其他用例） */
test.afterEach(async ({ request }) => {
  const token = await adminToken(request);
  await apiPut(request, token, '/api/settings', DEFAULT_SETTINGS);
});

async function htmlClasses(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.className);
}

async function isDarkTheme(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.classList.contains('dark'));
}

async function fetchSettings(page: Page): Promise<SettingsResponse> {
  const token = await adminToken(page.request);
  return (await apiGet(page.request, token, '/api/settings')) as SettingsResponse;
}

test.describe('设置：主题、桌面偏好与待办浮窗（Seam B）', () => {
  test('设置中切换深色/浅色立即生效并持久化；刷新与清除本地缓存重新登录后仍保持（跨设备经服务端）', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    // 默认深色主题
    expect(await isDarkTheme(page)).toBe(true);

    const win = await openWindowByIcon(page, 'settings');
    await expect(win.getByTestId('settings-page')).toBeVisible();
    await expect(win.getByTestId('settings-theme-dark')).toHaveAttribute('aria-pressed', 'true');
    await expect(win.getByTestId('settings-theme-light')).toHaveAttribute('aria-pressed', 'false');

    // 切换到浅色：立即生效（html 去掉 dark 加上 light）并经服务端持久化
    await win.getByTestId('settings-theme-light').click();
    await expect.poll(() => isDarkTheme(page)).toBe(false);
    expect(await htmlClasses(page)).toContain('light');
    await expect(win.getByTestId('settings-theme-light')).toHaveAttribute('aria-pressed', 'true');
    await expect(win.getByTestId('settings-theme-dark')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await fetchSettings(page)).theme).toBe('light');

    // 刷新页面：按本地缓存 + 服务端偏好恢复浅色主题，无深色类
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect.poll(() => isDarkTheme(page)).toBe(false);
    expect(await htmlClasses(page)).toContain('light');

    // 模拟另一台设备：清空 localStorage（无本地缓存）后重新登录，登录后从服务端拉取浅色主题
    await page.evaluate(() => localStorage.clear());
    await page.goto('/login');
    await page.getByTestId('login-username').fill(ADMIN_USERNAME);
    await page.getByTestId('login-password').fill(ADMIN_PASSWORD);
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/\/desktop$/);
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect.poll(() => isDarkTheme(page)).toBe(false);
    expect(await htmlClasses(page)).toContain('light');

    // 新设备上设置页回显浅色主题
    const reopened = await openWindowByIcon(page, 'settings');
    await expect(reopened.getByTestId('settings-theme-light')).toHaveAttribute('aria-pressed', 'true');

    // 切回深色同样立即生效并持久化
    await reopened.getByTestId('settings-theme-dark').click();
    await expect.poll(() => isDarkTheme(page)).toBe(true);
    await expect.poll(async () => (await fetchSettings(page)).theme).toBe('dark');
  });

  test('设置页修改桌面图标排序/显示方式与待办浮窗开关：桌面立即生效，刷新后保持；快捷入口打开个人中心', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'settings');
    await expect(win.getByTestId('settings-page')).toBeVisible();

    // 桌面偏好：排序方式改为按名称、显示方式改为小图标
    await pickSelectOption(page, 'settings-sort-by', '按名称');
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'name');
    await expect(win.getByTestId('settings-sort-by')).toHaveAttribute('data-value', 'name');
    await expect.poll(async () => (await fetchSettings(page)).desktopPrefs.sortBy).toBe('name');
    await expect(page.getByTestId('desktop-icon-label').first()).toHaveText('表单设计');

    await pickSelectOption(page, 'settings-view-mode', '小图标');
    await expect(page.getByTestId('desktop-icons')).toHaveAttribute('data-view-mode', 'small');
    await expect(win.getByTestId('settings-view-mode')).toHaveAttribute('data-value', 'small');
    await expect.poll(async () => (await fetchSettings(page)).desktopPrefs.viewMode).toBe('small');

    // 待办浮窗开关：默认开启，切换为关闭并持久化
    const todoSwitch = win.getByTestId('settings-todo-widget');
    await expect(todoSwitch).toHaveClass(/is-checked/);
    await todoSwitch.click();
    await expect(todoSwitch).not.toHaveClass(/is-checked/);
    await expect.poll(async () => (await fetchSettings(page)).todoWidgetEnabled).toBe(false);

    // 快捷入口：打开个人中心窗口
    await win.getByTestId('settings-open-profile').click();
    await expect(windowFor(page, 'profile')).toBeVisible();
    await expect(windowFor(page, 'profile').getByTestId('profile-page')).toBeVisible();

    // 刷新页面：服务端偏好恢复并作用于桌面；设置页回显上次保存的偏好
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'name');
    await expect(page.getByTestId('desktop-icons')).toHaveAttribute('data-view-mode', 'small');
    const restored = windowFor(page, 'settings');
    await expect(restored.getByTestId('settings-page')).toBeVisible();
    await expect(restored.getByTestId('settings-sort-by')).toHaveAttribute('data-value', 'name');
    await expect(restored.getByTestId('settings-view-mode')).toHaveAttribute('data-value', 'small');
    await expect(restored.getByTestId('settings-todo-widget')).not.toHaveClass(/is-checked/);
  });

  test('旧显示方式偏好 list 加载后自动回退为大图标（设置页与桌面均无列表选项）', async ({ page }) => {
    await loginAsAdmin(page);
    // 旧缓存中的 viewMode=list 被规范化回退为大图标（暂时断开设置接口，验证仅靠本地缓存加载的路径）
    await page.evaluate(() => {
      localStorage.setItem(
        'lingcraft_oa_settings',
        JSON.stringify({
          theme: 'dark',
          desktopPrefs: { sortBy: 'default', viewMode: 'list' },
          todoWidgetEnabled: true,
        }),
      );
    });
    await page.route('**/api/settings', (route) => route.abort('failed'));
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(page.getByTestId('desktop-icons')).toHaveAttribute('data-view-mode', 'large');
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-view-mode', 'large');
    await page.unroute('**/api/settings');

    // 设置页回显大图标，显示方式仅大图标/小图标
    const win = await openWindowByIcon(page, 'settings');
    await expect(win.getByTestId('settings-view-mode')).toHaveAttribute('data-value', 'large');
    await win.getByTestId('settings-view-mode').click();
    const options = page.locator('.el-select-dropdown__item:visible');
    await expect(options).toHaveCount(2);
    await expect(options).toHaveText(['大图标', '小图标']);
    await page.keyboard.press('Escape');
  });

  test('桌面右键菜单修改偏好同步保存到服务端用户设置，并在设置页回显', async ({ page }) => {
    await loginAsAdmin(page);
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-name').click();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'name');
    await expect.poll(async () => (await fetchSettings(page)).desktopPrefs.sortBy).toBe('name');

    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-view').hover();
    await page.getByTestId('ctx-view-small').click();
    await expect(page.getByTestId('desktop-icons')).toHaveAttribute('data-view-mode', 'small');
    await expect.poll(async () => (await fetchSettings(page)).desktopPrefs.viewMode).toBe('small');

    const win = await openWindowByIcon(page, 'settings');
    await expect(win.getByTestId('settings-sort-by')).toHaveAttribute('data-value', 'name');
    await expect(win.getByTestId('settings-view-mode')).toHaveAttribute('data-value', 'small');
  });
});
