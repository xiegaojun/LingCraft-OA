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
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { FormRecordService, type FormRecordItem, type FormRecordPage } from '../service/FormRecordService.ts';
import { FormService, type FormItem } from '../service/FormService.ts';

/**
 * 表单接口（/api 前缀，统一响应 { code, message, data }）：
 * - 表单定义 CRUD（保存即建表）需「表单设计」菜单权限（form-design）；
 *   表单定义详情额外允许拥有指向该表单的表单类菜单权限（或数据源为该表单的视图类菜单权限）的用户读取；
 * - 业务记录 CRUD（分页/详情/新增/更新/软删）仅需登录；若请求头携带 X-Menu-Id（视图运行时行操作），
 *   则额外校验该菜单的菜单权限与对应按钮权限码 menu:<menuId>:add|edit|delete（无权限 403，admin 绕过）。
 */
@HTTPController({ path: '/api/forms' })
export class FormController {
  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly formRecordService: FormRecordService;

  @Inject()
  private readonly permissionService: PermissionService;

  /**
   * 业务记录写操作（新增/更新/删除）的按钮级权限校验：请求头未携带 X-Menu-Id 时跳过（保持仅需登录）；
   * 携带时要求当前用户拥有该菜单权限与对应按钮权限码（menu:<menuId>:add|edit|delete）。
   */
  private async assertRecordAction(ctx: Context, action: 'add' | 'edit' | 'delete'): Promise<void> {
    const raw = ctx.get('X-Menu-Id');
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (header === undefined || header.trim() === '') {
      return;
    }
    await this.permissionService.assertMenuButtonPermission(ctx.currentUser!, header.trim(), action);
  }

  /** 表单定义列表；`?keyword=` 按名称/表名搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    return success(await this.formService.listForms(keyword));
  }

  /** 表单定义详情（表单设计或拥有指向该表单的表单菜单权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FormItem>> {
    await this.permissionService.assertCanViewForm(ctx.currentUser!, id);
    return success(await this.formService.getForm(id));
  }

  /** 新增表单：校验并规范化字段元数据 → 落库 → 创建业务表 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FormItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    return success(await this.formService.createForm(body));
  }

  /** 编辑表单（名称/布局/字段属性） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    return success(await this.formService.updateForm(id, body));
  }

  /** 删除表单（仅软删元数据，不删除物理业务表） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    await this.formService.deleteForm(id);
    return success(null);
  }

  /** 业务记录分页列表（排除软删）；`?page=&pageSize=` */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/records' })
  async listRecords(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'page' }) page?: string,
    @HTTPQuery({ name: 'pageSize' }) pageSize?: string,
  ): Promise<ApiEnvelope<FormRecordPage>> {
    return success(await this.formRecordService.listRecords(id, { page, pageSize }));
  }

  /** 业务记录详情 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/records/:recordId' })
  async recordDetail(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    return success(await this.formRecordService.getRecord(id, recordId));
  }

  /** 新增业务记录（携带 X-Menu-Id 时校验 menu:<menuId>:add 按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/records' })
  async createRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    await this.assertRecordAction(ctx, 'add');
    const userId = Number(ctx.currentUser!.id);
    return success(await this.formRecordService.createRecord(id, body, userId));
  }

  /** 更新业务记录（携带 X-Menu-Id 时校验 menu:<menuId>:edit 按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id/records/:recordId' })
  async updateRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    await this.assertRecordAction(ctx, 'edit');
    const userId = Number(ctx.currentUser!.id);
    return success(await this.formRecordService.updateRecord(id, recordId, body, userId));
  }

  /** 软删业务记录（携带 X-Menu-Id 时校验 menu:<menuId>:delete 按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id/records/:recordId' })
  async deleteRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertRecordAction(ctx, 'delete');
    const userId = Number(ctx.currentUser!.id);
    await this.formRecordService.deleteRecord(id, recordId, userId);
    return success(null);
  }
}
