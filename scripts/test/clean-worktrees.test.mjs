import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { cleanWorktrees, parseCleanWorktreeArgs } from '../orchestrate/clean-worktrees.mjs';

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-clean-worktrees-'));
  tempDirs.push(dir);
  return dir;
}

describe('clean-worktrees.mjs 参数解析与目录清理', () => {
  test('解析 --root / --tickets / --names 并展开目录名', () => {
    const opts = parseCleanWorktreeArgs([
      '--root',
      'F:\\LingCraft-OA-wt',
      '--tickets',
      '103, 104',
      '--names',
      'review-v6-fixes',
    ]);
    expect(opts.root).toBe('F:\\LingCraft-OA-wt');
    expect(opts.names).toEqual(['ticket-103', 'ticket-104', 'review-v6-fixes']);
  });

  test('缺少 root、缺少目标或非法目录名均拒绝', () => {
    expect(() => parseCleanWorktreeArgs(['--tickets', '103'])).toThrow(/--root/);
    expect(() => parseCleanWorktreeArgs(['--root', 'F:\\wt'])).toThrow(/--tickets/);
    expect(() => parseCleanWorktreeArgs(['--root', 'F:\\wt', '--names', '../evil'])).toThrow(/非法/);
    expect(() => parseCleanWorktreeArgs(['--root', 'F:\\wt', '--tickets', '103/../104'])).toThrow(/非法/);
    expect(() => cleanWorktrees({ root: 'F:\\', names: ['ticket-103'] })).toThrow(/盘符根|文件系统根/);
  });

  test('只删除指定安全目录，其他目录保持不变（不存在的目标幂等跳过）', () => {
    const root = makeRoot();
    for (const name of ['ticket-101', 'ticket-102', 'review-v6-fixes', 'unrelated']) {
      fs.mkdirSync(path.join(root, name), { recursive: true });
      fs.writeFileSync(path.join(root, name, 'f.txt'), name, 'utf8');
    }
    const results = cleanWorktrees({ root, names: ['ticket-101', 'review-v6-fixes', 'ticket-999'] });
    expect(results).toEqual([
      { name: 'ticket-101', removed: true },
      { name: 'review-v6-fixes', removed: true },
      { name: 'ticket-999', removed: false },
    ]);
    expect(fs.existsSync(path.join(root, 'ticket-101'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'review-v6-fixes'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'ticket-102', 'f.txt'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'unrelated', 'f.txt'))).toBe(true);
  });
});
