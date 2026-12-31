import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  buildStageProgress,
  createBuildLogTailer,
  stripAnsiEscape,
} from '../../app/module/release/lib/build_log_tailer.ts';

describe('发布构建日志增量尾随与阶段进度映射', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('增量读取新增字节、去除 ANSI、跨 poll 拼接不完整行并在 flush 时吐出残余', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-build-log-'));
    dirs.push(dir);
    const logPath = path.join(dir, 'build.log');
    fs.writeFileSync(logPath, 'first line\n\x1b[32mweb build: Done\x1b[39m\npartial-');
    const chunks: string[][] = [];
    const tailer = createBuildLogTailer(logPath, (lines) => chunks.push(lines));
    tailer.poll();
    expect(chunks).toEqual([['first line', 'web build: Done']]);
    fs.appendFileSync(logPath, 'rest\n[release-build] [4/6] 预装纯生产依赖\n');
    tailer.poll();
    expect(chunks[1]).toEqual(['partial-rest', '[release-build] [4/6] 预装纯生产依赖']);
    fs.appendFileSync(logPath, 'no-newline-tail');
    tailer.flush();
    expect(chunks[2]).toEqual(['no-newline-tail']);
    expect(stripAnsiEscape('\x1b[1;33m注意\x1b[0m')).toBe('注意');
  });

  test('阶段标记映射为单调递增进度且不超过 52', () => {
    let progress = 5;
    const seen: number[] = [];
    for (const line of [
      'plain log',
      '[release-build] [1/6] 类型检查',
      '[release-build] [2/6] 构建前后端产物',
      '[release-build] [6/6] 生成清单元数据并压缩 tar.gz',
      '[release-build] [9/9] 超出阶段数上限',
    ]) {
      const mapped = buildStageProgress(line, progress);
      if (mapped !== null) {
        progress = mapped;
        seen.push(mapped);
      }
    }
    expect(buildStageProgress('plain log', 5)).toBeNull();
    expect(seen.every((value, index) => index === 0 || value > seen[index - 1])).toBe(true);
    expect(progress).toBe(52);
  });
});
