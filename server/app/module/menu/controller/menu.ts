import {
  HTTPBody,
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPParam,
  Inject,
  type Context,
} from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { FormService } from '../../form/service/FormService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ViewService, type ViewOption } from '../../view/service/ViewService.ts';
import { MenuService, type MenuItem } from '../service/MenuService.ts';

/** 应用管理候选项：表单与视图列表（新建表单/视图类菜单时选择目标） */
export interface MenuOptions {
  forms: Array<{ id: number; name: string }>;
  views: ViewOption[];
}

/**
 * 菜单接口（/api 前缀，统一响应 { code, message, data }）。
 * - 除 `/api/menus/mine`（仅需登录，按当前用户菜单权限过滤）外，
 *   均需登录且拥有「应用管理」菜单权限（app-manage）；内置超管 admin 绕过。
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

  /** 全部菜单（应用管理/菜单管理列表，按排序值升序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(@HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    return success(await this.menuService.listAllMenus());
  }

  /** 当前用户可见的菜单（桌面图标数据源；仅需登录，按菜单权限过滤；按排序值升序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/mine' })
  async mine(@HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuItem[]>> {
    return success(await this.menuService.listVisibleMenus(ctx.currentUser!));
  }

  /** 应用管理候选项：未删除的表单与视图列表（无需表单设计/视图设计权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    const forms = await this.formService.listForms();
    const views = await this.viewService.listViewOptions();
    return success({
      forms: forms.map((form) => ({ id: form.id, name: form.name })),
      views,
    });
  }

  /** 新建菜单（支持外链、表单与视图内容类型） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<MenuItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    return success(await this.menuService.createMenu(body));
  }

  /** 编辑菜单 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<MenuItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    return success(await this.menuService.updateMenu(id, body));
  }

  /** 删除菜单（内置菜单不可删除；同时清理其按钮与角色授权关系） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    await this.menuService.deleteMenu(id);
    return success(null);
  }
}
