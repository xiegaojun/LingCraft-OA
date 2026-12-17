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
import { MenuService, type MenuItem } from '../../menu/service/MenuService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ButtonService, type ButtonItem } from '../service/ButtonService.ts';

/** 按钮管理候选项：全部菜单（按所属菜单筛选与选择所属菜单） */
export interface ButtonOptions {
  menus: MenuItem[];
}

/**
 * 按钮管理接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录且拥有「按钮管理」菜单权限（button-manage）；内置超管 admin 绕过。
 */
@HTTPController({ path: '/api/buttons' })
export class ButtonController {
  @Inject()
  private readonly buttonService: ButtonService;

  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly menuService: MenuService;

  /** 按钮列表；`?menuId=` 按所属菜单筛选 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'menuId' }) menuId: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ButtonItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    return success(await this.buttonService.listButtons(menuId));
  }

  /** 按钮管理候选项：全部菜单（无需应用管理权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<ButtonOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    return success({ menus: await this.menuService.listAllMenus() });
  }

  /** 新增按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ButtonItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    return success(await this.buttonService.createButton(body));
  }

  /** 编辑按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ButtonItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    return success(await this.buttonService.updateButton(id, body));
  }

  /** 删除按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    await this.buttonService.deleteButton(id);
    return success(null);
  }
}
