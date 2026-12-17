/**
 * JSON 列容错读取：已是数组直接返回；字符串尝试 JSON.parse，解析失败或非数组一律返回 []。
 * 用于元数据表中 JSON 类型列的读取（驱动可能已解析为数组，也可能返回原始字符串）。
 */
export function readJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) {
    return raw as T[];
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}
