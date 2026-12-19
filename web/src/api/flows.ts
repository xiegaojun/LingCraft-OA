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

/** 工作台页签查询参数：keyword 按当前页签过滤（记录标题 / 流程名称 / 节点名称） */
export interface WorkbenchQuery {
  keyword?: string;
}

function keywordParams(query: WorkbenchQuery): Record<string, string> | undefined {
  const keyword = query.keyword?.trim();
  return keyword ? { keyword } : undefined;
}

/** 工作台「我的待办」 */
export async function fetchTodoTasks(query: WorkbenchQuery = {}): Promise<FlowTodoItem[]> {
  const data = await request<{ list: FlowTodoItem[] }>({
    url: '/flow-center/todo',
    method: 'GET',
    params: keywordParams(query),
  });
  return data.list;
}

/** 工作台「我的已办」 */
export async function fetchDoneTasks(query: WorkbenchQuery = {}): Promise<FlowDoneItem[]> {
  const data = await request<{ list: FlowDoneItem[] }>({
    url: '/flow-center/done',
    method: 'GET',
    params: keywordParams(query),
  });
  return data.list;
}

/** 工作台「我发起的」 */
export async function fetchStartedInstances(query: WorkbenchQuery = {}): Promise<FlowInstanceItem[]> {
  const data = await request<{ list: FlowInstanceItem[] }>({
    url: '/flow-center/started',
    method: 'GET',
    params: keywordParams(query),
  });
  return data.list;
}

/** 工作台「抄送我的」 */
export async function fetchCcRecords(query: WorkbenchQuery = {}): Promise<FlowCcItem[]> {
  const data = await request<{ list: FlowCcItem[] }>({
    url: '/flow-center/cc',
    method: 'GET',
    params: keywordParams(query),
  });
  return data.list;
}

/** 工作台「草稿」页签：本人创建、表单绑定流程且 flow_status=none 的记录（统一分页形状；keyword 按标题/表单名过滤） */
export function fetchDrafts(query: ListQuery = {}): Promise<ListPage<FlowDraftItem>> {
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

/** 流程详情：业务记录（只读）+ 审批历史 + 进度 */
export function fetchFlowDetail(instanceId: number): Promise<FlowDetail> {
  return request<FlowDetail>({
    url: `/flow-center/instances/${instanceId}`,
    method: 'GET',
  });
}

/** 处理审批任务（同意，可填审批意见；edgeId 为所点审批按钮对应的出线） */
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

/** 驳回审批任务：targetNodeId 缺省退回上一审批节点；edgeId 为所点退回按钮对应的退回线 */
export async function rejectTask(
  taskId: number,
  options: { comment?: string; targetNodeId?: string | null; edgeId?: string | null } = {},
): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/tasks/${taskId}/reject`,
    method: 'POST',
    data: {
      comment: options.comment?.trim() ? options.comment.trim() : null,
      targetNodeId: options.targetNodeId ?? undefined,
      edgeId: options.edgeId ?? undefined,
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

/** 撤回流程实例：仅发起人可在实例审批中撤回 */
export async function withdrawInstance(instanceId: number, comment?: string): Promise<FlowInstanceItem> {
  const data = await request<{ instance: FlowInstanceItem }>({
    url: `/flow-center/instances/${instanceId}/withdraw`,
    method: 'POST',
    data: { comment: comment?.trim() ? comment.trim() : null },
  });
  return data.instance;
}
