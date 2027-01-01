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
import { parseListQuery, type ListPage } from '../../../lib/list_query.ts';
import { requireEntryMenuIdHeader } from '../../../lib/request_meta.ts';
import { isSuperAdmin } from '../../auth/model/SysUser.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { FormRecordService, type FormRecordItem, type FormRecordPage } from '../service/FormRecordService.ts';
import { FormService, type FormItem } from '../service/FormService.ts';

/**
 * 表单接口（/api 前缀，统一响应 { code, message, data }）：
 * - 表单定义 CRUD（保存即建表）需「表单设计」菜单权限（form-design），写接口另需固定按钮权限
 *   （add / edit / delete）；表单定义详情额外允许拥有指向该表单的表单类菜单权限（或数据源为该表单的视图类菜单权限）的用户读取；
 * - 业务记录读接口（分页/详情）仅需登录；写接口（新增/更新/软删）必须携带 X-Menu-Id 指定操作入口菜单
 *   （缺失 403，非法 400，admin 绕过）：表单菜单入口（目标为该表单）需该菜单的菜单权限；
 *   视图菜单入口（视图数据源为该表单）还需对应按钮权限码 menu:<menuId>:add|edit|delete；其余入口 403。
 */
/** 草稿保存标记：`?draft=1` 或 `?draft=true` 为草稿，其余按正式保存（含必填校验）处理 */
function parseDraftFlag(raw: string | undefined): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const text = raw.trim().toLowerCase();
  return text === '1' || text === 'true';
}

@HTTPController({ path: '/api/forms' })
export class FormController {
  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly formRecordService: FormRecordService;

  @Inject()
  private readonly permissionService: PermissionService;

  /**
   * 业务记录写操作（新增/更新/删除）的入口菜单与按钮级权限校验：X-Menu-Id 必填（admin 绕过）。
   * 缺失请求头 403；非法 X-Menu-Id 400；菜单不存在 / 无菜单权限 / 入口与表单不匹配 / 缺少按钮权限均 403。
   */
  private async assertRecordAction(ctx: Context, formId: string, action: 'add' | 'edit' | 'delete'): Promise<void> {
    const header = requireEntryMenuIdHeader(ctx.get('X-Menu-Id'), isSuperAdmin(ctx.currentUser!), '执行该操作', '');
    if (header === null) {
      return;
    }
    await this.permissionService.assertRecordActionPermission(ctx.currentUser!, header, formId, action);
  }

  /**
   * 表单设计列表（统一分页形状 `{ list, total, page, pageSize }`，默认 createdAt 倒序）：
   * `?page=&pageSize=&keyword=&sortField=&sortOrder=`，keyword 按名称/表名搜索；排序字段白名单校验，非法字段/方向 400；
   * 未传分页参数按默认分页返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FormItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    return success(
      await this.formService.listForms(parseListQuery({ page, pageSize, keyword }), { sortField, sortOrder }),
    );
  }

  /** 表单候选项：未删除表单的 id 与名称（表单设计器关联目标用） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ forms: Array<{ id: number; name: string }> }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    return success({ forms: await this.formService.listFormOptions() });
  }

  /** 表单定义详情（表单设计或拥有指向该表单的表单菜单权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FormItem>> {
    await this.permissionService.assertCanViewForm(ctx.currentUser!, id);
    return success(await this.formService.getForm(id));
  }

  /** 新增表单（需表单设计新增按钮权限）：校验并规范化字段元数据 → 落库 → 创建业务表 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FormItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'form-design', 'add');
    return success(await this.formService.createForm(body));
  }

  /** 编辑表单（名称/布局/字段属性；需表单设计编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'form-design', 'edit');
    return success(await this.formService.updateForm(id, body));
  }

  /** 批量删除表单（整批原子软删；需表单设计删除按钮权限；不 DROP 业务表） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'form-design', 'delete');
    await this.formService.batchDeleteForms(body, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 删除表单（仅软删元数据，不删除物理业务表；需表单设计删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'form-design', 'delete');
    await this.formService.deleteForm(id, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 业务记录分页列表（排除软删）；`?page=&pageSize=`；受限用户仅返回本人创建记录 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/records' })
  async listRecords(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordPage>> {
    return success(await this.formRecordService.listRecords(id, { page, pageSize }, ctx.currentUser));
  }

  /** 业务记录详情（受限用户仅本人创建或流程参与人可读，否则 404「记录不存在」） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/records/:recordId' })
  async recordDetail(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    return success(await this.formRecordService.getRecord(id, recordId, ctx.currentUser));
  }

  /**
   * 新增业务记录（X-Menu-Id 必填：表单菜单入口需菜单权限，视图菜单入口还需 menu:<menuId>:add 按钮权限）；
   * `?draft=1` 为草稿保存：跳过必填校验，记录 flow_status 保持 none。
   */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/records' })
  async createRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
    @HTTPQuery({ name: 'draft' }) draft?: string,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    await this.assertRecordAction(ctx, id, 'add');
    const userId = Number(ctx.currentUser!.id);
    return success(await this.formRecordService.createRecord(id, body, userId, { draft: parseDraftFlag(draft) }));
  }

  /**
   * 更新业务记录（X-Menu-Id 必填：表单菜单入口需菜单权限，视图菜单入口还需 menu:<menuId>:edit 按钮权限）；
   * `?draft=1` 为草稿保存：跳过必填校验。
   */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id/records/:recordId' })
  async updateRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
    @HTTPQuery({ name: 'draft' }) draft?: string,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    await this.assertRecordAction(ctx, id, 'edit');
    const userId = Number(ctx.currentUser!.id);
    return success(
      await this.formRecordService.updateRecord(
        id,
        recordId,
        body,
        userId,
        { draft: parseDraftFlag(draft) },
        ctx.currentUser,
      ),
    );
  }

  /** 软删业务记录（X-Menu-Id 必填：表单菜单入口需菜单权限，视图菜单入口还需 menu:<menuId>:delete 按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id/records/:recordId' })
  async deleteRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertRecordAction(ctx, id, 'delete');
    const userId = Number(ctx.currentUser!.id);
    await this.formRecordService.deleteRecord(id, recordId, userId, ctx.currentUser);
    return success(null);
  }
}
