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
import { parseFormIdFilter, parseListQuery, type ListPage } from '../../../lib/list_query.ts';
import { requireEntryMenuIdHeader } from '../../../lib/request_meta.ts';
import { isSuperAdmin } from '../../auth/model/SysUser.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  FlowDefService,
  type BoundFlowOption,
  type FlowBindingItem,
  type FlowDesignerOptions,
  type FlowItem,
} from '../service/FlowDefService.ts';
import { FlowEngineService, type FlowDetail, type FlowInstanceItem } from '../service/FlowEngineService.ts';

/**
 * 流程定义与提交审批接口（/api/flows）：
 * - 流程定义 CRUD 与设计器候选项需「流程设计」菜单权限（flow-design），写接口另需固定按钮权限
 *   （add / edit / delete）；
 * - 表单设置「绑定流程」读写需「表单设计」菜单权限（form-design），保存另需编辑按钮权限（edit）；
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

  /**
   * 流程设计列表（统一分页形状 `{ list, total, page, pageSize }`，默认 createdAt 倒序）：
   * `?page=&pageSize=&keyword=&formId=&sortField=&sortOrder=`，keyword 按名称搜索，formId 按绑定表单（数据源）筛选；
   * 排序字段白名单校验，非法字段/方向 400；未传分页参数按默认分页返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'formId' }) formId: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<FlowItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(
      await this.flowDefService.listFlows(parseListQuery({ page, pageSize, keyword }), parseFormIdFilter(formId), {
        sortField,
        sortOrder,
      }),
    );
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
    // 提交审批：X-Menu-Id 缺失时仅内置超管可绕过，普通用户 403
    const header = requireEntryMenuIdHeader(ctx.get('X-Menu-Id'), isSuperAdmin(user), '提交审批', '提交审批');
    if (header !== null) {
      await this.permissionService.assertMenuButtonPermission(user, header, 'submit');
    }
    return success(await this.flowEngineService.submitFlow(body, user));
  }

  /** 表单设置「绑定流程」候选项：全部未删除流程及归属（需表单设计菜单权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/bindings' })
  async bindings(
    @HTTPQuery({ name: 'formId' }) formId: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ flows: FlowBindingItem[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'form-design');
    return success({ flows: await this.flowDefService.listFlowsForBinding(formId) });
  }

  /** 保存表单绑定的流程（勾选已有流程 / 解绑；需表单设计编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/bindings' })
  async saveBindings(
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ flows: FlowBindingItem[] }>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'form-design', 'edit');
    const payload = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    return success({ flows: await this.flowDefService.setFormBoundFlows(payload?.formId, payload) });
  }

  /** 按业务记录读取流程进度与审批历史（审批记录业务组件/记录只读详情页用；仅需登录，无实例返回 detail: null） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/records/:formId/:recordId/detail' })
  async recordFlowDetail(
    @HTTPParam({ name: 'formId' }) formId: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ detail: FlowDetail | null }>> {
    return success({ detail: await this.flowEngineService.getRecordFlowDetail(formId, recordId, ctx.currentUser!) });
  }

  /** 流程定义详情 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowItem>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'flow-design');
    return success(await this.flowDefService.getFlow(id));
  }

  /** 新建流程（需流程设计新增按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<FlowItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'flow-design', 'add');
    return success(await this.flowDefService.createFlow(body));
  }

  /** 编辑流程（需流程设计编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FlowItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'flow-design', 'edit');
    return success(await this.flowDefService.updateFlow(id, body));
  }

  /** 批量删除流程（整批原子；需流程设计删除按钮权限；软删） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'flow-design', 'delete');
    await this.flowDefService.batchDeleteFlows(body, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 删除流程（软删；需流程设计删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'flow-design', 'delete');
    await this.flowDefService.deleteFlow(id, Number(ctx.currentUser!.id));
    return success(null);
  }
}
