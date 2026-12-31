import { createReadStream } from 'node:fs';
import {
  HTTPBody,
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPParam,
  HTTPQuery,
  Inject,
  type Context,
} from 'egg';
import { ApiError, success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { parseListQuery, type ListPage } from '../../../lib/list_query.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  FileService,
  parseUploadPurpose,
  parseUploadSource,
  type FileItem,
  type FolderItem,
  type FolderTreeNode,
} from '../service/FileService.ts';

/**
 * 文件接口（/api 前缀，统一响应 { code, message, data }）。
 * - `POST /api/files/upload`：multipart 上传（仅需登录），系统/业务来源自动按日期归档；
 *   file 来源（文件管理内上传）需要「文件管理」菜单权限与上传按钮权限（upload）并指定用户文件夹。
 * - 文件管理读接口（文件夹树/列表/下载）需要「文件管理」（file-manage）菜单权限；
 *   写接口另需对应固定按钮权限：新建文件夹 createFolder、重命名 rename、移动 move、删除 delete。
 */
@HTTPController({ path: '/api/files' })
export class FilesController {
  @Inject()
  private readonly fileService: FileService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 上传文件（multipart，字段 source=system|business|file，file 来源需 folderId；purpose=menu-icon 时仅接受 png/jpg/webp ≤2MB；支持多文件） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/upload' })
  async upload(@HTTPContext() ctx: Context): Promise<ApiEnvelope<FileItem[]>> {
    const user = ctx.currentUser!;
    const body = (ctx.request.body ?? {}) as Record<string, unknown>;
    let source;
    let purpose;
    try {
      source = parseUploadSource(body.source);
      purpose = parseUploadPurpose(body.purpose);
    } catch (error) {
      await ctx.cleanupRequestFiles();
      throw error;
    }
    if (source === 'file') {
      try {
        await this.permissionService.assertBuiltinAppButtonPermission(user, 'file-manage', 'upload');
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
        { source, folderId: body.folderId, purpose },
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

  /** 文件夹树（系统/业务归档根及日期层级 + 用户文件夹；归档只读） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/folders/tree' })
  async folderTree(@HTTPContext() ctx: Context): Promise<ApiEnvelope<FolderTreeNode[]>> {
    await this.assertAccess(ctx);
    return success(await this.fileService.listFolderTree());
  }

  /** 新建用户文件夹（需新建文件夹按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/folders' })
  async createFolder(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FolderItem>> {
    await this.assertButton(ctx, 'createFolder');
    return success(await this.fileService.createFolder(body));
  }

  /** 重命名用户文件夹（归档文件夹只读；需重命名按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/folders/:id' })
  async renameFolder(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FolderItem>> {
    await this.assertButton(ctx, 'rename');
    return success(await this.fileService.renameFolder(id, body));
  }

  /** 移动用户文件夹（需移动按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/folders/:id/move' })
  async moveFolder(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FolderItem>> {
    await this.assertButton(ctx, 'move');
    return success(await this.fileService.moveFolder(id, body));
  }

  /** 删除用户文件夹（需删除按钮权限；递归删除子文件夹并软删其中文件，逐个记为当前账号删除；归档文件夹只读） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/folders/:id' })
  async deleteFolder(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'delete');
    await this.fileService.deleteFolder(id, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 文件列表（统一分页形状 `{ list, total, page, pageSize }`）：?folderId=（文件夹 id，`root` 仅根目录文件：原文件夹被删除后恢复的文件）、?keyword=&page=&pageSize=&sortField=&sortOrder=（列排序，缺省 createdAt 倒序）或资源管理器旧参数 ?sort=name|date|size */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'folderId' }) folderId: string | undefined,
    @HTTPQuery({ name: 'sort' }) sort: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FileItem>>> {
    await this.assertAccess(ctx);
    return success(
      await this.fileService.listFiles(parseListQuery({ page, pageSize, keyword }), folderId, {
        sort,
        sortField,
        sortOrder,
      }),
    );
  }

  /** 跨文件夹全局搜索（统一分页形状，按文件名匹配当前可见文件并返回所在文件夹路径）：?keyword=&page=&pageSize=&sortField=&sortOrder=（或旧参数 sort=） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/search' })
  async search(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sort' }) sort: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FileItem>>> {
    await this.assertAccess(ctx);
    return success(
      await this.fileService.searchFiles(parseListQuery({ page, pageSize, keyword }), {
        sort,
        sortField,
        sortOrder,
      }),
    );
  }

  /** 重命名文件（需重命名按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async renameFile(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FileItem>> {
    await this.assertButton(ctx, 'rename');
    return success(await this.fileService.renameFile(id, body));
  }

  /** 移动文件到用户文件夹（需移动按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/move' })
  async moveFile(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FileItem>> {
    await this.assertButton(ctx, 'move');
    return success(await this.fileService.moveFile(id, body));
  }

  /** 软删文件（直链与列表随即失效；记录删除人与删除时间，可在回收站恢复或彻底删除；需删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async deleteFile(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'delete');
    await this.fileService.deleteFile(id, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 下载文件（附件响应，原始文件名按 RFC 5987 UTF-8 编码） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/download' })
  async downloadFile(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<void> {
    await this.assertAccess(ctx);
    const { file, absPath } = await this.fileService.resolveDownload(id, ctx.app.config.fileStorage.dir);
    ctx.set('Content-Type', file.mime || 'application/octet-stream');
    ctx.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.body = createReadStream(absPath);
  }

  private async assertAccess(ctx: Context): Promise<void> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'file-manage');
  }

  /** 文件管理写操作：按内置应用固定按钮权限码校验（同时要求菜单权限） */
  private async assertButton(
    ctx: Context,
    action: 'upload' | 'createFolder' | 'rename' | 'move' | 'delete',
  ): Promise<void> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'file-manage', action);
  }
}
