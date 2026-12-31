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
  type RecycleBuiltinItem,
  type RecycleFileItem,
  type RecyclePurgeResult,
  type RecycleRecordItem,
  type RecycleRestoreResult,
} from '../service/RecycleService.ts';

/**
 * 回收站接口（/api/recycle，ADR-0019）：
 * - 读接口需「回收站」菜单权限（recycle-bin）；
 * - 写接口按内置应用固定按钮权限校验（admin 绕过）：
 *   业务数据恢复/彻底删除 menu:<menuId>:restoreBusiness｜purgeBusiness，
 *   内置应用数据（含文件）恢复/彻底删除 menu:<menuId>:restoreBuiltin｜purgeBuiltin；
 * - 业务数据（数据页签）按删除人隔离：只列出/操作本人删除的表单业务记录（admin 不豁免）；
 * - 内置应用数据（文件页签与内置应用页签）：所有可见者都能看到，拥有对应权限者可操作任意删除人的条目。
 * 数据页签（表单业务记录）：GET /records、GET /records/:formId/:recordId、GET /forms/:formId、
 *   POST /records/:formId/:recordId/restore、DELETE /records/:formId/:recordId、
 *   POST /records/restore-all、POST /records/purge-all。
 * 文件页签（文件）：GET /files、POST /files/:id/restore、DELETE /files/:id、
 *   POST /files/restore-all、POST /files/purge-all。
 * 内置应用页签（内置应用实体）：GET /builtin、POST /builtin/:type/:id/restore、DELETE /builtin/:type/:id、
 *   POST /builtin/restore-all、POST /builtin/purge-all。
 */
@HTTPController({ path: '/api/recycle' })
export class RecycleController {
  @Inject()
  private readonly recycleService: RecycleService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 数据页签分页列表（默认每页 10）：?page=&pageSize=&sortField=&sortOrder=（列排序，缺省 deletedAt 倒序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/records' })
  async listRecords(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<RecycleRecordItem>>> {
    await this.assertMenu(ctx);
    const userId = Number(ctx.currentUser!.id);
    return success(
      await this.recycleService.listRecords(userId, parseListQuery({ page, pageSize }), { sortField, sortOrder }),
    );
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

  /** 恢复单条业务记录（需恢复（业务数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/records/:formId/:recordId/restore' })
  async restoreRecord(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'restoreBusiness');
    await this.recycleService.restoreRecord(formId, recordId, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 彻底删除单条业务记录（物理 DELETE 业务表行；需彻底删除（业务数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/records/:formId/:recordId' })
  async purgeRecord(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'purgeBusiness');
    await this.recycleService.purgeRecord(formId, recordId, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 全部恢复当前账号删除的业务记录（需恢复（业务数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/records/restore-all' })
  async restoreAllRecords(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecycleRestoreResult>> {
    await this.assertButton(ctx, 'restoreBusiness');
    return success(await this.recycleService.restoreAllRecords(Number(ctx.currentUser!.id)));
  }

  /** 全部彻底删除当前账号删除的业务记录（需彻底删除（业务数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/records/purge-all' })
  async purgeAllRecords(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecyclePurgeResult>> {
    await this.assertButton(ctx, 'purgeBusiness');
    return success(await this.recycleService.purgeAllRecords(Number(ctx.currentUser!.id)));
  }

  /** 文件页签分页列表（默认每页 10）：?page=&pageSize=&sortField=&sortOrder=（列排序，缺省 deletedAt 倒序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/files' })
  async listFiles(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<RecycleFileItem>>> {
    await this.assertMenu(ctx);
    return success(await this.recycleService.listFiles(parseListQuery({ page, pageSize }), { sortField, sortOrder }));
  }

  /** 恢复单个文件（原文件夹不存在或已软删则回到根目录；需恢复（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/files/:id/restore' })
  async restoreFile(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'restoreBuiltin');
    await this.recycleService.restoreFile(id);
    return success(null);
  }

  /** 彻底删除单个文件（删除 sys_file 行与磁盘物理文件；需彻底删除（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/files/:id' })
  async purgeFile(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'purgeBuiltin');
    await this.recycleService.purgeFile(id, ctx.app.config.fileStorage.dir);
    return success(null);
  }

  /** 全部恢复全部已删除文件（需恢复（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/files/restore-all' })
  async restoreAllFiles(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecycleRestoreResult>> {
    await this.assertButton(ctx, 'restoreBuiltin');
    return success(await this.recycleService.restoreAllFiles());
  }

  /** 全部彻底删除全部已删除文件（删除元数据行与磁盘物理文件；需彻底删除（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/files/purge-all' })
  async purgeAllFiles(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecyclePurgeResult>> {
    await this.assertButton(ctx, 'purgeBuiltin');
    return success(await this.recycleService.purgeAllFiles(ctx.app.config.fileStorage.dir));
  }

  /** 内置应用页签分页列表（默认每页 10）：?page=&pageSize=&sortField=&sortOrder=（列排序，缺省 deletedAt 倒序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/builtin' })
  async listBuiltin(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<RecycleBuiltinItem>>> {
    await this.assertMenu(ctx);
    return success(await this.recycleService.listBuiltin(parseListQuery({ page, pageSize }), { sortField, sortOrder }));
  }

  /** 恢复单个内置应用实体（需恢复（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/builtin/:type/:id/restore' })
  async restoreBuiltin(
    @HTTPParam({ name: 'type' }) type: string,
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'restoreBuiltin');
    await this.recycleService.restoreBuiltin(type, id);
    return success(null);
  }

  /** 彻底删除单个内置应用实体（需彻底删除（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/builtin/:type/:id' })
  async purgeBuiltin(
    @HTTPParam({ name: 'type' }) type: string,
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertButton(ctx, 'purgeBuiltin');
    await this.recycleService.purgeBuiltin(type, id);
    return success(null);
  }

  /** 全部恢复全部内置应用数据（需恢复（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/builtin/restore-all' })
  async restoreAllBuiltin(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecycleRestoreResult>> {
    await this.assertButton(ctx, 'restoreBuiltin');
    return success(await this.recycleService.restoreAllBuiltin());
  }

  /** 全部彻底删除全部内置应用数据（需彻底删除（内置应用数据）按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/builtin/purge-all' })
  async purgeAllBuiltin(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RecyclePurgeResult>> {
    await this.assertButton(ctx, 'purgeBuiltin');
    return success(await this.recycleService.purgeAllBuiltin());
  }

  private async assertMenu(ctx: Context): Promise<void> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'recycle-bin');
  }

  /** 回收站写操作：按内置应用固定按钮权限码校验（同时要求回收站菜单权限） */
  private async assertButton(
    ctx: Context,
    action: 'restoreBusiness' | 'purgeBusiness' | 'restoreBuiltin' | 'purgeBuiltin',
  ): Promise<void> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'recycle-bin', action);
  }
}
