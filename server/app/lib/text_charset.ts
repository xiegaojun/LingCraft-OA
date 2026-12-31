/**
 * 文本编码探测（文件直链响应头补 charset 用）：
 * 直链 `/files/<uuid>` 对 `text/*` 响应按文件内容探测编码，合法 UTF-8（含 BOM）标 `charset=utf-8`，
 * 非 UTF-8 且确认为可解码 GBK 文本时标 `charset=gbk`，避免中文 txt 在浏览器里按默认编码打开出现乱码；
 * 判不出编码（UTF-16 BOM、含 NUL 的二进制/无 BOM UTF-16、GBK 非法字节序列）时不补 charset，保持原响应头，
 * 避免把 UTF-16 或二进制 `text/*` 误标成 gbk。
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

/** 严格 GBK 可解码校验（非法字节序列返回 false）；Node 自带 ICU 的 gbk 解码器在 fatal 模式下拒绝非法尾字节 */
function isValidGbk(bytes: Buffer): boolean {
  try {
    new TextDecoder('gbk', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** UTF-16 LE/BE BOM：GBK 解码器对这类字节不报错但语义完全不对，判不出编码 */
function startsWithUtf16Bom(head: Buffer): boolean {
  return head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff));
}

/** 含 NUL 字节：无 BOM 的 UTF-16/UTF-32 文本或二进制内容，按 GBK 探测没有意义 */
function hasNullByte(head: Buffer): boolean {
  return head.includes(0);
}

/**
 * 头部被截断时去掉末尾孤立的 GBK 首字节（0x81-0xFE）：
 * 否则「恰好在双字节字符中间截断」会把可解码的 GBK 文本误判为非法。
 */
function trimIncompleteGbkTail(head: Buffer): Buffer {
  const last = head[head.length - 1];
  return last >= 0x81 && last <= 0xfe ? head.subarray(0, head.length - 1) : head;
}

/**
 * 按头部字节判定文本编码：
 * UTF-8 BOM 或严格合法 UTF-8 → utf-8；否则仅在确认为可解码 GBK 文本（无 UTF-16 BOM、无 NUL、无非法字节序列）时 → gbk；
 * 判不出编码时返回 null（调用方不补 charset，保持原响应头）。
 */
export function detectTextCharset(head: Buffer, truncated = false): TextCharset | null {
  if (startsWithUtf8Bom(head)) {
    return 'utf-8';
  }
  if (isValidUtf8(truncated ? trimIncompleteUtf8Tail(head) : head)) {
    return 'utf-8';
  }
  if (startsWithUtf16Bom(head) || hasNullByte(head)) {
    return null;
  }
  return isValidGbk(truncated ? trimIncompleteGbkTail(head) : head) ? 'gbk' : null;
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
 * 判不出编码时保持原 mime 不补 charset；非文本类型与已带 charset 的 mime 原样返回。
 */
export async function withTextCharset(mime: string, absPath: string): Promise<string> {
  if (!isTextMime(mime) || hasCharsetParam(mime)) {
    return mime;
  }
  const { head, truncated } = await readHead(absPath);
  const charset = detectTextCharset(head, truncated);
  return charset === null ? mime : `${mime}; charset=${charset}`;
}
