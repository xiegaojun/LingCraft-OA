import { fileURLToPath } from 'node:url';
import { defineConfig } from 'egg';

const mtimeEventSourcePath = fileURLToPath(new URL('../scripts/egg-mtime-event-source.mjs', import.meta.url));

export default defineConfig({
  // 本地开发环境（egg-bin dev）：连接开发库 LingCraft-OA（由 config.default.ts 的 MYSQL_DATABASE 决定）
  // E2E 冒烟测试（LINGCRAFT_E2E=1）关闭文件变更触发的 worker 重载：Windows 下 fs.watch 会对被读取的源码误报 change，
  // 可能在新 worker 启动途中触发 reload，导致 app_worker start fail 使测试环境启动失败
  development: {
    reloadOnDebug: !process.env.LINGCRAFT_E2E,
  },
  // Windows 下读取源码（发布构建时 typecheck/build 会读取 server/app、server/config）会刷新 atime 并触发
  // fs.watch 误报 change，导致 egg 重载 worker 杀掉正在执行的发布任务；改用按 mtime/size 过滤的事件源
  watcher: {
    type: 'developmentMtime',
    eventSources: {
      developmentMtime: mtimeEventSourcePath,
    },
  },
} as Parameters<typeof defineConfig>[0]);
