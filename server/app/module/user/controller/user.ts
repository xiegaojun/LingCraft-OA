import { HTTPBody, HTTPController, HTTPMethod, HTTPMethodEnum, HTTPParam, HTTPQuery, Inject } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { UserService, type UserItem } from '../service/UserService.ts';

/**
 * 用户管理接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录（auth 中间件校验 Bearer 令牌）；系统管理菜单级权限校验在 #6 接入。
 */
@HTTPController({ path: '/api/users' })
export class UserController {
  @Inject()
  private readonly userService: UserService;

  /** 用户列表；`?keyword=` 按账号/姓名/手机/邮箱搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(@HTTPQuery({ name: 'keyword' }) keyword?: string): Promise<ApiEnvelope<UserItem[]>> {
    return success(await this.userService.listUsers(keyword));
  }

  /** 新增用户 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown): Promise<ApiEnvelope<UserItem>> {
    return success(await this.userService.createUser(body));
  }

  /** 编辑用户（含启用/停用、分配部门） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(@HTTPParam({ name: 'id' }) id: string, @HTTPBody() body: unknown): Promise<ApiEnvelope<UserItem>> {
    return success(await this.userService.updateUser(id, body));
  }

  /** 重置密码 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/reset-password' })
  async resetPassword(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
  ): Promise<ApiEnvelope<null>> {
    await this.userService.resetPassword(id, body);
    return success(null);
  }

  /** 删除用户（内置超管 admin 不可删除） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string): Promise<ApiEnvelope<null>> {
    await this.userService.deleteUser(id);
    return success(null);
  }
}
