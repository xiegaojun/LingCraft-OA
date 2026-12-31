/**
 * 极简 JSON Path（用于自定义 API 数据源的列表/总数提取）：
 * 支持点分属性与数组下标，如 `data.list`、`result.items[0].rows`；
 * 不支持通配符、过滤表达式与递归下降。
 */
const SEGMENT_PATTERN = /^[A-Za-z0-9_$-]+$/;

/** 解析 JSON Path 为路径片段数组；格式不合法返回 null */
export function parseJsonPathTokens(path: string): string[] | null {
  if (!path) {
    return null;
  }
  const tokens: string[] = [];
  let index = 0;
  while (index < path.length) {
    const ch = path[index];
    if (ch === '.') {
      // 点号只能出现在两个片段之间，且不能连续
      if (index === 0 || index === path.length - 1 || path[index + 1] === '.') {
        return null;
      }
      index += 1;
      continue;
    }
    if (ch === '[') {
      const end = path.indexOf(']', index);
      if (end === -1) {
        return null;
      }
      const inner = path.slice(index + 1, end);
      if (!/^\d+$/.test(inner)) {
        return null;
      }
      tokens.push(inner);
      index = end + 1;
      continue;
    }
    let cursor = index;
    while (cursor < path.length && path[cursor] !== '.' && path[cursor] !== '[') {
      cursor += 1;
    }
    const segment = path.slice(index, cursor);
    if (!SEGMENT_PATTERN.test(segment)) {
      return null;
    }
    tokens.push(segment);
    index = cursor;
  }
  return tokens.length > 0 ? tokens : null;
}

export interface JsonPathResult {
  found: boolean;
  value: unknown;
}

/** 按 JSON Path 从已解析的 JSON 数据中取值；路径不存在返回 { found: false } */
export function extractJsonPath(data: unknown, path: string): JsonPathResult {
  const tokens = parseJsonPathTokens(path);
  if (!tokens) {
    return { found: false, value: undefined };
  }
  let current: unknown = data;
  for (const token of tokens) {
    if (current === null || current === undefined) {
      return { found: false, value: undefined };
    }
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(token)) {
        return { found: false, value: undefined };
      }
      const position = Number(token);
      if (position < 0 || position >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[position];
      continue;
    }
    if (typeof current === 'object') {
      const record = current as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, token)) {
        return { found: false, value: undefined };
      }
      current = record[token];
      continue;
    }
    return { found: false, value: undefined };
  }
  return { found: true, value: current };
}
