import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 不经 HTTP 的部署/打包/CLI 黑盒脚本测试专用入口（与 server/test/** 的 Seam A HTTP 集成测试分开）
    include: ['scripts/test/**/*.test.mjs'],
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
