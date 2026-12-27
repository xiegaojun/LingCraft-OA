/**
 * Egg 开发态 watcher 事件源（仅本地开发通过 config.local.ts 加载）。
 *
 * Windows NTFS 开启最后访问时间更新时，读取源码文件会刷新 atime，Node 的 fs.watch 会把这次
 * 元数据变化误报为 change 事件；egg 收到后会重载 app worker，直接杀掉正在执行的发布构建任务
 * （任务因此永久停在进度 5%）。这里在事件源层面过滤「仅 atime 变化」：只有文件 mtime/size
 * 真正变化、或发生创建/删除/重命名时才向上报告 change，其它行为与 egg 自带实现一致。
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

function signature(stat) {
  return { mtimeMs: stat.mtimeMs, size: stat.size };
}

export default class MtimeDevelopmentEventSource extends EventEmitter {
  #fileWatching = new Map();
  #known = new Map();

  async ready() {
    return true;
  }

  watch(file) {
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) return;
      if (stat.isDirectory()) this.#seedDirectory(file);
      else this.#known.set(file, signature(stat));
      let recursive = true;
      if (process.platform === 'linux' && process.version.startsWith('v18.')) recursive = false;
      const handler = fs.watch(file, { persistent: true, recursive }, (event, filename) => {
        let changePath = file;
        if (!stat.isFile() && filename) changePath = path.join(file, filename);
        this.#onFsWatchChange(event, changePath);
      });
      this.#fileWatching.set(file, handler);
    } catch (error) {
      this.emit('warn', '[@eggjs/watcher:MtimeDevelopmentEventSource] watch %o error: %s', file, error);
    }
  }

  unwatch(file) {
    if (!file) return;
    const handler = this.#fileWatching.get(file);
    if (!handler) return;
    handler.removeAllListeners();
    handler.close();
    this.#fileWatching.delete(file);
  }

  #seedDirectory(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      let st;
      try {
        st = fs.statSync(full, { throwIfNoEntry: false });
      } catch {
        continue;
      }
      if (!st) continue;
      this.#known.set(full, signature(st));
      if (entry.isDirectory()) this.#seedDirectory(full);
    }
  }

  #onFsWatchChange(event, file) {
    if (!file) {
      this.emit('warn', '[@eggjs/watcher:MtimeDevelopmentEventSource] event: %o', event);
      return;
    }
    let stat;
    try {
      stat = fs.statSync(file, { throwIfNoEntry: false });
    } catch {
      stat = undefined;
    }
    if (!stat) {
      this.#known.delete(file);
      this.emit('change', { path: file, event, stat: null, isDirectory: false });
      return;
    }
    const prev = this.#known.get(file);
    const next = signature(stat);
    if (event === 'change' && prev && prev.mtimeMs === next.mtimeMs && prev.size === next.size) {
      return;
    }
    this.#known.set(file, next);
    this.emit('change', { path: file, event, stat, isDirectory: stat.isDirectory() });
  }
}
