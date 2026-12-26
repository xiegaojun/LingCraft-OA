/**
 * 文本编码探测（文件直链响应头补 charset 用）：
 * 直链 `/files/<uuid>` 对 `text/*` 响应按文件内容探测编码，合法 UTF-8（含 BOM）标 `charset=utf-8`，
 * 否则回退 `charset=gbk`，避免中文 txt 在浏览器里按默认编码打开出现乱码。
 * 探测发生在读取时，因此对上传时就已存在的存量文件同样生效，不依赖上传时转换。
 */
import { open } from 'node:fs/promises';

/** 探测读取的头部字节数：足够覆盖绝大多数文本首屏，同时避免大文件全量读取 */
const SNIFF_BYTES = 64 * 1024;

export type TextCharset = 'utf-8' | 'gbk';

/** 是否为需要补 charset 的文本类型（仅 text/*；其余类型保持原样） */
export function isTextMime(mime: string): boolean {
  return mime.trim().toLowerCase().startsWith('text/');
}

/** mime 是否已自带 charset 参数（已带则不重复追加） */
function hasCharsetParam(mime: string): boolean {
  return /;\s*charset\s*=/i.test(mime);
}

function startsWithUtf8Bom(head: Buffer): boolean {
  return head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
}

/** 严格 UTF-8 合法性校验（非法字节序列返回 false） */
function isValidUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * 头部被截断时去掉末尾不完整的 UTF-8 多字节序列：
 * 否则「恰好在多字节字符中间截断」会把合法 UTF-8 误判为非法而回退 GBK。
 */
function trimIncompleteUtf8Tail(head: Buffer): Buffer {
  for (let back = 1; back <= 3 && back <= head.length; back++) {
    const byte = head[head.length - back];
    if ((byte & 0xc0) === 0x80) {
      // 续字节，继续向前找首字节
      continue;
    }
    if (byte < 0x80) {
      // ASCII 结尾，序列完整
      return head;
    }
    const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
    return back < needed ? head.subarray(0, head.length - back) : head;
  }
  return head;
}

/** 按头部字节判定文本编码：UTF-8 BOM 或严格合法 UTF-8 → utf-8，否则回退 gbk */
export function detectTextCharset(head: Buffer, truncated = false): TextCharset {
  if (startsWithUtf8Bom(head)) {
    return 'utf-8';
  }
  const sample = truncated ? trimIncompleteUtf8Tail(head) : head;
  return isValidUtf8(sample) ? 'utf-8' : 'gbk';
}

/** 读取文件头部字节（最多 SNIFF_BYTES），并标记是否被截断 */
async function readHead(absPath: string): Promise<{ head: Buffer; truncated: boolean }> {
  const handle = await open(absPath, 'r');
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
    const { size } = await handle.stat();
    return { head: buffer.subarray(0, bytesRead), truncated: size > bytesRead };
  } finally {
    await handle.close();
  }
}

/**
 * 直链 Content-Type 归一：text/* 且未自带 charset 时按文件内容探测并补 `charset=utf-8|gbk`；
 * 非文本类型与已带 charset 的 mime 原样返回。
 */
export async function withTextCharset(mime: string, absPath: string): Promise<string> {
  if (!isTextMime(mime) || hasCharsetParam(mime)) {
    return mime;
  }
  const { head, truncated } = await readHead(absPath);
  return `${mime}; charset=${detectTextCharset(head, truncated)}`;
}
