/** 时间格式化：统一 API 输出 `YYYY-MM-DD HH:mm:ss` 与 `YYYY-MM-DD` 字符串（本地时区） */

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatDateTime(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return null;
    }
    return (
      `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ` +
      `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
    );
  }
  const text = String(value);
  // 已是目标格式或数据库返回的字符串：截断毫秒与 ISO 的 T
  const matched = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(text);
  if (matched) {
    return `${matched[1]} ${matched[2]}`;
  }
  return text;
}

/** 紧凑日期 `YYYYMMDD`（本地时区，流水号日期段使用） */
export function formatCompactDate(value: Date): string {
  return `${value.getFullYear()}${pad(value.getMonth() + 1)}${pad(value.getDate())}`;
}

export function formatDate(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return null;
    }
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = String(value);
  const matched = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return matched ? matched[1] : text;
}
