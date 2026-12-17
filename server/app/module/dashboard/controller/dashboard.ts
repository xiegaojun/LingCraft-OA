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
import {
  DashboardService,
  type DashboardChartData,
  type DashboardDataResult,
  type DashboardFormOption,
  type DashboardItem,
} from '../service/DashboardService.ts';

/**
 * 看板接口（/api 前缀，统一响应 { code, message, data }）：
 * - 看板定义 CRUD、设计器候选项与图表预览需「看板设计」菜单权限（dashboard-design）；
 * - 看板定义详情与聚合数据额外允许拥有指向该看板的看板类菜单权限的用户读取（看板运行时渲染）。
 */
@HTTPController({ path: '/api/dashboards' })
export class DashboardController {
  @Inject()
  private readonly dashboardService: DashboardService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 看板定义列表；`?keyword=` 按名称搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DashboardItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'dashboard-design');
    return success(await this.dashboardService.listDashboards(keyword));
  }

  /** 看板设计器候选项：未删除表单及其字段元数据（配置图表数据源用） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ forms: DashboardFormOption[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'dashboard-design');
    return success({ forms: await this.dashboardService.listFormOptions() });
  }

  /** 图表数据预览：校验单个图表的数据源配置（维度/指标/筛选）并返回聚合结果（不落库） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/preview' })
  async preview(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<DashboardChartData>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'dashboard-design');
    return success(await this.dashboardService.previewChart(body));
  }

  /** 看板定义详情（看板设计或拥有指向该看板的看板菜单权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DashboardItem>> {
    await this.permissionService.assertCanViewDashboard(ctx.currentUser!, id);
    return success(await this.dashboardService.getDashboard(id));
  }

  /**
   * 看板聚合数据：按图表顺序返回每个图表的聚合结果（维度 + 指标 + 筛选，白名单 + 参数化 SQL）；
   * 看板设计或拥有指向该看板的看板菜单权限可读（看板运行时）。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/data' })
  async data(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DashboardDataResult>> {
    await this.permissionService.assertCanViewDashboard(ctx.currentUser!, id);
    return success(await this.dashboardService.queryDashboardData(id));
  }

  /** 新建看板 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<DashboardItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'dashboard-design');
    return success(await this.dashboardService.createDashboard(body));
  }

  /** 编辑看板 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DashboardItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'dashboard-design');
    return success(await this.dashboardService.updateDashboard(id, body));
  }

  /** 删除看板（软删） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'dashboard-design');
    await this.dashboardService.deleteDashboard(id);
    return success(null);
  }
}
