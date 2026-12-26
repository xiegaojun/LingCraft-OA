import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { adminToken, loginAsAdmin, openWindowByIcon } from '../helpers';
import { PROD_ROLE_E2E_ROOT, PROD_ROLE_RELEASE_BASE_DIR, PROD_ROLE_RELEASE_STATE_ROOT } from '../prod-role-fixtures';

test.describe('发布管理：生产环境角色同步入口隐藏（Seam B）', () => {
  test.beforeAll(() => {
    const prodEnvDir = path.join(PROD_ROLE_RELEASE_BASE_DIR, 'prod');
    fs.mkdirSync(path.join(prodEnvDir, 'releases'), { recursive: true });
    fs.mkdirSync(path.join(prodEnvDir, 'backups'), { recursive: true });
    fs.mkdirSync(path.join(PROD_ROLE_RELEASE_STATE_ROOT, 'prod', 'tasks'), { recursive: true });
  });

  test.afterAll(() => {
    fs.rmSync(PROD_ROLE_E2E_ROOT, { recursive: true, force: true });
  });

  test('1. 生产角色不展示任何同步按钮，且 admin 调同步/任务接口仍被环境角色 403', async ({ page, request }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'release-manage');
    await win.getByTestId('window-maximize').click();

    await expect(win.getByTestId('release-runtime-env')).toContainText('当前实例：生产环境 · production');
    await expect(win.getByTestId('release-tab-local')).toContainText('本机版本（生产环境）');
    await expect(win.getByTestId('release-tab-ssl')).toBeVisible();
    await expect(win.getByTestId('release-tab-test')).toHaveCount(0);
    await expect(win.getByTestId('release-tab-prod')).toHaveCount(0);
    await expect(win.getByTestId('release-sync-test-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-sync-prod-btn')).toHaveCount(0);

    const token = await adminToken(request);
    const headers = { Authorization: `Bearer ${token}` };
    const syncRes = await request.post('/api/release/sync', { headers, data: { sourceEnv: 'test' } });
    expect(syncRes.status()).toBe(403);
    const taskRes = await request.get('/api/release/tasks/task-anything-0001?env=dev', { headers });
    expect(taskRes.status()).toBe(403);
  });
});
