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
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { MenuService, type MenuItem } from '../service/MenuService.ts';

/**
 * 菜单接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录（auth 中间件校验 Bearer 令牌）。
 */
@HTTPController({ path: '/api/menus' })
export class MenuController {
  @Inject()
  private readonly menuService: MenuService;

  @Inject()
  private readonly permissionService: PermissionService;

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

  /** 新建菜单（本票仅支持外链内容类型） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown): Promise<ApiEnvelope<MenuItem>> {
    return success(await this.menuService.createMenu(body));
  }

  /** 编辑菜单 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(@HTTPParam({ name: 'id' }) id: string, @HTTPBody() body: unknown): Promise<ApiEnvelope<MenuItem>> {
    return success(await this.menuService.updateMenu(id, body));
  }

  /** 删除菜单（内置菜单不可删除；同时清理其按钮） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string): Promise<ApiEnvelope<null>> {
    await this.menuService.deleteMenu(id);
    return success(null);
  }
}
