import { expect, test, type Page } from '@playwright/test';
import { adminToken, apiGet, loginAsAdmin, openWindowByIcon } from '../helpers';

interface VersionInfo {
  version: string;
  releaseId: string;
  buildTime: string | null;
}

const NEW_RELEASE_ID = '20261231-153820-b9d41f02';
const NEW_VERSION = '0.2.1';

async function fetchVersionInfo(page: Page): Promise<VersionInfo> {
  const token = await adminToken(page.request);
  return (await apiGet(page.request, token, '/api/release/version-info')) as VersionInfo;
}

test.describe('设置：版本与更新卡片及检查最新版本（Seam B）', () => {
  test('快捷入口之后展示「版本与更新」卡片：版本号/releaseId/构建时间，默认未检查；检查最新版本请求同源 /version.json 后提示已是最新', async ({
    page,
  }) => {
    await page.route('**/version.json*', (route) => route.abort('failed'));
    await loginAsAdmin(page);
    const info = await fetchVersionInfo(page);
    expect(info.version).toBeTruthy();
    expect(info.releaseId).toBeTruthy();

    // 检查请求带防缓存时间戳参数；返回与当前运行一致的 releaseId
    let checkUrl = '';
    await page.route('**/version.json*', async (route) => {
      checkUrl = route.request().url();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ releaseId: info.releaseId, version: info.version, buildTime: info.buildTime }),
      });
    });

    const win = await openWindowByIcon(page, 'settings');
    const card = win.getByTestId('settings-version-card');
    await expect(card).toBeVisible();

    // 原有四张卡片保持不变，版本卡片位于快捷入口之后（最后一张卡片）
    const cards = win.locator('.settings-card');
    await expect(cards).toHaveCount(5);
    await expect(cards.nth(0)).toContainText('主题');
    await expect(cards.nth(1)).toContainText('桌面偏好');
    await expect(cards.nth(2)).toContainText('待办浮窗');
    await expect(cards.nth(3)).toContainText('快捷入口');
    await expect(cards.nth(4)).toHaveAttribute('data-testid', 'settings-version-card');

    // 版本号大字号、releaseId（标注不可变唯一标识）、构建时间
    await expect(win.getByTestId('settings-version-number')).toHaveText(`v${info.version}`);
    await expect(win.getByTestId('settings-version-release-id')).toHaveText(info.releaseId);
    await expect(card).toContainText('不可变唯一标识');
    await expect(win.getByTestId('settings-version-build-time')).toHaveText(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$|^—$/,
    );

    // 默认未检查
    const status = win.getByTestId('settings-version-status');
    await expect(status).toHaveAttribute('data-state', 'idle');
    await expect(win.getByTestId('settings-version-status-title')).toHaveText('未检查');

    // 检查最新版本：已是最新（绿色成功态）
    const checkBtn = win.getByTestId('settings-version-check');
    await expect(checkBtn).toBeEnabled();
    await checkBtn.click();
    await expect(status).toHaveAttribute('data-state', 'latest');
    await expect(win.getByTestId('settings-version-status-title')).toHaveText('已是最新版本');
    await expect(win.getByTestId('settings-version-status-detail')).toContainText(info.releaseId);
    expect(new URL(checkUrl).searchParams.has('_t')).toBe(true);
  });

  test('检查中：按钮显示「检查中…」并禁用、状态条为加载态，响应返回后切换为已是最新', async ({ page }) => {
    await loginAsAdmin(page);
    const info = await fetchVersionInfo(page);

    let delayNext = false;
    let releaseGate: (() => void) | null = null;
    await page.route('**/version.json*', async (route) => {
      if (delayNext) {
        delayNext = false;
        await new Promise<void>((resolve) => {
          releaseGate = resolve;
        });
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ releaseId: info.releaseId, version: info.version }),
      });
    });

    const win = await openWindowByIcon(page, 'settings');
    const status = win.getByTestId('settings-version-status');
    const checkBtn = win.getByTestId('settings-version-check');
    await expect(status).toHaveAttribute('data-state', 'idle');

    delayNext = true;
    await checkBtn.click();
    await expect(checkBtn).toBeDisabled();
    await expect(checkBtn).toContainText('检查中…');
    await expect(status).toHaveAttribute('data-state', 'checking');
    await expect(win.getByTestId('settings-version-status-title')).toHaveText('检查中…');
    await expect.poll(() => releaseGate !== null).toBe(true);
    releaseGate!();

    await expect(status).toHaveAttribute('data-state', 'latest');
    await expect(win.getByTestId('settings-version-status-title')).toHaveText('已是最新版本');
    await expect(checkBtn).toBeEnabled();
    await expect(checkBtn).toContainText('检查最新版本');
  });

  test('发现新版本：展示新版本号与远端 releaseId，点击「立即刷新」带 _v 参数刷新页面', async ({ page }) => {
    await page.route('**/version.json*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          releaseId: NEW_RELEASE_ID,
          version: NEW_VERSION,
          buildTime: '2026-12-31T07:38:20.000Z',
        }),
      }),
    );
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'settings');
    await expect(win.getByTestId('settings-version-card')).toBeVisible();

    await win.getByTestId('settings-version-check').click();
    const status = win.getByTestId('settings-version-status');
    await expect(status).toHaveAttribute('data-state', 'new');
    await expect(win.getByTestId('settings-version-status-title')).toHaveText(`发现新版本 v${NEW_VERSION}`);
    await expect(win.getByTestId('settings-version-status-detail')).toContainText(NEW_RELEASE_ID);
    const refreshBtn = win.getByTestId('settings-version-refresh');
    await expect(refreshBtn).toContainText('立即刷新');

    await Promise.all([page.waitForURL((url) => url.searchParams.get('_v') === NEW_RELEASE_ID), refreshBtn.click()]);
    expect(new URL(page.url()).searchParams.get('_v')).toBe(NEW_RELEASE_ID);
  });

  test('检查失败：非 JSON（SPA fallback）、非 2xx、缺少 releaseId、网络失败均进入失败态，重试成功后恢复已是最新', async ({
    page,
  }) => {
    type Mode = 'abort' | 'html' | 'error' | 'missing' | 'same';
    let mode: Mode = 'html';
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginAsAdmin(page);
    const info = await fetchVersionInfo(page);
    await page.route('**/version.json*', async (route) => {
      if (mode === 'abort') {
        await route.abort('failed');
      } else if (mode === 'html') {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body>spa fallback</body></html>',
        });
      } else if (mode === 'error') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ releaseId: NEW_RELEASE_ID }),
        });
      } else if (mode === 'missing') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ version: NEW_VERSION }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ releaseId: info.releaseId }),
        });
      }
    });

    const win = await openWindowByIcon(page, 'settings');
    const status = win.getByTestId('settings-version-status');
    const title = win.getByTestId('settings-version-status-title');
    const retryBtn = win.getByTestId('settings-version-retry');

    // 开发模式 SPA fallback 返回 HTML：视为检查失败
    await win.getByTestId('settings-version-check').click();
    await expect(status).toHaveAttribute('data-state', 'error');
    await expect(title).toHaveText('检查失败');
    await expect(retryBtn).toBeVisible();
    await expect(win.getByTestId('settings-version-refresh')).toHaveCount(0);

    for (const failing of ['error', 'missing', 'abort'] as const) {
      mode = failing;
      await retryBtn.click();
      await expect(status).toHaveAttribute('data-state', 'error');
      await expect(title).toHaveText('检查失败');
      await expect(retryBtn).toBeVisible();
    }

    // 重试成功：恢复绿色「已是最新版本」并隐藏重试按钮
    mode = 'same';
    await retryBtn.click();
    await expect(status).toHaveAttribute('data-state', 'latest');
    await expect(title).toHaveText('已是最新版本');
    await expect(retryBtn).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});
