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
import { RoleService, type RoleGrantMenuNode, type RoleItem } from '../service/RoleService.ts';

/** 角色授权勾选所需的候选项：授权树（菜单 → 按钮配置）与 v1 兼容的全量菜单列表 */
export interface RoleGrantOptions {
  /** 授权树：菜单为父节点、按钮配置为子节点（含本地名称/类型/有效权限码） */
  tree: RoleGrantMenuNode[];
  /** v1 兼容字段：全部菜单（新页面使用 tree） */
  menus: MenuItem[];
}

/**
 * 角色管理接口（/api 前缀，统一响应 { code, message, data }）。
 * 读接口需「角色管理」菜单权限（role-manage）；写接口另需对应固定按钮权限（add / edit / delete）；
 * 内置超管 admin 绕过。
 */
@HTTPController({ path: '/api/roles' })
export class RoleController {
  @Inject()
  private readonly roleService: RoleService;

  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly menuService: MenuService;

  /**
   * 角色管理列表（统一分页形状，含菜单/按钮权限集合与被引用用户数）：
   * `?page=&pageSize=&keyword=&sortField=&sortOrder=`，keyword 按角色名称/备注搜索；
   * 列排序默认 createdAt 倒序（最新在前），白名单校验（非法字段/方向 400）；未传分页参数按默认分页返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<RoleItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'role-manage');
    return success(
      await this.roleService.listRoles({ ...parseListQuery({ page, pageSize, keyword }), sortField, sortOrder }),
    );
  }

  /** 角色授权候选项：授权树（菜单 → 按钮配置）+ v1 兼容全量菜单（静态路径优先于 /:id 匹配） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/grant-options' })
  async grantOptions(@HTTPContext() ctx: Context): Promise<ApiEnvelope<RoleGrantOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'role-manage');
    const [tree, menus] = await Promise.all([this.roleService.getGrantOptionsTree(), this.menuService.listAllMenus()]);
    return success({ tree, menus });
  }

  /** 角色详情 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<RoleItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'role-manage');
    return success(await this.roleService.getRole(id));
  }

  /** 新增角色（可同时保存菜单权限与按钮权限；需角色管理新增按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<RoleItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'role-manage', 'add');
    return success(await this.roleService.createRole(body));
  }

  /** 编辑角色（名称/备注，整体替换菜单权限与按钮权限集合；需角色管理编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<RoleItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'role-manage', 'edit');
    return success(await this.roleService.updateRole(id, body));
  }

  /** 批量删除角色（整批原子；需角色管理删除按钮权限；被用户引用的角色不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'role-manage', 'delete');
    await this.roleService.batchDeleteRoles(body, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 删除角色（需角色管理删除按钮权限；被用户引用时拒绝；否则清理菜单/按钮授权后删除） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'role-manage', 'delete');
    await this.roleService.deleteRole(id, Number(ctx.currentUser!.id));
    return success(null);
  }
}
