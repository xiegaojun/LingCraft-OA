#!/usr/bin/env node
/**
 * 生产环境单进程启动脚本（systemd Type=simple 前台托管，不使用 --daemon）。
 *
 * 用法：
 *   node scripts/start-prod.mjs [--base-dir <dir>] [--force-manifest]
 *   node scripts/start-prod.mjs --gen-manifest [--base-dir <dir>]   # 只生成生产 manifest 后退出
 *   node scripts/start-prod.mjs --gen-manifest-only [--base-dir <dir>] # 同上（部署脚本预生成 manifest 用）
 *
 * 环境变量：PORT 控制监听端口（默认 config cluster.listen.port 或 7001），EGG_SERVER_ENV 强制为 prod，
 * 业务代码始终以 baseDir 真实路径（realpath）加载，避免经 current 软链接启动时 manifest 路径混用。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
process.env.NODE_ENV ||= 'production';
process.env.EGG_SERVER_ENV ||= 'prod';
// 发布包只有 tsc 编译后的纯 .js，关闭 .ts 解析避免无意义查找并固定 manifest 的 typescriptEnabled 指纹
process.env.EGG_TS_ENABLE ||= 'false';

function parseArgs(argv) {
  const options = { baseDir: null, forceManifest: false, genManifest: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--base-dir') {
      const value = argv[i + 1];
      if (!value) throw new Error('--base-dir 需要目录参数');
      options.baseDir = value;
      i += 1;
    } else if (arg.startsWith('--base-dir=')) {
      options.baseDir = arg.slice('--base-dir='.length);
    } else if (arg === '--force-manifest') {
      options.forceManifest = true;
    } else if (arg === '--gen-manifest' || arg === '--gen-manifest-only') {
      options.genManifest = true;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function resolveBaseDir(explicitDir) {
  const candidate = explicitDir
    ? path.resolve(explicitDir)
    : (() => {
        const sibling = path.resolve(scriptDir, '..');
        return fs.existsSync(path.join(sibling, 'app.js')) ? sibling : process.cwd();
      })();
  const real = fs.realpathSync(candidate);
  if (!fs.existsSync(path.join(real, 'app.js'))) {
    throw new Error(`后端编译入口不存在: ${path.join(real, 'app.js')}（请先执行 tsc -p tsconfig.build.json）`);
  }
  return real;
}

function getManifestStoreClass() {
  // 从 egg 包自身位置解析 @eggjs/core（兼容开发机 pnpm 软链与发布包 hoisted 布局）
  const eggPkgJson = import.meta.resolve('egg/package.json');
  const requireFromEgg = createRequire(eggPkgJson);
  return requireFromEgg('@eggjs/core').ManifestStore;
}

function isManifestUsable(baseDir, forceManifest) {
  if (forceManifest) return false;
  const manifestPath = path.join(baseDir, '.egg', 'manifest.json');
  if (!fs.existsSync(manifestPath)) return false;
  try {
    const ManifestStore = getManifestStoreClass();
    const scope = process.env.EGG_SERVER_SCOPE ?? '';
    const store = ManifestStore.load(baseDir, 'prod', scope);
    if (!store) return false;
    const cache = store.data.resolveCache || {};
    for (const value of Object.values(cache)) {
      if (typeof value !== 'string') continue;
      const resolved = path.resolve(baseDir, value);
      if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) return false;
      if (fs.existsSync(resolved) === false) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function generateManifestInProcess(baseDir) {
  const { start } = await import('egg');
  const app = await start({
    baseDir,
    framework: 'egg',
    env: 'prod',
    mode: 'single',
    metadataOnly: true,
  });
  try {
    const manifest = app.loader.generateManifest();
    const ManifestStore = getManifestStoreClass();
    await ManifestStore.write(baseDir, manifest);
    ManifestStore.flushCompileCache();
  } finally {
    try {
      await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 5000))]);
    } catch {
      // metadataOnly 关闭失败不阻塞退出，下面 process.exit 强制收尾
    }
  }
  process.exit(0);
}

function generateManifestInChild(baseDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--gen-manifest', '--base-dir', baseDir], {
      env: process.env,
      stdio: 'inherit',
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // 子进程已退出
      }
      reject(new Error('生成生产 manifest 超时（120s），已终止子进程'));
    }, 120_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`生成生产 manifest 失败: exitCode=${code} signal=${signal || ''}`));
    });
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const baseDir = resolveBaseDir(options.baseDir);
  if (options.genManifest) {
    await generateManifestInProcess(baseDir);
    return;
  }

  if (!isManifestUsable(baseDir, options.forceManifest)) {
    process.stdout.write(`[start-prod] 生成生产 manifest: ${baseDir}\n`);
    await generateManifestInChild(baseDir);
  }

  const { start } = await import('egg');
  const app = await start({ baseDir, framework: 'egg', env: 'prod', mode: 'single' });
  const listenConfig = app.config?.cluster?.listen || {};
  const port = Number(process.env.PORT || listenConfig.port || 7001);
  const hostname = listenConfig.hostname || '127.0.0.1';
  const server = http.createServer(app.callback());
  app.emit('server', server);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, hostname, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  process.stdout.write(
    `[start-prod] listening on http://${hostname}:${port} (baseDir=${baseDir}, pid=${process.pid})\n`,
  );

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    const hardTimer = setTimeout(() => process.exit(1), 9000);
    hardTimer.unref();
    try {
      const serverClosed = new Promise((resolve) => server.close(() => resolve(undefined)));
      // 立即断开 keep-alive 长连接，不能等 server.close 回调之后才调（否则必然拖到 9s 强杀）
      server.closeAllConnections?.();
      await serverClosed;
      await Promise.race([
        app.close(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('app.close 超时')), 5000)),
      ]);
      clearTimeout(hardTimer);
      process.exit(0);
    } catch (err) {
      process.stderr.write(`[start-prod] 优雅退出异常: ${err?.message || err}\n`);
      clearTimeout(hardTimer);
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`[start-prod] 启动失败: ${err?.stack || err}\n`);
  process.exit(1);
});
