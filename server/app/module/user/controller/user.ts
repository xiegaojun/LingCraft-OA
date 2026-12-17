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
 * 需登录且拥有「用户管理」菜单权限（user-manage）；内置超管 admin 绕过。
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

  /** 用户列表；`?keyword=` 按账号/姓名/手机/邮箱搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<UserItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    return success(await this.userService.listUsers(keyword));
  }

  /** 用户管理候选项：部门树 + 角色列表（无需组织架构/角色管理权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<UserOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    const [depts, roles] = await Promise.all([this.deptService.getDeptTree(), this.roleService.listRoleOptions()]);
    return success({ depts, roles });
  }

  /** 新增用户（可同时分配多个角色） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<UserItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    return success(await this.userService.createUser(body));
  }

  /** 编辑用户（含启用/停用、分配部门与角色） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<UserItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    return success(await this.userService.updateUser(id, body));
  }

  /** 重置密码 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/reset-password' })
  async resetPassword(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    await this.userService.resetPassword(id, body);
    return success(null);
  }

  /** 删除用户（内置超管 admin 不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'user-manage');
    await this.userService.deleteUser(id);
    return success(null);
  }
}
