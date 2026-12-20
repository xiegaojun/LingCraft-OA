import {
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPQuery,
  Inject,
  type Context,
} from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { parseListQuery, type ListPage } from '../../../lib/list_query.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ButtonService, type ButtonItem } from '../service/ButtonService.ts';

/**
 * 旧按钮目录接口（/api 前缀，统一响应 { code, message, data }）。
 * v3 起移除「按钮管理」应用与全局按钮目录管理接口：仅保留只读查询（旧按钮目录数据兼容），
 * 不再提供新增/编辑/删除/候选项接口；旧目录数据继续供表单/视图旧按钮配置解析与运行时使用。
 * - 旧目录分页列表：需「应用管理」菜单权限（app-manage，沿用原按钮管理只读查询用途）；内置超管 admin 绕过；
 * - 按钮目录：仅需登录（表单设计器选择按钮、运行时解析按钮定义用）。
 */
@HTTPController({ path: '/api/buttons' })
export class ButtonController {
  @Inject()
  private readonly buttonService: ButtonService;

  @Inject()
  private readonly permissionService: PermissionService;

  /**
   * 旧按钮目录列表（只读兼容，统一分页形状 `{ list, total, page, pageSize }`）：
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
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'app-manage');
    const query = parseListQuery({ page, pageSize, keyword });
    return success(await this.buttonService.listButtons(query, menuId));
  }

  /** 旧按钮目录（表单设计器选择按钮、运行时解析按钮定义用）：全部按钮定义（排除 v1 遗留默认按钮与内置应用专属按钮）；仅需登录 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/catalog' })
  async catalog(): Promise<ApiEnvelope<{ buttons: ButtonItem[] }>> {
    return success({ buttons: await this.buttonService.listCatalogButtons() });
  }
}
