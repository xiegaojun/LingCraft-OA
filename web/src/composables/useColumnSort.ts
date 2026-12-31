import { computed, ref } from 'vue';

/**
 * 列表统一列排序（ADR-0026，前后端共用契约）：
 * - 单列排序，默认 `{ sortField: 'createdAt', sortOrder: 'desc' }`（最新在前，即使列表未展示 createdAt 列）；
 * - 点击列头在升序/降序间切换，再次点击取消并回到默认；状态不持久化（刷新/重进恢复默认）；
 * - 与 Element Plus 对接：`el-table` 绑定 `:default-sort="defaultSort"` + `@sort-change="handleSortChange"`，
 *   可排序列设置 `sortable="custom"` 与 `:sort-orders="sortOrdersFor(field)"`；
 * - 排序变化时通过 `onChange` 回调通知调用方（重置到第 1 页并重新加载，分页列表走服务端排序）。
 *
 * 典型接入（内置列表/选择器）：
 * ```ts
 * const { sortQuery, defaultSort, sortOrdersFor, handleSortChange, restoreDefaultSortIndicator } = useColumnSort({
 *   onChange: () => {
 *     page.value = 1;
 *     void load();
 *   },
 * });
 * // 请求列表接口时透传 sortQuery.value（{ sortField, sortOrder }）
 * ```
 */
export type ColumnSortOrder = 'asc' | 'desc';

/** 列排序状态（始终有生效字段与方向） */
export interface ColumnSortState {
  sortField: string;
  sortOrder: ColumnSortOrder;
}

export const DEFAULT_COLUMN_SORT_FIELD = 'createdAt';
export const DEFAULT_COLUMN_SORT_ORDER: ColumnSortOrder = 'desc';

/** Element Plus `sort-change` 载荷（仅取所需字段） */
export interface ElTableSortChange {
  prop?: string | null;
  order?: string | null;
}

/** el-table 列可用的 sort-orders 元素 */
export type ElTableSortOrderOption = 'ascending' | 'descending' | null;

/** 可传入 el-table 实例（取 store 以同步表头排序指示器） */
export interface TableSortHandle {
  store?: {
    commit?: (name: string, options: Record<string, unknown>) => void;
  } | null;
}

export interface ColumnSortOptions {
  /** 默认排序字段（缺省 createdAt；无 createdAt 的特殊列表可自定义或配合前端排序） */
  defaultField?: string;
  /** 默认排序方向（缺省 desc） */
  defaultOrder?: ColumnSortOrder;
  /** 排序变化（含取消回默认）后的回调：用于重置到第 1 页并重新加载列表 */
  onChange?: (state: ColumnSortState) => void;
}

function elementOrderOf(order: ColumnSortOrder): 'ascending' | 'descending' {
  return order === 'asc' ? 'ascending' : 'descending';
}

/** 默认排序列的 sort-orders（两态循环，避免默认降序首次点击即被清空） */
const DEFAULT_FIELD_SORT_ORDERS: ElTableSortOrderOption[] = ['ascending', 'descending'];
/** 其它列的 sort-orders（升序 → 降序 → 取消回默认） */
const STANDARD_SORT_ORDERS: ElTableSortOrderOption[] = ['ascending', 'descending', null];

export function useColumnSort(options: ColumnSortOptions = {}) {
  const defaultField = options.defaultField ?? DEFAULT_COLUMN_SORT_FIELD;
  const defaultOrder = options.defaultOrder ?? DEFAULT_COLUMN_SORT_ORDER;
  const sortField = ref(defaultField);
  const sortOrder = ref<ColumnSortOrder>(defaultOrder);

  /** 当前是否处于默认排序（字段与方向均与默认一致） */
  const isDefaultSort = computed(() => sortField.value === defaultField && sortOrder.value === defaultOrder);

  /** 传给列表接口的排序查询参数（始终输出生效字段与方向，含默认值） */
  const sortQuery = computed<ColumnSortState>(() => ({
    sortField: sortField.value,
    sortOrder: sortOrder.value,
  }));

  /** 传给 el-table `:default-sort` 的默认排序展示（默认列不在表格中时 Element Plus 自动忽略） */
  const defaultSort = computed(() => ({
    prop: defaultField,
    order: elementOrderOf(defaultOrder),
  }));

  /**
   * 列头排序循环：asc → desc → 取消回默认。
   * 默认排序列的 `sort-orders` 仅保留升/降两态（默认方向已展示降序箭头，首次点击直接切升序），
   * 其它列使用 Element Plus 缺省三态（升序 → 降序 → 取消）。
   */
  function sortOrdersFor(field: string): ElTableSortOrderOption[] {
    return field === defaultField ? DEFAULT_FIELD_SORT_ORDERS : STANDARD_SORT_ORDERS;
  }

  /** 直接设置排序状态（不触发 onChange） */
  function setSort(field: string, order: ColumnSortOrder): void {
    sortField.value = field;
    sortOrder.value = order;
  }

  /** 重置为默认排序状态（不触发 onChange；调用方按需自行重新加载） */
  function resetSort(): void {
    setSort(defaultField, defaultOrder);
  }

  /**
   * Element Plus `@sort-change` 处理器：
   * - ascending → asc；descending → desc；
   * - null（再次点击取消）→ 回到默认 createdAt 倒序；
   * 更新状态后总是调用 onChange，由调用方重置页码并重新加载（服务端排序）。
   */
  function handleSortChange(payload: ElTableSortChange | null | undefined): void {
    const prop = payload?.prop;
    const order = payload?.order;
    if (!prop || !order) {
      setSort(defaultField, defaultOrder);
    } else if (order === 'ascending') {
      setSort(prop, 'asc');
    } else if (order === 'descending') {
      setSort(prop, 'desc');
    } else {
      setSort(defaultField, defaultOrder);
    }
    options.onChange?.(sortQuery.value);
  }

  /**
   * 取消排序回到默认后恢复表头默认排序指示器（若默认列可见）：
   * 通过 el-table 的 store 静默提交默认排序，不再次触发 sort-change。
   */
  function restoreDefaultSortIndicator(table: TableSortHandle | null | undefined): void {
    table?.store?.commit?.('sort', {
      prop: defaultField,
      order: elementOrderOf(defaultOrder),
      init: true,
    });
  }

  return {
    sortField,
    sortOrder,
    sortQuery,
    isDefaultSort,
    defaultSort,
    sortOrdersFor,
    setSort,
    resetSort,
    handleSortChange,
    restoreDefaultSortIndicator,
  };
}

export type ColumnSortHandle = ReturnType<typeof useColumnSort>;
