import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import MtimeDevelopmentEventSource from '../../server/scripts/egg-mtime-event-source.mjs';

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('egg-mtime-event-source（本地开发 watcher 事件源）', () => {
  test('读取旧 atime 文件只刷新 atime 不上报 change；真实写入与删除照常上报', async () => {
    const root = makeTempDir('lc-mtime-watch-');
    const configDir = path.join(root, 'config');
    fs.mkdirSync(configDir);
    const file = path.join(configDir, 'config.prod.ts');
    fs.writeFileSync(file, 'export default {};\n');
    const old = new Date(Date.now() - 5 * 24 * 3600 * 1000);
    fs.utimesSync(file, old, old);

    const source = new MtimeDevelopmentEventSource();
    const events = [];
    source.on('change', (info) => events.push(info));
    await source.ready();
    source.watch(configDir);
    await delay(150);

    // 模拟发布构建读取源码：只刷新 atime，文件内容/mtime/size 不变
    fs.readFileSync(file);
    await delay(500);
    expect(events.filter((e) => e.path === file)).toEqual([]);

    // 真实修改文件：mtime/size 变化 → 必须上报 change
    fs.writeFileSync(file, 'export default { changed: true };\n');
    await delay(500);
    expect(events.some((e) => e.path === file && e.event === 'change')).toBe(true);

    // 删除文件 → rename 必须上报
    events.length = 0;
    fs.unlinkSync(file);
    await delay(500);
    expect(events.some((e) => e.path === file && e.event === 'rename')).toBe(true);

    source.unwatch(configDir);
  });
});
