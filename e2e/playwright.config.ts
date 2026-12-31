import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import {
  RELEASE_BASE_DIR,
  RELEASE_DEPLOY_SECRET_KEY,
  RELEASE_STATE_ROOT,
  RELEASE_SYNC_BACKUP_DIR,
  RELEASE_SYNC_ENV_FILE,
  RELEASE_UPLOADS_DIR,
} from './release-fixtures';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(e2eDir, '..');
const serverDir = path.join(rootDir, 'server');
const webDir = path.join(rootDir, 'web');

const serverPort = Number(process.env.E2E_SERVER_PORT || 7101);
const webPort = Number(process.env.E2E_WEB_PORT || 4273);
const baseURL = `http://127.0.0.1:${webPort}`;
// 默认复用系统 Chrome（Playwright 自带 Chromium 未安装）；
// PLAYWRIGHT_CHANNEL 可覆盖为 msedge 等，设为空串则不指定 channel（改用 Playwright 自带 Chromium）。
const channel = process.env.PLAYWRIGHT_CHANNEL ?? 'chrome';

export default defineConfig({
  testDir: './tests',
  // 专用环境角色 spec 由各自 config 驱动（test:e2e:test-role / test:e2e:prod-role），默认运行排除
  testIgnore: /release-(test|prod)-role\.spec\.ts/,
  outputDir: './test-results',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(channel ? { channel } : {}),
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: [
    {
      // 真实 Egg 后端 + 真实 MySQL 测试库（默认 LingCraft-OA-test，MYSQL_DATABASE_TEST 可覆盖以隔离并行 worktree；启动前先清空测试库）
      // 先 clean 掉构建产物（server/dist 与旧版 `tsc` 就地生成的 .js），避免 egg-bin dev 加载到过期/重复文件
      command: `pnpm --dir "${serverDir}" run clean && pnpm --dir "${serverDir}" run db:reset:test && pnpm --dir "${serverDir}" exec egg-bin dev --port ${serverPort}`,
      url: `http://127.0.0.1:${serverPort}/api/auth/me`,
      reuseExistingServer: false,
      // 并行 worktree / 高负载机器下 Egg 首次启动可能超过 120s，放宽到 240s 避免误报超时
      timeout: 240_000,
      env: {
        ...process.env,
        // 并行波次按票隔离测试库：MYSQL_DATABASE_TEST 指定独立库时，服务端与 db:reset:test 共用同一库；
        // 未指定时回退共享 LingCraft-OA-test（串行口径不变）。
        MYSQL_DATABASE: process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test',
        JWT_SECRET: process.env.JWT_SECRET || 'lingcraft-oa-e2e-secret',
        // 关闭文件监听触发的 worker 重载（见 server/config/config.local.ts），避免 Windows fs.watch 误报导致测试服务重启
        LINGCRAFT_E2E: '1',
        // E2E 上传文件隔离到临时目录，不污染仓库工作区（默认放当前 worktree 的 E2E 缓存目录）
        FILE_STORAGE_DIR: process.env.FILE_STORAGE_DIR || RELEASE_UPLOADS_DIR,
        // 发布管理 E2E：测试模式 + development 角色，发布/状态目录指向 node_modules/.cache 下纯 ASCII 临时目录
        LC_RUNTIME_ENV: 'development',
        RELEASE_TEST_MODE: 'true',
        RELEASE_BASE_DIR,
        RELEASE_STATE_ROOT,
        // 环境数据同步 E2E：源环境 env 文件（默认不存在使其它用例快速失败，同步用例运行时写入）与安全快照目录隔离
        LC_SYNC_ENV_FILE: RELEASE_SYNC_ENV_FILE,
        SYNC_IMPORT_BACKUP_DIR: RELEASE_SYNC_BACKUP_DIR,
        DEPLOY_SECRET_KEY: process.env.DEPLOY_SECRET_KEY || RELEASE_DEPLOY_SECRET_KEY,
      },
    },
    {
      // 真实前端构建产物（vite preview），/api 代理到上面的 E2E 后端
      command: `pnpm --dir "${webDir}" run build && pnpm --dir "${webDir}" run preview`,
      url: `${baseURL}/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        ...process.env,
        API_PROXY_TARGET: `http://127.0.0.1:${serverPort}`,
        WEB_PREVIEW_PORT: String(webPort),
      },
    },
  ],
});
