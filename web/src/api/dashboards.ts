import { request } from './http';
import type {
  DashboardChartData,
  DashboardChartPreviewPayload,
  DashboardDataResult,
  DashboardFormOption,
  DashboardItem,
  DashboardPayload,
} from '@/types/api';

/** 看板定义列表（排除已软删），可选关键字按名称搜索 */
export function fetchDashboards(keyword?: string): Promise<DashboardItem[]> {
  const kw = keyword?.trim();
  return request<DashboardItem[]>({
    url: kw ? `/dashboards?keyword=${encodeURIComponent(kw)}` : '/dashboards',
    method: 'GET',
  });
}

/** 看板定义详情（看板设计或拥有指向该看板的看板菜单权限） */
export function fetchDashboard(id: number): Promise<DashboardItem> {
  return request<DashboardItem>({
    url: `/dashboards/${id}`,
    method: 'GET',
  });
}

/** 看板设计器候选项：未删除表单及其字段元数据（需 dashboard-design 菜单权限） */
export async function fetchDashboardOptions(): Promise<DashboardFormOption[]> {
  const data = await request<{ forms: DashboardFormOption[] }>({
    url: '/dashboards/options',
    method: 'GET',
  });
  return data.forms;
}

/** 新建看板 */
export function createDashboard(payload: DashboardPayload): Promise<DashboardItem> {
  return request<DashboardItem>({
    url: '/dashboards',
    method: 'POST',
    data: payload,
  });
}

/** 编辑看板 */
export function updateDashboard(id: number, payload: Partial<DashboardPayload>): Promise<DashboardItem> {
  return request<DashboardItem>({
    url: `/dashboards/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除看板（软删） */
export function deleteDashboard(id: number): Promise<null> {
  return request<null>({
    url: `/dashboards/${id}`,
    method: 'DELETE',
  });
}

/** 看板聚合数据：按图表顺序返回每个图表的聚合结果（看板运行时 / 设计器预览） */
export function fetchDashboardData(id: number): Promise<DashboardDataResult> {
  return request<DashboardDataResult>({
    url: `/dashboards/${id}/data`,
    method: 'GET',
  });
}

/** 图表数据预览：按当前配置（未保存）请求聚合结果（需 dashboard-design 菜单权限） */
export function previewDashboardChart(payload: DashboardChartPreviewPayload): Promise<DashboardChartData> {
  return request<DashboardChartData>({
    url: '/dashboards/preview',
    method: 'POST',
    data: payload,
  });
}
