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
import type { FormRecordPage } from '../../form/service/FormRecordService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ViewService, type ViewFormOption, type ViewItem } from '../service/ViewService.ts';

/**
 * 视图接口（/api 前缀，统一响应 { code, message, data }）：
 * - 视图定义 CRUD 与设计器候选项需「视图设计」菜单权限（view-design）；
 * - 视图定义详情额外允许拥有指向该视图的视图类菜单权限的用户读取（视图运行时按定义渲染）。
 */
@HTTPController({ path: '/api/views' })
export class ViewController {
  @Inject()
  private readonly viewService: ViewService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 视图定义列表；`?keyword=` 按名称搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ViewItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success(await this.viewService.listViews(keyword));
  }

  /** 视图设计器候选项：未删除表单及其字段元数据（配置列/搜索项用） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ forms: ViewFormOption[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success({ forms: await this.viewService.listFormOptions() });
  }

  /** 视图定义详情（视图设计或拥有指向该视图的视图菜单权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ViewItem>> {
    await this.permissionService.assertCanViewView(ctx.currentUser!, id);
    return success(await this.viewService.getView(id));
  }

  /**
   * 视图数据查询（分页 + 结构化筛选，多条件 AND）：
   * `?page=&pageSize=&filters=<JSON 数组 [{ field, operator, value }]>`；
   * 视图设计或拥有指向该视图的视图菜单权限可读（视图运行时列表页）。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/data' })
  async data(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'filters' }) filters: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordPage>> {
    await this.permissionService.assertCanViewView(ctx.currentUser!, id);
    return success(await this.viewService.queryViewData(id, { page, pageSize, filters }));
  }

  /** 新建视图 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ViewItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success(await this.viewService.createView(body));
  }

  /** 编辑视图 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ViewItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success(await this.viewService.updateView(id, body));
  }

  /** 删除视图（软删） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    await this.viewService.deleteView(id);
    return success(null);
  }
}
