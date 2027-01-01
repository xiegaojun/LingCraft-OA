import { ApiError } from './api_response.ts';

/**
 * 列表统一列排序（ADR-0026）：
 * - 单列排序，默认按 createdAt 倒序（最新在前），即使列表未展示 createdAt 列；
 * - 方向只接受小写 `asc` / `desc`（缺省回落默认方向），非法方向 400；
 * - 白名单校验排序字段：调用方按实体列提供「逻辑字段名 → 安全 SQL 列表达式」映射（列名来自已校验元数据并加引号），
 *   非法字段 400，绝不把用户输入拼入 SQL；
 * - 产出可直接拼入 ORDER BY 的子句（排序表达式 + 方向 + 稳定的 id 兜底列，方向一致）。
 *
 * 各模块列表接口按实体白名单复用 `parseTableSort`：
 * ```ts
 * const sort = parseTableSort(
 *   { sortField: query.sortField, sortOrder: query.sortOrder },
 *   { fields: { id: '`u`.`id`', createdAt: '`u`.`created_at`', name: '`u`.`name`' }, tiebreakers: ['`u`.`id`'] },
 * );
 * // sort.orderBySql 非空时拼入 ORDER BY；defaultField: null 表示保留调用方既有默认顺序
 * ```
 * 仅内存排序、不涉及 SQL 的列表（工作台页签、角色、回收站等）用 `parseTableSortFields` 只按逻辑字段名白名单校验，
 * 再交给 `sortTableItems`（同值按 `id` 同方向兜底）或共享 `compareTableSortValues`。
 */
export type TableSortOrder = 'asc' | 'desc';
export const DEFAULT_TABLE_SORT_FIELD = 'createdAt';
export const DEFAULT_TABLE_SORT_ORDER: TableSortOrder = 'desc';
/** 列表排序查询参数名（固定契约，含 API 自定义数据源透传与前端 fetchViewData） */
export const TABLE_SORT_FIELD_PARAM = 'sortField';
export const TABLE_SORT_ORDER_PARAM = 'sortOrder';

/** 排序查询参数原始值（`sortField` / `sortOrder`） */
export interface TableSortInput {
  sortField?: unknown;
  sortOrder?: unknown;
}

export interface TableSortOptions {
  /** 字段白名单：逻辑字段名 → 已加引号的安全 SQL 列表达式（如 `u`.`name`）；不在白名单内的字段一律 400 */
  fields: Readonly<Record<string, string>>;
  /** 默认排序字段（缺省 createdAt）；传 null 表示未指定排序时沿用调用方既有默认顺序（orderBySql 为 null） */
  defaultField?: string | null;
  /** 默认排序方向（缺省 desc） */
  defaultOrder?: TableSortOrder;
  /** 稳定次序兜底列（如 `m`.`id`），与排序方向一致追加在 ORDER BY 末尾 */
  tiebreakers?: readonly string[];
  /** 排序字段不在白名单时的错误文案（缺省 `不支持的排序字段「xxx」`） */
  invalidFieldMessage?: (field: string) => string;
}

export interface TableSortResult {
  /** 生效排序字段（逻辑字段名）；沿用既有默认顺序时为 null */
  field: string | null;
  /** 生效排序方向；沿用既有默认顺序时为 null */
  order: TableSortOrder | null;
  /** 是否使用默认排序（未显式指定排序，或与默认排序一致） */
  isDefault: boolean;
  /** 可直接拼入 ORDER BY 的安全子句（含兜底列）；null 表示不指定排序（调用方沿用既有默认顺序） */
  orderBySql: string | null;
}

/** 仅逻辑字段名白名单校验的排序结果（内存排序列表复用，不产出 SQL） */
export type TableSortFieldResult = Pick<TableSortResult, 'field' | 'order' | 'isDefault'>;

export interface TableSortFieldsOptions {
  /** 允许排序的逻辑字段名列表；不在列表内的字段（含原型链键）一律 400 */
  fields: readonly string[];
  /** 默认排序字段（缺省 createdAt）；传 null 表示未指定排序时保持原顺序（field/order 为 null） */
  defaultField?: string | null;
  /** 默认排序方向（缺省 desc） */
  defaultOrder?: TableSortOrder;
  /** 排序字段不在白名单时的错误文案（缺省 `不支持的排序字段「xxx」`） */
  invalidFieldMessage?: (field: string) => string;
}

/** 解析排序方向参数：缺省（undefined/null/空串）返回 null；仅接受小写 asc / desc，其余 400 */
export function parseSortOrderParam(raw: unknown): TableSortOrder | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text === '') {
      return null;
    }
    if (text === 'asc' || text === 'desc') {
      return text;
    }
    throw new ApiError(400, `不支持的排序方向「${text}」`);
  }
  throw new ApiError(400, `不支持的排序方向「${String(raw)}」`);
}

/** 解析排序字段参数：缺省（undefined/null/空串）返回 null；非字符串 400 */
export function parseSortFieldParam(raw: unknown, invalidFieldMessage?: (field: string) => string): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, invalidFieldMessage ? invalidFieldMessage(String(raw)) : '不支持的排序字段');
  }
  const text = raw.trim();
  return text === '' ? null : text;
}

/**
 * 解析并校验列表排序参数（白名单模式）：
 * - 未传任何排序参数 → 默认排序（defaultField/defaultOrder；defaultField 为 null 时不指定排序）；
 * - 仅传 sortField → 方向取 defaultOrder；仅传 sortOrder → 字段取 defaultField；
 * - 字段不在白名单 / 方向非 asc|desc → 400。
 */
export function parseTableSort(input: TableSortInput = {}, options: TableSortOptions): TableSortResult {
  const defaultField = options.defaultField === undefined ? DEFAULT_TABLE_SORT_FIELD : options.defaultField;
  const defaultOrder = options.defaultOrder ?? DEFAULT_TABLE_SORT_ORDER;
  const resolved = resolveTableSortField(
    input,
    defaultField,
    defaultOrder,
    (field) => fieldExpression(options.fields, field) !== undefined,
    options.invalidFieldMessage,
  );
  if (resolved.field === null || resolved.order === null) {
    return { ...resolved, orderBySql: null };
  }
  const expression = fieldExpression(options.fields, resolved.field);
  if (expression === undefined) {
    throw new ApiError(400, formatInvalidFieldMessage(resolved.field, options.invalidFieldMessage));
  }
  const direction = resolved.order === 'asc' ? 'ASC' : 'DESC';
  const parts = [`${expression} ${direction}`];
  for (const tiebreaker of options.tiebreakers ?? []) {
    parts.push(`${tiebreaker} ${direction}`);
  }
  return { ...resolved, orderBySql: parts.join(', ') };
}

/**
 * 解析并校验列表排序参数（仅逻辑字段名白名单，不涉及 SQL）：用于先全量加载再内存排序分页的列表；
 * 语义与 `parseTableSort` 一致（未传默认字段/方向、仅传字段/方向互补、非法字段/方向 400）。
 */
export function parseTableSortFields(
  input: TableSortInput = {},
  options: TableSortFieldsOptions,
): TableSortFieldResult {
  const defaultField = options.defaultField === undefined ? DEFAULT_TABLE_SORT_FIELD : options.defaultField;
  const defaultOrder = options.defaultOrder ?? DEFAULT_TABLE_SORT_ORDER;
  const allowedFields = new Set(options.fields);
  return resolveTableSortField(
    input,
    defaultField,
    defaultOrder,
    (field) => allowedFields.has(field),
    options.invalidFieldMessage,
  );
}

function formatInvalidFieldMessage(field: string, custom?: (field: string) => string): string {
  return custom ? custom(field) : `不支持的排序字段「${field}」`;
}

/** 解析排序字段/方向参数并按白名单校验，产出逻辑字段名与方向（SQL 与内存排序共用的唯一入口） */
function resolveTableSortField(
  input: TableSortInput,
  defaultField: string | null,
  defaultOrder: TableSortOrder,
  isAllowedField: (field: string) => boolean,
  invalidFieldMessageFn?: (field: string) => string,
): TableSortFieldResult {
  const fieldInput = parseSortFieldParam(input.sortField, invalidFieldMessageFn);
  const orderInput = parseSortOrderParam(input.sortOrder);
  if (fieldInput === null && orderInput === null && defaultField === null) {
    return { field: null, order: null, isDefault: true };
  }
  const targetField = fieldInput ?? defaultField;
  if (targetField === null) {
    throw new ApiError(400, formatInvalidFieldMessage('', invalidFieldMessageFn));
  }
  if (!isAllowedField(targetField)) {
    throw new ApiError(400, formatInvalidFieldMessage(targetField, invalidFieldMessageFn));
  }
  const targetOrder = orderInput ?? defaultOrder;
  return {
    field: targetField,
    order: targetOrder,
    isDefault: targetField === defaultField && targetOrder === defaultOrder,
  };
}

/** 仅匹配白名单自有键（避免 toString/constructor 等原型链属性被当作合法字段） */
function fieldExpression(fields: Readonly<Record<string, string>>, field: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(fields, field) ? fields[field] : undefined;
}

/** 内存列表排序取值函数（返回用于比较的标量值） */
export type TableSortItemValueGetter<T> = (item: T) => unknown;

/** 仅匹配取值器自有键（避免 toString/constructor 等原型链属性被当作合法取值器） */
function ownGetter<T>(
  getters: Readonly<Record<string, TableSortItemValueGetter<T>>>,
  field: string,
): TableSortItemValueGetter<T> | undefined {
  return Object.prototype.hasOwnProperty.call(getters, field) ? getters[field] : undefined;
}

/** 内存列表排序值比较：空值（null/undefined）最低、日期按时间、布尔/数字按大小、其余转字符串按码点，与 SQL 排序语义一致 */
export function compareTableSortValues(a: unknown, b: unknown): number {
  const aEmpty = a === null || a === undefined;
  const bEmpty = b === null || b === undefined;
  if (aEmpty || bEmpty) {
    return aEmpty && bEmpty ? 0 : aEmpty ? -1 : 1;
  }
  if (a instanceof Date && b instanceof Date) {
    const aTime = a.getTime();
    const bTime = b.getTime();
    return aTime < bTime ? -1 : aTime > bTime ? 1 : 0;
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    return Number(Boolean(a)) - Number(Boolean(b));
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const aText = String(a);
  const bText = String(b);
  return aText < bText ? -1 : aText > bText ? 1 : 0;
}

/**
 * 按已校验的排序结果对内存列表稳定排序（供元数据列表等先全量加载、再内存过滤分页的接口使用）：
 * - `sort.field` 为 null 时保持原顺序；
 * - 逻辑字段取值来自 `getters`（键与白名单一致，缺失字段说明实现遗漏）；同值按 `id` 同方向兜底。
 */
export function sortTableItems<T>(
  items: readonly T[],
  sort: Pick<TableSortResult, 'field' | 'order'>,
  getters: Readonly<Record<string, TableSortItemValueGetter<T>>>,
): T[] {
  const field = sort.field;
  if (field === null) {
    return items.slice();
  }
  const getter = ownGetter(getters, field);
  if (!getter) {
    throw new Error(`缺少排序字段取值器「${field}」`);
  }
  const direction = sort.order === 'asc' ? 1 : -1;
  const idGetter = field === 'id' ? undefined : ownGetter(getters, 'id');
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const compared = compareTableSortValues(getter(a.item), getter(b.item));
      if (compared !== 0) {
        return compared * direction;
      }
      if (idGetter) {
        const idCompared = compareTableSortValues(idGetter(a.item), idGetter(b.item));
        if (idCompared !== 0) {
          return idCompared * direction;
        }
      }
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

/** 透传排序参数（API 自定义数据源等无元数据场景）：不校验字段是否存在，仅校验方向为小写 asc|desc；缺省 createdAt desc */
export interface PassthroughSort {
  /** 排序字段（原样透传，缺省 createdAt） */
  field: string;
  /** 排序方向（小写 asc|desc，缺省 desc） */
  order: TableSortOrder;
  /** 是否使用默认排序参数（未显式指定字段与方向） */
  isDefault: boolean;
}

export function parsePassthroughSort(input: TableSortInput = {}): PassthroughSort {
  const fieldInput = parseSortFieldParam(input.sortField);
  const orderInput = parseSortOrderParam(input.sortOrder);
  return {
    field: fieldInput ?? DEFAULT_TABLE_SORT_FIELD,
    order: orderInput ?? DEFAULT_TABLE_SORT_ORDER,
    isDefault: fieldInput === null && orderInput === null,
  };
}
