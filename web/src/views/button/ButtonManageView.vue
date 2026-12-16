<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { fetchButtonOptions, createButton, deleteButton, fetchButtons, updateButton } from '@/api/buttons';
import { ApiError } from '@/api/http';
import type { ButtonItem, MenuItem } from '@/types/api';

/** 按钮管理页面：在「按钮管理」内置菜单的窗口中渲染 */
defineProps<{
  menu: MenuItem;
}>();

const menus = ref<MenuItem[]>([]);
const buttons = ref<ButtonItem[]>([]);
const loading = ref(false);
const loadError = ref('');
/** 所属菜单筛选：'' 表示全部菜单 */
const filterMenuId = ref<number | ''>('');

const emptyText = computed(() => (filterMenuId.value === '' ? '暂无按钮' : '该菜单下暂无按钮'));

async function loadMenus(): Promise<void> {
  const options = await fetchButtonOptions();
  menus.value = options.menus;
}

async function loadButtons(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    buttons.value = await fetchButtons(filterMenuId.value === '' ? {} : { menuId: filterMenuId.value });
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '按钮加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

async function reloadAll(): Promise<void> {
  try {
    await Promise.all([loadMenus(), loadButtons()]);
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '按钮加载失败，请稍后重试';
  }
}

onMounted(() => {
  void reloadAll();
});

watch(filterMenuId, () => {
  void loadButtons();
});

// ---------- 新增 / 编辑 ----------

type DialogMode = 'create' | 'edit';

const dialogVisible = ref(false);
const dialogMode = ref<DialogMode>('create');
const editing = ref<ButtonItem | null>(null);
const formError = ref('');
const saving = ref(false);
const form = reactive<{
  menuId: number | null;
  name: string;
  code: string;
}>({
  menuId: null,
  name: '',
  code: '',
});

const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增按钮' : '编辑按钮'));

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.menuId = filterMenuId.value === '' ? null : filterMenuId.value;
  form.name = '';
  form.code = '';
  dialogVisible.value = true;
}

function openEdit(button: ButtonItem): void {
  dialogMode.value = 'edit';
  editing.value = button;
  formError.value = '';
  form.menuId = button.menuId;
  form.name = button.name;
  form.code = button.code;
  dialogVisible.value = true;
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  if (form.menuId === null) {
    formError.value = '请选择所属菜单';
    return;
  }
  const menuId: number = form.menuId;
  const payload = { menuId, name: form.name.trim(), code: form.code.trim() };
  saving.value = true;
  try {
    if (dialogMode.value === 'create') {
      await createButton(payload);
      ElMessage.success('按钮已创建');
    } else if (editing.value) {
      await updateButton(editing.value.id, payload);
      ElMessage.success('按钮已保存');
    }
    dialogVisible.value = false;
    await reloadAll();
  } catch (error) {
    // 权限码重复等业务错误在对话框内明确提示，不关闭对话框
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

// ---------- 删除 ----------

async function handleDelete(button: ButtonItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除按钮「${button.name}」（${button.code}）吗？`, '删除按钮', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteButton(button.id);
    ElMessage.success('按钮已删除');
    await loadButtons();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="manage-page" data-testid="button-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <span class="manage-filter-label">所属菜单</span>
        <el-select
          v-model="filterMenuId"
          class="manage-filter"
          size="small"
          placeholder="全部菜单"
          data-testid="button-filter-menu"
        >
          <el-option label="全部菜单" :value="''" />
          <el-option v-for="item in menus" :key="item.id" :label="`${item.icon} ${item.name}`" :value="item.id" />
        </el-select>
      </div>
      <el-button type="primary" size="small" data-testid="button-create-btn" @click="openCreate">新增按钮</el-button>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="button-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="reloadAll">重新加载</el-button>
    </div>

    <el-table
      v-else
      v-loading="loading"
      :data="buttons"
      row-key="id"
      size="small"
      border
      :empty-text="emptyText"
      data-testid="button-table"
    >
      <el-table-column label="所属菜单" min-width="120" show-overflow-tooltip>
        <template #default="{ row }">
          <span>{{ row.menuName || `菜单 #${row.menuId}` }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="name" label="名称" min-width="120" show-overflow-tooltip />
      <el-table-column label="权限码" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">
          <code class="permission-code">{{ row.code }}</code>
        </template>
      </el-table-column>
      <el-table-column label="默认" width="70" align="center">
        <template #default="{ row }">
          <span :class="row.isDefault ? 'default-yes' : 'default-no'">{{ row.isDefault ? '是' : '否' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="140" align="center" fixed="right">
        <template #default="{ row }">
          <div class="row-actions">
            <el-button size="small" link type="primary" data-testid="button-edit-btn" @click="openEdit(row)">
              编辑
            </el-button>
            <el-button size="small" link type="danger" data-testid="button-delete-btn" @click="handleDelete(row)">
              删除
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="500px"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <el-alert
        v-if="formError"
        :title="formError"
        type="error"
        :closable="false"
        show-icon
        class="dialog-error"
        data-testid="button-form-error"
      />
      <el-form label-width="84px" data-testid="button-form" @submit.prevent>
        <el-form-item label="所属菜单" required>
          <el-select
            v-model="form.menuId"
            class="dialog-select"
            placeholder="请选择所属菜单"
            data-testid="button-form-menu"
          >
            <el-option v-for="item in menus" :key="item.id" :label="`${item.icon} ${item.name}`" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="名称" required>
          <el-input v-model="form.name" placeholder="请输入按钮名称" maxlength="64" data-testid="button-form-name" />
        </el-form-item>
        <el-form-item label="权限码" required>
          <el-input
            v-model="form.code"
            placeholder="如 order:export"
            maxlength="128"
            data-testid="button-form-code"
          />
        </el-form-item>
        <p class="dialog-hint">权限码格式为 &lt;模块&gt;:&lt;动作&gt;（如 order:export），全系统唯一，重复将被拒绝。</p>
      </el-form>
      <template #footer>
        <el-button data-testid="button-form-cancel" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="button-form-submit" @click="handleSubmit">
          保存
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.manage-page {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px 18px;
  user-select: text;
}

.manage-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.manage-toolbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.manage-filter-label {
  font-size: 13px;
  color: #475569;
}

.manage-filter {
  width: 200px;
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

.permission-code {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 12px;
  color: #1e293b;
  background: rgba(15, 23, 42, 0.06);
  padding: 1px 6px;
  border-radius: 6px;
}

.default-yes {
  color: #15803d;
}

.default-no {
  color: #94a3b8;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dialog-error {
  margin-bottom: 12px;
}

.dialog-select {
  width: 100%;
}

.dialog-hint {
  margin: 0 0 0 84px;
  font-size: 12px;
  line-height: 1.6;
  color: #64748b;
}
</style>
