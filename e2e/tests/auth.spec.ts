import { expect, test } from '@playwright/test';

const TOKEN_STORAGE_KEY = 'lingcraft_oa_token';
const LOGIN_URL = /\/login(\?.*)?$/;

test.describe('认证（Seam B 冒烟）', () => {
  test('admin 登录 → 桌面占位页 → 退出登录', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(LOGIN_URL);

    await page.getByTestId('login-username').fill('admin');
    await page.getByTestId('login-password').fill('123456');
    await page.getByTestId('login-submit').click();

    await expect(page).toHaveURL(/\/desktop$/);
    await expect(page.getByTestId('current-user')).toContainText('admin');
    await expect(page.getByTestId('current-user')).toContainText('超级管理员');

    // 令牌保存在 localStorage 中（不使用 Cookie，ADR-0001）
    const token = await page.evaluate((key) => localStorage.getItem(key), TOKEN_STORAGE_KEY);
    expect(token).toBeTruthy();
    const cookies = await page.context().cookies();
    expect(cookies.filter((cookie) => cookie.name === TOKEN_STORAGE_KEY)).toHaveLength(0);

    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(LOGIN_URL);
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), TOKEN_STORAGE_KEY))
      .toBeNull();

    // 退出后刷新页面仍停留在登录页，桌面占位页不可直接访问
    await page.goto('/desktop');
    await expect(page).toHaveURL(LOGIN_URL);
  });

  test('本地令牌无效时访问桌面：401 清除令牌并跳回登录页', async ({ page }) => {
    await page.goto('/login');
    await page.evaluate((key) => localStorage.setItem(key, 'not-a-valid-jwt'), TOKEN_STORAGE_KEY);

    await page.goto('/desktop');

    await expect(page).toHaveURL(LOGIN_URL);
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), TOKEN_STORAGE_KEY))
      .toBeNull();
  });

  test('错误密码显示明确错误且不登录', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-username').fill('admin');
    await page.getByTestId('login-password').fill('wrong-password');
    await page.getByTestId('login-submit').click();

    await expect(page.getByTestId('login-error')).toBeVisible();
    await expect(page.getByTestId('login-error')).toContainText('账号或密码错误');
    await expect(page).toHaveURL(LOGIN_URL);
    const token = await page.evaluate((key) => localStorage.getItem(key), TOKEN_STORAGE_KEY);
    expect(token).toBeNull();
  });
});
