import { randomUUID } from 'node:crypto';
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
      (
        await uploadRequest(adminToken)
          .field('source', 'system')
          .attach('files', Buffer.from('sys'), 'sys.txt')
      ).body.data[0].folderId,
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
});
