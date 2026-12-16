<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { deleteForm, fetchForms } from '@/api/forms';
import { ApiError } from '@/api/http';
import type { FormItem, MenuItem } from '@/types/api';
import FormDesigner from './FormDesigner.vue';

/** 表单设计列表页：在「表单设计」内置菜单的窗口中渲染（table：搜索/新增/编辑/软删） */
defineProps<{
  menu: MenuItem;
}>();

const forms = ref<FormItem[]>([]);
const loading = ref(false);
const loadError = ref('');
const keyword = ref('');
const mode = ref<'list' | 'designer'>('list');
const editingForm = ref<FormItem | null>(null);

/** 按名称/表名搜索过滤表单 */
const filteredForms = computed<FormItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) {
    return forms.value;
  }
  return forms.value.filter(
    (form) => form.name.toLowerCase().includes(kw) || form.tableName.toLowerCase().includes(kw),
  );
});

const designerKey = computed(() => (editingForm.value ? `form-${editingForm.value.id}` : 'form-new'));

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    forms.value = await fetchForms();
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '表单加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function openCreate(): void {
  editingForm.value = null;
  mode.value = 'designer';
}

function openEdit(form: FormItem): void {
  editingForm.value = form;
  mode.value = 'designer';
}

function backToList(): void {
  editingForm.value = null;
  mode.value = 'list';
}

async function handleSaved(): Promise<void> {
  backToList();
  await load();
}

async function handleDelete(form: FormItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除表单「${form.name}」吗？删除仅软删表单定义，不会删除已建的业务表与已有数据。`,
      '删除表单',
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
    await deleteForm(form.id);
    ElMessage.success('表单已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="form-manage-page" data-testid="form-manage-page">
    <FormDesigner
      v-if="mode === 'designer'"
      :key="designerKey"
      :form="editingForm"
      @saved="handleSaved"
      @cancel="backToList"
    />

    <template v-else>
      <header class="manage-toolbar">
        <el-input
          v-model="keyword"
          class="manage-search"
          placeholder="搜索表单名称或表名"
          clearable
          size="small"
          data-testid="form-search-input"
        />
        <el-button type="primary" size="small" data-testid="form-create-btn" @click="openCreate">
          新增表单
        </el-button>
      </header>

      <div v-if="loadError" class="manage-error" data-testid="form-load-error">
        <span>{{ loadError }}</span>
        <el-button size="small" type="primary" @click="load">重新加载</el-button>
      </div>

      <el-table
        v-else
        v-loading="loading"
        :data="filteredForms"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的表单"
        data-testid="form-table"
      >
        <el-table-column prop="id" label="ID" width="64" align="center" />
        <el-table-column prop="name" label="表单名称" min-width="140" show-overflow-tooltip />
        <el-table-column label="业务表名" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <code class="form-table-name">{{ row.tableName }}</code>
          </template>
        </el-table-column>
        <el-table-column label="字段数" width="80" align="center">
          <template #default="{ row }">{{ row.fields.length }}</template>
        </el-table-column>
        <el-table-column prop="updatedAt" label="更新时间" width="158" show-overflow-tooltip />
        <el-table-column label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="form-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button size="small" link type="danger" data-testid="form-delete-btn" @click="handleDelete(row)">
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
.form-manage-page {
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

.form-table-name {
  font-size: 12px;
  color: #334155;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
