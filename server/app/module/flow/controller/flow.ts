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
import { ApiError, success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { readMenuIdHeader } from '../../../lib/request_meta.ts';
import { isSuperAdmin } from '../../auth/model/SysUser.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  FlowDefService,
  type BoundFlowOption,
  type FlowDesignerOptions,
  type FlowItem,
} from '../service/FlowDefService.ts';
import { FlowEngineService, type FlowInstanceItem } from '../service/FlowEngineService.ts';

/**
 * 流程定义与提交审批接口（/api/flows）：
 * - 流程定义 CRUD 与设计器候选项需「流程设计」菜单权限（flow-design）；
 * - `GET /api/flows/bound?formId=` 仅需登录：表单运行时「提交审批」读取表单绑定的流程列表；
 * - `POST /api/flows/submit` 提交审批：请求头 X-Menu-Id 指定发起入口的表单菜单，校验按钮权限
 *   menu:<menuId>:submit（无权限 403，admin 绕过）。
 */
@HTTPController({ path: '/api/flows' })
export class FlowController {
  @Inject()
  private readonly flowDefService: FlowDefService;

  @Inject()
  private readonly flowEngineService: FlowEngineService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 流程定义列表；`?keyword=` 按名称搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FlowItem[]>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(await this.flowDefService.listFlows(keyword));
  }

  /** 设计器候选项：未删除表单（含字段元数据）、启用用户与角色 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowDesignerOptions>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(await this.flowDefService.listDesignerOptions());
  }

  /** 表单绑定的可用流程（表单运行时「提交审批」选择用，仅需登录） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/bound' })
  async bound(
    @HTTPQuery({ name: 'formId' }) formId: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ flows: BoundFlowOption[] }>> {
    // 仅需登录（与表单记录运行时读取规则一致）
    void ctx;
    return success({ flows: await this.flowDefService.listBoundFlows(formId) });
  }

  /** 提交审批：校验 X-Menu-Id 对应的 submit 按钮权限后创建流程实例并回写记录状态 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/submit' })
  async submit(
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    const user = ctx.currentUser!;
    const header = readMenuIdHeader(ctx.get('X-Menu-Id'));
    if (header === null) {
      // 提交审批必须携带 X-Menu-Id 以校验 menu:<menuId>:submit 按钮权限；admin 绕过
      if (!isSuperAdmin(user)) {
        throw new ApiError(403, '无权限提交审批（缺少 X-Menu-Id 请求头，无法校验提交审批按钮权限）');
      }
    } else {
      await this.permissionService.assertMenuButtonPermission(user, header, 'submit');
    }
    return success(await this.flowEngineService.submitFlow(body, user));
  }

  /** 流程定义详情 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(await this.flowDefService.getFlow(id));
  }

  /** 新建流程 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(await this.flowDefService.createFlow(body));
  }

  /** 编辑流程 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FlowItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(await this.flowDefService.updateFlow(id, body));
  }

  /** 删除流程（软删） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    await this.flowDefService.deleteFlow(id);
    return success(null);
  }
}
