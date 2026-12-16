import { defineConfig } from 'egg';

type ConsoleLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'NONE';

// Seam A / Seam B 测试环境：始终连接独立的测试库 LingCraft-OA-test，与开发库 LingCraft-OA 隔离
export default defineConfig({
  orm: {
    database: process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test',
  },
  logger: {
    consoleLevel: (process.env.TEST_LOG_LEVEL as ConsoleLevel | undefined) || 'WARN',
  },
});
