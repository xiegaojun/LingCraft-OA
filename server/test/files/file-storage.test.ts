import { randomUUID } from 'node:crypto';
import type { Stream } from 'node:stream';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';

interface FileItemBody {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  mime: string;
  folderId: number;
  folderName: string;
  folderPath: string[];
  source: string;
  uploaderId: number | null;
  uploaderName: string | null;
  createdAt: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function localDateParts(): [string, string, string] {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return [String(now.getFullYear()), pad(now.getMonth() + 1), pad(now.getDate())];
}

/** 直链响应按原始字节读取（superagent 默认会按响应头 charset 解码，会掩盖编码断言） */
function binaryParser(res: Stream, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe('文件域：上传、日期归档、本地磁盘存储与 UUID 直链（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  function uploadRequest(token?: string) {
    const req = app.httpRequest().post('/api/files/upload');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  test('未登录上传返回 401', async () => {
    const res = await app.httpRequest().post('/api/files/upload').attach('files', Buffer.from('hi'), 'a.txt');
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: 401, data: null });
  });

  test('上传 system 来源文件：仅需登录，生成 UUID key 与免登录直链，按「系统文件/YYYY/MM/DD」归档', async () => {
    const content = Buffer.from('system-upload-content');
    const res = await uploadRequest(adminToken)
      .field('source', 'system')
      .attach('files', content, { filename: '系统说明.txt', contentType: 'text/plain' });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const files = res.body.data as FileItemBody[];
    expect(files).toHaveLength(1);
    const [file] = files;
    const [year, month, day] = localDateParts();
    expect(file).toMatchObject({
      name: '系统说明.txt',
      size: content.length,
      mime: 'text/plain',
      source: 'system',
      folderName: day,
      folderPath: ['系统文件', year, month, day],
    });
    expect(file.key).toMatch(UUID_PATTERN);
    expect(file.url).toBe(`/files/${file.key}`);
    expect(typeof file.id).toBe('number');
    expect(file.folderId).toBeGreaterThan(0);
    expect(file.uploaderId).toBeGreaterThan(0);
    expect(file.uploaderName).toBe('超级管理员');
    expect(file.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    // 免登录直链可直接访问（浏览器/<img> 场景），内容与 MIME 正确
    const direct = await app.httpRequest().get(file.url);
    expect(direct.status).toBe(200);
    expect(direct.headers['content-type']).toContain('text/plain');
    expect(direct.text).toBe('system-upload-content');

    // 同一天再次上传复用同一个日期归档文件夹，且 key 互不相同（不可枚举）
    const second = await uploadRequest(adminToken)
      .field('source', 'system')
      .attach('files', Buffer.from('another'), { filename: '第二个.txt', contentType: 'text/plain' });
    expect(second.status).toBe(200);
    const secondFile = (second.body.data as FileItemBody[])[0];
    expect(secondFile.folderId).toBe(file.folderId);
    expect(secondFile.key).not.toBe(file.key);
    expect(secondFile.url).not.toBe(file.url);
  });

  test('多选上传：一次请求上传多个文件返回全部文件项', async () => {
    const res = await uploadRequest(adminToken)
      .field('source', 'business')
      .attach('files', Buffer.from('one'), { filename: 'one.txt', contentType: 'text/plain' })
      .attach('files', Buffer.from('two-two'), { filename: 'two.png', contentType: 'image/png' });

    expect(res.status).toBe(200);
    const files = res.body.data as FileItemBody[];
    expect(files).toHaveLength(2);
    expect(files.map((file) => file.name)).toEqual(['one.txt', 'two.png']);
    expect(files.map((file) => file.size)).toEqual([3, 7]);
    expect(files.map((file) => file.mime)).toEqual(['text/plain', 'image/png']);
    const [year, month, day] = localDateParts();
    for (const file of files) {
      expect(file.source).toBe('business');
      expect(file.folderPath).toEqual(['业务文件', year, month, day]);
      expect(file.key).toMatch(UUID_PATTERN);
    }
    expect(files[0].folderId).toBe(files[1].folderId);
    expect(files[0].folderId).not.toBe(
      (await uploadRequest(adminToken).field('source', 'system').attach('files', Buffer.from('sys'), 'sys.txt')).body
        .data[0].folderId,
    );
  });

  test('直链不可枚举：未知 UUID、非法 key 与非 /api 的 /files 列表均 404', async () => {
    const unknown = await app.httpRequest().get(`/files/${randomUUID()}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ code: 404, data: null });

    const invalid = await app.httpRequest().get('/files/not-a-uuid');
    expect(invalid.status).toBe(404);

    const list = await app.httpRequest().get('/files');
    expect(list.status).toBe(404);
  });

  test('上传未携带文件返回 400；非法 source 返回 400', async () => {
    const noFile = await uploadRequest(adminToken).field('source', 'system');
    expect(noFile.status).toBe(400);
    expect(noFile.body).toMatchObject({ code: 400, data: null });

    const badSource = await uploadRequest(adminToken)
      .field('source', 'unknown')
      .attach('files', Buffer.from('x'), 'x.txt');
    expect(badSource.status).toBe(400);
    expect(badSource.body.message).toContain('来源');
  });

  test('txt 直链按内容探测编码补 charset：UTF-8（无 BOM / 带 BOM）标 utf-8，GBK 回退 gbk，字节原样返回', async () => {
    // 存量老文件同样适用：探测发生在直链读取时，不依赖上传时转换
    const utf8 = Buffer.from('中文测试 utf-8 无 BOM', 'utf8');
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('中文测试 utf-8 带 BOM', 'utf8')]);
    // 「中文测试」的 GBK 字节（非合法 UTF-8，浏览器按 UTF-8 打开会乱码）
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);

    const cases: Array<{ name: string; content: Buffer; charset: string }> = [
      { name: 'utf8.txt', content: utf8, charset: 'utf-8' },
      { name: 'utf8-bom.txt', content: utf8Bom, charset: 'utf-8' },
      { name: 'gbk.txt', content: gbk, charset: 'gbk' },
    ];

    for (const item of cases) {
      const uploaded = await uploadRequest(adminToken)
        .field('source', 'system')
        .attach('files', item.content, { filename: item.name, contentType: 'text/plain' });
      expect(uploaded.status).toBe(200);
      const file = (uploaded.body.data as FileItemBody[])[0];

      const direct = await app.httpRequest().get(file.url).buffer(true).parse(binaryParser);
      expect(direct.status).toBe(200);
      expect(direct.headers['content-type']).toBe(`text/plain; charset=${item.charset}`);
      // 其余响应头语义不变：inline + nosniff
      expect(direct.headers['content-disposition']).toContain('inline');
      expect(direct.headers['x-content-type-options']).toBe('nosniff');
      // 只补响应头，不转码：直链字节与上传字节完全一致
      expect(Buffer.compare(direct.body as Buffer, item.content)).toBe(0);
    }
  });

  test('直链编码探测：超大文本按头部探测不误判、非文本类型不加 charset', async () => {
    // 头部探测窗口被截断时不得把合法 UTF-8 误判为 GBK
    const largeUtf8 = Buffer.from('中文测试\n'.repeat(40_000), 'utf8');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );

    const uploaded = await uploadRequest(adminToken)
      .field('source', 'system')
      .attach('files', largeUtf8, { filename: 'large.txt', contentType: 'text/plain' })
      .attach('files', png, { filename: 'pixel.png', contentType: 'image/png' });
    expect(uploaded.status).toBe(200);
    const [largeFile, pngFile] = uploaded.body.data as FileItemBody[];

    const largeDirect = await app.httpRequest().get(largeFile.url).buffer(true).parse(binaryParser);
    expect(largeDirect.status).toBe(200);
    expect(largeDirect.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(Buffer.compare(largeDirect.body as Buffer, largeUtf8)).toBe(0);

    // 非文本类型不动：仍是不带 charset 的原始 mime
    const pngDirect = await app.httpRequest().get(pngFile.url).buffer(true).parse(binaryParser);
    expect(pngDirect.status).toBe(200);
    expect(pngDirect.headers['content-type']).toBe('image/png');
  });

  test('直链编码探测：GBK 可解码校验——UTF-16 / 二进制 text/* 不误标 gbk，判不出则保持原响应头', async () => {
    // UTF-16LE（带 BOM）：GBK 解码器不报错但语义完全不对，不得误标 gbk
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文测试 utf-16', 'utf16le')]);
    // UTF-16BE（带 BOM）
    const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('中文测试', 'utf16le').swap16()]);
    // 二进制（非法 GBK 序列：0x81/0x82 后跟非法尾字节）+ NUL：判不出编码
    const binary = Buffer.from([0x00, 0x01, 0x02, 0x81, 0x30, 0x82, 0x31, 0x7f]);
    // 合法 GBK 仍标 gbk（回归）；超大 GBK 文本头部截断在双字节字符中间时仍标 gbk
    // （前置 1 个 ASCII 字节使 64KB 探测窗口恰好停在 GBK 首字节上）
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);
    const largeGbk = Buffer.concat([Buffer.from('A'), ...Array.from({ length: 40_000 }, () => gbk)]);

    const undecidable = [utf16, utf16be, binary];
    for (const [index, content] of undecidable.entries()) {
      const uploaded = await uploadRequest(adminToken)
        .field('source', 'system')
        .attach('files', content, { filename: `undecidable-${index}.txt`, contentType: 'text/plain' });
      expect(uploaded.status).toBe(200);
      const file = (uploaded.body.data as FileItemBody[])[0];

      const direct = await app.httpRequest().get(file.url).buffer(true).parse(binaryParser);
      expect(direct.status).toBe(200);
      // 判不出编码：不补 charset，保持原始 mime 与响应头语义
      expect(direct.headers['content-type']).toBe('text/plain');
      expect(direct.headers['content-disposition']).toContain('inline');
      expect(direct.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(direct.body as Buffer, content)).toBe(0);
    }

    const gbkUploaded = await uploadRequest(adminToken)
      .field('source', 'system')
      .attach('files', gbk, { filename: 'gbk-still.txt', contentType: 'text/plain' })
      .attach('files', largeGbk, { filename: 'gbk-large.txt', contentType: 'text/plain' });
    expect(gbkUploaded.status).toBe(200);
    const [gbkFile, largeGbkFile] = gbkUploaded.body.data as FileItemBody[];

    const gbkDirect = await app.httpRequest().get(gbkFile.url).buffer(true).parse(binaryParser);
    expect(gbkDirect.status).toBe(200);
    expect(gbkDirect.headers['content-type']).toBe('text/plain; charset=gbk');

    const largeGbkDirect = await app.httpRequest().get(largeGbkFile.url).buffer(true).parse(binaryParser);
    expect(largeGbkDirect.status).toBe(200);
    expect(largeGbkDirect.headers['content-type']).toBe('text/plain; charset=gbk');
    expect(Buffer.compare(largeGbkDirect.body as Buffer, largeGbk)).toBe(0);
  });
});
