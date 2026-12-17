<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { deleteDashboard, fetchDashboards } from '@/api/dashboards';
import { ApiError } from '@/api/http';
import type { DashboardChart, DashboardItem, MenuItem } from '@/types/api';
import DashboardDesigner from './DashboardDesigner.vue';

/** 看板设计列表页：在「看板设计」内置菜单的窗口中渲染（table：搜索/新增/编辑/删除） */
defineProps<{
  menu: MenuItem;
}>();

const dashboards = ref<DashboardItem[]>([]);
const loading = ref(false);
const loadError = ref('');
const keyword = ref('');
const mode = ref<'list' | 'designer'>('list');
const editingDashboard = ref<DashboardItem | null>(null);

/** 按名称搜索过滤看板 */
const filteredDashboards = computed<DashboardItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) {
    return dashboards.value;
  }
  return dashboards.value.filter((dashboard) => dashboard.name.toLowerCase().includes(kw));
});

const designerKey = computed(() =>
  editingDashboard.value ? `dashboard-${editingDashboard.value.id}` : 'dashboard-new',
);

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    dashboards.value = await fetchDashboards();
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '看板加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function openCreate(): void {
  editingDashboard.value = null;
  mode.value = 'designer';
}

function openEdit(dashboard: DashboardItem): void {
  editingDashboard.value = dashboard;
  mode.value = 'designer';
}

function backToList(): void {
  editingDashboard.value = null;
  mode.value = 'list';
}

async function handleSaved(): Promise<void> {
  backToList();
  await load();
}

function chartSummary(charts: DashboardChart[]): string {
  return charts.map((chart) => chart.title || chart.type).join('、') || '—';
}

async function handleDelete(dashboard: DashboardItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除看板「${dashboard.name}」吗？删除仅软删看板定义，不会影响数据源表单及其数据。`,
      '删除看板',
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
    await deleteDashboard(dashboard.id);
    ElMessage.success('看板已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="dashboard-manage-page" data-testid="dashboard-manage-page">
    <DashboardDesigner
      v-if="mode === 'designer'"
      :key="designerKey"
      :dashboard="editingDashboard"
      @saved="handleSaved"
      @cancel="backToList"
    />

    <template v-else>
      <header class="manage-toolbar">
        <el-input
          v-model="keyword"
          class="manage-search"
          placeholder="搜索看板名称"
          clearable
          size="small"
          data-testid="dashboard-search-input"
        />
        <el-button type="primary" size="small" data-testid="dashboard-create-btn" @click="openCreate">
          新增看板
        </el-button>
      </header>

      <div v-if="loadError" class="manage-error" data-testid="dashboard-load-error">
        <span>{{ loadError }}</span>
        <el-button size="small" type="primary" @click="load">重新加载</el-button>
      </div>

      <el-table
        v-else
        v-loading="loading"
        :data="filteredDashboards"
        row-key="id"
        size="small"
        border
        empty-text="暂无看板，点击「新增看板」创建"
        data-testid="dashboard-table"
      >
        <el-table-column prop="id" label="ID" width="64" align="center" />
        <el-table-column prop="name" label="看板名称" min-width="160" show-overflow-tooltip />
        <el-table-column label="图表数" width="90" align="center">
          <template #default="{ row }">{{ row.charts.length }}</template>
        </el-table-column>
        <el-table-column label="图表组成" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ chartSummary(row.charts) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="updatedAt" label="更新时间" width="158" show-overflow-tooltip />
        <el-table-column label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="dashboard-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button size="small" link type="danger" data-testid="dashboard-delete-btn" @click="handleDelete(row)">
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
.dashboard-manage-page {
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
