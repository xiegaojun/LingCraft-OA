import { request } from './http';
import type {
  FormRecordPage,
  ListPage,
  ListQuery,
  ViewFilter,
  ViewFormOption,
  ViewItem,
  ViewPayload,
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

/** 视图数据查询：分页 + 结构化筛选（多条件 AND）；filters 以 JSON 查询串传给后端 */
export function fetchViewData(
  id: number,
  query: { page?: number; pageSize?: number; filters?: ViewFilter[] } = {},
): Promise<FormRecordPage> {
  const params: Record<string, string | number> = {};
  if (query.page !== undefined) params.page = query.page;
  if (query.pageSize !== undefined) params.pageSize = query.pageSize;
  if (query.filters && query.filters.length > 0) params.filters = JSON.stringify(query.filters);
  return request<FormRecordPage>({
    url: `/views/${id}/data`,
    method: 'GET',
    params,
  });
}
