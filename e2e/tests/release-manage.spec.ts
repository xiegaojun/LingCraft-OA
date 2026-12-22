import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiPut,
  cleanupTestData,
  createUserWithPermissions,
  loginAs,
  loginAsAdmin,
  menuIdByCode,
  openWindowByIcon,
  type CleanupOptions,
} from '../helpers';
import { RELEASE_BASE_DIR, RELEASE_E2E_ROOT, RELEASE_STATE_ROOT } from '../release-fixtures';

const R1 = 'rel-e2e-000001';
const R2 = 'rel-e2e-000002';
const R3 = 'rel-e2e-000003';
const R4 = 'rel-e2e-000004';
const PROD_R1 = 'rel-e2e-prod-0001';
const PROD_R2 = 'rel-e2e-prod-0002';
const DELETED_PRESET = 'rel-e2e-000000';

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
  const dir = path.join(RELEASE_BASE_DIR, envKey, 'releases', releaseId);
  fs.mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true });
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
  return dir;
}

let certPem = '';
let keyPem = '';

function prepareFixtures(): void {
  resetDirContents(RELEASE_BASE_DIR);
  resetDirContents(RELEASE_STATE_ROOT);

  writeReleasePackage('test', R1, 'aaaa1111', '当前基线版本（E2E 预置）', '2026-12-20T08:00:00.000Z');
  writeReleasePackage('test', R2, 'bbbb2222', '组织权限缓存优化', '2026-12-21T08:00:00.000Z');
  writeReleasePackage('test', R3, 'cccc3333', '流程画布交互修复', '2026-12-22T08:00:00.000Z');
  writeReleasePackage('test', R4, 'dddd4444', '主题对比度微调版本', '2026-12-22T09:00:00.000Z');
  writeReleasePackage('prod', PROD_R1, '1111aaaa', '生产当前运行版本', '2026-12-19T08:00:00.000Z');
  writeReleasePackage('prod', PROD_R2, '2222bbbb', '生产历史留存版本', '2026-12-18T08:00:00.000Z');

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
    await pubDialog.getByTestId('publish-mode-existing').click();
    // 默认目标为当前查看的 test（源为 prod）：候选为 prod 有而 test 无的包；切到目标 prod 后候选为 test 的 R2
    await expect(pubDialog.getByTestId(`promote-candidate-${PROD_R2}`)).toBeVisible();
    await pubDialog.getByTestId('promote-target-prod').click();
    await expect(pubDialog.getByTestId(`promote-candidate-${R2}`)).toBeVisible();
    await pubDialog.getByTestId('publish-mode-new').click();
    await pubDialog.getByTestId('publish-target-test').click();
    await pubDialog.getByTestId('publish-remark-input').fill('超'.repeat(130));

    const badPublishRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/release/publish') && r.request().method() === 'POST',
    );
    await pubDialog.getByTestId('release-publish-submit').click();
    const badPublishResp = await badPublishRespPromise;
    expect(badPublishResp.status()).toBe(400);
    await expect(pubDialog.getByTestId('release-publish-error')).toContainText('120');
    await expect(pubDialog).toBeVisible();
    await pubDialog.getByRole('button', { name: '取消' }).click();
    await expect(pubDialog).toBeHidden();

    // 跨页签切换：生产环境与服务器与证书页真实加载
    await win.getByTestId('release-tab-prod').click();
    await expect(win.getByTestId(`release-row-${PROD_R1}`)).toBeVisible();
    await win.getByTestId('release-tab-server').click();
    await expect(win.getByTestId('release-server-panel')).toBeVisible();
    await expect(win.getByTestId('release-backups-card')).toBeVisible();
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

    await loginAs(page, user.username, user.password);
    await expect(page.getByTestId('desktop-icon-release-manage')).toBeVisible();
    const win = await openWindowByIcon(page, 'release-manage');
    await win.getByTestId('window-maximize').click();

    await expect(win.getByTestId(`release-row-${R1}`)).toBeVisible();
    await expect(win.getByTestId(`release-row-${R1}`)).toContainText('运行中');
    await expect(win.getByTestId('release-publish-btn')).toHaveCount(0);
    await expect(win.getByTestId('release-promote-btn')).toHaveCount(0);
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
      // 测试模式证书确实写入 stateRoot 模拟 SSL 目录，且私钥权限文件存在
      expect(fs.existsSync(path.join(RELEASE_STATE_ROOT, 'prod', 'ssl', 'fullchain.pem'))).toBe(true);
      expect(fs.existsSync(path.join(RELEASE_STATE_ROOT, 'prod', 'ssl', 'privkey.pem'))).toBe(true);
    } finally {
      await apiPut(request, token, '/api/release/envs/prod', {
        domain: prodBefore.domain,
        sslMode: prodBefore.sslMode,
      }).catch(() => undefined);
    }
  });
});
