import { HTTPBody, HTTPController, HTTPMethod, HTTPMethodEnum, HTTPParam, Inject } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { DeptService, type DeptItem, type DeptTreeNode } from '../service/DeptService.ts';

/**
 * 组织架构（部门）接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录（auth 中间件校验 Bearer 令牌）；系统管理菜单级权限校验在 #6 接入。
 */
@HTTPController({ path: '/api/depts' })
export class DeptController {
  @Inject()
  private readonly deptService: DeptService;

  /** 部门树（根部门数组，子部门按排序值升序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/tree' })
  async tree(): Promise<ApiEnvelope<DeptTreeNode[]>> {
    return success(await this.deptService.getDeptTree());
  }

  /** 新增部门 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown): Promise<ApiEnvelope<DeptItem>> {
    return success(await this.deptService.createDept(body));
  }

  /** 编辑部门（含调整上级、排序、设置负责人） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(@HTTPParam({ name: 'id' }) id: string, @HTTPBody() body: unknown): Promise<ApiEnvelope<DeptItem>> {
    return success(await this.deptService.updateDept(id, body));
  }

  /** 删除部门（存在子部门或用户时拒绝） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string): Promise<ApiEnvelope<null>> {
    await this.deptService.deleteDept(id);
    return success(null);
  }
}
