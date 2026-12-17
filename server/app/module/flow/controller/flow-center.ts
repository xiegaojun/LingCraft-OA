import {
  HTTPBody,
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPParam,
  Inject,
  type Context,
} from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  FlowEngineService,
  type FlowCcItem,
  type FlowDetail,
  type FlowDoneItem,
  type FlowInstanceItem,
  type FlowTodoItem,
} from '../service/FlowEngineService.ts';

/**
 * 流程中心接口（/api/flow-center）：
 * - 全部接口需「流程中心」内置菜单权限（flow-center，系统菜单级权限）；
 * - 审批任务的处理权限按任务处理人校验（不校验按钮权限码），非处理人 403；
 * - 流程详情仅发起人、任务处理人（含已处理）、抄送人与超管可查看。
 */
@HTTPController({ path: '/api/flow-center' })
export class FlowCenterController {
  @Inject()
  private readonly flowEngineService: FlowEngineService;

  @Inject()
  private readonly permissionService: PermissionService;

  private async assertFlowCenter(ctx: Context): Promise<void> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-center');
  }

  /** 我的待办 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/todo' })
  async todo(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ list: FlowTodoItem[] }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.listTodo(ctx.currentUser!));
  }

  /** 我的已办 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/done' })
  async done(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ list: FlowDoneItem[] }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.listDone(ctx.currentUser!));
  }

  /** 我发起的 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/started' })
  async started(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ list: FlowInstanceItem[] }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.listStarted(ctx.currentUser!));
  }

  /** 抄送我的：抄送给当前用户的抄送记录 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/cc' })
  async cc(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ list: FlowCcItem[] }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.listCc(ctx.currentUser!));
  }

  /** 流程详情：业务记录（只读）+ 审批历史 + 进度 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/instances/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowDetail>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.getInstanceDetail(id, ctx.currentUser!));
  }

  /** 处理审批任务（同意，可填审批意见）：仅任务处理人可处理，已处理任务不可重复处理 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/tasks/:taskId/approve' })
  async approve(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.approveTask(taskId, body, ctx.currentUser!));
  }

  /** 驳回审批任务（可选 targetNodeId：退回线指向的更早节点或开始节点；省略则退回上一审批节点） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/tasks/:taskId/reject' })
  async reject(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.rejectTask(taskId, body, ctx.currentUser!));
  }

  /** 转交审批任务（targetUserId 必填）：仅任务处理人可转交，目标须为另一启用用户 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/tasks/:taskId/transfer' })
  async transfer(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.transferTask(taskId, body, ctx.currentUser!));
  }

  /** 撤回流程实例：仅发起人可在审批中撤回，实例与记录变为 withdrawn */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/instances/:id/withdraw' })
  async withdraw(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.withdrawFlow(id, body, ctx.currentUser!));
  }
}
