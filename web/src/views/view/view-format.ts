import type { FormField, ViewColumn } from '@/types/api';

/** 视图表格单元格格式化（列格式化方式：无 / 日期格式 / 选项文本 / 开关 / 关联字段标题） */

/** 按格式串（YYYY/MM/DD/HH/mm/ss 与分隔符）格式化日期/日期时间字符串 */
export function formatDateWithPattern(raw: unknown, pattern: string): string {
  const text = String(raw);
  const matched = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/.exec(text);
  if (!matched) {
    return text;
  }
  const [, year, month, day, hour = '00', minute = '00', second = '00'] = matched;
  return pattern
    .replace(/YYYY/g, year)
    .replace(/MM/g, month)
    .replace(/DD/g, day)
    .replace(/HH/g, hour)
    .replace(/mm/g, minute)
    .replace(/ss/g, second);
}

/** 选项值 → 显示文本（找不到对应选项时回退为原值字符串）；表单/视图/流程只读展示共用 */
export function optionLabelOf(field: FormField | undefined, value: unknown): string {
  const text = String(value);
  const option = field?.options.find((item) => item.value === text);
  return option ? option.label : text;
}

function formatOptionCell(raw: unknown, field: FormField | undefined): string {
  if (Array.isArray(raw)) {
    return raw.map((item) => optionLabelOf(field, item)).join('、');
  }
  return optionLabelOf(field, raw);
}

function formatSwitchCell(raw: unknown): string {
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') {
    return '是';
  }
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') {
    return '否';
  }
  return String(raw);
}

function formatPlainCell(raw: unknown): string {
  if (raw === null || raw === undefined) {
    return '';
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item)).join('、');
  }
  if (typeof raw === 'boolean') {
    return raw ? '是' : '否';
  }
  return String(raw);
}

export function formatViewCell(
  column: ViewColumn,
  field: FormField | undefined,
  record: Record<string, unknown>,
): string {
  const raw = record[column.field];
  if (raw === null || raw === undefined) {
    return '';
  }
  switch (column.format) {
    case 'date': {
      const pattern =
        column.dateFormat && column.dateFormat.trim()
          ? column.dateFormat.trim()
          : field?.type === 'datetime'
            ? 'YYYY-MM-DD HH:mm:ss'
            : 'YYYY-MM-DD';
      return formatDateWithPattern(raw, pattern);
    }
    case 'option':
      return formatOptionCell(raw, field);
    case 'switch':
      return formatSwitchCell(raw);
    case 'relation': {
      const title = record[`${column.field}Title`];
      if (typeof title === 'string' && title !== '') {
        return title;
      }
      return `记录不存在或已删除 #${String(raw)}`;
    }
    default:
      return formatPlainCell(raw);
  }
}

export interface RowActionWidthButton {
  label: string;
  icon?: string | null;
}

/**
 * 估算行操作列所需像素宽度（纯函数）：按可见按钮文字长度（中文全角约 13px、半角约 8px）、图标、
 * link 按钮左右内边距与按钮间距累加，再加单元格左右 padding（24px）与安全余量，下限 110px，不设上限。
 */
export function estimateRowActionsWidth(buttons: ReadonlyArray<RowActionWidthButton>): number {
  const minWidth = 110;
  if (buttons.length === 0) {
    return minWidth;
  }
  const buttonGap = 8;
  const cellPaddingAndSafety = 40;
  const buttonsTotal = buttons.reduce((sum, button) => {
    const textWidth = Array.from(button.label).reduce(
      (width, char) => width + (char.codePointAt(0)! > 0xff ? 13 : 8),
      0,
    );
    const iconAllowance = button.icon ? 24 : 0;
    const buttonPadding = 16;
    return sum + textWidth + iconAllowance + buttonPadding;
  }, 0);
  return Math.max(minWidth, Math.ceil(buttonsTotal + buttonGap * (buttons.length - 1) + cellPaddingAndSafety));
}
