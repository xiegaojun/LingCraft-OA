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
import { DashboardService, type DashboardOption } from '../../dashboard/service/DashboardService.ts';
import { FormService } from '../../form/service/FormService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ViewService, type ViewOption } from '../../view/service/ViewService.ts';
import type { ButtonItem } from '../../button/model/SysButton.ts';
import { MenuService, type MenuButtonConfigItem, type MenuItem } from '../service/MenuService.ts';

/** 应用管理候选项：表单、视图与看板列表（新建表单/视图/看板类菜单时选择目标） */
export interface MenuOptions {
  forms: Array<{ id: number; name: string }>;
  views: ViewOption[];
  dashboards: DashboardOption[];
}

/**
 * 菜单接口（/api 前缀，统一响应 { code, message, data }）。
 * - `/api/menus/mine` 仅需登录，按当前用户菜单权限过滤；
 * - 其余读接口需「应用管理」菜单权限（app-manage）；
 * - 写接口（新建/编辑/删除）另需对应固定按钮权限 menu:<menuId>:add|edit|delete；内置超管 admin 绕过。
 */
@HTTPController({ path: '/api/menus' })
export class MenuController {
  @Inject()
  private readonly menuService: MenuService;

  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly viewService: ViewService;

  @Inject()
  private readonly dashboardService: DashboardService;

  /**
   * 菜单管理列表（统一分页形状 `{ list, total, page, pageSize }`，按排序值升序）：
   * `?page=&pageSize=&keyword=`；未传分页参数按默认分页（page=1，pageSize=20）返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<MenuItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    return success(await this.menuService.listMenus(parseListQuery({ page, pageSize, keyword })));
  }

  /** 当前用户可见的菜单（桌面图标数据源；仅需登录，按菜单权限过滤；按排序值升序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/mine' })
  async mine(@HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuItem[]>> {
    return success(await this.menuService.listVisibleMenus(ctx.currentUser!));
  }

  /** 应用管理候选项：未删除的表单、视图与看板列表（无需表单设计/视图设计/看板设计权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    const forms = await this.formService.listAllForms();
    const views = await this.viewService.listViewOptions();
    const dashboards = await this.dashboardService.listDashboardOptions();
    return success({
      forms: forms.map((form) => ({ id: form.id, name: form.name })),
      views,
      dashboards,
    });
  }

  /** 按钮目录（菜单按钮配置弹窗多选候选项）：全部按钮定义（排除 v1 遗留默认按钮） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/button-catalog' })
  async buttonCatalog(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ buttons: ButtonItem[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    return success({ buttons: await this.menuService.listButtonCatalog() });
  }

  /** 菜单按钮配置列表（按排序值升序；菜单不存在 404） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/button-configs' })
  async buttonConfigs(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ configs: MenuButtonConfigItem[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    return success({ configs: await this.menuService.listMenuButtonConfigs(id) });
  }

  /** 新建菜单（支持外链、表单、视图与看板内容类型；需应用管理新增按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'app-manage', 'add');
    return success(await this.menuService.createMenu(body));
  }

  /** 编辑菜单（需应用管理编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<MenuItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'app-manage', 'edit');
    return success(await this.menuService.updateMenu(id, body));
  }

  /** 批量删除菜单（整批原子；需应用管理删除按钮权限；内置菜单不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'app-manage', 'delete');
    await this.menuService.batchDeleteMenus(body);
    return success(null);
  }

  /** 删除菜单（需应用管理删除按钮权限；内置菜单不可删除；同时清理其按钮与角色授权关系） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'app-manage', 'delete');
    await this.menuService.deleteMenu(id);
    return success(null);
  }
}
