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
  DeptService,
  type AddDeptMembersResult,
  type BasicDeptTreeNode,
  type DeptItem,
  type DeptTreeNode,
  type DeptUserOption,
  type RemoveDeptMembersResult,
} from '../service/DeptService.ts';

/** 组织架构候选项：用户列表（设置部门负责人时选择） */
export interface DeptOptions {
  users: DeptUserOption[];
}

/**
 * 组织架构（部门）接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录且拥有「组织架构」菜单权限（org-manage）；写接口另需对应固定按钮权限
 * （add / edit / delete；部门成员批量添加/移除仅需固定按钮「用户」user，不再要求用户管理按钮权限）；
 * 内置超管 admin 绕过。
 */
@HTTPController({ path: '/api/depts' })
export class DeptController {
  @Inject()
  private readonly deptService: DeptService;

  @Inject()
  private readonly permissionService: PermissionService;

  /**
   * 部门树（根部门数组，子部门按排序值升序）；
   * `?basic=1` 返回轻量树（仅 id/name/parentId/sort/children），具备 org-manage 或 user-manage 菜单权限即可读取。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/tree' })
  async tree(
    @HTTPQuery({ name: 'basic' }) basic: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DeptTreeNode[] | BasicDeptTreeNode[]>> {
    if (basic === '1') {
      const allowed =
        (await this.permissionService.canAccessMenuCode(ctx.currentUser!, 'org-manage')) ||
        (await this.permissionService.canAccessMenuCode(ctx.currentUser!, 'user-manage'));
      if (!allowed) {
        await this.permissionService.assertMenuCode(ctx.currentUser!, 'org-manage');
      }
      return success(await this.deptService.getBasicDeptTree());
    }
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'org-manage');
    return success(await this.deptService.getDeptTree());
  }

  /** 组织架构候选项：用户列表（无需用户管理权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<DeptOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'org-manage');
    return success({ users: await this.deptService.listUserOptions() });
  }

  /** 新增部门（需组织架构新增按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<DeptItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'org-manage', 'add');
    return success(await this.deptService.createDept(body));
  }

  /** 编辑部门（含调整上级、排序、设置负责人/多负责人；需组织架构编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DeptItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'org-manage', 'edit');
    return success(await this.deptService.updateDept(id, body));
  }

  /** 拖拽移动部门（需组织架构编辑按钮权限）：调整上级（成为其子部门并排末尾）或同级排序（更新 sort），禁止移入自身或下级 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/move' })
  async move(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<DeptItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'org-manage', 'edit');
    return success(await this.deptService.moveDept(id, body));
  }

  /** 批量添加部门成员（只加成员关系不改已有主部门；需组织架构菜单 + 固定按钮「用户」，admin 绕过） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/members' })
  async addMembers(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<AddDeptMembersResult>> {
    await this.permissionService.assertDepartmentMembershipPermission(ctx.currentUser!);
    return success(await this.deptService.addDeptMembers(id, body));
  }

  /** 批量移除部门成员（只解除成员关系不删账号，必要时递补/清空主部门；需组织架构菜单 + 固定按钮「用户」） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/members/remove' })
  async removeMembers(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<RemoveDeptMembersResult>> {
    await this.permissionService.assertDepartmentMembershipPermission(ctx.currentUser!);
    return success(await this.deptService.removeDeptMembers(id, body));
  }

  /** 删除部门（需组织架构删除按钮权限；存在子部门或用户时拒绝） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'org-manage', 'delete');
    await this.deptService.deleteDept(id, Number(ctx.currentUser!.id));
    return success(null);
  }
}
