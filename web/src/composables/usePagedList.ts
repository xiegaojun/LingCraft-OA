import { computed, ref, type Ref } from 'vue';
import { ApiError } from '@/api/http';
import type { ListPage } from '@/types/api';

/** 每页条数选项（与服务端允许值一致） */
export const LIST_PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_LIST_PAGE_SIZE = 10;

export interface PagedListQuery {
  keyword: string;
  page: number;
  pageSize: number;
}

interface SelectionTableHandle {
  clearSelection?: () => void;
}

/**
 * 管理列表通用状态：名称搜索（输入框 + 已应用关键字）、分页、加载/错误、勾选与批量删除后的刷新。
 * 模块可额外维护自己的筛选条件（如所属菜单、数据源表单），在 fetchPage 闭包中读取，并在 reset 回调中清空。
 */
export function usePagedList<T extends { id: number }>(
  fetchPage: (query: PagedListQuery) => Promise<ListPage<T>>,
  errorMessage: string,
  options?: { initialPageSize?: number },
) {
  const items = ref([]) as Ref<T[]>;
  const total = ref(0);
  const page = ref(1);
  const initialPageSize = options?.initialPageSize ?? DEFAULT_LIST_PAGE_SIZE;
  const pageSize = ref<number>(
    (LIST_PAGE_SIZES as readonly number[]).includes(initialPageSize) ? initialPageSize : DEFAULT_LIST_PAGE_SIZE,
  );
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
    loading.value = true;
    loadError.value = '';
    try {
      const result = await fetchPage({ keyword: keyword.value, page: page.value, pageSize: pageSize.value });
      items.value = result.list;
      total.value = result.total;
      page.value = result.page;
      pageSize.value = result.pageSize;
      clearSelection();
    } catch (error) {
      loadError.value = error instanceof ApiError ? error.message : errorMessage;
    } finally {
      loading.value = false;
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

  return {
    items,
    total,
    page,
    pageSize,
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
  };
}
