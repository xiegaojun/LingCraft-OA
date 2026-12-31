import { request, requestBlob } from './http';
import type {
  FormRecordPage,
  ListPage,
  ListQuery,
  ViewFilter,
  ViewFormOption,
  ViewImportResult,
  ViewItem,
  ViewPayload,
  ViewRuntimeButtonItem,
  ViewStandardButtonOption,
} from '@/types/api';

export interface ViewQuery extends ListQuery {
  /** 数据源（绑定目标表单）筛选 */
  formId?: number;
}

/** 视图设计列表（统一分页形状，排除已软删）；keyword 按名称搜索，formId 按数据源表单筛选 */
export function fetchViews(query: ViewQuery = {}): Promise<ListPage<ViewItem>> {
  return request<ListPage<ViewItem>>({
    url: '/views',
    method: 'GET',
    params: query,
  });
}

/** 批量删除视图（整批原子软删：任一不可删则整批失败并返回具体原因） */
export function batchDeleteViews(ids: number[]): Promise<null> {
  return request<null>({
    url: '/views/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 视图定义详情（视图设计或拥有指向该视图的视图菜单权限） */
export function fetchView(id: number): Promise<ViewItem> {
  return request<ViewItem>({
    url: `/views/${id}`,
    method: 'GET',
  });
}

/** 视图设计器候选项：未删除表单及其字段元数据（需 view-design 菜单权限） */
export async function fetchViewOptions(): Promise<ViewFormOption[]> {
  const data = await request<{ forms: ViewFormOption[] }>({
    url: '/views/options',
    method: 'GET',
  });
  return data.forms;
}

/** 新建视图 */
export function createView(payload: ViewPayload): Promise<ViewItem> {
  return request<ViewItem>({
    url: '/views',
    method: 'POST',
    data: payload,
  });
}

/** 编辑视图 */
export function updateView(id: number, payload: Partial<ViewPayload>): Promise<ViewItem> {
  return request<ViewItem>({
    url: `/views/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除视图（软删） */
export function deleteView(id: number): Promise<null> {
  return request<null>({
    url: `/views/${id}`,
    method: 'DELETE',
  });
}

/** 视图运行时自定义按钮：绑定到视图或其视图菜单的可见自定义按钮（后端已按当前用户按钮权限过滤） */
export async function fetchViewRuntimeButtons(viewId: number, menuId?: number): Promise<ViewRuntimeButtonItem[]> {
  const params: Record<string, number> = {};
  if (menuId !== undefined && Number.isInteger(menuId) && menuId > 0) {
    params.menuId = menuId;
  }
  const data = await request<{ buttons: ViewRuntimeButtonItem[] }>({
    url: `/views/${viewId}/buttons`,
    method: 'GET',
    params,
  });
  return data.buttons;
}

/** 视图设计器固定标准按钮选项（需 view-design 菜单权限） */
export async function fetchViewButtonOptions(): Promise<ViewStandardButtonOption[]> {
  const data = await request<{ buttons: ViewStandardButtonOption[] }>({
    url: '/views/button-options',
    method: 'GET',
  });
  return data.buttons;
}

/** 导出视图当前筛选条件下的全部匹配行为 xlsx（需视图入口菜单的 export 按钮权限） */
export function exportView(id: number, options: { filters?: ViewFilter[]; menuId?: number } = {}): Promise<Blob> {
  const params: Record<string, string> = {};
  if (options.filters && options.filters.length > 0) {
    params.filters = JSON.stringify(options.filters);
  }
  const headers: Record<string, string> = {};
  if (options.menuId !== undefined && Number.isInteger(options.menuId) && options.menuId > 0) {
    headers['X-Menu-Id'] = String(options.menuId);
  }
  return requestBlob({
    url: `/views/${id}/export`,
    method: 'GET',
    params,
    headers,
  });
}

/** 导入 xlsx：仅单表单视图可用；全量校验存在错误则整体不写入（需视图入口菜单的 import 按钮权限） */
export function importView(id: number, file: File, options: { menuId?: number } = {}): Promise<ViewImportResult> {
  const data = new FormData();
  data.append('file', file);
  const headers: Record<string, string> = {};
  if (options.menuId !== undefined && Number.isInteger(options.menuId) && options.menuId > 0) {
    headers['X-Menu-Id'] = String(options.menuId);
  }
  return request<ViewImportResult>({
    url: `/views/${id}/import`,
    method: 'POST',
    data,
    headers,
  });
}

/** 视图数据查询：分页 + 结构化筛选（多条件 AND）+ 列排序（sortField/sortOrder，缺省 createdAt desc）；filters 以 JSON 查询串传给后端 */
export function fetchViewData(
  id: number,
  query: {
    page?: number;
    pageSize?: number;
    filters?: ViewFilter[];
    sortField?: string;
    sortOrder?: 'asc' | 'desc';
  } = {},
): Promise<FormRecordPage> {
  const params: Record<string, string | number> = {};
  if (query.page !== undefined) params.page = query.page;
  if (query.pageSize !== undefined) params.pageSize = query.pageSize;
  if (query.filters && query.filters.length > 0) params.filters = JSON.stringify(query.filters);
  if (query.sortField !== undefined && query.sortField !== '') params.sortField = query.sortField;
  if (query.sortOrder !== undefined) params.sortOrder = query.sortOrder;
  return request<FormRecordPage>({
    url: `/views/${id}/data`,
    method: 'GET',
    params,
  });
}
