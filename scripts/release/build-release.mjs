#!/usr/bin/env node
/**
 * 自包含发布包 CLI 薄封装。
 * 用法：
 *   node scripts/release/build-release.mjs --out-dir <dir> [--release-id <id>] [--version <x.y.z>] [--remark <text>] [--skip-build]
 *   pnpm --filter @lingcraft/server run release:build -- --out-dir <dir>
 *
 * 指定 --out-dir 时把 <releaseId>.tar.gz 写入该目录并清理中间 workDir；未指定时保留 workDir 并打印其路径。
 */
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildRelease } from '../../server/scripts/release-packager.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function parseArgs(argv) {
  const opts = {
    build: true,
    outDir: null,
    releaseId: undefined,
    version: undefined,
    remark: undefined,
    keepWork: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${arg} 缺少参数值`);
      i += 1;
      return v;
    };
    if (arg === '--out-dir') opts.outDir = next();
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10);
    else if (arg === '--release-id') opts.releaseId = next();
    else if (arg.startsWith('--release-id=')) opts.releaseId = arg.slice(13);
    else if (arg === '--version') opts.version = next();
    else if (arg.startsWith('--version=')) opts.version = arg.slice(10);
    else if (arg === '--remark') opts.remark = next();
    else if (arg.startsWith('--remark=')) opts.remark = arg.slice(9);
    else if (arg === '--skip-build' || arg === '--no-build') opts.build = false;
    else if (arg === '--keep-work') opts.keepWork = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = await buildRelease({
    projectRoot: repoRoot,
    build: opts.build,
    outDir: opts.outDir || undefined,
    releaseId: opts.releaseId,
    version: opts.version,
    remark: opts.remark,
  });
  const outTarball = opts.outDir
    ? path.join(path.resolve(opts.outDir), `${result.releaseId}.tar.gz`)
    : result.tarballPath;
  if (opts.outDir && !opts.keepWork) {
    await result.cleanup();
  }
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      releaseId: result.releaseId,
      tarballPath: outTarball,
      sizeBytes: result.sizeBytes,
      sha256: result.sha256,
      metaSha256: result.meta.sha256,
      workDir: opts.keepWork || !opts.outDir ? result.workDir : null,
    })}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`${err?.stack || err}\n`);
  process.exit(1);
});
