import type { FormField } from './schema.ts';
import { formatDate, formatDateTime } from './time.ts';

/**
 * 关联表单目标记录标题推导规则（详情/列表/关联选择器统一使用）：
 * 1. 目标表单字段顺序中第一个类型为单行文本/多行文本且去除首尾空白后非空的字段值；
 * 2. 否则第一个有值的单选/下拉单选字段：取对应选项的显示文本（不在选项中时取原值）；
 * 3. 否则第一个有值的数字/日期/日期时间/流水号字段的格式化值；
 * 4. 以上皆无时回退为「记录 #<记录id>」。
 */
export function deriveRecordTitle(fields: FormField[], row: Record<string, unknown>, recordId: number): string {
  for (const field of fields) {
    if (field.type !== 'input' && field.type !== 'textarea') {
      continue;
    }
    const raw = row[field.name];
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed) {
        return trimmed;
      }
    }
  }

  for (const field of fields) {
    if (field.type !== 'radio' && field.type !== 'select') {
      continue;
    }
    const raw = row[field.name];
    if (raw === null || raw === undefined) {
      continue;
    }
    const value = String(raw).trim();
    if (!value) {
      continue;
    }
    const option = field.options.find((item) => item.value === value);
    return option ? option.label : value;
  }

  for (const field of fields) {
    const raw = row[field.name];
    if (raw === null || raw === undefined) {
      continue;
    }
    switch (field.type) {
      case 'number': {
        const num = Number(raw);
        if (Number.isFinite(num)) {
          return String(num);
        }
        break;
      }
      case 'date': {
        const text = formatDate(raw);
        if (text) {
          return text;
        }
        break;
      }
      case 'datetime': {
        const text = formatDateTime(raw);
        if (text) {
          return text;
        }
        break;
      }
      case 'serial': {
        const text = String(raw).trim();
        if (text) {
          return text;
        }
        break;
      }
      default:
        break;
    }
  }

  return `记录 #${recordId}`;
}
