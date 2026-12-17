import { HTTPController, HTTPMethod, HTTPMethodEnum, HTTPParam, Inject } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import type { DeptTreeNode } from '../../dept/service/DeptService.ts';
import {
  FormOptionService,
  type FormRelationRecordOption,
  type FormUserOption,
  type FormUserTreeNode,
} from '../service/FormOptionService.ts';

/**
 * 表单业务组件运行时选项接口（/api 前缀，统一响应 { code, message, data }；仅需登录）：
 * - GET /api/form-options/users：启用用户候选项：扁平 users 列表 + 按部门分组的树形 userTree（用户选择组件）
 * - GET /api/form-options/depts：部门树候选项（部门选择组件）
 * - GET /api/form-options/records/:formId：目标表单的可选记录（关联表单组件）
 */
@HTTPController({ path: '/api/form-options' })
export class FormOptionController {
  @Inject()
  private readonly formOptionService: FormOptionService;

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/users' })
  async users(): Promise<ApiEnvelope<{ users: FormUserOption[]; userTree: FormUserTreeNode[] }>> {
    return success({
      users: await this.formOptionService.listEnabledUsers(),
      userTree: await this.formOptionService.listUserTree(),
    });
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/depts' })
  async depts(): Promise<ApiEnvelope<{ depts: DeptTreeNode[] }>> {
    return success({ depts: await this.formOptionService.getDeptTree() });
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/records/:formId' })
  async records(
    @HTTPParam({ name: 'formId' }) formId: string,
  ): Promise<ApiEnvelope<{ records: FormRelationRecordOption[] }>> {
    return success({ records: await this.formOptionService.listRelationRecords(formId) });
  }
}
