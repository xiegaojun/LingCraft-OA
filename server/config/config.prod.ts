import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'egg';

// 生产由 systemd 的 LogsDirectory/RuntimeDirectory 预建并授权 LOG_DIR/RUN_DIR；缺省回退到系统可写临时目录（避免用户家目录 /nonexistent）。
export default defineConfig({
  logger: {
    dir: process.env.LOG_DIR || path.join(os.tmpdir(), 'lingcraft-oa-prod-logs'),
  },
  rundir: process.env.RUN_DIR || path.join(os.tmpdir(), 'lingcraft-oa-prod-run'),
});
