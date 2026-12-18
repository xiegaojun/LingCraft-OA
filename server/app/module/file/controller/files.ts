import { HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, Inject, type Context } from 'egg';
import { ApiError, success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { FileService, parseUploadSource, type FileItem } from '../service/FileService.ts';

/**
 * 文件接口（/api 前缀，统一响应 { code, message, data }）。
 * - `POST /api/files/upload`：multipart 上传（仅需登录），系统/业务来源自动按日期归档；
 *   file 来源（文件管理内上传）需要「文件管理」菜单权限并指定用户文件夹。
 * - 其余文件管理接口（树/列表/文件夹与文件操作/下载）均需要「文件管理」菜单权限（见后续切片）。
 */
@HTTPController({ path: '/api/files' })
export class FilesController {
  @Inject()
  private readonly fileService: FileService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 上传文件（multipart，字段 source=system|business|file，file 来源需 folderId；支持多文件） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/upload' })
  async upload(@HTTPContext() ctx: Context): Promise<ApiEnvelope<FileItem[]>> {
    const user = ctx.currentUser!;
    const body = (ctx.request.body ?? {}) as Record<string, unknown>;
    let source;
    try {
      source = parseUploadSource(body.source);
    } catch (error) {
      await ctx.cleanupRequestFiles();
      throw error;
    }
    if (source === 'file') {
      try {
        await this.permissionService.assertMenuCode(user, 'file-manage');
      } catch (error) {
        await ctx.cleanupRequestFiles();
        throw error;
      }
    }
    const files = (ctx.request.files ?? []).map((file) => ({
      filepath: file.filepath,
      filename: file.filename,
      mime: file.mime,
    }));
    try {
      const items = await this.fileService.uploadFiles(
        user,
        { source, folderId: body.folderId },
        files,
        ctx.app.config.fileStorage.dir,
      );
      return success(items);
    } catch (error) {
      await ctx.cleanupRequestFiles();
      if (error instanceof ApiError) {
        throw error;
      }
      throw error;
    }
  }
}
