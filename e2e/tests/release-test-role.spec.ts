import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminToken,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  menuIdByCode,
  openWindowByIcon,
} from '../helpers';
import { TEST_ROLE_E2E_ROOT, TEST_ROLE_RELEASE_BASE_DIR, TEST_ROLE_RELEASE_STATE_ROOT } from '../test-role-fixtures';

const TEST_CUR = 'rel-e2e-tr-0001';
const TEST_PUSH = 'rel-e2e-tr-0002';
const TEST_KEEP = 'rel-e2e-tr-0003';
const PROD_CUR = 'rel-e2e-tr-prod-0001';

function removeEntrySafely(targetPath: string): void {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      fs.unlinkSync(targetPath);
      return;
    }
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

function resetDirContents(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
  for (const entry of fs.readdirSync(dirPath)) {
    removeEntrySafely(path.join(dirPath, entry));
  }
}

function linkCurrent(targetDir: string, linkPath: string): void {
  try {
    fs.unlinkSync(linkPath);
  } catch {
    // 不存在时忽略
  }
  fs.symlinkSync(path.resolve(targetDir), linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function writeReleasePackage(
  envKey: 'test' | 'prod',
  releaseId: string,
  gitSha: string,
  remark: string,
  buildTime: string,
): string {
  const dir = path.join(TEST_ROLE_RELEASE_BASE_DIR, envKey, 'releases', releaseId);
  fs.mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  const sha256 = crypto.createHash('sha256').update(releaseId).digest('hex');
  const meta = { releaseId, version: '4.0.0', gitSha, dirty: false, buildTime, remark, sha256, sizeBytes: 2048 };
  fs.writeFileSync(path.join(dir, 'release-meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'web', 'version.json'), JSON.stringify(meta), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'web', 'index.html'),
    `<!doctype html><html><body>${releaseId}</body></html>`,
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'web', 'assets', 'app.js'), `console.log('${releaseId}');\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'server', 'app.js'), 'export default 1;\n', 'utf8');
  return dir;
}

function prepareFixtures(): void {
  resetDirContents(TEST_ROLE_RELEASE_BASE_DIR);
  resetDirContents(TEST_ROLE_RELEASE_STATE_ROOT);

  writeReleasePackage('test', TEST_CUR, 'aaaa1111', '测试当前运行版本', '2026-12-22T08:00:00.000Z');
  const pushDir = writeReleasePackage('test', TEST_PUSH, 'bbbb2222', '待推送生产版本', '2026-12-23T08:00:00.000Z');
  // 运行期目录不得被安装到生产
  fs.mkdirSync(path.join(pushDir, 'server', '.egg'), { recursive: true });
  fs.writeFileSync(path.join(pushDir, 'server', '.egg', 'manifest.json'), '{}');
  fs.mkdirSync(path.join(pushDir, 'server', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(pushDir, 'server', 'logs', 'runtime.log'), 'log');
  fs.mkdirSync(path.join(pushDir, 'server', 'run'), { recursive: true });
  fs.writeFileSync(path.join(pushDir, 'server', 'run', 'pid'), '123');
  writeReleasePackage('test', TEST_KEEP, 'cccc3333', '测试历史留存版本', '2026-12-21T08:00:00.000Z');
  writeReleasePackage('prod', PROD_CUR, '1111aaaa', '生产当前运行版本', '2026-12-20T08:00:00.000Z');

  const testEnvDir = path.join(TEST_ROLE_RELEASE_BASE_DIR, 'test');
  const prodEnvDir = path.join(TEST_ROLE_RELEASE_BASE_DIR, 'prod');
  linkCurrent(path.join(testEnvDir, 'releases', TEST_CUR), path.join(testEnvDir, 'current'));
  linkCurrent(path.join(prodEnvDir, 'releases', PROD_CUR), path.join(prodEnvDir, 'current'));

  fs.mkdirSync(path.join(testEnvDir, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(prodEnvDir, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(TEST_ROLE_RELEASE_STATE_ROOT, 'test', 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(TEST_ROLE_RELEASE_STATE_ROOT, 'prod', 'tasks'), { recursive: true });
  fs.writeFileSync(
    path.join(TEST_ROLE_RELEASE_STATE_ROOT, 'test', 'events.jsonl'),
    `${JSON.stringify({
      id: 'fixture-publish-tr-1',
      time: '2026-12-22T08:05:00.000Z',
      envKey: 'test',
      action: 'publish',
      actionLabel: '版本发布',
      releaseId: TEST_CUR,
      previousReleaseId: null,
      operator: 'admin',
      status: 'success',
      durationMs: 30000,
    })}\n`,
    'utf8',
  );
}

async function openReleaseWindow(page: import('@playwright/test').Page) {
  const win = await openWindowByIcon(page, 'release-manage');
  await win.getByTestId('window-maximize').click();
  await expect(win.getByTestId('release-env-panel')).toBeVisible();
  return win;
}

function readProdEvents(): Array<Record<string, unknown>> {
  const file = path.join(TEST_ROLE_RELEASE_STATE_ROOT, 'prod', 'events.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

async function promoteAs(request: APIRequestContext, token: string, body: Record<string, unknown>): Promise<number> {
  const res = await request.post('/api/release/promote', {
    headers: { Authorization: `Bearer ${token}` },
    data: body,
  });
  return res.status();
}

test.describe('发布管理：测试环境视角推送生产（Seam B）', () => {
  test.beforeEach(() => {
    prepareFixtures();
  });

  test.afterEach(async ({ request }) => {
    await cleanupTestData(request, { users: true, roles: true }).catch(() => undefined);
  });

  test.afterAll(() => {
    removeEntrySafely(TEST_ROLE_E2E_ROOT);
  });

  test('1. 测试视角页签/横幅/推送按钮、弹窗默认当前版本与确认勾选禁用', async ({ page, request }) => {
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);

    await expect(win.getByTestId('release-runtime-env')).toContainText('当前实例：测试环境 · test');
    await expect(win.getByTestId('release-tab-local')).toContainText('本机版本（测试环境）');
    await expect(win.getByTestId('release-tab-ssl')).toBeVisible();
    await expect(win.getByTestId('release-tab-test')).toHaveCount(0);
    await expect(win.getByTestId('release-tab-prod')).toHaveCount(0);

    const panel = win.getByTestId('release-env-panel');
    await expect(panel.locator('.rm-banner.warn')).toContainText('并可将本机留存版本包推送到生产环境');
    await expect(win.getByTestId('release-publish-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-promote-btn')).toHaveCount(0);
    // 测试角色仅可「同步生产环境数据」，不展示「同步测试环境数据」
    let syncPosts = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/release/sync') && req.method() === 'POST') syncPosts += 1;
    });
    const syncProdBtn = win.getByTestId('release-sync-prod-btn');
    await expect(syncProdBtn).toBeVisible();
    await expect(win.getByTestId('release-sync-test-btn')).toHaveCount(0);
    await syncProdBtn.click();
    const syncDialog = win.getByTestId('release-sync-dialog');
    await expect(syncDialog).toBeVisible();
    await expect(syncDialog).toContainText('生产环境');
    await expect(syncDialog).toContainText('sys_deploy_server');
    await expect(syncDialog).toContainText('程序版本');
    const syncConfirm = syncDialog.getByTestId('sync-confirm-btn');
    const syncInput = syncDialog.getByTestId('sync-confirm-env-input');
    await expect(syncConfirm).toBeDisabled();
    await syncInput.fill('测试环境');
    await expect(syncConfirm).toBeDisabled();
    await syncInput.fill('生产环境');
    await expect(syncConfirm).toBeEnabled();
    await syncInput.fill('');
    await expect(syncConfirm).toBeDisabled();
    await syncDialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(syncDialog).toHaveCount(0);
    expect(syncPosts).toBe(0);
    await expect(win.getByTestId('release-current-id')).toHaveText(TEST_CUR);
    await expect(win.getByTestId(`release-row-${TEST_PUSH}`)).toContainText('可切换');

    const pushBtn = win.getByTestId('release-push-prod-btn');
    await expect(pushBtn).toBeVisible();
    await expect(win.getByTestId('release-switch-first-btn')).toBeVisible();
    await pushBtn.click();

    const dialog = win.getByTestId('release-push-prod-dialog');
    await expect(dialog).toBeVisible();
    const select = dialog.getByTestId('release-push-prod-select');
    await expect(select).toHaveValue(TEST_CUR);
    await expect(select.locator('option')).toHaveCount(3);
    await expect(dialog.getByTestId('release-push-prod-source-id')).toHaveText(TEST_CUR);
    await expect(dialog).toContainText('生产环境');
    await expect(dialog).toContainText('lingcraft.xiegaojun.cn');
    await expect(dialog).toContainText('不回滚生产数据库');

    await select.selectOption(TEST_PUSH);
    await expect(dialog.getByTestId('release-push-prod-source-id')).toHaveText(TEST_PUSH);

    const confirmBtn = dialog.getByTestId('release-push-prod-confirm-btn');
    await expect(confirmBtn).toBeDisabled();
    await dialog.getByTestId('push-prod-confirm-checkbox').check();
    await expect(confirmBtn).toBeEnabled();
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // 权限边界：测试角色读取生产概览仍 403
    const token = await adminToken(request);
    const prodOv = await request.get('/api/release/overview?env=prod', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(prodOv.status()).toBe(403);
  });

  test('2. 真实推送：任务进度轮询到成功，生产 current/台账更新且运行期目录未安装', async ({ page, request }) => {
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);

    await win.getByTestId('release-push-prod-btn').click();
    const dialog = win.getByTestId('release-push-prod-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('release-push-prod-select').selectOption(TEST_PUSH);
    await dialog.getByTestId('push-prod-confirm-checkbox').check();
    await dialog.getByTestId('release-push-prod-confirm-btn').click();

    const taskDialog = win.getByTestId('release-task-dialog');
    await expect(taskDialog).toBeVisible({ timeout: 15_000 });
    await expect(taskDialog).toContainText(`正在将版本推送到生产环境（${TEST_PUSH}）`);
    await expect(win.getByTestId('task-status-badge')).toContainText('已完成 100%', { timeout: 60_000 });
    await expect(win.getByTestId('task-success-banner')).toBeVisible();
    await win.getByTestId('task-close-btn').click();
    await expect(taskDialog).toHaveCount(0);

    // 测试视角无加载错误，本机当前版本保持不变
    await expect(win.getByTestId('release-load-error')).toHaveCount(0);
    await expect(win.getByTestId('release-current-id')).toHaveText(TEST_CUR);

    // 生产 current 已切换，包已安装且排除运行期目录
    const prodCurrentReal = fs.realpathSync(path.join(TEST_ROLE_RELEASE_BASE_DIR, 'prod', 'current'));
    expect(path.basename(prodCurrentReal)).toBe(TEST_PUSH);
    const installedDir = path.join(TEST_ROLE_RELEASE_BASE_DIR, 'prod', 'releases', TEST_PUSH);
    expect(fs.existsSync(path.join(installedDir, 'release-meta.json'))).toBe(true);
    expect(fs.existsSync(path.join(installedDir, 'web', 'version.json'))).toBe(true);
    expect(fs.existsSync(path.join(installedDir, 'server', 'app.js'))).toBe(true);
    expect(fs.existsSync(path.join(installedDir, 'server', '.egg'))).toBe(false);
    expect(fs.existsSync(path.join(installedDir, 'server', 'logs'))).toBe(false);
    expect(fs.existsSync(path.join(installedDir, 'server', 'run'))).toBe(false);

    // 生产台账记录 promote 成功事件
    const events = readProdEvents();
    const successEvent = events.find(
      (e) => e.action === 'promote' && e.status === 'success' && e.releaseId === TEST_PUSH,
    );
    expect(successEvent, JSON.stringify(events)).toBeTruthy();
    expect(successEvent).toMatchObject({ previousReleaseId: PROD_CUR, operator: 'admin' });

    // 本机测试概览可读且当前版本未变（通过真实 API 复核）
    const token = await adminToken(request);
    const ovRes = await request.get('/api/release/overview?env=test', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(ovRes.status()).toBe(200);
    const ov = (await ovRes.json()).data as { currentReleaseId: string };
    expect(ov.currentReleaseId).toBe(TEST_CUR);

    // 向生产推反向或跨环境写仍被拒绝（真实后端边界复核）
    expect(
      await promoteAs(request, token, {
        sourceEnv: 'prod',
        targetEnv: 'test',
        releaseId: PROD_CUR,
        confirmNoDbRollback: true,
      }),
    ).toBe(403);
  });

  test('3. 仅菜单无按钮权限的测试角色用户：推送按钮隐藏且 API 返回 403', async ({ page, request }) => {
    const token = await adminToken(request);
    const menuId = await menuIdByCode(request, token, 'release-manage');
    const username = 'e2e-tr-menuonly';
    const password = 'menuonly-pass-123';
    await createUserWithPermissions(request, token, {
      username,
      name: '测试环境仅菜单用户',
      password,
      roleName: 'E2E测试环境仅菜单角色',
      menuIds: [menuId],
    });

    await loginAs(page, username, password);
    const win = await openReleaseWindow(page);
    await expect(win.getByTestId('release-runtime-env')).toContainText('当前实例：测试环境 · test');
    await expect(win.getByTestId('release-push-prod-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-sync-prod-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-sync-test-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-publish-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-promote-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-switch-first-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-switch-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-delete-one-btn')).toHaveCount(0);

    const loginRes = await request.post('/api/auth/login', { data: { username, password } });
    expect(loginRes.ok()).toBeTruthy();
    const userToken = (await loginRes.json()).data.token as string;
    expect(
      await promoteAs(request, userToken, {
        sourceEnv: 'test',
        targetEnv: 'prod',
        releaseId: TEST_PUSH,
        confirmNoDbRollback: true,
      }),
    ).toBe(403);
    const syncDenied = await request.post('/api/release/sync', {
      headers: { Authorization: `Bearer ${userToken}` },
      data: { sourceEnv: 'prod' },
    });
    expect(syncDenied.status()).toBe(403);
  });
});
