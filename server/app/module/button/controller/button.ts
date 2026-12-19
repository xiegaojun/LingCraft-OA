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

  /**
   * 按钮管理列表（统一分页形状 `{ list, total, page, pageSize }`）：
   * `?page=&pageSize=&keyword=&menuId=`，keyword 按按钮名称/权限码/所属菜单名称搜索，menuId 按所属菜单筛选；
   * 未传分页参数按默认分页返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'menuId' }) menuId: string | undefined,
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<ButtonItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    const query = parseListQuery({ page, pageSize, keyword });
    return success(await this.buttonService.listButtons(query, menuId));
  }

  /** 按钮目录（表单设计器选择按钮、运行时解析按钮定义用）：全部按钮定义（排除 v1 遗留默认按钮）；仅需登录 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/catalog' })
  async catalog(): Promise<ApiEnvelope<{ buttons: ButtonItem[] }>> {
    return success({ buttons: await this.buttonService.listCatalogButtons() });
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

  /** 批量删除按钮（整批原子：任一不可删则整批失败并返回具体原因；内置按钮不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    await this.buttonService.batchDeleteButtons(body);
    return success(null);
  }

  /** 删除按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'button-manage');
    await this.buttonService.deleteButton(id);
    return success(null);
  }
}
