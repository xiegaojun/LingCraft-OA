import { createReadStream } from 'node:fs';
import { HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, HTTPParam, Inject, type Context } from 'egg';
import { withTextCharset } from '../../../lib/text_charset.ts';
import { FileService } from '../service/FileService.ts';

/**
 * 文件免登录直链（非 /api 前缀，不经 auth 中间件；ADR-0007）：
 * GET /files/<uuid> 直接返回文件内容（浏览器/<img> 可直接打开）。
 * 直链靠随机 UUID 不可枚举保护；未知 key、非法 key 与已软删文件一律 404。
 * text/* 响应按内容探测编码补 charset（UTF-8 / GBK），其余类型与响应头语义不变。
 */
@HTTPController({ path: '/files' })
export class PublicFilesController {
  @Inject()
  private readonly fileService: FileService;

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:key' })
  async open(@HTTPParam({ name: 'key' }) key: string, @HTTPContext() ctx: Context): Promise<void> {
    const { file, absPath } = await this.fileService.resolvePublicFile(key, ctx.app.config.fileStorage.dir);
    ctx.set('Content-Type', await withTextCharset(file.mime || 'application/octet-stream', absPath));
    ctx.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.body = createReadStream(absPath);
  }
}
