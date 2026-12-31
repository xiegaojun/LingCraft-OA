import { ApiError } from './api_response.ts';
import { requireObject } from './validation.ts';

/** 管理列表允许的每页条数（与前端分页组件选项一致） */
export const LIST_PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_LIST_PAGE = 1;
export const DEFAULT_LIST_PAGE_SIZE = 10;

/** 管理列表统一查询参数：`page`（默认 1）、`pageSize`（默认 10，仅 10/20/50/100）、`keyword`（已修剪首尾空白） */
export interface ListQuery {
  page: number;
  pageSize: number;
  keyword: string;
}

/** 管理列表统一响应形状：`{ list, total, page, pageSize }` */
export interface ListPage<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

function parsePositiveInt(value: unknown): number | null {
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    return null;
  }
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

/**
 * 解析管理列表统一查询参数（兼容未传分页参数：按默认分页 page=1 / pageSize=10 返回）：
 * - `page` 未传或空串 → 1；其余必须是正整数，否则 400「页码参数不正确」；
 * - `pageSize` 未传或空串 → 10；其余必须是 10/20/50/100，否则 400「每页条数只能是 10/20/50/100」；
 * - `keyword` 未传或非字符串 → 空串；字符串去除首尾空白（是否忽略大小写由各模块匹配逻辑决定）。
 */
export function parseListQuery(raw: { page?: unknown; pageSize?: unknown; keyword?: unknown } = {}): ListQuery {
  let page = DEFAULT_LIST_PAGE;
  if (raw.page !== undefined && raw.page !== '') {
    const parsed = parsePositiveInt(raw.page);
    if (parsed === null) {
      throw new ApiError(400, '页码参数不正确');
    }
    page = parsed;
  }

  let pageSize = DEFAULT_LIST_PAGE_SIZE;
  if (raw.pageSize !== undefined && raw.pageSize !== '') {
    const parsed = parsePositiveInt(raw.pageSize);
    if (parsed === null || !(LIST_PAGE_SIZES as readonly number[]).includes(parsed)) {
      throw new ApiError(400, '每页条数只能是 10/20/50/100');
    }
    pageSize = parsed;
  }

  const keyword = typeof raw.keyword === 'string' ? raw.keyword.trim() : '';
  return { page, pageSize, keyword };
}

/**
 * 将 keyword 转为字面包含匹配用的 SQL LIKE 参数（不含首尾 %，由调用方拼接 `'%' + escape + '%'`）。
 * 配合 `LIKE ? ESCAPE '!'` 使用：转义 `!`、`%`、`_`，保留反斜杠字面量（自定义 ESCAPE 下反斜杠不再是默认转义符）。
 */
export function escapeLikeLiteral(value: string): string {
  return value.split('!').join('!!').split('%').join('!%').split('_').join('!_');
}

/** 对已过滤排序的完整列表按查询参数切片，`total` 为过滤后的总条数 */
export function paginate<T>(items: T[], query: Pick<ListQuery, 'page' | 'pageSize'>): ListPage<T> {
  const start = (query.page - 1) * query.pageSize;
  return {
    list: items.slice(start, start + query.pageSize),
    total: items.length,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/**
 * 解析列表的可选 id 筛选参数（数据源表单、部门等）：未传/空串 → null（不筛选）；
 * 其余必须是正整数，否则 400（错误文案由调用方指定）。
 */
export function parseIdFilter(raw: unknown, errorMessage: string): number | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  const id = parsePositiveInt(raw);
  if (id === null) {
    throw new ApiError(400, errorMessage);
  }
  return id;
}

/** 解析列表的可选数据源（目标表单）筛选参数：未传/空串 → null；否则须为正整数，非法 400「数据源表单参数不正确」 */
export function parseFormIdFilter(raw: unknown): number | null {
  return parseIdFilter(raw, '数据源表单参数不正确');
}

/**
 * 解析批量删除入参 `{ ids: number[] }`：非空数组，元素为正整数（数字或数字字符串），去重保序。
 * 空数组/非数组 400「请选择要删除的记录」；非法元素 400「删除项格式不正确」。
 */
export function parseBatchDeleteIds(input: unknown): number[] {
  const payload = requireObject(input);
  const raw = payload.ids;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, '请选择要删除的记录');
  }
  const ids = new Set<number>();
  for (const item of raw) {
    const id = parsePositiveInt(item);
    if (id === null) {
      throw new ApiError(400, '删除项格式不正确');
    }
    ids.add(id);
  }
  return [...ids];
}
