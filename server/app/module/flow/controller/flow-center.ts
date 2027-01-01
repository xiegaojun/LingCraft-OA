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
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  FlowEngineService,
  type FlowCcItem,
  type FlowDetail,
  type FlowDoneItem,
  type FlowDraftItem,
  type FlowInstanceItem,
  type FlowStartedItem,
  type FlowTodoItem,
} from '../service/FlowEngineService.ts';

/**
 * 工作台接口（/api/flow-center，内置菜单 code 仍为 flow-center）：
 * - 全部接口需「工作台」内置菜单权限（flow-center，系统菜单级权限）；
 * - 审批任务的处理权限按任务处理人校验（不校验按钮权限码），非处理人 403；
 * - 流程详情仅发起人、任务处理人（含已处理）、抄送人与超管可查看；
 * - 「我的待办/我的已办/我发起的/抄送我的/草稿」均支持统一分页 `?page=&pageSize=&keyword=&sortField=&sortOrder=`（默认 10 条，统一形状 `{ list, total, page, pageSize }`），keyword 按标题/流程名称/节点名称过滤（草稿按标题/表单名）；
 *   列排序（ADR-0026）：各页签按返回列白名单校验 sortField/sortOrder（方向仅小写 asc/desc），默认按创建时间倒序（最新在前），非法字段或方向 400；
 * - 「草稿」列出当前用户创建、所属表单绑定流程且 flow_status=none 的记录，仅本人草稿可删除。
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

  /** 我的待办（统一分页；keyword 按记录标题/流程名称/节点名称过滤；sortField/sortOrder 白名单列排序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/todo' })
  async todo(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FlowTodoItem>>> {
    await this.assertFlowCenter(ctx);
    return success(
      await this.flowEngineService.listTodo(ctx.currentUser!, {
        ...parseListQuery({ page, pageSize, keyword }),
        sortField,
        sortOrder,
      }),
    );
  }

  /** 我的已办（统一分页；keyword 按记录标题/流程名称/节点名称过滤；sortField/sortOrder 白名单列排序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/done' })
  async done(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FlowDoneItem>>> {
    await this.assertFlowCenter(ctx);
    return success(
      await this.flowEngineService.listDone(ctx.currentUser!, {
        ...parseListQuery({ page, pageSize, keyword }),
        sortField,
        sortOrder,
      }),
    );
  }

  /** 我发起的（统一分页；keyword 按记录标题/流程名称/当前节点名称过滤；每项含当前用户动作能力 capabilities；sortField/sortOrder 白名单列排序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/started' })
  async started(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FlowStartedItem>>> {
    await this.assertFlowCenter(ctx);
    return success(
      await this.flowEngineService.listStarted(ctx.currentUser!, {
        ...parseListQuery({ page, pageSize, keyword }),
        sortField,
        sortOrder,
      }),
    );
  }

  /** 抄送我的：抄送给当前用户的抄送记录（统一分页；keyword 按记录标题/流程名称/节点名称过滤；sortField/sortOrder 白名单列排序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/cc' })
  async cc(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FlowCcItem>>> {
    await this.assertFlowCenter(ctx);
    return success(
      await this.flowEngineService.listCc(ctx.currentUser!, {
        ...parseListQuery({ page, pageSize, keyword }),
        sortField,
        sortOrder,
      }),
    );
  }

  /**
   * 草稿页签：当前用户创建、所属表单绑定流程且 flow_status = none 的记录（统一分页形状）。
   * `?page=&pageSize=&keyword=&sortField=&sortOrder=`：keyword 按记录标题/表单名过滤；sortField/sortOrder 白名单列排序。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/drafts' })
  async drafts(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FlowDraftItem>>> {
    await this.assertFlowCenter(ctx);
    return success(
      await this.flowEngineService.listDrafts(ctx.currentUser!, {
        ...parseListQuery({ page, pageSize, keyword }),
        sortField,
        sortOrder,
      }),
    );
  }

  /** 删除本人草稿（软删；仅创建人本人且 flow_status = none 时可删） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/drafts/:formId/:recordId' })
  async deleteDraft(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    await this.assertFlowCenter(ctx);
    await this.flowEngineService.deleteDraft(formId, recordId, ctx.currentUser!);
    return success(null);
  }

  /** 流程详情：业务记录（只读）+ 审批历史 + 进度 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/instances/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowDetail>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.getInstanceDetail(id, ctx.currentUser!));
  }

  /** 处理审批任务（同意，可填审批备注）：仅任务处理人可处理，已处理任务不可重复处理 */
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

  /**
   * 撤回审批（#107 / #118 会签进行中）：审批人撤回本人已通过的审批任务（不接收审批备注）。
   * 会签节点尚未全部同意时本人在同一轮回到待处理（不新增轮次 / 待办、不改路由）；节点已通过且下一节点尚无任何人处理时，
   * 实例回到原审批节点并按快照重新生成该节点全部审批人的新一轮待办
   */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/tasks/:taskId/withdraw-approve' })
  async withdrawApprove(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.withdrawApproveTask(taskId, body, ctx.currentUser!));
  }

  /**
   * 撤回转交（#108）：被转交人尚未处理前，转交人收回转交任务（taskId 为被转交人的待办任务 id）；
   * 可选审批备注（comment，0–500 字，可跳过）；仅直接转交关系且任务仍待处理、实例审批中停留在该节点时可用。
   */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/tasks/:taskId/transfer-revoke' })
  async transferRevoke(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.revokeTransfer(taskId, body, ctx.currentUser!));
  }

  /**
   * 退回转交人（#108）：被转交人尚未处理前，把转交任务退回给直接转交人（taskId 为被转交人的待办任务 id）；
   * 可选审批备注（comment，0–500 字，可跳过）；仅直接转交关系且任务仍待处理、实例审批中停留在该节点时可用。
   */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/tasks/:taskId/transfer-return' })
  async transferReturn(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ instance: FlowInstanceItem }>> {
    await this.assertFlowCenter(ctx);
    return success(await this.flowEngineService.returnTransfer(taskId, body, ctx.currentUser!));
  }

  /** 撤回流程实例：仅发起人、审批中且当前停留节点尚无任何处理记录时可撤回，实例与记录变为 withdrawn */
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
