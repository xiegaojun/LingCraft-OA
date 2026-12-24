import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import {
  TEST_ROLE_DB_NAME,
  TEST_ROLE_DEPLOY_SECRET_KEY,
  TEST_ROLE_RELEASE_BASE_DIR,
  TEST_ROLE_RELEASE_STATE_ROOT,
} from './test-role-fixtures';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(e2eDir, '..');
const serverDir = path.join(rootDir, 'server');
const webDir = path.join(rootDir, 'web');

const serverPort = Number(process.env.E2E_TEST_ROLE_SERVER_PORT || 7103);
const webPort = Number(process.env.E2E_TEST_ROLE_WEB_PORT || 4275);
const baseURL = `http://127.0.0.1:${webPort}`;
const channel = process.env.PLAYWRIGHT_CHANNEL ?? 'chrome';

/** 测试环境角色（LC_RUNTIME_ENV=test）Seam B 专用配置：独立端口、独立测试库与临时发布根目录 */
export default defineConfig({
  testDir: './tests',
  testMatch: /release-test-role\.spec\.ts/,
  outputDir: './test-results',
  timeout: 60_000,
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
      name: 'chromium-test-role',
      use: {
        ...devices['Desktop Chrome'],
        ...(channel ? { channel } : {}),
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: [
    {
      // 真实 Egg 后端，运行环境角色固定为 test（LC_RUNTIME_ENV=test），使用独立测试库避免与主 E2E 串扰
      command: `pnpm --dir "${serverDir}" run clean && pnpm --dir "${serverDir}" run db:reset:test && pnpm --dir "${serverDir}" exec egg-bin dev --port ${serverPort}`,
      url: `http://127.0.0.1:${serverPort}/api/auth/me`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...process.env,
        MYSQL_DATABASE: TEST_ROLE_DB_NAME,
        MYSQL_DATABASE_TEST: TEST_ROLE_DB_NAME,
        JWT_SECRET: process.env.JWT_SECRET || 'lingcraft-oa-e2e-test-role-secret',
        LINGCRAFT_E2E: '1',
        FILE_STORAGE_DIR: process.env.FILE_STORAGE_DIR || path.join(os.tmpdir(), 'lingcraft-oa-e2e-uploads-test-role'),
        LC_RUNTIME_ENV: 'test',
        RELEASE_TEST_MODE: 'true',
        RELEASE_BASE_DIR: TEST_ROLE_RELEASE_BASE_DIR,
        RELEASE_STATE_ROOT: TEST_ROLE_RELEASE_STATE_ROOT,
        DEPLOY_SECRET_KEY: process.env.DEPLOY_SECRET_KEY || TEST_ROLE_DEPLOY_SECRET_KEY,
      },
    },
    {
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
