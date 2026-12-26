import {
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPParam,
  HTTPQuery,
  Inject,
  type Context,
} from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { parseListQuery, type ListPage } from '../../../lib/list_query.ts';
import type { FormRecordItem } from '../../form/service/FormRecordService.ts';
import type { FormItem } from '../../form/service/FormService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  RecycleService,
  type RecycleFileItem,
  type RecyclePurgeResult,
  type RecycleRecordItem,
  type RecycleRestoreResult,
} from '../service/RecycleService.ts';

/**
 * 回收站接口（/api/recycle，票 #55；统一响应 { code, message, data }）：
 * - 内置应用「回收站」（菜单 code recycle-bin）读接口需回收站菜单权限；
 * - 写接口按固定按钮权限校验（admin 绕过）：恢复 menu:<menuId>:restore、彻底删除 menu:<menuId>:purge；
 * - 全部接口均按当前登录账号隔离（只列出/操作本人删除的记录与文件，admin 同样只看自己删除的）。
 * 数据页签（表单业务记录）：GET /records、GET /records/:formId/:recordId（票 #84：查看已删记录只读详情）、
 *   GET /forms/:formId（票 #98：查看用的表单定义，含已软删定义）、
 *   POST /records/:formId/:recordId/restore、DELETE /records/:formId/:recordId、
 *   POST /records/restore-all、POST /records/purge-all。
 * 文件页签（文件）：GET /files、POST /files/:id/restore、DELETE /files/:id、
 *   POST /files/restore-all、POST /files/purge-all。
 */
@HTTPController({ path: '/api/recycle' })
export class RecycleController {
  @Inject()
  private readonly recycleService: RecycleService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 数据页签分页列表（默认每页 10）：?page=&pageSize= */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/records' })
  async listRecords(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<RecycleRecordItem>>> {
    await this.assertMenu(ctx);
    const userId = Number(ctx.currentUser!.id);
    return success(await this.recycleService.listRecords(userId, parseListQuery({ page, pageSize })));
  }

  /**
   * 已删除记录详情（票 #84 数据页签「查看」只读详情）：
   * 需回收站菜单权限；仍按 deleted_by = 当前账号隔离（admin 不豁免），未删除/他人删除/不存在一律 404。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/records/:formId/:recordId' })
  async recordDetail(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    await this.assertMenu(ctx);
    return success(await this.recycleService.getDeletedRecord(formId, recordId, Number(ctx.currentUser!.id)));
  }

  /**
   * 已删记录「查看」用的表单定义（票 #98）：含已软删的表单定义（普通定义接口对软删定义 404、对无表单权限账号 403）。
   * 需回收站菜单权限；仍按 deleted_by = 当前账号隔离（该表单下无本人已删记录一律 404），读定义不需要按钮权限。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/forms/:formId' })
  async formDefinition(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormItem>> {
    await this.assertMenu(ctx);
    return success(await this.recycleService.getFormDefinition(formId, Number(ctx.currentUser!.id)));
  }

  /** 恢复单条业务记录（需恢复按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/records/:formId/:recordId/restore' })
  async restoreRecord(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'restore');
    await this.recycleService.restoreRecord(formId, recordId, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 彻底删除单条业务记录（物理 DELETE 业务表行；需彻底删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/records/:formId/:recordId' })
  async purgeRecord(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'purge');
    await this.recycleService.purgeRecord(formId, recordId, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 全部恢复当前账号删除的业务记录（需恢复按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/records/restore-all' })
  async restoreAllRecords(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecycleRestoreResult>> {
    await this.assertButton(ctx, 'restore');
    return success(await this.recycleService.restoreAllRecords(Number(ctx.currentUser!.id)));
  }

  /** 全部彻底删除当前账号删除的业务记录（需彻底删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/records/purge-all' })
  async purgeAllRecords(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecyclePurgeResult>> {
    await this.assertButton(ctx, 'purge');
    return success(await this.recycleService.purgeAllRecords(Number(ctx.currentUser!.id)));
  }

  /** 文件页签分页列表（默认每页 10）：?page=&pageSize= */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/files' })
  async listFiles(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<RecycleFileItem>>> {
    await this.assertMenu(ctx);
    const userId = Number(ctx.currentUser!.id);
    return success(await this.recycleService.listFiles(userId, parseListQuery({ page, pageSize })));
  }

  /** 恢复单个文件（原文件夹不存在则回到根目录；需恢复按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/files/:id/restore' })
  async restoreFile(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'restore');
    await this.recycleService.restoreFile(id, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 彻底删除单个文件（删除 sys_file 行与磁盘物理文件；需彻底删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/files/:id' })
  async purgeFile(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'purge');
    await this.recycleService.purgeFile(id, Number(ctx.currentUser!.id), ctx.app.config.fileStorage.dir);
    return success(null);
  }

  /** 全部恢复当前账号删除的文件（需恢复按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/files/restore-all' })
  async restoreAllFiles(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecycleRestoreResult>> {
    await this.assertButton(ctx, 'restore');
    return success(await this.recycleService.restoreAllFiles(Number(ctx.currentUser!.id)));
  }

  /** 全部彻底删除当前账号删除的文件（删除元数据行与磁盘物理文件；需彻底删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/files/purge-all' })
  async purgeAllFiles(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecyclePurgeResult>> {
    await this.assertButton(ctx, 'purge');
    return success(
      await this.recycleService.purgeAllFiles(Number(ctx.currentUser!.id), ctx.app.config.fileStorage.dir),
    );
  }

  private async assertMenu(ctx: Context): Promise<void> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'recycle-bin');
  }

  /** 回收站写操作：按内置应用固定按钮权限码校验（同时要求回收站菜单权限） */
  private async assertButton(ctx: Context, action: 'restore' | 'purge'): Promise<void> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'recycle-bin', action);
  }
}
