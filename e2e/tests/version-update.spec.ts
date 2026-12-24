import { expect, test } from '@playwright/test';
import { loginAsAdmin } from '../helpers';

// E2E 前端构建未注入 VITE_APP_RELEASE_ID，默认内嵌 releaseId 为 'dev'
const BUNDLED_RELEASE_ID = 'dev';
const NEW_RELEASE_ID = 'release-20261223-new';

test.describe('全局「新版本发布，请刷新」提示条（Seam B）', () => {
  test('版本不一致时立即弹出、文案精确、可收起且 10 分钟内不重复、刷新带 _v 重载并保持登录、版本一致后消失', async ({
    page,
  }) => {
    let mode: 'new' | 'same' = 'new';
    let hits = 0;
    await page.route('**/version.json*', async (route) => {
      hits += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ releaseId: mode === 'new' ? NEW_RELEASE_ID : BUNDLED_RELEASE_ID }),
      });
    });

    await loginAsAdmin(page);
    const bar = page.getByTestId('version-update-bar');
    await expect(bar).toBeVisible();
    await expect(page.getByTestId('version-update-text')).toHaveText('新版本发布，请刷新');
    await expect(bar).toContainText('当前页面仍是旧版本代码 · 刷新前请确认当前表单已保存');

    // 收起后即使 focus 再次触发检查，10 分钟冷却内也不再出现
    await page.getByTestId('version-update-dismiss-btn').click();
    await expect(bar).not.toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(300);
    await expect(bar).not.toBeVisible();

    // 重新加载后浮条再次出现（内嵌仍为旧版本），点击「刷新」跳转带 _v 的新 URL
    await page.reload();
    await expect(bar).toBeVisible();
    await Promise.all([
      page.waitForURL((url) => url.searchParams.get('_v') === NEW_RELEASE_ID),
      page.getByTestId('version-update-refresh-btn').click(),
    ]);
    expect(new URL(page.url()).searchParams.get('_v')).toBe(NEW_RELEASE_ID);
    // 整页刷新后登录态保留，仍在桌面
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect(bar).toBeVisible();

    // 服务器版本文件与当前内嵌 releaseId 一致后，不再显示浮条
    mode = 'same';
    const beforeHits = hits;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => hits).toBeGreaterThan(beforeHits);
    await expect(bar).not.toBeVisible();
    await expect(page.getByTestId('version-update-text')).toHaveCount(0);
  });

  test('version.json 返回 HTML（dev fallback）或请求失败时不显示浮条也不弹错误', async ({ page }) => {
    let mode: 'html' | 'abort' = 'html';
    let hits = 0;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.route('**/version.json*', async (route) => {
      hits += 1;
      if (mode === 'abort') {
        await route.abort('failed');
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body>spa fallback</body></html>',
        });
      }
    });

    await loginAsAdmin(page);
    const initialHits = hits;
    await expect.poll(() => hits).toBeGreaterThanOrEqual(initialHits);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => hits).toBeGreaterThan(initialHits);

    mode = 'abort';
    const beforeAbortFocus = hits;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => hits).toBeGreaterThan(beforeAbortFocus);

    const bar = page.getByTestId('version-update-bar');
    await expect(bar).not.toBeVisible();
    await expect(page.locator('.el-message--error')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});
