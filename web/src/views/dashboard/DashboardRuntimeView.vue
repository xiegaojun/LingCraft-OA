<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { fetchDashboard, fetchDashboardData } from '@/api/dashboards';
import { ApiError } from '@/api/http';
import type { DashboardChart, DashboardChartData, DashboardItem, MenuItem } from '@/types/api';
import DashboardChartView from './DashboardChart.vue';
import { CHART_TYPE_LABELS, chartDisplayTitle } from './dashboard-rules';

/**
 * 看板运行时窗口（看板类菜单）：按看板定义保存的布局（12 列网格坐标）只读渲染全部图表卡片，
 * 并拉取聚合数据（GET /api/dashboards/:id/data）逐图表展示；无编辑入口。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const dashboardId = computed(() => {
  const parsed = Number(props.menu.target);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
});

const loading = ref(true);
const loadError = ref('');
const dashboard = ref<DashboardItem | null>(null);
const chartData = ref<Record<string, DashboardChartData>>({});

/** 按保存的网格坐标（先行后列）排序渲染，保证 DOM 顺序稳定 */
const sortedCharts = computed<DashboardChart[]>(() => {
  const charts = [...(dashboard.value?.charts ?? [])];
  return charts.sort(
    (a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x || a.id.localeCompare(b.id),
  );
});

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  const id = dashboardId.value;
  if (id === null) {
    loadError.value = '看板菜单未绑定目标看板';
    loading.value = false;
    return;
  }
  try {
    const [definition, data] = await Promise.all([fetchDashboard(id), fetchDashboardData(id)]);
    dashboard.value = definition;
    const map: Record<string, DashboardChartData> = {};
    for (const item of data.charts) {
      map[item.chartId] = item;
    }
    chartData.value = map;
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '看板加载失败，请稍后重试';
    dashboard.value = null;
    chartData.value = {};
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function cardStyle(chart: DashboardChart): Record<string, string> {
  return {
    gridColumn: `${chart.layout.x + 1} / span ${chart.layout.w}`,
    gridRow: `${chart.layout.y + 1} / span ${chart.layout.h}`,
  };
}
</script>

<template>
  <div class="dashboard-runtime" data-testid="dashboard-runtime-page" :data-dashboard-id="dashboardId ?? ''">
    <header class="runtime-toolbar">
      <div class="runtime-heading">
        <span class="runtime-title" data-testid="dashboard-runtime-title">{{ dashboard?.name || menu.name }}</span>
        <span class="runtime-subtitle">只读统计 · 共 {{ dashboard?.charts.length ?? 0 }} 个图表</span>
      </div>
      <el-button size="small" :loading="loading" data-testid="dashboard-runtime-refresh" @click="load">
        刷新数据
      </el-button>
    </header>

    <div v-if="loading" class="runtime-message" data-testid="dashboard-runtime-loading">加载中…</div>
    <div v-else-if="loadError" class="runtime-error" data-testid="dashboard-runtime-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>
    <div v-else-if="sortedCharts.length === 0" class="runtime-message" data-testid="dashboard-runtime-empty">
      该看板暂无图表。
    </div>
    <div v-else class="runtime-grid" data-testid="dashboard-runtime">
      <article
        v-for="chart in sortedCharts"
        :key="chart.id"
        class="runtime-card"
        :style="cardStyle(chart)"
        data-testid="dashboard-chart-card"
        :data-chart-id="chart.id"
        :data-chart-type="chart.type"
      >
        <header class="runtime-card-head">
          <span class="runtime-card-title" data-testid="dashboard-chart-title">
            {{ chartDisplayTitle(chart.type, chart.title) }}
          </span>
          <span class="runtime-card-badge">{{ CHART_TYPE_LABELS[chart.type] }}</span>
        </header>
        <div class="runtime-card-body">
          <DashboardChartView :chart="chart" :data="chartData[chart.id] ?? null" />
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.dashboard-runtime {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  box-sizing: border-box;
  padding: 12px 14px 16px;
  overflow: hidden;
  background: #f8fafc;
  user-select: text;
}

.runtime-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: none;
}

.runtime-heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.runtime-title {
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.runtime-subtitle {
  flex: none;
  font-size: 12px;
  color: #64748b;
}

.runtime-message {
  padding: 24px 12px;
  font-size: 13px;
  color: #94a3b8;
  text-align: center;
}

.runtime-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  color: #b91c1c;
  background: rgba(254, 226, 226, 0.8);
}

.runtime-grid {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  grid-auto-rows: 30px;
  gap: 10px;
  align-content: start;
}

.runtime-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}

.runtime-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 6px 10px;
  border-bottom: 1px solid #e2e8f0;
  background: #f1f5f9;
}

.runtime-card-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
}

.runtime-card-badge {
  flex: none;
  font-size: 11px;
  color: #64748b;
}

.runtime-card-body {
  flex: 1;
  min-height: 0;
  padding: 6px 8px 8px;
}
</style>
