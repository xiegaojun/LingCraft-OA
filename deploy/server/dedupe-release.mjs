#!/usr/bin/env node
/**
 * LingCraft-OA 跨版本文件级硬链接去重与独占磁盘统计（纯 Node ESM，root helper / 本地测试均可直接调用）。
 *
 * CLI:
 *   node dedupe-release.mjs --env <test|prod> --release-id <id> [--releases-dir <abs>]
 *   node dedupe-release.mjs --stats (--env <test|prod> [--releases-dir <abs>] | --releases-dir <abs>)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const RELEASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
const SKIP_DIR_NAMES = new Set(['.egg', 'logs', 'run', 'web-static']);

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/** 遍历版本内普通文件（跳过 .egg/logs/run、软链接目录与软链接文件） */
function collectReleaseFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIR_NAMES.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const st = fs.lstatSync(full);
        if (st.isFile()) out.push({ path: full, size: st.size, dev: st.dev, ino: st.ino });
      } catch {
        // 并发删除等场景跳过单个文件
      }
    }
  }
  return out;
}

function listRealReleaseDirs(releasesRoot) {
  if (!fs.existsSync(releasesRoot)) return [];
  return fs
    .readdirSync(releasesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
    .map((entry) => path.join(releasesRoot, entry.name));
}

/**
 * 对目标版本与「其它已留存版本」做内容相同的普通文件硬链接去重。
 * 安全替换：linkSync 临时硬链接 + renameSync 原子替换目录项；单文件失败仅跳过不中断。
 */
export function dedupeReleaseFiles(releasesRoot, releaseId) {
  if (typeof releaseId !== 'string' || !RELEASE_ID_RE.test(releaseId) || releaseId.includes('..')) {
    throw new Error(`非法 releaseId: ${String(releaseId)}`);
  }
  const releasesReal = fs.realpathSync(releasesRoot);
  const targetDir = path.join(releasesRoot, releaseId);
  const targetStat = fs.lstatSync(targetDir);
  if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
    throw new Error(`目标版本目录不是真实目录: ${releaseId}`);
  }
  if (fs.realpathSync(targetDir) === releasesReal) throw new Error('目标路径越界');

  const bySize = new Map();
  for (const otherDir of listRealReleaseDirs(releasesRoot)) {
    if (path.basename(otherDir) === releaseId) continue;
    for (const file of collectReleaseFiles(otherDir)) {
      if (file.size <= 0) continue; // 0 字节文件去重无收益且 inode 通常已共享
      const list = bySize.get(file.size) || [];
      list.push(file);
      bySize.set(file.size, list);
    }
  }

  const targetFiles = collectReleaseFiles(targetDir);
  const hashCache = new Map();
  const cachedHash = (file) => {
    if (!hashCache.has(file.path)) hashCache.set(file.path, sha256File(file.path));
    return hashCache.get(file.path);
  };

  let linkedFiles = 0;
  let savedBytes = 0;
  let seq = 0;
  for (const target of targetFiles) {
    if (target.size <= 0) continue;
    const candidates = bySize.get(target.size);
    if (!candidates || candidates.length === 0) continue;
    try {
      const targetHash = sha256File(target.path);
      for (const candidate of candidates) {
        if (candidate.dev === target.dev && candidate.ino === target.ino) continue;
        if (cachedHash(candidate) !== targetHash) continue;
        seq += 1;
        const tmpLink = path.join(path.dirname(target.path), `.lc-hl-${process.pid}-${seq}.tmp`);
        const unlinkQuiet = (p) => {
          try {
            fs.unlinkSync(p);
          } catch {
            // 临时链接不存在或已移走
          }
        };
        try {
          unlinkQuiet(tmpLink);
          fs.linkSync(candidate.path, tmpLink);
          fs.renameSync(tmpLink, target.path);
          linkedFiles += 1;
          savedBytes += target.size;
        } finally {
          unlinkQuiet(tmpLink);
        }
        break;
      }
    } catch {
      // 权限/跨设备/并发等异常跳过该文件，绝不中断部署
    }
  }

  return {
    releaseId,
    scannedFiles: targetFiles.length,
    linkedFiles,
    savedBytes,
  };
}

/**
 * 统计每个版本的独占字节（只被当前一个留存版本引用的 inode 逻辑大小之和）与共享字节（被他版本共享的 inode 大小）。
 * physicalUniqueBytes 为全部版本去重后唯一 inode 的真实物理占用之和。
 */
export function computeReleaseDiskStats(releasesRoot) {
  const releasesReal = fs.existsSync(releasesRoot) ? fs.realpathSync(releasesRoot) : path.resolve(releasesRoot);
  const inodeInfo = new Map(); // key `${dev}:${ino}` -> { size, versions: Set<string> }
  const perReleaseRaw = [];

  for (const dir of listRealReleaseDirs(releasesRoot)) {
    const releaseId = path.basename(dir);
    const seenInodes = new Map(); // key -> size
    for (const file of collectReleaseFiles(dir)) {
      const key = `${file.dev}:${file.ino}`;
      if (!seenInodes.has(key)) seenInodes.set(key, file.size);
      let info = inodeInfo.get(key);
      if (!info) {
        info = { size: file.size, versions: new Set() };
        inodeInfo.set(key, info);
      }
      info.versions.add(releaseId);
    }
    perReleaseRaw.push({ releaseId, seenInodes });
  }

  const byRelease = perReleaseRaw
    .map(({ releaseId, seenInodes }) => {
      let exclusiveBytes = 0;
      let sharedBytes = 0;
      for (const [key, size] of seenInodes) {
        const info = inodeInfo.get(key);
        if (info && info.versions.size === 1) exclusiveBytes += size;
        else sharedBytes += size;
      }
      return {
        releaseId,
        exclusiveBytes,
        sharedBytes,
        logicalBytes: exclusiveBytes + sharedBytes,
        inodeCount: seenInodes.size,
      };
    })
    .sort((a, b) => (a.releaseId < b.releaseId ? -1 : a.releaseId > b.releaseId ? 1 : 0));

  let physicalUniqueBytes = 0;
  for (const info of inodeInfo.values()) physicalUniqueBytes += info.size;

  return {
    releasesRoot: releasesReal,
    releaseCount: byRelease.length,
    byRelease,
    totals: {
      exclusiveBytesSum: byRelease.reduce((acc, r) => acc + r.exclusiveBytes, 0),
      physicalUniqueBytes,
    },
  };
}

function parseCliArgs(argv) {
  const opts = { envKey: '', releaseId: '', releasesDir: '', stats: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--stats') opts.stats = true;
    else if (arg === '--env' || arg === '--release-id' || arg === '--releases-dir') {
      const val = argv[++i];
      if (val === undefined) throw new Error(`${arg} 缺少参数值`);
      if (arg === '--env') opts.envKey = val;
      else if (arg === '--release-id') opts.releaseId = val;
      else opts.releasesDir = val;
    } else throw new Error(`未知参数: ${arg}`);
  }
  if (opts.envKey && opts.envKey !== 'test' && opts.envKey !== 'prod') throw new Error('--env 必须为 test|prod');
  const releasesDir = opts.releasesDir
    ? path.resolve(opts.releasesDir)
    : opts.envKey
      ? path.resolve(process.env.RELEASE_BASE_DIR || '/opt/lingcraft', opts.envKey, 'releases')
      : '';
  if (!releasesDir) throw new Error('须提供 --env 或 --releases-dir');
  return { ...opts, releasesDir };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.stats) {
      process.stdout.write(`${JSON.stringify({ ok: true, ...computeReleaseDiskStats(opts.releasesDir) })}\n`);
    } else {
      if (!opts.releaseId) throw new Error('去重模式必须提供 --release-id');
      const result = dedupeReleaseFiles(opts.releasesDir, opts.releaseId);
      process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
    }
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(err?.message || err) })}\n`);
    process.exit(1);
  }
}
