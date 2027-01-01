import { computed, getCurrentScope, onScopeDispose, ref, type Ref } from 'vue';
import { ApiError } from '@/api/http';
import {
  useColumnSort,
  type ColumnSortHandle,
  type ColumnSortOptions,
  type ColumnSortOrder,
  type ElTableSortChange,
} from '@/composables/useColumnSort';
import {
  useTablePrefs,
  LIST_PAGE_SIZES,
  DEFAULT_LIST_PAGE_SIZE,
  type TablePrefsHandle,
} from '@/composables/useTablePrefs';
import type { ListPage } from '@/types/api';

// 每页条数常量 canonical 定义在 useTablePrefs（持久化层），此处 re-export 保持既有引用不变
export { LIST_PAGE_SIZES, DEFAULT_LIST_PAGE_SIZE };

export interface PagedListQuery {
  keyword: string;
  page: number;
  pageSize: number;
  /** 列排序字段/方向：仅 sort: true 时随查询参数发送（ADR-0026） */
  sortField?: string;
  sortOrder?: ColumnSortOrder;
}

interface SelectionTableHandle {
  clearSelection?: () => void;
  store?: { commit?: (name: string, options: Record<string, unknown>) => void } | null;
}

export interface PagedListOptions {
  initialPageSize?: number;
  tableKey?: string;
  /**
   * 接入列排序（ADR-0026，默认关闭以兼容尚未支持排序参数的列表接口）：
   * 传 true 或 useColumnSort 选项；开启后每次 load 透传 sortField/sortOrder，
   * 排序变化重置到第 1 页并重新加载（服务端排序），不持久化。
   */
  sort?: boolean | ColumnSortOptions;
}

/**
 * 管理列表通用状态：名称搜索（输入框 + 已应用关键字）、分页、加载/错误、勾选与批量删除后的刷新。
 * fetchPage 可选接收第二个参数 AbortSignal；每次 load 会 abort 上一次请求并用递增序号忽略过期响应，防快速切换乱序覆盖。
 * 传 options.sort 时同时接入共享列排序（默认 createdAt 倒序、单列点击切换、取消回默认）。
 */
export function usePagedList<T extends { id: number }>(
  fetchPage: (query: PagedListQuery, signal?: AbortSignal) => Promise<ListPage<T>>,
  errorMessage: string,
  options?: PagedListOptions,
) {
  const items = ref([]) as Ref<T[]>;
  const total = ref(0);
  const page = ref(1);
  /** 表格本地偏好（列宽 + pageSize）：传入稳定 tableKey 时按「用户 + 表身份」持久化，否则不持久化 */
  const tablePrefs: TablePrefsHandle = useTablePrefs(options?.tableKey ?? null);
  const sortEnabled = Boolean(options?.sort);
  const columnSort: ColumnSortHandle = useColumnSort({
    ...(typeof options?.sort === 'object' ? options.sort : {}),
    onChange: () => {
      page.value = 1;
      void load();
    },
  });
  const initialPageSize = options?.initialPageSize ?? DEFAULT_LIST_PAGE_SIZE;
  const validatedInitial = (LIST_PAGE_SIZES as readonly number[]).includes(initialPageSize)
    ? initialPageSize
    : DEFAULT_LIST_PAGE_SIZE;
  const pageSize = ref<number>(tablePrefs.getPageSize(validatedInitial));
  /** 输入框绑定的关键字（点击搜索/回车后才生效） */
  const keywordInput = ref('');
  /** 已生效的关键字 */
  const keyword = ref('');
  const loading = ref(false);
  const loadError = ref('');
  const tableRef = ref<SelectionTableHandle | null>(null);
  const selectedRows = ref([]) as Ref<T[]>;
  const selectedCount = computed(() => selectedRows.value.length);
  const selectedIds = computed(() => selectedRows.value.map((row) => row.id));

  let activeController: AbortController | null = null;
  let requestSeq = 0;

  if (getCurrentScope()) {
    onScopeDispose(() => {
      requestSeq += 1;
      activeController?.abort();
    });
  }

  /** 表格实例设置函数（模板 `:ref="setTableRef"`），用于批量删除/刷新后清空表格内部勾选态 */
  function setTableRef(instance: unknown): void {
    tableRef.value = (instance as SelectionTableHandle | null) ?? null;
  }

  /** 清空勾选（含表格内部勾选状态） */
  function clearSelection(): void {
    tableRef.value?.clearSelection?.();
    selectedRows.value = [];
  }

  async function load(): Promise<void> {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const seq = ++requestSeq;
    loading.value = true;
    loadError.value = '';
    try {
      const query: PagedListQuery = { keyword: keyword.value, page: page.value, pageSize: pageSize.value };
      if (sortEnabled) {
        query.sortField = columnSort.sortField.value;
        query.sortOrder = columnSort.sortOrder.value;
      }
      const result = await fetchPage(query, controller.signal);
      if (seq !== requestSeq || controller.signal.aborted) {
        return;
      }
      items.value = result.list;
      total.value = result.total;
      page.value = result.page;
      pageSize.value = result.pageSize;
      clearSelection();
    } catch (error) {
      // 主动取消与过期请求不写错误态（拦截器会把 axios CanceledError 包成 ApiError，故以 signal/seq 为准）
      if (seq !== requestSeq || controller.signal.aborted) {
        return;
      }
      loadError.value = error instanceof ApiError ? error.message : errorMessage;
    } finally {
      if (seq === requestSeq) {
        loading.value = false;
      }
    }
  }

  /** 点击搜索/回车：应用输入框关键字并回到第 1 页重新加载 */
  function search(): void {
    keyword.value = keywordInput.value.trim();
    page.value = 1;
    void load();
  }

  /** 点击重置：清空关键字与额外筛选（回调）并回到第 1 页重新加载（保留每页条数） */
  function reset(resetExtra?: () => void): void {
    keywordInput.value = '';
    keyword.value = '';
    page.value = 1;
    resetExtra?.();
    void load();
  }

  function handlePageChange(nextPage: number): void {
    page.value = nextPage;
    void load();
  }

  function handlePageSizeChange(nextSize: number): void {
    pageSize.value = nextSize;
    tablePrefs.savePageSize(nextSize);
    page.value = 1;
    void load();
  }

  function handleSelectionChange(rows: T[]): void {
    selectedRows.value = rows;
  }

  /** 批量删除成功后调用：若当前页被删空且不是第 1 页则回退一页，然后重新加载并清空勾选 */
  async function reloadAfterBatchDelete(deletedCount: number): Promise<void> {
    if (page.value > 1 && items.value.length <= deletedCount) {
      page.value -= 1;
    }
    clearSelection();
    await load();
  }

  /** el-table 列头排序变化：更新排序状态、重置到第 1 页并重新加载；取消排序后恢复默认列头指示器 */
  function handleSortChange(payload: ElTableSortChange | null | undefined): void {
    columnSort.handleSortChange(payload);
    if (!payload?.order) {
      columnSort.restoreDefaultSortIndicator(tableRef.value);
    }
  }

  return {
    items,
    total,
    page,
    pageSize,
    tablePrefs,
    keywordInput,
    keyword,
    loading,
    loadError,
    setTableRef,
    selectedRows,
    selectedCount,
    selectedIds,
    load,
    search,
    reset,
    handlePageChange,
    handlePageSizeChange,
    handleSelectionChange,
    clearSelection,
    reloadAfterBatchDelete,
    sortField: columnSort.sortField,
    sortOrder: columnSort.sortOrder,
    defaultSort: columnSort.defaultSort,
    sortOrdersFor: columnSort.sortOrdersFor,
    resetSort: columnSort.resetSort,
    handleSortChange,
  };
}
