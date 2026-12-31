import ExcelJS from 'exceljs';
import type { CellValue, Worksheet } from 'exceljs';
import { ApiError } from '../../../lib/api_response.ts';
import type { FormField } from '../../form/lib/schema.ts';
import { formatDate, formatDateTime } from '../../form/lib/time.ts';

/** 单次导入最大数据行数 */
const MAX_IMPORT_ROWS = 2000;

export interface ParsedImportRow {
  /** Excel 中的实际行号（含表头行，从 1 开始；数据行通常从 2 开始） */
  row: number;
  /** 按表头匹配到表单字段后的原始值（字段列名 → 值） */
  values: Record<string, unknown>;
}

/** Excel 单元格 value → 标量/日期（解析富文本、公式结果、超链接文本；错误值视为空） */
function cellPrimitive(value: CellValue): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (value instanceof Date || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'object') {
    const record = value as unknown as Record<string, unknown>;
    const richText = record.richText;
    if (Array.isArray(richText)) {
      return richText
        .map((item) => {
          if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
            return (item as Record<string, unknown>).text as string;
          }
          return '';
        })
        .join('');
    }
    if ('formula' in record || 'sharedFormula' in record) {
      const result = record.result;
      if (result === null || result === undefined) {
        return undefined;
      }
      if (
        result instanceof Date ||
        typeof result === 'string' ||
        typeof result === 'number' ||
        typeof result === 'boolean'
      ) {
        return result;
      }
      return undefined;
    }
    if (typeof record.text === 'string') {
      return record.text;
    }
    if ('error' in record) {
      return undefined;
    }
  }
  return undefined;
}

function trimText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.trim();
  return text === '' ? undefined : text;
}

function optionValueOf(field: FormField, token: unknown): unknown {
  const text =
    typeof token === 'string'
      ? token.trim()
      : typeof token === 'number' || typeof token === 'boolean'
        ? String(token)
        : token;
  if (typeof text !== 'string') {
    return token;
  }
  const byValue = field.options.find((option) => option.value === text);
  if (byValue) {
    return byValue.value;
  }
  const byLabel = field.options.find((option) => option.label.trim() === text);
  if (byLabel) {
    return byLabel.value;
  }
  return text;
}

function splitTokens(raw: unknown): unknown[] | undefined {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text === '') {
      return undefined;
    }
    return text
      .split(/[,，、;；\n]+/)
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return [raw];
  }
  return undefined;
}

/** 将 Excel 单元格值转换为字段入参（选项支持标签或值，多选支持逗号/顿号/分号分隔，开关支持是/否/true/false/1/0） */
function convertImportValue(field: FormField, raw: unknown): unknown {
  if (raw === undefined) {
    return undefined;
  }
  switch (field.type) {
    case 'date': {
      if (raw instanceof Date) {
        return formatDate(raw) ?? undefined;
      }
      return typeof raw === 'string' ? trimText(raw) : raw;
    }
    case 'datetime': {
      if (raw instanceof Date) {
        return formatDateTime(raw) ?? undefined;
      }
      return typeof raw === 'string' ? trimText(raw) : raw;
    }
    case 'switch': {
      if (typeof raw === 'boolean') {
        return raw;
      }
      if (typeof raw === 'number') {
        if (raw === 1) {
          return true;
        }
        if (raw === 0) {
          return false;
        }
        return raw;
      }
      if (typeof raw === 'string') {
        const text = raw.trim().toLowerCase();
        if (['是', 'true', '1', '开启', 'yes'].includes(text)) {
          return true;
        }
        if (['否', 'false', '0', '关闭', 'no'].includes(text)) {
          return false;
        }
        return raw;
      }
      return raw;
    }
    case 'radio':
    case 'select':
    case 'segmented': {
      if (typeof raw === 'string') {
        const text = trimText(raw);
        return text === undefined ? undefined : optionValueOf(field, text);
      }
      return optionValueOf(field, raw);
    }
    case 'checkbox':
    case 'multiSelect': {
      const tokens = splitTokens(raw);
      if (tokens === undefined) {
        return undefined;
      }
      return tokens.map((item) => optionValueOf(field, item));
    }
    case 'dataSelect': {
      if (field.multiple) {
        const tokens = splitTokens(raw);
        if (tokens === undefined) {
          return undefined;
        }
        return tokens.map((item) => optionValueOf(field, item));
      }
      if (typeof raw === 'string') {
        const text = trimText(raw);
        return text === undefined ? undefined : optionValueOf(field, text);
      }
      return optionValueOf(field, raw);
    }
    case 'userPicker':
    case 'deptPicker':
    case 'rolePicker': {
      if (typeof raw === 'string' && raw.trim() === '') {
        return undefined;
      }
      // 角色默认多选（显式 multiple=false 为单选）；用户/部门默认单选
      if (field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true) {
        const tokens = splitTokens(raw);
        return tokens === undefined ? raw : tokens;
      }
      return typeof raw === 'string' ? trimText(raw) : raw;
    }
    case 'input':
    case 'mention':
    case 'textarea':
    case 'autoId': {
      if (raw instanceof Date) {
        return formatDateTime(raw) ?? undefined;
      }
      if (typeof raw === 'number' || typeof raw === 'boolean') {
        return String(raw);
      }
      return typeof raw === 'string' ? trimText(raw) : raw;
    }
    default: {
      if (raw instanceof Date) {
        return formatDateTime(raw) ?? undefined;
      }
      if (typeof raw === 'string') {
        return trimText(raw);
      }
      return raw;
    }
  }
}

function headerTextOf(sheet: Worksheet, columnIndex: number): string {
  const cell = sheet.getRow(1).getCell(columnIndex);
  const primitive = cellPrimitive(cell.value);
  return primitive instanceof Date || primitive === undefined || primitive === null ? '' : String(primitive).trim();
}

/**
 * 解析导入 xlsx：
 * - 第一行为表头，按列标题匹配表单字段标签（优先）或字段列名；隐藏字段不允许、流水号列忽略；
 * - 跳过表头列名重复/无法匹配/空表头，数据行按 Excel 实际行号返回；
 * - 仅转换值形态，字段级必填/类型/选项/业务引用校验由记录导入服务统一执行。
 */
export async function parseImportWorkbook(buffer: Buffer, fields: FormField[]): Promise<ParsedImportRow[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs 声明了自带的 Buffer 接口（继承 ArrayBuffer），与 Node Buffer 结构不兼容；运行时 JSZip 可直接解析 Node Buffer
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new ApiError(400, '导入文件不是有效的 Excel 文件');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 1) {
    throw new ApiError(400, '导入文件缺少表头行');
  }

  const importable = fields.filter((field) => !field.hidden && field.type !== 'serial');
  const importableByLabel = new Map<string, FormField[]>();
  const importableByName = new Map<string, FormField>();
  for (const field of importable) {
    const list = importableByLabel.get(field.label) ?? [];
    list.push(field);
    importableByLabel.set(field.label, list);
    importableByName.set(field.name, field);
  }
  const hiddenNames = new Set(fields.filter((field) => field.hidden).flatMap((field) => [field.name, field.label]));

  const columnFields: Array<{ columnIndex: number; field: FormField }> = [];
  const matchedFieldNames = new Set<string>();
  const unknownHeaders: string[] = [];
  const columnCount = sheet.columnCount;
  for (let columnIndex = 1; columnIndex <= columnCount; columnIndex += 1) {
    const header = headerTextOf(sheet, columnIndex);
    if (header === '') {
      continue;
    }
    const byLabel = importableByLabel.get(header);
    if (byLabel && byLabel.length > 1) {
      throw new ApiError(400, `表头列「${header}」匹配到多个字段，请使用字段列名`);
    }
    const field = byLabel?.[0] ?? importableByName.get(header);
    if (!field) {
      if (hiddenNames.has(header)) {
        throw new ApiError(400, `表头字段「${header}」已隐藏，不支持导入`);
      }
      if (fields.some((item) => item.type === 'serial' && (item.label === header || item.name === header))) {
        // 流水号列由后端生成，忽略导入值
        continue;
      }
      unknownHeaders.push(header);
      continue;
    }
    if (matchedFieldNames.has(field.name)) {
      throw new ApiError(400, `表头列「${header}」重复`);
    }
    matchedFieldNames.add(field.name);
    columnFields.push({ columnIndex, field });
  }
  if (unknownHeaders.length > 0) {
    throw new ApiError(400, `导入文件存在无法匹配表单字段的表头列：${unknownHeaders.join('、')}`);
  }
  if (columnFields.length === 0) {
    throw new ApiError(400, '导入文件缺少有效表头列');
  }

  const rows: ParsedImportRow[] = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const rawCells: Array<{ field: FormField; primitive: unknown }> = [];
    let hasAnyValue = false;
    for (const { columnIndex, field } of columnFields) {
      const primitive = cellPrimitive(row.getCell(columnIndex).value);
      const empty =
        primitive === undefined || primitive === null || (typeof primitive === 'string' && primitive.trim() === '');
      if (!empty) {
        hasAnyValue = true;
      }
      rawCells.push({ field, primitive });
    }
    if (!hasAnyValue) {
      continue;
    }
    if (rows.length >= MAX_IMPORT_ROWS) {
      throw new ApiError(400, `导入数据行数不能超过 ${MAX_IMPORT_ROWS} 行`);
    }
    const values: Record<string, unknown> = {};
    for (const { field, primitive } of rawCells) {
      const converted = convertImportValue(field, primitive);
      if (converted !== undefined) {
        values[field.name] = converted;
      }
    }
    rows.push({ row: rowNumber, values });
  }
  if (rows.length === 0) {
    throw new ApiError(400, '导入文件没有数据行');
  }
  return rows;
}
