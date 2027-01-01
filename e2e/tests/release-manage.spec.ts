import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import mysql from 'mysql2/promise';
import {
  adminToken,
  apiDelete,
  apiGet,
  apiPost,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  menuIdByCode,
  openWindowByIcon,
  type CleanupOptions,
} from '../helpers';
import {
  RELEASE_BASE_DIR,
  RELEASE_E2E_ROOT,
  RELEASE_STATE_ROOT,
  RELEASE_SYNC_ENV_FILE,
  RELEASE_UPLOADS_DIR,
} from '../release-fixtures';

const R1 = 'rel-e2e-000001';
const R2 = 'rel-e2e-000002';
const R3 = 'rel-e2e-000003';
const R4 = 'rel-e2e-000004';
const PROD_R1 = 'rel-e2e-prod-0001';
const PROD_R2 = 'rel-e2e-prod-0002';
const DELETED_PRESET = 'rel-e2e-000000';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT_PACKAGE_VERSION = (
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }
).version;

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

interface FixtureVersions {
  /** release-meta.json 的 version；不传表示旧版本包元数据无 version 字段 */
  meta?: string;
  /** web/version.json 的 version；缺省与 meta 相同 */
  web?: string;
}

function writeReleasePackage(
  envKey: 'test' | 'prod',
  releaseId: string,
  gitSha: string,
  remark: string,
  buildTime: string,
  versions: FixtureVersions = { meta: '0.2.0', web: '0.2.0' },
): string {
  const dir = path.join(RELEASE_BASE_DIR, envKey, 'releases', releaseId);
  fs.mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true });
  const sha256 = crypto.createHash('sha256').update(releaseId).digest('hex');
  const base = { releaseId, gitSha, dirty: false, buildTime, remark, sha256, sizeBytes: 2048 };
  const meta = versions.meta !== undefined ? { ...base, version: versions.meta } : base;
  const webVersion = versions.web !== undefined ? versions.web : versions.meta;
  const versionJson = webVersion !== undefined ? { ...base, version: webVersion } : base;
  fs.writeFileSync(path.join(dir, 'release-meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'web', 'version.json'), JSON.stringify(versionJson), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'web', 'index.html'),
    `<!doctype html><html><body>${releaseId}</body></html>`,
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'web', 'assets', 'app.js'), `console.log('${releaseId}');\n`, 'utf8');
  return dir;
}

let certPem = '';
let keyPem = '';

function prepareFixtures(): void {
  resetDirContents(RELEASE_BASE_DIR);
  resetDirContents(RELEASE_STATE_ROOT);

  writeReleasePackage('test', R1, 'aaaa1111', '当前基线版本（E2E 预置）', '2026-12-20T08:00:00.000Z', {
    meta: '0.2.0',
  });
  writeReleasePackage('test', R2, 'bbbb2222', '组织权限缓存优化', '2026-12-21T08:00:00.000Z', { meta: '0.1.9' });
  // meta 无 version、仅 web/version.json 记录版本号：验证回退读取
  writeReleasePackage('test', R3, 'cccc3333', '流程画布交互修复', '2026-12-22T08:00:00.000Z', {
    web: '0.2.0-beta.2',
  });
  // 旧版本包（两处元数据均无 version）：版本号列显示 —
  writeReleasePackage('test', R4, 'dddd4444', '主题对比度微调版本', '2026-12-22T09:00:00.000Z', {});
  writeReleasePackage('prod', PROD_R1, '1111aaaa', '生产当前运行版本', '2026-12-19T08:00:00.000Z', {
    meta: '0.1.7',
  });
  writeReleasePackage('prod', PROD_R2, '2222bbbb', '生产历史留存版本', '2026-12-18T08:00:00.000Z', {});

  const testEnvDir = path.join(RELEASE_BASE_DIR, 'test');
  const prodEnvDir = path.join(RELEASE_BASE_DIR, 'prod');
  linkCurrent(path.join(testEnvDir, 'releases', R1), path.join(testEnvDir, 'current'));
  linkCurrent(path.join(prodEnvDir, 'releases', PROD_R1), path.join(prodEnvDir, 'current'));

  // 预置备份文件与已物理删除台账事件
  const backupsDir = path.join(testEnvDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const sqlGz = zlib.gzipSync('-- E2E simulated backup\nSELECT 1;\n');
  fs.writeFileSync(path.join(backupsDir, 'pre-e2e-fixture.sql.gz'), sqlGz);

  const stateTestDir = path.join(RELEASE_STATE_ROOT, 'test');
  fs.mkdirSync(path.join(stateTestDir, 'tasks'), { recursive: true });
  const presetEvents = [
    {
      id: 'fixture-delete-1',
      time: '2026-12-19T12:00:00.000Z',
      envKey: 'test',
      action: 'delete',
      actionLabel: '物理删除',
      releaseId: null,
      releaseIds: [DELETED_PRESET],
      operator: 'admin',
      status: 'success',
      durationMs: 120,
    },
    {
      id: 'fixture-publish-1',
      time: '2026-12-20T08:05:00.000Z',
      envKey: 'test',
      action: 'publish',
      actionLabel: '版本发布',
      releaseId: R1,
      previousReleaseId: null,
      operator: 'admin',
      status: 'success',
      durationMs: 30000,
    },
  ];
  fs.writeFileSync(
    stateTestDir + '/events.jsonl',
    presetEvents.map((e) => JSON.stringify(e)).join('\n') + '\n',
    'utf8',
  );
}

async function openReleaseWindow(page: import('@playwright/test').Page) {
  const win = await openWindowByIcon(page, 'release-manage');
  await win.getByTestId('window-maximize').click();
  await expect(win.getByTestId('release-env-panel')).toBeVisible();
  return win;
}

test.describe('发布管理：完整界面、真实 API、权限显隐与 SSL 运维（Seam B）', () => {
  test.beforeAll(() => {
    fs.mkdirSync(path.join(RELEASE_E2E_ROOT, 'ssl-certs'), { recursive: true });
    const certDir = path.join(RELEASE_E2E_ROOT, 'ssl-certs');
    const keyPath = path.join(certDir, 'e2e.key').replace(/\\/g, '/');
    const crtPath = path.join(certDir, 'e2e.crt').replace(/\\/g, '/');
    const proc = spawnSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        crtPath,
        '-days',
        '30',
        '-nodes',
        '-subj',
        '/CN=lingcraft.xiegaojun.cn',
        '-addext',
        'subjectAltName=DNS:lingcraft.xiegaojun.cn,DNS:test.lingcraft.xiegaojun.cn,DNS:*.lingcraft.xiegaojun.cn',
      ],
      { encoding: 'utf8' },
    );
    if (proc.status !== 0) {
      throw new Error(`openssl 生成自签证书失败: ${proc.stderr || proc.stdout}`);
    }
    certPem = fs.readFileSync(crtPath, 'utf8');
    keyPem = fs.readFileSync(keyPath, 'utf8');
  });

  test.beforeEach(() => {
    prepareFixtures();
  });

  test.afterEach(async ({ request }) => {
    const cleanupOpts: CleanupOptions = { users: true, roles: true };
    await cleanupTestData(request, cleanupOpts).catch(() => undefined);
  });

  test.afterAll(() => {
    removeEntrySafely(RELEASE_E2E_ROOT);
  });

  test('1. 开发视角页签与按钮权限显隐、发布弹窗聚合候选与超长备注同步 400', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);

    await expect(win.getByRole('heading', { name: '发布管理' })).toBeVisible();
    await expect(win.getByTestId('release-runtime-env')).toContainText('当前实例：开发环境 · development');
    // 开发角色展示两个同步入口（权限码 syncData 默认授予 admin）
    await expect(win.getByTestId('release-sync-test-btn')).toBeVisible();
    await expect(win.getByTestId('release-sync-prod-btn')).toBeVisible();
    for (const label of ['测试环境', '生产环境', '服务器与证书']) {
      await expect(win.getByRole('tab', { name: new RegExp(label) })).toBeVisible();
    }

    // 预置版本与已删除台账行
    await expect(win.getByTestId(`release-row-${R1}`)).toContainText(R1);
    await expect(win.getByTestId(`release-row-${R1}`)).toContainText('运行中');
    await expect(win.getByTestId(`release-row-${R2}`)).toContainText('可切换');
    await expect(win.getByTestId(`release-row-${DELETED_PRESET}`)).toContainText('包已物理删除');
    await expect(win.getByTestId(`release-select-${R1}`)).toBeDisabled();
    await expect(
      win.getByTestId(`release-row-${R1}`).getByRole('button', { name: '物理删除', exact: true }),
    ).toBeDisabled();
    await expect(
      win.getByTestId(`release-row-${DELETED_PRESET}`).getByRole('button', { name: '物理删除', exact: true }),
    ).toHaveCount(0);

    // 勾选非当前版本后批量删除按钮可用
    await expect(win.getByTestId('release-batch-delete-btn')).toBeDisabled();
    await win.getByTestId(`release-select-${R2}`).check();
    await expect(win.getByTestId('release-batch-delete-btn')).toBeEnabled();
    await win.getByTestId(`release-select-${R2}`).uncheck();

    // 发布弹窗：new / existing 切换、真实聚合版本候选、超长备注触发后端同步 400（不触发任何 pnpm build）
    await expect(win.getByTestId('release-publish-btn')).toBeVisible();
    await expect(win.getByTestId('release-promote-btn')).toBeVisible();
    await win.getByTestId('release-publish-btn').click();
    const pubDialog = win.getByTestId('release-publish-dialog');
    await expect(pubDialog).toBeVisible();
    // 新包发布默认带入根 package.json 的 version，展示默认来源提示与格式说明
    const versionInput = pubDialog.getByTestId('publish-version-input');
    const versionFeedback = pubDialog.getByTestId('publish-version-feedback');
    const publishSubmit = pubDialog.getByTestId('release-publish-submit');
    await expect(versionInput).toBeVisible();
    await expect(versionInput).toHaveValue(ROOT_PACKAGE_VERSION);
    await expect(versionFeedback).toHaveText('✓ 格式正确');
    await expect(pubDialog.getByTestId('publish-version-field')).toContainText(
      '默认取自项目根目录 package.json 的 version，本次发布可修改',
    );
    await expect(pubDialog.getByTestId('publish-version-field')).toContainText('x.y.z');
    await expect(pubDialog.getByTestId('publish-version-field')).toContainText('-beta.1');
    await expect(pubDialog.getByTestId('publish-version-field')).toContainText('最长 50 字符');

    // 转推模式不显示版本号输入框
    await pubDialog.getByTestId('publish-mode-existing').click();
    await expect(pubDialog.getByTestId('publish-version-input')).toHaveCount(0);
    // 默认目标为当前查看的 test（源为 prod）：候选为 prod 有而 test 无的包；切到目标 prod 后候选为 test 的 R2
    await expect(pubDialog.getByTestId(`promote-candidate-${PROD_R2}`)).toBeVisible();
    await pubDialog.getByTestId('promote-target-prod').click();
    await expect(pubDialog.getByTestId(`promote-candidate-${R2}`)).toBeVisible();
    await pubDialog.getByTestId('publish-mode-new').click();
    await pubDialog.getByTestId('publish-target-test').click();

    // 版本号实时校验：非法/为空展示红色提示并禁用提交；合法后恢复可提交
    await versionInput.fill('v0.2.0');
    await expect(versionFeedback).toContainText('格式不正确');
    await expect(publishSubmit).toBeDisabled();
    await versionInput.fill('');
    await expect(versionFeedback).toContainText('版本号不能为空');
    await expect(publishSubmit).toBeDisabled();
    await versionInput.fill('0.3.0-beta.1');
    await expect(versionFeedback).toHaveText('✓ 格式正确');
    await expect(publishSubmit).toBeEnabled();

    await pubDialog.getByTestId('publish-remark-input').fill('超'.repeat(130));
    const badPublishRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/release/publish') && r.request().method() === 'POST',
    );
    await publishSubmit.click();
    const badPublishResp = await badPublishRespPromise;
    expect(badPublishResp.status()).toBe(400);
    // 请求体携带手动修改后的版本号（备注超长在服务端先被 400 拒绝，不触发真实构建）
    expect(badPublishResp.request().postDataJSON()).toMatchObject({
      envKey: 'test',
      version: '0.3.0-beta.1',
    });
    await expect(pubDialog.getByTestId('release-publish-error')).toContainText('120');
    await expect(pubDialog).toBeVisible();
    await pubDialog.getByRole('button', { name: '取消' }).click();
    await expect(pubDialog).toBeHidden();

    // 跨页签切换：生产环境与服务器与证书页真实加载（开发 admin 正常拉取 /servers 并返回 200）
    await win.getByTestId('release-tab-prod').click();
    await expect(win.getByTestId(`release-row-${PROD_R1}`)).toBeVisible();
    const serversRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/release/servers') && r.request().method() === 'GET',
    );
    await win.getByTestId('release-tab-server').click();
    const serversResp = await serversRespPromise;
    expect(serversResp.status()).toBe(200);
    await expect(win.getByTestId('release-server-panel')).toBeVisible();
    await expect(win.getByTestId('release-backups-card')).toBeVisible();

    // 预检卡未运行前不预填伪造全绿项；运行后真实调 POST /precheck 并渲染返回 items 与 detail
    await expect(win.getByTestId('release-precheck-empty-tip')).toContainText('尚未运行预检');
    const precheckRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/release/precheck') && r.request().method() === 'POST',
    );
    await win.getByTestId('release-precheck-btn').click();
    const precheckResp = await precheckRespPromise;
    expect(precheckResp.status()).toBe(200);
    await expect(win.getByTestId('release-precheck-empty-tip')).toHaveCount(0);
    const precheckItems = win.getByTestId('release-precheck-card').locator('.rm-precheck-list > div');
    expect(await precheckItems.count()).toBeGreaterThan(3);
    await expect(win.getByTestId('release-precheck-card')).toContainText(/[✓!✕]/);
  });

  test('2. 真实版本切换任务 + 进度轮询 + 台账抽屉更新 + 切换后底部新版本提示联动', async ({ page, request }) => {
    test.setTimeout(120_000);
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);

    const targetRow = win.getByTestId(`release-row-${R2}`);
    await targetRow.getByTestId('release-switch-btn').click();
    const switchDialog = win.getByTestId('release-switch-dialog');
    await expect(switchDialog).toBeVisible();
    await expect(switchDialog.getByTestId('switch-target-id')).toHaveText(R2);
    await expect(switchDialog.getByTestId('release-switch-confirm-btn')).toBeDisabled();
    await switchDialog.getByTestId('switch-confirm-checkbox').check();
    await expect(switchDialog.getByTestId('release-switch-confirm-btn')).toBeEnabled();
    await switchDialog.getByTestId('release-switch-confirm-btn').click();

    const taskDialog = win.getByTestId('release-task-dialog');
    await expect(taskDialog).toBeVisible();
    await expect(taskDialog.getByTestId('task-success-banner')).toBeVisible({ timeout: 60_000 });
    await expect(taskDialog.getByTestId('task-log-box')).not.toBeEmpty();
    // 固定阶段表：switch 共 7 个步骤，成功后全部 done（无重复追加的未知 step 项）
    const stepItems = taskDialog.getByTestId('task-steps').locator('.rm-step');
    await expect(stepItems).toHaveCount(7);
    for (const label of [
      '初始化目标部署与磁盘空间校验',
      '备份当前数据库',
      '切换版本软链接与静态入口',
      '重启后端服务',
      '健康检查',
      '完成',
    ]) {
      await expect(taskDialog.getByTestId('task-steps')).toContainText(label);
    }
    await expect(taskDialog.getByTestId('task-steps').locator('.rm-step.done')).toHaveCount(7);
    await taskDialog.getByTestId('task-close-btn').click();
    await expect(taskDialog).toBeHidden();

    // 表格当前运行版本已更新为目标版本，旧当前版本恢复可切换
    await expect(win.getByTestId(`release-row-${R2}`)).toContainText('当前运行中');
    await expect(win.getByTestId(`release-row-${R2}`)).toContainText('运行中');
    await expect(win.getByTestId(`release-row-${R1}`).getByTestId('release-switch-btn')).toBeVisible();

    // 后端 overview 与 events 真实变更
    const token = await adminToken(request);
    const overview = (await apiGet(request, token, '/api/release/overview?env=test')) as {
      currentReleaseId: string;
      events: Array<{ action?: string; releaseId?: string; status?: string }>;
    };
    expect(overview.currentReleaseId).toBe(R2);
    expect(
      overview.events.some((e) => e.action === 'switch' && e.releaseId === R2 && e.status === 'success'),
    ).toBeTruthy();

    // 台账抽屉显示该版本与切换事件
    await win.getByTestId(`release-row-${R2}`).getByTestId('release-ledger-btn').click();
    const drawer = win.getByTestId('release-ledger-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(R2);
    await expect(drawer.getByTestId('ledger-timeline')).toContainText('版本切换');
    await drawer.getByTestId('ledger-close-btn').click();
    await expect(drawer).toBeHidden();

    // 联动底部「新版本发布，请刷新」：仅拦截静态 /version.json（允许的唯一 route 拦截）
    await page.route('**/version.json*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ releaseId: R2 }),
      });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const updateBar = page.getByTestId('version-update-bar');
    await expect(updateBar).toBeVisible();
    await expect(updateBar).toContainText('新版本发布，请刷新');
  });

  test('3. 批量物理删除确认保护、真实删除目录并保留台账占位', async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);

    await win.getByTestId(`release-select-${R2}`).check();
    await win.getByTestId(`release-select-${R3}`).check();
    await expect(win.getByTestId('release-batch-delete-btn')).toBeEnabled();
    await win.getByTestId('release-batch-delete-btn').click();

    const dialog = win.getByTestId('release-delete-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('release-delete-confirm-btn')).toBeDisabled();
    await dialog.getByTestId('delete-confirm-checkbox').check();
    await expect(dialog.getByTestId('release-delete-confirm-btn')).toBeEnabled();
    await dialog.getByTestId('release-delete-confirm-btn').click();

    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect(win.getByTestId(`release-row-${R2}`)).toContainText('包已物理删除');
    await expect(win.getByTestId(`release-row-${R3}`)).toContainText('包已物理删除');
    await expect(win.getByTestId(`release-row-${R2}`).getByRole('button', { name: '已不可切换' })).toBeDisabled();
    await expect(win.getByTestId(`release-row-${R1}`)).toContainText('运行中');

    // 临时磁盘目录已物理删除，current 指向目录仍在
    expect(fs.existsSync(path.join(RELEASE_BASE_DIR, 'test', 'releases', R2))).toBe(false);
    expect(fs.existsSync(path.join(RELEASE_BASE_DIR, 'test', 'releases', R3))).toBe(false);
    const currentReal = fs.realpathSync(path.join(RELEASE_BASE_DIR, 'test', 'current'));
    expect(path.basename(currentReal)).toBe(R1);
    expect(fs.existsSync(currentReal)).toBe(true);
  });

  test('4. 仅有菜单权限无固定按钮权限用户：版本可见但发布/转推/切换/删除/SSL应用按钮均不出现', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const menuId = await menuIdByCode(request, token, 'release-manage');
    const user = await createUserWithPermissions(request, token, {
      username: 'e2e_rel_viewer',
      name: '发布只读验证账号',
      password: 'ViewerPass123!',
      roleName: '发布菜单只读角色-E2E',
      menuIds: [menuId],
      buttonConfigIds: [],
    });

    // 监听网络请求：仅有菜单权限（无 configServer）用户绝不能发起 /api/release/servers 请求（后端会 403）
    const serversRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/release/servers')) serversRequests.push(req.url());
    });

    await loginAs(page, user.username, user.password);
    await expect(page.getByTestId('desktop-icon-release-manage')).toBeVisible();
    const win = await openWindowByIcon(page, 'release-manage');
    await win.getByTestId('window-maximize').click();

    await expect(win.getByTestId(`release-row-${R1}`)).toBeVisible();
    await expect(win.getByTestId(`release-row-${R1}`)).toContainText('运行中');
    await expect(win.getByTestId('release-publish-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-promote-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-sync-test-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-sync-prod-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-switch-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-switch-first-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-batch-delete-btn')).toHaveCount(0);
    await expect(win.getByTestId(`release-select-${R2}`)).toHaveCount(0);
    await expect(win.getByRole('button', { name: '物理删除', exact: true })).toHaveCount(0);
    await expect(win.getByTestId(`release-row-${R2}`).getByTestId('release-ledger-btn')).toBeVisible();

    await win.getByTestId('release-tab-server').click();
    await expect(win.getByTestId('release-server-panel')).toBeVisible();
    await expect(win.getByTestId('ssl-apply-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-new-server-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-backup-delete')).toHaveCount(0);
    await expect(win.getByTestId('release-bootstrap-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-precheck-card')).toBeVisible();
    await expect(win.getByTestId('release-precheck-card')).toContainText('需服务器配置按钮权限运行远端预检');
    await expect(win.getByTestId('release-precheck-btn')).toHaveCount(0);
    await page.waitForTimeout(600);
    expect(serversRequests).toEqual([]);
    await expect(page.locator('.el-message--error')).toHaveCount(0);
  });

  test('5. SSL 手动上传真实调后端校验：无效证书返回真实错误，合法自签证书写入成功并返回元数据', async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    const token = await adminToken(request);
    const ctxBefore = (await apiGet(request, token, '/api/release/context')) as {
      envs: Array<{ envKey: string; domain: string; sslMode: 'certbot' | 'manual' }>;
    };
    const prodBefore = ctxBefore.envs.find((e) => e.envKey === 'prod')!;

    try {
      await loginAsAdmin(page);
      const win = await openReleaseWindow(page);
      await win.getByTestId('release-tab-server').click();
      await expect(win.getByTestId('release-server-panel')).toBeVisible();
      // 默认生产环境 SSL/服务器子页签
      await expect(win.getByTestId('ssl-mode-manual')).toBeVisible();
      await win.getByTestId('ssl-mode-manual').click();

      // 1) 空证书直接提交：后端 400 中文错误显示在弹层/卡片 alert 中
      const emptyRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/ssl/apply') && r.request().method() === 'POST',
      );
      await win.getByTestId('ssl-apply-btn').click();
      const emptyResp = await emptyRespPromise;
      expect(emptyResp.status()).toBe(400);
      const errBanner = win.getByTestId('ssl-apply-error');
      await expect(errBanner).toBeVisible();
      await expect(errBanner).toContainText('manual 模式必须提供 certPem 与 keyPem');

      // 2) 填写不匹配/无效 PEM 文本，同样由后端真实拒绝
      await win.getByTestId('ssl-toggle-pem').click();
      await win
        .getByTestId('ssl-cert-pem-textarea')
        .fill('-----BEGIN CERTIFICATE-----\ninvalidbase64\n-----END CERTIFICATE-----');
      await win
        .getByTestId('ssl-key-pem-textarea')
        .fill('-----BEGIN PRIVATE KEY-----\ninvalidkey\n-----END PRIVATE KEY-----');
      const badPemRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/ssl/apply') && r.request().method() === 'POST',
      );
      await win.getByTestId('ssl-apply-btn').click();
      const badPemResp = await badPemRespPromise;
      expect(badPemResp.status()).toBe(400);
      await expect(errBanner).toBeVisible();

      // 3) 真实自签证书文件 setInputFiles 上传并应用成功，返回真实 certMeta
      await win.getByTestId('ssl-domain-input').fill('lingcraft.xiegaojun.cn');
      await win.getByTestId('ssl-cert-file-input').setInputFiles({
        name: 'lingcraft.xiegaojun.cn_bundle.crt',
        mimeType: 'application/pem-certificate-chain',
        buffer: Buffer.from(certPem, 'utf8'),
      });
      await win.getByTestId('ssl-key-file-input').setInputFiles({
        name: 'lingcraft.xiegaojun.cn.key',
        mimeType: 'application/x-pem-file',
        buffer: Buffer.from(keyPem, 'utf8'),
      });
      await expect(win.getByText('已选择', { exact: true })).toBeVisible();

      const okRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/ssl/apply') && r.request().method() === 'POST',
      );
      await win.getByTestId('ssl-apply-btn').click();
      const okResp = await okRespPromise;
      expect(okResp.status()).toBe(200);
      await expect(win.getByTestId('ssl-apply-success')).toBeVisible();
      await expect(win.getByTestId('ssl-apply-success')).toContainText('校验通过');
      await expect(win.getByText('尚未配置证书元数据')).toHaveCount(0);
      await expect(win.getByTestId('release-server-panel')).toContainText('证书有效期剩余');
      // 测试模式证书确实写入 wrapper 约定的 stateRoot/.test-ssl 模拟目录（R1/R2 契约），且私钥与 ssl-meta 存在
      expect(fs.existsSync(path.join(RELEASE_STATE_ROOT, '.test-ssl', 'prod', 'fullchain.pem'))).toBe(true);
      expect(fs.existsSync(path.join(RELEASE_STATE_ROOT, '.test-ssl', 'prod', 'privkey.pem'))).toBe(true);
      expect(fs.existsSync(path.join(RELEASE_STATE_ROOT, 'prod', 'ssl-meta.json'))).toBe(true);
    } finally {
      // PUT /envs/:envKey 已不再接受 domain/sslMode，改用 SSL 应用接口恢复域名配置
      await apiPost(request, token, '/api/release/ssl/apply', {
        envKey: 'prod',
        mode: 'manual',
        domain: prodBefore.domain,
        certPem,
        keyPem,
      }).catch(() => undefined);
    }
  });

  test('6. 初始化服务器环境按钮：确认后发起真实 bootstrap 任务并按固定阶段表展示至完成', async ({ page, request }) => {
    test.setTimeout(60_000);
    const token = await adminToken(request);
    const created = (await apiPost(request, token, '/api/release/servers', {
      name: 'E2E初始化临时服务器目标',
      host: '192.0.2.10',
      sshPort: 22,
      username: 'lingcraft-deploy',
      authType: 'key',
    })) as { id: number };

    try {
      await loginAsAdmin(page);
      const win = await openReleaseWindow(page);
      await win.getByTestId('release-tab-server').click();
      await expect(win.getByTestId('release-server-panel')).toBeVisible();
      // 切换到测试环境视图，仅在本地草稿下拉选择服务器目标（不保存绑定，保持本地目录目标）
      await win.getByRole('button', { name: '测试环境 SSL/服务器' }).click();
      await expect(win.getByTestId('release-bootstrap-btn')).toBeVisible();
      await expect(win.getByTestId('release-precheck-card')).toBeVisible();
      await win.getByTestId('release-bind-server-select').selectOption(String(created.id));

      await win.getByTestId('release-bootstrap-btn').click();
      const confirmBox = page.locator('.el-message-box');
      await expect(confirmBox).toBeVisible();
      await expect(confirmBox).toContainText('执行环境初始化脚本');
      await confirmBox.getByRole('button', { name: '继续初始化' }).click();

      const taskDialog = win.getByTestId('release-task-dialog');
      await expect(taskDialog).toBeVisible();
      await expect(taskDialog.getByTestId('task-success-banner')).toBeVisible({ timeout: 30_000 });
      // bootstrap 固定 4 阶段（check/upload/apply/done），绝不追加原始 step 码
      const stepItems = taskDialog.getByTestId('task-steps').locator('.rm-step');
      await expect(stepItems).toHaveCount(4);
      await expect(taskDialog.getByTestId('task-steps')).toContainText('服务器环境初始化检查');
      await expect(taskDialog.getByTestId('task-steps')).toContainText('完成');
      await expect(taskDialog.getByTestId('task-steps').locator('.rm-step.done')).toHaveCount(4);
      await taskDialog.getByTestId('task-close-btn').click();

      // 环境行未被静默改写为 SSH 绑定
      const ctx = (await apiGet(request, token, '/api/release/context')) as {
        envs: Array<{ envKey: string; serverId: number | null }>;
      };
      expect(ctx.envs.find((e) => e.envKey === 'test')?.serverId ?? null).toBeNull();
    } finally {
      await apiDelete(request, token, `/api/release/servers/${created.id}`).catch(() => undefined);
    }
  });

  test('7. SSL 应用后 overview 与 ssl-meta.json 一致，certbot 续期 400 显示后端真实提示，DNS 未配置目标 IP 中性提示', async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    const token = await adminToken(request);
    const testDomain = 'test.lingcraft.xiegaojun.cn';

    try {
      await loginAsAdmin(page);
      const win = await openReleaseWindow(page);
      await win.getByTestId('release-tab-server').click();
      await win.getByRole('button', { name: '测试环境 SSL/服务器' }).click();
      await expect(win.getByTestId('ssl-mode-manual')).toBeVisible();
      await win.getByTestId('ssl-mode-manual').click();
      await win.getByTestId('ssl-domain-input').fill(testDomain);
      await win.getByTestId('ssl-cert-file-input').setInputFiles({
        name: 'test.crt',
        mimeType: 'application/pem-certificate-chain',
        buffer: Buffer.from(certPem, 'utf8'),
      });
      await win.getByTestId('ssl-key-file-input').setInputFiles({
        name: 'test.key',
        mimeType: 'application/x-pem-file',
        buffer: Buffer.from(keyPem, 'utf8'),
      });

      const okRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/ssl/apply') && r.request().method() === 'POST',
      );
      await win.getByTestId('ssl-apply-btn').click();
      expect((await okRespPromise).status()).toBe(200);
      await expect(win.getByTestId('ssl-apply-success')).toBeVisible();

      const overview = (await apiGet(request, token, `/api/release/overview?env=test`)) as {
        domain: string;
        sslMode: string;
        certMeta: { fingerprint256?: string | null } | null;
      };
      const diskMeta = JSON.parse(fs.readFileSync(path.join(RELEASE_STATE_ROOT, 'test', 'ssl-meta.json'), 'utf8')) as {
        domain: string;
        sslMode: string;
        fingerprint256?: string | null;
      };
      expect(overview.domain).toBe(testDomain);
      expect(overview.sslMode).toBe('manual');
      expect(overview.certMeta?.fingerprint256).toBe(diskMeta.fingerprint256);
      expect(overview.domain).toBe(diskMeta.domain);
      expect(overview.sslMode).toBe(diskMeta.sslMode);

      // 未绑定服务器（expectedHost=null 且 expectedIps=[]）时 DNS 提示为中性样式，不告警「未匹配目标 IP」
      const dnsRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/ssl/dns-check') && r.request().method() === 'GET',
      );
      await win.getByTestId('ssl-dns-check-btn').click();
      await dnsRespPromise;
      const dnsBanner = win.getByTestId('ssl-dns-result');
      await expect(dnsBanner).toBeVisible();
      await expect(dnsBanner).toContainText('未配置目标公网 IP，仅展示解析结果：');
      await expect(dnsBanner).not.toContainText('未匹配目标 IP');
      expect(await dnsBanner.getAttribute('class')).not.toContain('warn');

      // 切到 certbot 本地草稿后显示续期按钮；测试模式后端固定返回 400 真实文案，不假装成功
      await win.getByTestId('ssl-mode-certbot').click();
      const renewBtn = win.getByTestId('ssl-renew-btn');
      await expect(renewBtn).toBeVisible();
      const renewRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/ssl/renew') && r.request().method() === 'POST',
      );
      await renewBtn.click();
      const renewResp = await renewRespPromise;
      expect(renewResp.status()).toBe(400);
      await expect(win.getByTestId('ssl-apply-success')).toHaveCount(0);
      await expect(win.getByTestId('ssl-apply-error')).toBeVisible();
      await expect(win.getByTestId('ssl-apply-error')).toContainText('测试模式不执行真实 Certbot 续期');
    } finally {
      await apiPost(request, token, '/api/release/ssl/apply', {
        envKey: 'test',
        mode: 'manual',
        domain: testDomain,
        certPem,
        keyPem,
      }).catch(() => undefined);
    }
  });

  test('8. 追加真实 failed 台账事件：失败版本标记「上次发布失败」、上线时间只取成功事件且切换弹窗给警告', async ({
    page,
  }) => {
    const eventsPath = path.join(RELEASE_STATE_ROOT, 'test', 'events.jsonl');
    const originalContent = fs.readFileSync(eventsPath, 'utf8');

    try {
      const extraEvents = [
        {
          id: 'e2e-manual-fail-r3',
          time: '2026-12-22T12:00:00.000Z',
          envKey: 'test',
          action: 'switch',
          actionLabel: '版本切换',
          releaseId: R3,
          previousReleaseId: R1,
          rolledBackToReleaseId: R1,
          operator: 'e2e-health-check',
          status: 'failed',
          durationMs: 5200,
          error: 'E2E 构造健康检查失败并自动回退',
          note: 'E2E 构造健康检查失败并自动回退',
        },
        {
          id: 'e2e-manual-fail-r1-later',
          time: '2026-12-22T12:05:00.000Z',
          envKey: 'test',
          action: 'switch',
          actionLabel: '版本切换',
          releaseId: R1,
          previousReleaseId: R3,
          rolledBackToReleaseId: R1,
          operator: 'e2e-health-check',
          status: 'failed',
          durationMs: 6100,
          error: 'E2E 构造一次对 R1 的失败切换尝试',
          note: 'E2E 构造一次对 R1 的失败切换尝试',
        },
      ];
      fs.appendFileSync(eventsPath, extraEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

      await loginAsAdmin(page);
      const win = await openReleaseWindow(page);
      // R3 非当前未删版本最近一条发布/切换事件为 failed -> 显示 badge；R2 无失败记录不显示
      await expect(win.getByTestId(`release-row-${R3}`).getByTestId('release-failed-badge')).toHaveText('上次发布失败');
      await expect(win.getByTestId(`release-row-${R2}`).getByTestId('release-failed-badge')).toHaveCount(0);

      // 当前版本 R1 虽有更晚的 failed 事件，但上线时间与部署方式只取成功 publish 事件
      await expect(win.getByTestId('release-deploy-mode')).toHaveText('版本发布');
      const onlineLine = win.getByTestId('release-online-time');
      await expect(onlineLine).toContainText('2026-12-20');
      await expect(onlineLine).not.toContainText('2026-12-22');

      // 打开失败版本切换弹窗显示 amber 警告但允许勾选切换；打开无失败记录版本则不显示警告
      await win.getByTestId(`release-row-${R3}`).getByTestId('release-switch-btn').click();
      const dialog = win.getByTestId('release-switch-dialog');
      await expect(dialog.getByTestId('switch-failure-warning')).toBeVisible();
      await expect(dialog.getByTestId('switch-failure-warning')).toContainText('上次部署/健康检查未通过');
      await dialog.getByTestId('switch-confirm-checkbox').check();
      await expect(dialog.getByTestId('release-switch-confirm-btn')).toBeEnabled();
      await dialog.getByRole('button', { name: '取消' }).click();

      await win.getByTestId(`release-row-${R2}`).getByTestId('release-switch-btn').click();
      await expect(dialog.getByTestId('switch-failure-warning')).toHaveCount(0);
      await dialog.getByRole('button', { name: '取消' }).click();
    } finally {
      fs.writeFileSync(eventsPath, originalContent, 'utf8');
    }
  });

  test('9. 环境数据同步：源环境名强确认、真实同步维护遮罩/停止任务轮询/健康轮询、强制重登与登录后结果提示', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const dbName = process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test';
    if (!(dbName === 'LingCraft-OA-test' || /-test$/i.test(dbName) || /-t\d+$/i.test(dbName))) {
      throw new Error(`拒绝在非隔离测试库执行同步 E2E：${dbName}`);
    }
    const mysqlConfig = {
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '123456',
      database: dbName,
    };
    const uploadsDir = (process.env.FILE_STORAGE_DIR || RELEASE_UPLOADS_DIR).replace(/\\/g, '/');
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.mkdirSync(path.dirname(RELEASE_SYNC_ENV_FILE), { recursive: true });
    fs.writeFileSync(
      RELEASE_SYNC_ENV_FILE,
      [
        `MYSQL_HOST=${mysqlConfig.host}`,
        `MYSQL_PORT=${mysqlConfig.port}`,
        `MYSQL_USER=${mysqlConfig.user}`,
        `MYSQL_PASSWORD=${mysqlConfig.password}`,
        `MYSQL_DATABASE=${dbName}`,
        `FILE_STORAGE_DIR=${uploadsDir}`,
      ].join('\n') + '\n',
      'utf8',
    );

    const adminConn = await mysql.createConnection(mysqlConfig);
    try {
      // 写入大表拉长真实覆盖导入的维护窗口，确保前端轮询能命中 503 维护态并验证遮罩期间停止任务轮询
      await adminConn.query('DROP TABLE IF EXISTS e2e_sync_bloat');
      await adminConn.query(
        'CREATE TABLE e2e_sync_bloat (id INT PRIMARY KEY, payload LONGTEXT NOT NULL) ENGINE=InnoDB',
      );
      const payload = 's'.repeat(20 * 1024);
      const totalRows = 3000;
      const batchSize = 100;
      for (let start = 0; start < totalRows; start += batchSize) {
        const placeholders: string[] = [];
        const params: unknown[] = [];
        for (let i = 0; i < batchSize; i += 1) {
          placeholders.push('(?, ?)');
          params.push(start + i + 1, payload);
        }
        await adminConn.query(`INSERT INTO e2e_sync_bloat (id, payload) VALUES ${placeholders.join(',')}`, params);
      }
      const [bloatBefore] = await adminConn.query('SELECT COUNT(*) AS c FROM e2e_sync_bloat');
      expect(Number((bloatBefore as Array<{ c: number }>)[0].c)).toBe(totalRows);

      await loginAsAdmin(page);
      const win = await openReleaseWindow(page);
      await expect(win.getByTestId('release-sync-test-btn')).toBeVisible();
      await expect(win.getByTestId('release-sync-prod-btn')).toBeVisible();

      const taskPolls: string[] = [];
      const healthPolls: string[] = [];
      page.on('request', (req) => {
        const url = req.url();
        if (url.includes('/api/release/tasks/')) taskPolls.push(url);
        if (url.includes('/api/health')) healthPolls.push(url);
      });

      await win.getByTestId('release-sync-test-btn').click();
      const dialog = win.getByTestId('release-sync-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('同步测试环境数据到本机');
      await expect(dialog).toContainText('sys_deploy_server');
      await expect(dialog).toContainText('sys_deploy_job');
      await expect(dialog).toContainText('程序版本');
      const confirmBtn = dialog.getByTestId('sync-confirm-btn');
      const confirmInput = dialog.getByTestId('sync-confirm-env-input');
      await expect(confirmBtn).toBeDisabled();
      await confirmInput.fill('生产环境');
      await expect(confirmBtn).toBeDisabled();
      await confirmInput.fill('测试环境');
      await expect(confirmBtn).toBeEnabled();

      const syncRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/release/sync') && r.request().method() === 'POST',
      );
      await confirmBtn.click();
      const syncResp = await syncRespPromise;
      expect(syncResp.status()).toBe(200);
      const syncData = (await syncResp.json()).data as { taskId: string; sourceEnv: string; targetEnv: string };
      const taskId = syncData.taskId;
      expect(syncData).toMatchObject({ sourceEnv: 'test', targetEnv: 'dev' });

      const taskDialog = win.getByTestId('release-task-dialog');
      await expect(taskDialog).toBeVisible({ timeout: 15_000 });
      await expect(taskDialog).toContainText('正在从测试环境同步环境数据');
      await expect(taskDialog.getByTestId('sync-maintenance-hint')).toBeVisible();
      await expect(taskDialog.getByTestId('task-steps')).toContainText('进入维护态');

      // 任务轮询命中 503 维护态后进入全局维护遮罩（dev 命名空间任务查询 env=dev）
      const overlay = page.getByTestId('sync-maintenance-overlay');
      await expect(overlay).toBeVisible({ timeout: 45_000 });
      await expect(overlay).toContainText('系统维护中');
      await expect(overlay).toContainText(taskId);
      await expect(overlay).toContainText('请用源环境账号重新登录');
      await page.waitForTimeout(300);
      const taskPollCountAtMaintenance = taskPolls.length;
      const healthCountAtMaintenance = healthPolls.length;
      expect(taskPolls.some((url) => url.includes('env=dev'))).toBe(true);
      await page.waitForTimeout(2500);
      expect(taskPolls.length).toBe(taskPollCountAtMaintenance);
      expect(healthPolls.length).toBeGreaterThan(healthCountAtMaintenance);

      // /api/health 恢复 ok 后清除本地登录态并强制跳转登录页
      await expect(page).toHaveURL(/\/login/, { timeout: 90_000 });
      const banner = page.getByTestId('login-sync-relogin-banner');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('整库已替换，请用源环境账号重新登录');
      expect(await page.evaluate(() => localStorage.getItem('lingcraft_oa_token'))).toBeNull();

      await page.getByTestId('login-username').fill('admin');
      await page.getByTestId('login-password').fill('123456');
      await page.getByTestId('login-submit').click();
      await expect(page).toHaveURL(/\/desktop$/);
      const resultBox = page.locator('.el-message-box');
      await expect(resultBox).toBeVisible({ timeout: 15_000 });
      await expect(resultBox).toContainText('环境数据同步完成');
      await expect(resultBox).toContainText('测试环境');
      await expect(resultBox).toContainText('使用源环境账号重新登录');
      await resultBox.getByRole('button', { name: '我知道了' }).click();
      expect(await page.evaluate(() => localStorage.getItem('lingcraft_oa_sync_pending'))).toBeNull();

      // 任务文件、排除三表保留与真实导入结果核对
      const taskFile = JSON.parse(
        fs.readFileSync(path.join(RELEASE_STATE_ROOT, 'dev', 'tasks', `${taskId}.json`), 'utf8'),
      ) as { status: string; action: string; envKey: string; syncResult?: Record<string, unknown> };
      expect(taskFile).toMatchObject({ taskId, envKey: 'dev', action: 'sync', status: 'success' });
      expect(taskFile.syncResult).toMatchObject({ reloginRequired: true, maintenanceCleared: true });
      expect(String(taskFile.syncResult?.completionHint || '')).toContain('重新登录');
      const [jobRows] = await adminConn.query('SELECT env_key, action, status FROM sys_deploy_job WHERE task_id = ?', [
        taskId,
      ]);
      expect(jobRows).toEqual([{ env_key: 'dev', action: 'sync', status: 'success' }]);
      const [bloatAfter] = await adminConn.query('SELECT COUNT(*) AS c FROM e2e_sync_bloat');
      expect(Number((bloatAfter as Array<{ c: number }>)[0].c)).toBe(totalRows);

      const token = await adminToken(request);
      expect(
        (await apiGet(request, token, `/api/release/tasks/${taskId}?env=dev`)) as Record<string, unknown>,
      ).toMatchObject({ taskId, envKey: 'dev', action: 'sync', status: 'success' });
    } finally {
      await adminConn.query('DROP TABLE IF EXISTS e2e_sync_bloat').catch(() => undefined);
      await adminConn.end().catch(() => undefined);
      fs.rmSync(RELEASE_SYNC_ENV_FILE, { force: true });
    }
  });

  test('10. 顶部当前版本胶囊与当前运行版本卡（A 方案）：版本号主标题 + releaseId 小字，旧包与无 current 回退', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);
    const pill = win.getByTestId('release-top-version-pill');
    const pillValue = win.getByTestId('release-top-version-value');
    const currentCard = win.getByTestId('release-current-card');

    // 开发视角默认测试环境：顶部胶囊跟随当前查看环境的当前运行版本号
    await expect(pill).toContainText('当前版本');
    await expect(pillValue).toHaveText('v0.2.0');
    // 当前运行版本卡：版本号为主标题（带「版本号」小标识），下方 mono 小字显示不可变 releaseId
    await expect(currentCard.getByTestId('release-current-version')).toHaveText('0.2.0');
    await expect(currentCard.getByTestId('release-current-version-tag')).toHaveText('版本号');
    await expect(currentCard.getByTestId('release-current-id')).toHaveText(R1);
    await expect(currentCard).toContainText('当前基线版本（E2E 预置）');

    // 切换生产环境页签：胶囊与当前版本卡跟随生产环境概览
    await win.getByTestId('release-tab-prod').click();
    await expect(win.getByTestId(`release-row-${PROD_R1}`)).toBeVisible();
    await expect(pillValue).toHaveText('v0.1.7');
    await expect(currentCard.getByTestId('release-current-version')).toHaveText('0.1.7');
    await expect(currentCard.getByTestId('release-current-id')).toHaveText(PROD_R1);

    // 「服务器与证书」页签默认查看生产环境：胶囊仍跟随所查看环境的当前运行版本
    await win.getByTestId('release-tab-server').click();
    await expect(win.getByTestId('release-server-panel')).toBeVisible();
    await expect(pillValue).toHaveText('v0.1.7');

    // 切回测试环境并将当前版本指向无版本号的旧版本包：主标题与胶囊回退显示 releaseId，不显示「版本号」小标识
    await win.getByTestId('release-tab-test').click();
    await expect(win.getByTestId(`release-row-${R1}`)).toBeVisible();
    const testCurrentLink = path.join(RELEASE_BASE_DIR, 'test', 'current');
    fs.unlinkSync(testCurrentLink);
    linkCurrent(path.join(RELEASE_BASE_DIR, 'test', 'releases', R4), testCurrentLink);
    await win.getByTestId('release-refresh-btn').click();
    await expect(currentCard.getByTestId('release-current-version')).toHaveText(R4);
    await expect(currentCard.getByTestId('release-current-version-tag')).toHaveCount(0);
    await expect(currentCard.getByTestId('release-current-id')).toHaveCount(0);
    await expect(pillValue).toHaveText(R4);

    // 无 current 指针：胶囊占位 —，当前版本卡保留未部署占位
    fs.unlinkSync(testCurrentLink);
    await win.getByTestId('release-refresh-btn').click();
    await expect(currentCard.getByTestId('release-current-version')).toHaveText('未部署/无 current 指针');
    await expect(pillValue).toHaveText('—');
  });

  test('11. 版本台账新增独立「版本号」列：位于版本包列之前、旧包 —、当前标记、版本号搜索与原有列/操作保留', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);
    const table = win.getByTestId('release-version-table');

    // 列头：版本号列位于版本包列之前，原有列全部保留
    const headerTexts = (await table.locator('thead th').allTextContents()).map((t) => t.trim());
    expect(headerTexts).toEqual([
      '',
      '版本号',
      '版本包（不可变标识）',
      '运行状态',
      'Git / 包指纹',
      '最近部署方式与时间',
      '包体积',
      '操作',
    ]);

    // 当前运行行：版本号 + 当前标记；原有列内容与操作保留
    const r1 = win.getByTestId(`release-row-${R1}`);
    await expect(r1.getByTestId('release-version-cell')).toHaveText('0.2.0');
    await expect(r1.getByTestId('release-version-current-badge')).toHaveText('当前');
    await expect(r1).toContainText(R1);
    await expect(r1).toContainText('当前基线版本（E2E 预置）');
    await expect(r1).toContainText('运行中');
    await expect(r1).toContainText('aaaa111');
    await expect(r1).toContainText('当前运行中');
    await expect(r1.getByTestId('release-ledger-btn')).toBeVisible();

    // 非当前行：无当前标记，原有切换/删除/台账操作均保留
    const r2 = win.getByTestId(`release-row-${R2}`);
    await expect(r2.getByTestId('release-version-cell')).toHaveText('0.1.9');
    await expect(r2.getByTestId('release-version-current-badge')).toHaveCount(0);
    await expect(r2.getByTestId('release-switch-btn')).toBeVisible();
    await expect(r2.getByTestId('release-delete-one-btn')).toBeVisible();
    await expect(r2.getByTestId('release-ledger-btn')).toBeVisible();

    // meta 无 version 时回退读取 web/version.json 的 version；两处均无 version 的旧包与已删除台账行显示 —
    await expect(win.getByTestId(`release-row-${R3}`).getByTestId('release-version-cell')).toHaveText('0.2.0-beta.2');
    const r4 = win.getByTestId(`release-row-${R4}`);
    await expect(r4.getByTestId('release-version-cell')).toHaveText('—');
    await expect(r4.getByTestId('release-version-current-badge')).toHaveCount(0);
    await expect(win.getByTestId(`release-row-${DELETED_PRESET}`).getByTestId('release-version-cell')).toHaveText('—');

    // 搜索框支持按版本号匹配，且原有 releaseId / 备注搜索保持有效
    const search = win.getByTestId('release-search-input');
    await expect(search).toHaveAttribute('placeholder', /版本号/);
    await search.fill('beta.2');
    await expect(win.getByTestId(`release-row-${R3}`)).toBeVisible();
    await expect(win.getByTestId(`release-row-${R1}`)).toHaveCount(0);
    await expect(win.getByTestId(`release-row-${R2}`)).toHaveCount(0);
    await search.fill('0.1.9');
    await expect(win.getByTestId(`release-row-${R2}`)).toBeVisible();
    await expect(win.getByTestId(`release-row-${R1}`)).toHaveCount(0);
    await search.fill(R1);
    await expect(win.getByTestId(`release-row-${R1}`)).toBeVisible();
    await expect(win.getByTestId(`release-row-${R2}`)).toHaveCount(0);
    await search.fill('流程画布交互修复');
    await expect(win.getByTestId(`release-row-${R3}`)).toBeVisible();
    await search.fill('');
    await expect(win.getByTestId(`release-row-${R1}`)).toBeVisible();

    // 发布台账默认顺序：当前版本优先，同组按 releaseId 倒序，已删除台账最后
    const rowTestIds = await table
      .locator('tbody tr')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')));
    expect(rowTestIds).toEqual([
      `release-row-${R1}`,
      `release-row-${R4}`,
      `release-row-${R3}`,
      `release-row-${R2}`,
      `release-row-${DELETED_PRESET}`,
    ]);
  });

  test('12. 桌面窗口宽度 1200/1360px 下版本台账不横向溢出且操作列完整可见', async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 860 });
    await loginAsAdmin(page);
    const win = await openReleaseWindow(page);
    const tableBox = win.getByTestId('release-version-table-box');
    const tableWrap = tableBox.locator('.rm-table-wrap');
    const actionBtn = win.getByTestId(`release-row-${R2}`).getByTestId('release-ledger-btn');

    for (const width of [1360, 1200]) {
      await page.setViewportSize({ width, height: 860 });
      await expect(actionBtn).toBeVisible();
      await expect
        .poll(async () => tableWrap.evaluate((el) => el.scrollWidth - el.clientWidth), {
          message: `${width}px 宽度下版本台账出现横向溢出`,
        })
        .toBeLessThanOrEqual(1);
      const boxRect = await tableBox.boundingBox();
      const btnRect = await actionBtn.boundingBox();
      expect(boxRect, `${width}px 宽度下表格容器不可见`).not.toBeNull();
      expect(btnRect, `${width}px 宽度下操作按钮不可见`).not.toBeNull();
      expect(btnRect!.x + btnRect!.width).toBeLessThanOrEqual(boxRect!.x + boxRect!.width + 1);
      // 版本号列与版本包列在桌面宽度下均可读
      await expect(win.getByTestId(`release-row-${R2}`).getByTestId('release-version-cell')).toBeVisible();
      await expect(win.getByTestId(`release-row-${R2}`)).toContainText(R2);
    }
  });
});
