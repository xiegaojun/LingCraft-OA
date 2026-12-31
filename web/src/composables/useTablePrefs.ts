import { computed, ref, watch } from 'vue';
import { useAuthStore } from '@/stores/auth';

/** 每页条数选项（与服务端允许值一致） */
export const LIST_PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_LIST_PAGE_SIZE = 10;

/**
 * 表格本地偏好（按「用户 + 表身份」持久化到 localStorage）：
 * - 列宽：用户拖拽 el-table 表头后的列宽，覆盖设计器/组件默认列宽；
 * - pageSize：每张表独立记忆的每页条数。
 *
 * 表身份（tableKey）：视图运行时用 `view:<viewId>`，内置应用主列表用稳定 route/组件 key
 * （如 `builtin:user-manage`）。存储键按当前登录用户 id 隔离（`lingcraft_oa_table_prefs_<userId>`），
 * 一个用户一个键，内部按 tableKey 分表存放，跨用户互不影响。内嵌子表单/表格表单（vxe）不接入。
 *
 * 无本地值/未登录/存储不可用时回退调用方传入的设计器列宽或默认 pageSize，绝不抛错阻塞页面。
 */

/** 单张表的本地偏好 */
interface TablePrefs {
  /** 列标识（el-table column-key / prop）→ 拖拽后的列宽（px 整数） */
  widths: Record<string, number>;
  /** 记忆的每页条数（仅允许 LIST_PAGE_SIZES；无记忆为 null） */
  pageSize: number | null;
}

/** 按用户持久化表格偏好的 localStorage 键（与桌面窗口状态键同族） */
export function tablePrefsStorageKey(userId: number): string {
  return `lingcraft_oa_table_prefs_${userId}`;
}

/** el-table header-dragend 回传的列对象（仅取列标识所需字段） */
interface DragendColumn {
  columnKey?: string;
  property?: string;
}

/** 读取并规范化某用户的偏好映射：跳过非法条目，列宽取正整数、pageSize 仅保留允许值 */
function readPrefsMap(storageKey: string): Record<string, TablePrefs> {
  let parsed: unknown;
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return {};
    }
    parsed = JSON.parse(raw);
  } catch {
    // 存储不可用（隐私模式/配额满）或 JSON 损坏：按无本地偏好处理
    return {};
  }
  if (!parsed || typeof parsed !== 'object') {
    return {};
  }
  const map: Record<string, TablePrefs> = {};
  for (const [tableKey, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') {
      continue;
    }
    const entry = value as { widths?: unknown; pageSize?: unknown };
    const widths: Record<string, number> = {};
    if (entry.widths && typeof entry.widths === 'object') {
      for (const [columnKey, width] of Object.entries(entry.widths as Record<string, unknown>)) {
        if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
          widths[columnKey] = Math.round(width);
        }
      }
    }
    const pageSize =
      typeof entry.pageSize === 'number' && (LIST_PAGE_SIZES as readonly number[]).includes(entry.pageSize)
        ? entry.pageSize
        : null;
    map[tableKey] = { widths, pageSize };
  }
  return map;
}

/**
 * 表格本地偏好 composable。tableKey 为表身份（字符串或返回字符串/null 的 getter，null 表示不持久化）。
 * 返回的列宽/pageSize 读取函数具备响应式：拖拽保存后模板覆盖即时生效，刷新后从 localStorage 恢复。
 */
export function useTablePrefs(tableKey: string | null | (() => string | null)) {
  const auth = useAuthStore();
  const userId = computed(() => auth.user?.id ?? null);
  const resolvedKey = computed(() => (typeof tableKey === 'function' ? tableKey() : tableKey));
  const storageKey = computed(() => (userId.value !== null ? tablePrefsStorageKey(userId.value) : null));

  /** 当前用户的全部表偏好（按 tableKey 分表）；用户变化时重新读取，保证跨用户隔离 */
  const prefsMap = ref<Record<string, TablePrefs>>({});
  watch(
    storageKey,
    (key) => {
      prefsMap.value = key ? readPrefsMap(key) : {};
    },
    { immediate: true },
  );

  /**
   * 写入当前用户偏好映射（存储不可用时静默忽略，不影响当前会话）。
   * 同一存储键可能被多个句柄共用（同一页面的多张表各持一个 tableKey）：
   * 先读回磁盘最新快照再合并本表条目，避免后写入的句柄用挂载时的旧快照覆盖其它表已保存的偏好。
   */
  function persist(): void {
    const key = storageKey.value;
    if (!key) {
      return;
    }
    try {
      const latest = readPrefsMap(key);
      const tableKey = resolvedKey.value;
      const own = tableKey ? prefsMap.value[tableKey] : undefined;
      if (tableKey && own) {
        latest[tableKey] = own;
      }
      localStorage.setItem(key, JSON.stringify(latest));
    } catch {
      // 隐私模式/配额满：忽略，本次会话内仍按内存偏好生效
    }
  }

  /** 取得（必要时创建）当前表的偏好条目；未登录或无表身份时返回 null（不持久化） */
  function mutableEntry(): TablePrefs | null {
    const key = resolvedKey.value;
    if (!key || storageKey.value === null) {
      return null;
    }
    let entry = prefsMap.value[key];
    if (!entry) {
      entry = { widths: {}, pageSize: null };
      prefsMap.value[key] = entry;
    }
    return entry;
  }

  /** 本地列宽覆盖：无合法本地值返回 undefined，由调用方回退设计器/组件默认列宽 */
  function columnWidth(columnKey: string): number | undefined {
    const key = resolvedKey.value;
    if (!key) {
      return undefined;
    }
    const width = prefsMap.value[key]?.widths?.[columnKey];
    return typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : undefined;
  }

  /** 保存某列拖拽后的列宽 */
  function saveColumnWidth(columnKey: string, width: number): void {
    if (!columnKey || typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      return;
    }
    const entry = mutableEntry();
    if (!entry) {
      return;
    }
    entry.widths[columnKey] = Math.round(width);
    persist();
  }

  /**
   * el-table `@header-dragend` 处理器：按 column-key（优先）或 prop 识别列并保存拖拽后的列宽。
   * 未设 column-key/prop 的功能列（勾选列、操作列）不持久化。
   */
  function handleHeaderDragend(newWidth: number, _oldWidth: number, column: DragendColumn): void {
    const columnKey = column?.columnKey || column?.property;
    if (!columnKey) {
      return;
    }
    saveColumnWidth(columnKey, newWidth);
  }

  /** 本地记忆的 pageSize：无合法本地值回退 fallback（设计器配置或默认 10） */
  function getPageSize(fallback: number): number {
    const key = resolvedKey.value;
    const size = key ? prefsMap.value[key]?.pageSize : null;
    return typeof size === 'number' && (LIST_PAGE_SIZES as readonly number[]).includes(size) ? size : fallback;
  }

  /** 保存当前表 pageSize（仅允许 LIST_PAGE_SIZES） */
  function savePageSize(size: number): void {
    if (!(LIST_PAGE_SIZES as readonly number[]).includes(size)) {
      return;
    }
    const entry = mutableEntry();
    if (!entry) {
      return;
    }
    entry.pageSize = size;
    persist();
  }

  return {
    columnWidth,
    saveColumnWidth,
    handleHeaderDragend,
    getPageSize,
    savePageSize,
  };
}

export type TablePrefsHandle = ReturnType<typeof useTablePrefs>;
