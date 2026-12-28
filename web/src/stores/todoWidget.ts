import { ref } from 'vue';
import { defineStore } from 'pinia';
import { fetchTodoTasks } from '@/api/flows';
import { ApiError } from '@/api/http';
import type { FlowTodoItem } from '@/types/api';

/** 待办浮窗轮询间隔：60 秒（进入桌面即加载，之后按此间隔刷新） */
export const TODO_WIDGET_POLL_MS = 60_000;
/** 待办浮窗拉取条数：工作台待办接口为统一分页形状（默认每页 10 条），浮窗一次取最大页宽展示全部待办 */
export const TODO_WIDGET_PAGE_SIZE = 100;

/**
 * 待办浮窗数据：复用 GET /api/flow-center/todo（统一分页形状，取最大页宽）；进入桌面加载 + 60s 轮询；
 * 请求失败保留上次数据并记录错误（可重试）；切换用户/退出登录清空，避免残留他人待办。
 */
export const useTodoWidgetStore = defineStore('todoWidget', () => {
  const items = ref<FlowTodoItem[]>([]);
  /** 待办总数（来自分页响应的 total，用于徽标与展开文案） */
  const total = ref(0);
  const loading = ref(false);
  /** 是否已成功加载过当前用户的待办（区分「尚未加载」与「暂无待办」） */
  const loaded = ref(false);
  const error = ref('');
  /** 当前待办归属的用户 id（用于识别切换用户） */
  const ownerUserId = ref<number | null>(null);

  let timer: number | undefined;
  /** 请求序号：用户切换/重置或并发刷新后丢弃过期响应 */
  let requestSeq = 0;

  function stopTimer(): void {
    if (timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }

  /** 拉取最新待办：成功替换列表并清除错误；失败保留上次数据并给出错误文案 */
  async function refresh(): Promise<void> {
    const seq = ++requestSeq;
    loading.value = true;
    try {
      const page = await fetchTodoTasks({ page: 1, pageSize: TODO_WIDGET_PAGE_SIZE });
      if (seq !== requestSeq) return;
      items.value = page.list;
      total.value = page.total;
      loaded.value = true;
      error.value = '';
    } catch (err) {
      if (seq !== requestSeq) return;
      error.value = err instanceof ApiError && err.message ? err.message : '待办加载失败，请稍后重试';
    } finally {
      if (seq === requestSeq) {
        loading.value = false;
      }
    }
  }

  /** 仅在待办浮窗已启用（已绑定当前用户）时刷新；未启用时不做请求 */
  function refreshIfActive(): void {
    if (ownerUserId.value === null) return;
    void refresh();
  }

  /** 以指定用户身份开始轮询：切换用户时先清空上一个用户的待办，立即加载并每 60s 轮询 */
  function start(userId: number): void {
    if (ownerUserId.value !== userId) {
      requestSeq += 1;
      items.value = [];
      total.value = 0;
      loading.value = false;
      loaded.value = false;
      error.value = '';
      ownerUserId.value = userId;
    }
    stopTimer();
    timer = window.setInterval(() => {
      void refresh();
    }, TODO_WIDGET_POLL_MS);
    void refresh();
  }

  /** 停止轮询并清空待办（退出登录/切换用户/组件卸载） */
  function reset(): void {
    stopTimer();
    requestSeq += 1;
    items.value = [];
    total.value = 0;
    loading.value = false;
    loaded.value = false;
    error.value = '';
    ownerUserId.value = null;
  }

  return {
    items,
    total,
    loading,
    loaded,
    error,
    ownerUserId,
    refresh,
    refreshIfActive,
    start,
    reset,
  };
});
