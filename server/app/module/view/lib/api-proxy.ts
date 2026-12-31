import { ApiError } from '../../../lib/api_response.ts';
import {
  isFilterOperator,
  isListOperator,
  isValuelessOperator,
  type FilterOperator,
} from '../../../lib/condition_value.ts';
import {
  TABLE_SORT_FIELD_PARAM,
  TABLE_SORT_ORDER_PARAM,
  type TableSortOrder,
} from '../../../lib/table_sort.ts';
import { extractJsonPath } from './json-path.ts';
import { parseApiConfig, type ViewApiConfig, type ViewSearchItem } from './view-schema.ts';

/** 已校验并映射到上游查询参数名的搜索条件 */
export interface ApiSearchParam {
  param: string;
  operator: FilterOperator;
  value: unknown;
}

export interface ApiProxyRequest {
  page: number;
  pageSize: number;
  search: ApiSearchParam[];
  /** 列排序参数（固定参数名 sortField/sortOrder，原样透传给自定义 API，不校验字段是否存在） */
  sort: { field: string; order: TableSortOrder };
}

export interface ApiProxyResult {
  list: Record<string, unknown>[];
  total: number;
}

function normalizeFilterScalar(label: string, raw: unknown): string | number | boolean {
  if (raw === undefined || raw === null || raw === '') {
    throw new ApiError(400, `字段「${label}」的筛选值不能为空`);
  }
  if (typeof raw === 'string' || typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new ApiError(400, `字段「${label}」的筛选值不合法`);
    }
    return raw;
  }
  throw new ApiError(400, `字段「${label}」的筛选值不合法`);
}

/**
 * 校验并转换 API 视图筛选条件（与视图 searchItems 配置白名单比对）为上游搜索参数：
 * - 字段必须是已配置的搜索项；运算符必须与该搜索项配置一致（15 种统一运算符）；
 * - between 值为 [start, end] 两元素数组；in/notIn 值为非空数组（元素为字符串/数字/布尔）；
 *   isNull/notNull 无值（规范化为 null）；其余为标量（字符串/数字/布尔，空值被拒）；
 * - 参数名为搜索项映射的 param（缺省为 field）。
 */
export function resolveApiSearchParams(filters: unknown, items: ViewSearchItem[]): ApiSearchParam[] {
  if (filters === undefined || filters === null) {
    return [];
  }
  if (!Array.isArray(filters)) {
    throw new ApiError(400, '筛选条件格式错误');
  }
  const itemMap = new Map(items.map((item) => [item.field, item]));
  return filters.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, '筛选条件格式错误');
    }
    const entry = raw as Record<string, unknown>;
    const fieldName = typeof entry.field === 'string' ? entry.field.trim() : '';
    const configured = fieldName ? itemMap.get(fieldName) : undefined;
    if (!configured) {
      throw new ApiError(400, `不支持的筛选字段「${fieldName || String(entry.field ?? '')}」`);
    }
    const label = configured.label || configured.field;
    const operator = entry.operator;
    if (!isFilterOperator(operator)) {
      throw new ApiError(400, `不支持的筛选运算符「${String(operator ?? '')}」`);
    }
    if (operator !== configured.operator) {
      throw new ApiError(400, `字段「${label}」不支持运算符「${operator}」`);
    }
    let value: unknown;
    if (isValuelessOperator(operator)) {
      value = null;
    } else if (isListOperator(operator)) {
      if (!Array.isArray(entry.value)) {
        throw new ApiError(400, `字段「${label}」的筛选值必须是数组`);
      }
      if (entry.value.length === 0) {
        throw new ApiError(400, `字段「${label}」的筛选值不能为空`);
      }
      value = entry.value.map((item) => normalizeFilterScalar(label, item));
    } else if (operator === 'between') {
      if (!Array.isArray(entry.value) || entry.value.length !== 2) {
        throw new ApiError(400, `字段「${label}」的筛选值必须是包含两个值的数组`);
      }
      value = [normalizeFilterScalar(label, entry.value[0]), normalizeFilterScalar(label, entry.value[1])];
    } else {
      value = normalizeFilterScalar(label, entry.value);
    }
    return { param: configured.param || configured.field, operator, value };
  });
}

/**
 * 请求自定义 API 并按 JSON Path 映射为 { list, total }：
 * - 仅允许 http/https 地址（请求前再次校验，防止库中配置被篡改）；
 * - GET：page/pageSize、sortField/sortOrder 与搜索参数追加到查询串（保留配置 URL 中原有查询参数；between 以同名参数重复两次发送；
 *   in/notIn 逐值重复同名参数；isNull/notNull 以空值参数发送）；
 * - POST：以 JSON 对象作为请求体发送（键名同 GET，含 sortField/sortOrder；between/in/notIn 为数组，isNull/notNull 为 null），自动补 Content-Type；
 * - 排序参数名固定为 sortField/sortOrder，原样透传（不校验字段是否存在）；
 * - 超时（AbortSignal.timeout）返回 504；非 2xx / 网络失败 / 非法 JSON / 缺少路径 / 类型不符返回 502 与明确信息。
 */
export async function requestApiDataSource(config: ViewApiConfig, request: ApiProxyRequest): Promise<ApiProxyResult> {
  const safeConfig = parseApiConfig(config);
  let url: URL;
  try {
    url = new URL(safeConfig.url);
  } catch {
    throw new ApiError(400, 'API 地址格式不合法');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError(400, 'API 地址仅支持 http/https 协议');
  }

  const headers = new Headers();
  for (const header of safeConfig.headers) {
    headers.set(header.name, header.value);
  }

  let body: string | undefined;
  if (safeConfig.method === 'GET') {
    url.searchParams.append(safeConfig.pageParam, String(request.page));
    url.searchParams.append(safeConfig.pageSizeParam, String(request.pageSize));
    url.searchParams.append(TABLE_SORT_FIELD_PARAM, request.sort.field);
    url.searchParams.append(TABLE_SORT_ORDER_PARAM, request.sort.order);
    for (const search of request.search) {
      if (search.operator === 'between') {
        const [start, end] = search.value as [unknown, unknown];
        url.searchParams.append(search.param, String(start));
        url.searchParams.append(search.param, String(end));
      } else if (isListOperator(search.operator)) {
        for (const item of search.value as unknown[]) {
          url.searchParams.append(search.param, String(item));
        }
      } else if (isValuelessOperator(search.operator)) {
        url.searchParams.append(search.param, '');
      } else {
        url.searchParams.append(search.param, String(search.value));
      }
    }
  } else {
    const payload: Record<string, unknown> = {
      [safeConfig.pageParam]: request.page,
      [safeConfig.pageSizeParam]: request.pageSize,
    };
    for (const search of request.search) {
      payload[search.param] = search.value;
    }
    payload[TABLE_SORT_FIELD_PARAM] = request.sort.field;
    payload[TABLE_SORT_ORDER_PARAM] = request.sort.order;
    body = JSON.stringify(payload);
    if (!headers.has('content-type')) {
      headers.set('Content-Type', 'application/json');
    }
  }

  let response: Awaited<ReturnType<typeof fetch>>;
  let text: string;
  try {
    response = await fetch(url, {
      method: safeConfig.method,
      headers,
      body,
      redirect: 'follow',
      signal: AbortSignal.timeout(safeConfig.timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    const errorName = (error as { name?: string } | null)?.name;
    if (errorName === 'TimeoutError' || errorName === 'AbortError') {
      throw new ApiError(504, `外部 API 请求超时（${safeConfig.timeoutMs}ms）`);
    }
    throw new ApiError(502, '外部 API 请求失败');
  }

  if (!response.ok) {
    throw new ApiError(502, `外部 API 请求失败（HTTP ${response.status}）`);
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(502, '外部 API 返回的不是合法 JSON');
  }

  const listResult = extractJsonPath(data, safeConfig.listPath);
  if (!listResult.found) {
    throw new ApiError(502, `外部 API 响应中缺少列表数据（路径：${safeConfig.listPath}）`);
  }
  if (!Array.isArray(listResult.value)) {
    throw new ApiError(502, `外部 API 列表数据不是数组（路径：${safeConfig.listPath}）`);
  }
  const list: Record<string, unknown>[] = (listResult.value as unknown[]).map((item) =>
    item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : { value: item },
  );

  let total: number;
  if (safeConfig.totalPath) {
    const totalResult = extractJsonPath(data, safeConfig.totalPath);
    if (!totalResult.found) {
      throw new ApiError(502, `外部 API 响应中缺少总数数据（路径：${safeConfig.totalPath}）`);
    }
    const rawTotal = totalResult.value;
    const parsed =
      typeof rawTotal === 'number'
        ? rawTotal
        : typeof rawTotal === 'string' && rawTotal.trim() !== ''
          ? Number(rawTotal)
          : Number.NaN;
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
      throw new ApiError(502, `外部 API 总数数据不是数字（路径：${safeConfig.totalPath}）`);
    }
    total = parsed;
  } else {
    total = list.length;
  }

  return { list, total };
}
