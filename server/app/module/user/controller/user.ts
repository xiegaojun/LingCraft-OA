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
import { DeptService, type DeptTreeNode } from '../../dept/service/DeptService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { RoleService, type RoleOption } from '../../role/service/RoleService.ts';
import { UserService, type UserItem } from '../service/UserService.ts';

/** 用户管理候选项：部门树（分配部门）与角色列表（分配角色） */
export interface UserOptions {
  depts: DeptTreeNode[];
  roles: RoleOption[];
}

/**
 * 用户管理接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录且拥有「用户管理」菜单权限（user-manage）；写接口另需对应固定按钮权限
 * （add / edit / resetPassword / toggleStatus / delete），启用/停用按请求体是否含 status 字段校验
 * toggleStatus，其余编辑校验 edit；内置超管 admin 绕过。
 */
@HTTPController({ path: '/api/users' })
export class UserController {
  @Inject()
  private readonly userService: UserService;

  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly deptService: DeptService;

  @Inject()
  private readonly roleService: RoleService;

  /**
   * 用户管理列表（统一分页形状 `{ list, total, page, pageSize }`）：
   * `?page=&pageSize=&keyword=`，keyword 按账号/姓名/手机/邮箱/部门名称搜索；未传分页参数按默认分页返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<UserItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    return success(await this.userService.listUsers(parseListQuery({ page, pageSize, keyword })));
  }

  /** 用户管理候选项：部门树 + 角色列表（无需组织架构/角色管理权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<UserOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    const [depts, roles] = await Promise.all([this.deptService.getDeptTree(), this.roleService.listRoleOptions()]);
    return success({ depts, roles });
  }

  /** 新增用户（可同时分配多个角色；需用户管理新增按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<UserItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'user-manage', 'add');
    return success(await this.userService.createUser(body));
  }

  /**
   * 编辑用户（含启用/停用、分配部门与角色）：含 status 字段需启用停用按钮权限（toggleStatus），
   * 其余字段编辑需编辑按钮权限（edit）；同时提交时两者均需校验。
   */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<UserItem>> {
    const keys =
      body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body as Record<string, unknown>) : [];
    const hasStatus = keys.includes('status');
    const hasEditFields = keys.some((key) => key !== 'status');
    if (hasEditFields || !hasStatus) {
      await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'user-manage', 'edit');
    }
    if (hasStatus) {
      await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'user-manage', 'toggleStatus');
    }
    return success(await this.userService.updateUser(id, body));
  }

  /** 重置密码（需用户管理重置密码按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/reset-password' })
  async resetPassword(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'user-manage', 'resetPassword');
    await this.userService.resetPassword(id, body);
    return success(null);
  }

  /** 批量删除用户（整批原子；需用户管理删除按钮权限；内置超管 admin 不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'user-manage', 'delete');
    await this.userService.batchDeleteUsers(body);
    return success(null);
  }

  /** 删除用户（需用户管理删除按钮权限；内置超管 admin 不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'user-manage', 'delete');
    await this.userService.deleteUser(id);
    return success(null);
  }
}
