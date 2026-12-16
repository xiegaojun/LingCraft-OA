import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Seam A：所有测试共享同一个真实 MySQL 测试库 LingCraft-OA-test（会清库），串行执行避免相互干扰
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
