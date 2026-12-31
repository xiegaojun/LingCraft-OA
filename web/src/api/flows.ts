import { request } from './http';
import type {
  BoundFlowOption,
  FlowBindingItem,
  FlowCcItem,
  FlowDesignerOptions,
  FlowDetail,
  FlowDoneItem,
  FlowDraftItem,
  FlowInstanceItem,
  FlowItem,
  FlowPayload,
  FlowStartedItem,
  FlowTodoItem,
  ListPage,
  ListQuery,
} from '@/types/api';

/** 表单设置「绑定流程」候选项：全部未删除流程及归属（需表单设计菜单权限） */
export async function fetchFormFlowBindings(formId: number): Promise<FlowBindingItem[]> {
  const data = await request<{ flows: FlowBindingItem[] }>({
    url: '/flows/bindings',
    method: 'GET',
    params: { formId },
  });
  return data.flows;
}

/** 保存表单绑定的流程（勾选已有流程 / 解绑；flow_def.formId 为唯一归属） */
export async function updateFormFlowBindings(formId: number, flowIds: number[]): Promise<FlowBindingItem[]> {
  const data = await request<{ flows: FlowBindingItem[] }>({
    url: '/flows/bindings',
    method: 'PUT',
    data: { formId, flowIds },
  });
  return data.flows;
}

/**
 * 按业务记录读取流程进度与审批历史（审批记录业务组件用；仅需登录，无实例返回 null）：
 * 按记录 flow_instance_id 定位实例，缺失时回退该记录最新实例。
 */
export async function fetchRecordFlowDetail(formId: number, recordId: number): Promise<FlowDetail | null> {
  const data = await request<{ detail: FlowDetail | null }>({
    url: `/flows/records/${formId}/${recordId}/detail`,
    method: 'GET',
  });
  return data.detail;
}

export interface FlowQuery extends ListQuery {
  /** 数据源（绑定表单）筛选 */
  formId?: number;
}

/** 流程设计列表（统一分页形状，需 flow-design 菜单权限）；keyword 按名称搜索，formId 按绑定表单筛选 */
export function fetchFlows(query: FlowQuery = {}): Promise<ListPage<FlowItem>> {
  return request<ListPage<FlowItem>>({
    url: '/flows',
    method: 'GET',
    params: query,
  });
}

/** 批量删除流程（整批原子软删：任一不可删则整批失败并返回具体原因） */
export function batchDeleteFlows(ids: number[]): Promise<null> {
  return request<null>({
    url: '/flows/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 流程定义详情 */
export function fetchFlow(id: number): Promise<FlowItem> {
  return request<FlowItem>({
    url: `/flows/${id}`,
    method: 'GET',
  });
}

/** 流程设计器候选项：未删除表单（含字段元数据）、启用用户与角色 */
export function fetchFlowDesignerOptions(): Promise<FlowDesignerOptions> {
  return request<FlowDesignerOptions>({
    url: '/flows/options',
    method: 'GET',
  });
}

/** 新建流程（保存即生效） */
export function createFlow(payload: FlowPayload): Promise<FlowItem> {
  return request<FlowItem>({
    url: '/flows',
    method: 'POST',
    data: payload,
  });
}

/** 编辑流程 */
export function updateFlow(id: number, payload: FlowPayload): Promise<FlowItem> {
  return request<FlowItem>({
    url: `/flows/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除流程（软删；运行中的实例使用发起时的定义快照） */
export function deleteFlow(id: number): Promise<null> {
  return request<null>({
    url: `/flows/${id}`,
    method: 'DELETE',
  });
}

/** 表单绑定的可用流程（仅需登录；表单运行时「提交审批」选择用） */
export async function fetchBoundFlows(formId: number): Promise<BoundFlowOption[]> {
  const data = await request<{ flows: BoundFlowOption[] }>({
    url: '/flows/bound',
    method: 'GET',
    params: { formId },
  });
  return data.flows;
}

/**
 * 提交审批：创建流程实例并回写记录 flow_status = pending、flow_instance_id。
 * 请求头 X-Menu-Id 为发起入口的表单菜单 id，后端校验按钮权限 menu:<menuId>:submit。
 * approverSelections 为发起人自选节点的选人结果：{ [nodeId]: userId[] }。
 */
export async function submitApproval(
  formId: number,
  recordId: number,
  options: {
    flowId?: number | null;
    menuId?: number | null;
    approverSelections?: Record<string, number[]> | null;
  } = {},
): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: '/flows/submit',
    method: 'POST',
    data: {
      formId,
      recordId,
      flowId: options.flowId ?? undefined,
      approverSelections: options.approverSelections ?? undefined,
    },
    headers: options.menuId ? { 'X-Menu-Id': String(options.menuId) } : undefined,
  });
  return data.instance;
}

/**
 * 工作台页签查询参数：统一分页（page 默认 1、pageSize 默认 10 可选 10/20/50/100）
 * + keyword（标题 / 流程名称 / 节点名称过滤）+ 列排序（sortField/sortOrder，默认 createdAt desc，ADR-0026）
 */
export type WorkbenchQuery = ListQuery & { sortField?: string; sortOrder?: 'asc' | 'desc' };

/** 工作台「我的待办」（统一分页形状） */
export function fetchTodoTasks(query: WorkbenchQuery = {}): Promise<ListPage<FlowTodoItem>> {
  return request<ListPage<FlowTodoItem>>({
    url: '/flow-center/todo',
    method: 'GET',
    params: query,
  });
}

/** 工作台「我的已办」（统一分页形状） */
export function fetchDoneTasks(query: WorkbenchQuery = {}): Promise<ListPage<FlowDoneItem>> {
  return request<ListPage<FlowDoneItem>>({
    url: '/flow-center/done',
    method: 'GET',
    params: query,
  });
}

/** 工作台「我发起的」（统一分页形状；每项带当前用户动作能力 capabilities，前端据此渲染撤回等按钮） */
export function fetchStartedInstances(query: WorkbenchQuery = {}): Promise<ListPage<FlowStartedItem>> {
  return request<ListPage<FlowStartedItem>>({
    url: '/flow-center/started',
    method: 'GET',
    params: query,
  });
}

/** 工作台「抄送我的」（统一分页形状） */
export function fetchCcRecords(query: WorkbenchQuery = {}): Promise<ListPage<FlowCcItem>> {
  return request<ListPage<FlowCcItem>>({
    url: '/flow-center/cc',
    method: 'GET',
    params: query,
  });
}

/** 工作台「草稿」页签：本人创建、表单绑定流程且 flow_status=none 的记录（统一分页形状；keyword 按标题/表单名过滤；支持列排序） */
export function fetchDrafts(query: WorkbenchQuery = {}): Promise<ListPage<FlowDraftItem>> {
  return request<ListPage<FlowDraftItem>>({
    url: '/flow-center/drafts',
    method: 'GET',
    params: query,
  });
}

/** 删除本人草稿（软删） */
export async function deleteDraft(formId: number, recordId: number): Promise<void> {
  await request<null>({
    url: `/flow-center/drafts/${formId}/${recordId}`,
    method: 'DELETE',
  });
}

/** 处理审批任务（同意；审批出线开启审批备注时携带 comment 审批备注；edgeId 为所点审批按钮对应的出线） */
export async function approveTask(taskId: number, comment?: string, edgeId?: string | null): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/tasks/${taskId}/approve`,
    method: 'POST',
    data: {
      comment: comment?.trim() ? comment.trim() : null,
      ...(edgeId ? { edgeId } : {}),
    },
  });
  return data.instance;
}

/** 转交审批任务：当前待办转给另一启用用户 */
export async function transferTask(
  taskId: number,
  options: { targetUserId: number; comment?: string },
): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/tasks/${taskId}/transfer`,
    method: 'POST',
    data: {
      targetUserId: options.targetUserId,
      comment: options.comment?.trim() ? options.comment.trim() : null,
    },
  });
  return data.instance;
}

/** 撤回审批（#107）：审批人撤回本人已通过的审批任务（仅通过类动作、下一节点尚无任何人处理时可用；不接收审批备注） */
export async function withdrawApproveTask(taskId: number): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/tasks/${taskId}/withdraw-approve`,
    method: 'POST',
    data: {},
  });
  return data.instance;
}

/** 撤回流程实例：仅发起人、审批中且当前停留节点尚无任何处理记录时可撤回 */
export async function withdrawInstance(instanceId: number, comment?: string): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/instances/${instanceId}/withdraw`,
    method: 'POST',
    data: { comment: comment?.trim() ? comment.trim() : null },
  });
  return data.instance;
}

/**
 * 撤回转交（#108）：被转交人尚未处理前，转交人收回转交任务（taskId 为被转交人的待办任务 id）；
 * 可选审批备注（弹窗可跳过，0–500 字）。
 */
export async function revokeTransferTask(taskId: number, comment?: string): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/tasks/${taskId}/transfer-revoke`,
    method: 'POST',
    data: { comment: comment?.trim() ? comment.trim() : null },
  });
  return data.instance;
}

/**
 * 退回转交人（#108）：被转交人尚未处理前，把转交任务退回给直接转交人（taskId 为被转交人的待办任务 id）；
 * 可选审批备注（弹窗可跳过，0–500 字）。
 */
export async function returnTransferTask(taskId: number, comment?: string): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/tasks/${taskId}/transfer-return`,
    method: 'POST',
    data: { comment: comment?.trim() ? comment.trim() : null },
  });
  return data.instance;
}
