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
import { FlowDefService, type BoundFlowOption, type FlowFormOption, type FlowItem } from '../service/FlowDefService.ts';

/**
 * 流程定义接口（/api/flows）：
 * - 流程定义 CRUD 与设计器候选项需「流程设计」菜单权限（flow-design）；
 * - `GET /api/flows/bound?formId=` 仅需登录：表单运行时「提交审批」读取表单绑定的流程列表。
 */
@HTTPController({ path: '/api/flows' })
export class FlowController {
  @Inject()
  private readonly flowDefService: FlowDefService;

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

  /** 设计器候选项：未删除表单列表 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ forms: FlowFormOption[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success({ forms: await this.flowDefService.listFormOptions() });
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
