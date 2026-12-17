import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(e2eDir, '..');
const serverDir = path.join(rootDir, 'server');
const webDir = path.join(rootDir, 'web');

const serverPort = Number(process.env.E2E_SERVER_PORT || 7101);
const webPort = Number(process.env.E2E_WEB_PORT || 4273);
const baseURL = `http://127.0.0.1:${webPort}`;
// 默认使用 Playwright 自带的 Chromium（pnpm exec playwright install chromium）；
// 无法下载浏览器时可设置 PLAYWRIGHT_CHANNEL=chrome（或 msedge）复用系统浏览器。
const channel = process.env.PLAYWRIGHT_CHANNEL || undefined;

export default defineConfig({
  testDir: './tests',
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
      // 真实 Egg 后端 + 真实 MySQL 测试库 LingCraft-OA-test（启动前先清空测试库）
      // 先 clean 掉 `pnpm build` 可能在 server/ 就地生成的编译产物 .js，避免 egg-bin dev 加载到过期/重复文件
      command: `pnpm --dir "${serverDir}" run clean && pnpm --dir "${serverDir}" run db:reset:test && pnpm --dir "${serverDir}" exec egg-bin dev --port ${serverPort}`,
      url: `http://127.0.0.1:${serverPort}/api/auth/me`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...process.env,
        MYSQL_DATABASE: 'LingCraft-OA-test',
        JWT_SECRET: process.env.JWT_SECRET || 'lingcraft-oa-e2e-secret',
        // 关闭文件监听触发的 worker 重载（见 server/config/config.local.ts），避免 Windows fs.watch 误报导致测试服务重启
        LINGCRAFT_E2E: '1',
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
