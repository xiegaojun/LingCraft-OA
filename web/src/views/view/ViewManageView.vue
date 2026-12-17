<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { deleteView, fetchViews } from '@/api/views';
import { ApiError } from '@/api/http';
import type { MenuItem, ViewItem } from '@/types/api';
import ViewDesigner from './ViewDesigner.vue';

/** 视图设计列表页：在「视图设计」内置菜单的窗口中渲染（table：搜索/新增/编辑/删除） */
defineProps<{
  menu: MenuItem;
}>();

const views = ref<ViewItem[]>([]);
const loading = ref(false);
const loadError = ref('');
const keyword = ref('');
const mode = ref<'list' | 'designer'>('list');
const editingView = ref<ViewItem | null>(null);

/** 按名称搜索过滤视图 */
const filteredViews = computed<ViewItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) {
    return views.value;
  }
  return views.value.filter((view) => view.name.toLowerCase().includes(kw));
});

const designerKey = computed(() => (editingView.value ? `view-${editingView.value.id}` : 'view-new'));

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    views.value = await fetchViews();
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '视图加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function openCreate(): void {
  editingView.value = null;
  mode.value = 'designer';
}

function openEdit(view: ViewItem): void {
  editingView.value = view;
  mode.value = 'designer';
}

function backToList(): void {
  editingView.value = null;
  mode.value = 'list';
}

async function handleSaved(): Promise<void> {
  backToList();
  await load();
}

async function handleDelete(view: ViewItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除视图「${view.name}」吗？删除仅软删视图定义，不会影响数据源表单及其数据。`,
      '删除视图',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      },
    );
  } catch {
    return;
  }
  try {
    await deleteView(view.id);
    ElMessage.success('视图已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

function visibleColumnCount(view: ViewItem): number {
  return view.columns.filter((column) => column.visible).length;
}

function sourceLabel(view: ViewItem): string {
  if (view.sourceType === 'api') {
    return '自定义 API';
  }
  const formLabel = view.formName || `#${view.formId}`;
  if (view.sourceType === 'join') {
    return `组合：${formLabel}`;
  }
  return formLabel;
}
</script>

<template>
  <div class="view-manage-page" data-testid="view-manage-page">
    <ViewDesigner
      v-if="mode === 'designer'"
      :key="designerKey"
      :view="editingView"
      @saved="handleSaved"
      @cancel="backToList"
    />

    <template v-else>
      <header class="manage-toolbar">
        <el-input
          v-model="keyword"
          class="manage-search"
          placeholder="搜索视图名称"
          clearable
          size="small"
          data-testid="view-search-input"
        />
        <el-button type="primary" size="small" data-testid="view-create-btn" @click="openCreate">
          新增视图
        </el-button>
      </header>

      <div v-if="loadError" class="manage-error" data-testid="view-load-error">
        <span>{{ loadError }}</span>
        <el-button size="small" type="primary" @click="load">重新加载</el-button>
      </div>

      <el-table
        v-else
        v-loading="loading"
        :data="filteredViews"
        row-key="id"
        size="small"
        border
        empty-text="暂无视图，点击「新增视图」创建"
        data-testid="view-table"
      >
        <el-table-column prop="id" label="ID" width="64" align="center" />
        <el-table-column prop="name" label="视图名称" min-width="140" show-overflow-tooltip />
        <el-table-column label="数据源" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ sourceLabel(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="显示列数" width="90" align="center">
          <template #default="{ row }">{{ visibleColumnCount(row) }}</template>
        </el-table-column>
        <el-table-column label="搜索项" width="80" align="center">
          <template #default="{ row }">{{ row.searchItems.length }}</template>
        </el-table-column>
        <el-table-column label="分页大小" width="90" align="center">
          <template #default="{ row }">{{ row.pageSize }}</template>
        </el-table-column>
        <el-table-column prop="updatedAt" label="更新时间" width="158" show-overflow-tooltip />
        <el-table-column label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="view-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button size="small" link type="danger" data-testid="view-delete-btn" @click="handleDelete(row)">
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </template>
  </div>
</template>

<style scoped>
.view-manage-page {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  padding: 14px 16px 18px;
  box-sizing: border-box;
  user-select: text;
}

.manage-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.manage-search {
  width: 240px;
}

.manage-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  color: #b91c1c;
  background: rgba(254, 226, 226, 0.8);
}

.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
