import fs from 'node:fs';

const ESC = String.fromCharCode(27);
const ANSI_ESCAPE_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

export function stripAnsiEscape(line: string): string {
  return line.replace(ANSI_ESCAPE_RE, '');
}

export interface BuildLogTailer {
  poll(): void;
  flush(): void;
}

/** 增量读取构建日志文件并按行回调（只读取新增字节；读取失败静默忽略，不影响构建） */
export function createBuildLogTailer(logPath: string, onLines: (lines: string[]) => void): BuildLogTailer {
  let offset = 0;
  let leftover = Buffer.alloc(0);
  const emit = (lines: string[]) => {
    if (lines.length === 0) return;
    try {
      onLines(lines);
    } catch {
      // 日志转发失败不影响构建
    }
  };
  const drain = (flushRemainder: boolean) => {
    try {
      const size = fs.statSync(logPath).size;
      if (size > offset) {
        const fd = fs.openSync(logPath, 'r');
        try {
          const buf = Buffer.alloc(size - offset);
          fs.readSync(fd, buf, 0, buf.length, offset);
          offset = size;
          leftover = leftover.length > 0 ? Buffer.concat([leftover, buf]) : buf;
        } finally {
          fs.closeSync(fd);
        }
      }
      let end = -1;
      for (let i = leftover.length - 1; i >= 0; i -= 1) {
        if (leftover[i] === 0x0a || leftover[i] === 0x0d) {
          end = i;
          break;
        }
      }
      const lines: string[] = [];
      if (end >= 0) {
        const text = leftover.subarray(0, end + 1).toString('utf8');
        leftover = leftover.subarray(end + 1);
        for (const raw of text.split(/\r\n|\r|\n/)) {
          const line = stripAnsiEscape(raw).trimEnd();
          if (line.trim()) lines.push(line);
        }
      }
      if (flushRemainder && leftover.length > 0) {
        const line = stripAnsiEscape(leftover.toString('utf8')).trimEnd();
        leftover = Buffer.alloc(0);
        if (line.trim()) lines.push(line);
      }
      emit(lines);
    } catch {
      // 读取构建日志失败不影响构建
    }
  };
  return { poll: () => drain(false), flush: () => drain(true) };
}

/** 解析打包器阶段标记 `[release-build] [i/n]` 并映射为 build 阶段进度（上限 52，构建完成后由上层推进到 55） */
export function buildStageProgress(line: string, current: number): number | null {
  const match = /^\[release-build\]\s+\[(\d+)\/(\d+)\]/.exec(line);
  if (!match) return null;
  const step = Number(match[1]);
  const total = Math.max(1, Number(match[2]));
  const mapped = Math.min(52, 5 + Math.round((Math.min(step, total) / total) * 47));
  return mapped > current ? mapped : null;
}
