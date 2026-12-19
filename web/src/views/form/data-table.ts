import { request } from '@/api/http';
import type { FormField, FormTableConfig, FormTableRow } from '@/types/api';

/** 表格默认配置（历史数据/缺省配置兜底） */
export function defaultTableConfig(): FormTableConfig {
  return {
    columns: [],
    rows: [],
    fetchUrl: '',
    pageSize: 10,
    selectable: 'multi',
    rowKey: 'id',
    tree: false,
  };
}

export function tableConfigOf(field: FormField): FormTableConfig {
  return field.tableConfig ?? defaultTableConfig();
}

/** 兼容多种接口返回形状：数组 / { list } / { rows } / { data: [] } / { data: { list } } */
export function extractTableRows(payload: unknown): FormTableRow[] {
  let raw: unknown = payload;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.list)) {
      raw = record.list;
    } else if (Array.isArray(record.rows)) {
      raw = record.rows;
    } else if (Array.isArray(record.data)) {
      raw = record.data;
    } else if (record.data && typeof record.data === 'object') {
      return extractTableRows(record.data);
    } else {
      raw = [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is FormTableRow => Boolean(item) && typeof item === 'object' && !Array.isArray(item),
  );
}

/** 加载表格数据：配置了 fetchUrl 时请求接口（站内 /api/ 地址走统一客户端并自动解包），否则使用静态数据 */
export async function loadTableRows(config: FormTableConfig): Promise<FormTableRow[]> {
  if (!config.fetchUrl) {
    return config.rows.map((row) => ({ ...row }));
  }
  let payload: unknown;
  if (config.fetchUrl.startsWith('/api/')) {
    payload = await request<unknown>({ url: config.fetchUrl.slice(4), method: 'GET' });
  } else {
    const response = await fetch(config.fetchUrl);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    payload = await response.json();
  }
  return extractTableRows(payload);
}

/** 行键值（数字或字符串；缺失返回空串） */
export function tableRowKey(row: FormTableRow, rowKeyField: string): string | number {
  const value = row[rowKeyField];
  return typeof value === 'number' || typeof value === 'string' ? value : '';
}
