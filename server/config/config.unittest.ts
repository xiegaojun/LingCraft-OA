import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'egg';

type ConsoleLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'NONE';

// Seam A / Seam B 测试环境：始终连接独立的测试库 LingCraft-OA-test，与开发库 LingCraft-OA 隔离
export default defineConfig({
  orm: {
    database: process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test',
  },
  // Seam A 上传文件隔离到系统临时目录（每个测试进程独立子目录），不污染仓库工作区
  fileStorage: {
    dir: process.env.FILE_STORAGE_DIR || path.join(os.tmpdir(), 'lingcraft-oa-test-uploads', String(process.pid)),
  },
  logger: {
    consoleLevel: (process.env.TEST_LOG_LEVEL as ConsoleLevel | undefined) || 'WARN',
  },
});
