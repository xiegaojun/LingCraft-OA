import { HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, HTTPParam, Inject, type Context } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import type { DeptTreeNode } from '../../dept/service/DeptService.ts';
import {
  FormOptionService,
  type FormRelationRecordOption,
  type FormRoleOption,
  type FormUserOption,
  type FormUserTreeNode,
} from '../service/FormOptionService.ts';

/**
 * 表单业务组件运行时选项接口（/api 前缀，统一响应 { code, message, data }；仅需登录）：
 * - GET /api/form-options/users：启用用户候选项：扁平 users 列表 + 按部门分组的树形 userTree（用户选择/用户弹窗选择器）
 * - GET /api/form-options/depts：部门树候选项（部门选择/部门弹窗选择器）
 * - GET /api/form-options/roles：角色候选项（角色弹窗选择器）
 * - GET /api/form-options/records/:formId：目标表单的可选记录（关联表单组件）
 */
@HTTPController({ path: '/api/form-options' })
export class FormOptionController {
  @Inject()
  private readonly formOptionService: FormOptionService;

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/users' })
  async users(): Promise<ApiEnvelope<{ users: FormUserOption[]; userTree: FormUserTreeNode[] }>> {
    return success(await this.formOptionService.listUserOptionsBundle());
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/depts' })
  async depts(): Promise<ApiEnvelope<{ depts: DeptTreeNode[] }>> {
    return success({ depts: await this.formOptionService.getDeptTree() });
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/roles' })
  async roles(): Promise<ApiEnvelope<{ roles: FormRoleOption[] }>> {
    return success({ roles: await this.formOptionService.listRoles() });
  }

  /** 关联表单可选记录（受限用户仅本人创建记录） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/records/:formId' })
  async records(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ records: FormRelationRecordOption[] }>> {
    return success({ records: await this.formOptionService.listRelationRecords(formId, ctx.currentUser) });
  }
}
