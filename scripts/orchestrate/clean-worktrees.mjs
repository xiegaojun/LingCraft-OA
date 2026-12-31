#!/usr/bin/env node
/**
 * 清理 worktree 目录（Windows 下比 PowerShell Remove-Item -Recurse 快，且带路径守卫）：
 * - 只删除 --root 直接子目录中匹配 ticket-<数字> 或 review-* 的目录
 * - 拒绝空 root、盘符根、含路径分隔符/上跳的名字
 * - 删除后请在主仓执行 `git worktree prune`，再 `git branch -D` 已合并的票分支
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SAFE_NAME = /^(ticket-\d+|review-[A-Za-z0-9._-]+)$/;

export function parseCleanWorktreeArgs(argv) {
  const opts = { root: '', tickets: [], names: [] };
  const required = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--root') opts.root = required(i++, arg);
    else if (arg === '--tickets') {
      opts.tickets = required(i++, arg)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--names') {
      opts.names = required(i++, arg)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else throw new Error(`未知参数: ${arg}`);
  }
  if (!opts.root.trim()) throw new Error('必须提供 --root <worktree 根目录>');
  const names = [...opts.tickets.map((n) => `ticket-${n}`), ...opts.names];
  if (names.length === 0)
    throw new Error('必须提供 --tickets（如 103,104）或 --names（如 ticket-103,review-v6-fixes）');
  for (const name of names) {
    if (!SAFE_NAME.test(name)) throw new Error(`非法 worktree 目录名: ${name}（只允许 ticket-<数字> 或 review-*）`);
  }
  return { root: opts.root, names };
}

export function cleanWorktrees({ root, names }) {
  if (typeof root !== 'string' || root.trim() === '') throw new Error('root 不能为空');
  const absRoot = path.resolve(root);
  if (absRoot === path.parse(absRoot).root) throw new Error(`拒绝清理盘符根/文件系统根: ${absRoot}`);
  const results = [];
  for (const name of names) {
    if (!SAFE_NAME.test(name)) throw new Error(`非法 worktree 目录名: ${name}`);
    const target = path.resolve(absRoot, name);
    if (!target.startsWith(absRoot + path.sep)) throw new Error(`目标越界: ${target}`);
    if (!fs.existsSync(target)) {
      results.push({ name, removed: false });
      continue;
    }
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    results.push({ name, removed: true });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCleanWorktreeArgs(process.argv.slice(2));
    for (const item of cleanWorktrees(opts)) {
      process.stdout.write(`${item.removed ? 'removed' : 'absent'} ${item.name}\n`);
    }
    process.stdout.write('done: 请随后在主仓执行 `git worktree prune` 与 `git branch -D <已合并票分支>`\n');
  } catch (err) {
    process.stderr.write(`[clean-worktrees] 失败：${err?.message || err}\n`);
    process.exit(1);
  }
}
