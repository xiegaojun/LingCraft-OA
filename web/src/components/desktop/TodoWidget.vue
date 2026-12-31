<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import { useTodoWidgetStore } from '@/stores/todoWidget';
import type { FlowTodoItem } from '@/types/api';

/** 收起时展示的待办摘要条数（展开后显示完整列表） */
const SUMMARY_LIMIT = 3;

const auth = useAuthStore();
const desktop = useDesktopStore();
const todo = useTodoWidgetStore();

const expanded = ref(false);

const visibleItems = computed<FlowTodoItem[]>(() => (expanded.value ? todo.items : todo.items.slice(0, SUMMARY_LIMIT)));

function startForCurrentUser(): void {
  if (auth.user) {
    todo.start(auth.user.id);
  }
}

onMounted(() => {
  startForCurrentUser();
});

// 切换用户时按新用户重新加载并清空上一位用户的待办
watch(
  () => auth.user?.id,
  () => {
    expanded.value = false;
    startForCurrentUser();
  },
);

onBeforeUnmount(() => {
  todo.reset();
});

function toggleExpanded(): void {
  expanded.value = !expanded.value;
}

function refresh(): void {
  void todo.refresh();
}

/**
 * 点击待办摘要：打开与视图「查看」一致的记录只读详情页（表单运行时只读详情，按当前用户身份显示流程按钮）。
 * 浮窗无宿主窗口：经 desktop.openRecordDetail 优先打开该表单菜单窗口根标签只读详情，无表单菜单权限时打开工作台窗口再开子标签。
 */
function openItem(item: FlowTodoItem): void {
  desktop.openRecordDetail(item);
}
</script>

<template>
  <section class="todo-widget" data-testid="todo-widget" aria-label="待办浮窗">
    <header class="todo-widget-head">
      <span class="todo-widget-title">我的待办</span>
      <span class="todo-widget-badge" data-testid="todo-widget-badge">{{ todo.total }}</span>
      <button
        type="button"
        class="todo-widget-refresh"
        data-testid="todo-widget-refresh"
        title="刷新待办"
        aria-label="刷新待办"
        :disabled="todo.loading"
        @click="refresh"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M13.2 8a5.2 5.2 0 1 1-1.6-3.75"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
          <path d="M13.4 2.2v3.2h-3.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>
    </header>

    <div v-if="todo.error" class="todo-widget-error" data-testid="todo-widget-error" role="alert">
      <span class="todo-widget-error-text">{{ todo.error }}</span>
      <button type="button" class="todo-widget-retry" data-testid="todo-widget-retry" @click="refresh">重试</button>
    </div>

    <div v-if="!todo.loaded && todo.loading" class="todo-widget-loading" data-testid="todo-widget-loading">加载中…</div>
    <div v-else-if="todo.loaded && todo.items.length === 0" class="todo-widget-empty" data-testid="todo-widget-empty">
      暂无待办
    </div>
    <template v-else-if="todo.items.length > 0">
      <ul class="todo-widget-list" :class="{ 'is-expanded': expanded }" data-testid="todo-widget-list">
        <li v-for="item in visibleItems" :key="item.taskId">
          <button
            type="button"
            class="todo-widget-item"
            data-testid="todo-widget-item"
            :data-task-id="item.taskId"
            :title="`${item.formName} / ${item.recordTitle}`"
            @click="openItem(item)"
          >
            <span class="todo-widget-item-title">{{ item.recordTitle }}</span>
            <span class="todo-widget-item-meta">{{ item.flowName }} · {{ item.nodeName }}</span>
            <span class="todo-widget-item-sub">
              <span>{{ item.initiatorName || '—' }}</span>
              <span aria-hidden="true">·</span>
              <span>{{ item.startedAt || '—' }}</span>
            </span>
          </button>
        </li>
      </ul>
      <button
        v-if="todo.items.length > SUMMARY_LIMIT"
        type="button"
        class="todo-widget-toggle"
        data-testid="todo-widget-toggle"
        @click="toggleExpanded"
      >
        {{ expanded ? '收起' : `展开全部（${todo.total}）` }}
      </button>
    </template>
  </section>
</template>
