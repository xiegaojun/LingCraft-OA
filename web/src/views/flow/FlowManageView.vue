<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { deleteFlow, fetchFlows } from '@/api/flows';
import { ApiError } from '@/api/http';
import type { FlowItem, MenuItem } from '@/types/api';
import FlowDesigner from './FlowDesigner.vue';

/**
 * 流程设计列表页：在「流程设计」内置菜单的窗口中渲染（table：搜索/新增/编辑/删除）。
 * 新增/编辑进入 LogicFlow 流程设计器，保存即生效。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const flows = ref<FlowItem[]>([]);
const loading = ref(false);
const loadError = ref('');
const keyword = ref('');
const mode = ref<'list' | 'designer'>('list');
const editingFlow = ref<FlowItem | null>(null);

/** 按名称搜索过滤流程 */
const filteredFlows = computed<FlowItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) {
    return flows.value;
  }
  return flows.value.filter((flow) => flow.name.toLowerCase().includes(kw));
});

const designerKey = computed(() => (editingFlow.value ? `flow-${editingFlow.value.id}` : 'flow-new'));

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    flows.value = await fetchFlows();
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '流程加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function openCreate(): void {
  editingFlow.value = null;
  mode.value = 'designer';
}

function openEdit(flow: FlowItem): void {
  editingFlow.value = flow;
  mode.value = 'designer';
}

function backToList(): void {
  editingFlow.value = null;
  mode.value = 'list';
}

async function handleSaved(): Promise<void> {
  backToList();
  await load();
}

async function handleDelete(flow: FlowItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除流程「${flow.name}」吗？删除不影响审批中的流程实例（实例使用发起时的流程定义快照）。`,
      '删除流程',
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
    await deleteFlow(flow.id);
    ElMessage.success('流程已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

function formLabel(flow: FlowItem): string {
  return flow.formName || `#${flow.formId}`;
}
</script>

<template>
  <div class="flow-manage-page" data-testid="flow-manage-page" :data-menu-code="props.menu.code ?? ''">
    <FlowDesigner
      v-if="mode === 'designer'"
      :key="designerKey"
      :flow="editingFlow"
      @saved="handleSaved"
      @cancel="backToList"
    />

    <template v-else>
      <header class="manage-toolbar">
        <el-input
          v-model="keyword"
          class="manage-search"
          placeholder="搜索流程名称"
          clearable
          size="small"
          data-testid="flow-search-input"
        />
        <el-button type="primary" size="small" data-testid="flow-create-btn" @click="openCreate">
          新增流程
        </el-button>
      </header>

      <div v-if="loadError" class="manage-error" data-testid="flow-load-error">
        <span>{{ loadError }}</span>
        <el-button size="small" type="primary" @click="load">重新加载</el-button>
      </div>

      <el-table
        v-else
        v-loading="loading"
        :data="filteredFlows"
        row-key="id"
        size="small"
        border
        empty-text="暂无流程，点击「新增流程」创建"
        data-testid="flow-table"
      >
        <el-table-column prop="id" label="ID" width="64" align="center" />
        <el-table-column prop="name" label="流程名称" min-width="140" show-overflow-tooltip />
        <el-table-column label="绑定表单" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ formLabel(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="节点数" width="80" align="center">
          <template #default="{ row }">{{ row.definition.nodes.length }}</template>
        </el-table-column>
        <el-table-column label="审批节点" width="90" align="center">
          <template #default="{ row }">
            {{ row.definition.nodes.filter((node: { type: string }) => node.type === 'approval').length }}
          </template>
        </el-table-column>
        <el-table-column prop="updatedAt" label="更新时间" width="158" show-overflow-tooltip />
        <el-table-column label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="flow-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button size="small" link type="danger" data-testid="flow-delete-btn" @click="handleDelete(row)">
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
.flow-manage-page {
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
