<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  batchDeleteButtons,
  createButton,
  deleteButton,
  fetchButtonOptions,
  fetchButtons,
  updateButton,
} from '@/api/buttons';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { usePagedList } from '@/composables/usePagedList';
import type { ButtonItem, MenuItem } from '@/types/api';

/** 按钮管理页面：在「按钮管理」内置菜单的窗口中渲染 */
defineProps<{
  menu: MenuItem;
}>();

const menus = ref<MenuItem[]>([]);
/** 所属菜单筛选：'' 表示全部菜单 */
const filterMenuId = ref<number | ''>('');

const {
  items: buttons,
  total,
  page,
  pageSize,
  keywordInput,
  loading,
  loadError,
  setTableRef,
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
} = usePagedList<ButtonItem>(
  (query) => fetchButtons(filterMenuId.value === '' ? query : { ...query, menuId: filterMenuId.value }),
  '按钮加载失败，请稍后重试',
);

/** 内置（默认）按钮不可删除，禁用勾选 */
function isButtonSelectable(row: ButtonItem): boolean {
  return !row.isDefault;
}

const emptyText = computed(() => (filterMenuId.value === '' ? '暂无按钮' : '该菜单下暂无按钮'));

async function loadMenus(): Promise<void> {
  try {
    const options = await fetchButtonOptions();
    menus.value = options.menus;
  } catch {
    // 所属菜单候选项加载失败不阻断按钮列表展示
  }
}

async function reloadAll(): Promise<void> {
  await Promise.all([loadMenus(), load()]);
}

onMounted(() => {
  void reloadAll();
});

/** 所属菜单筛选变化：回到第 1 页并重新加载（保留搜索关键字） */
function handleFilterChange(): void {
  page.value = 1;
  clearSelection();
  void load();
}

/** 重置：清空关键字与所属菜单筛选并回到第 1 页 */
function handleReset(): void {
  reset(() => {
    filterMenuId.value = '';
  });
}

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
  if (button.isDefault) {
    return;
  }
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
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中按钮：整批原子，任一内置按钮不可删则整批失败并提示具体原因 */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个按钮吗？删除后将同时清理角色对这些按钮的授权。`,
      '批量删除按钮',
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
    await batchDeleteButtons(ids);
    ElMessage.success('已删除选中的按钮');
    await reloadAfterBatchDelete(ids.length);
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
          @change="handleFilterChange"
        >
          <el-option label="全部菜单" :value="''" />
          <el-option v-for="item in menus" :key="item.id" :label="item.name" :value="item.id">
            <span class="menu-option-label">
              <MenuIcon :icon="item.icon" :icon-type="item.iconType" />
              {{ item.name }}
            </span>
          </el-option>
        </el-select>
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索按钮名称/权限码"
          clearable
          size="small"
          data-testid="button-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="button-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="button-reset-btn" @click="handleReset">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="button-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button type="primary" size="small" data-testid="button-create-btn" @click="openCreate">新增按钮</el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="button-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="reloadAll">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="buttons"
        row-key="id"
        size="small"
        border
        :empty-text="emptyText"
        data-testid="button-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column type="selection" width="44" :selectable="isButtonSelectable" />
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
            <span
              :class="row.isDefault ? 'default-yes' : 'default-no'"
              :title="row.isDefault ? '内置按钮不可删除，不可勾选批量删除' : undefined"
              >{{ row.isDefault ? '是' : '否' }}</span
            >
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="button-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button
                size="small"
                link
                type="danger"
                :disabled="row.isDefault"
                :title="row.isDefault ? '内置按钮不可删除' : undefined"
                data-testid="button-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar :count="selectedCount" testid="button" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="button"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>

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
            <el-option v-for="item in menus" :key="item.id" :label="item.name" :value="item.id">
              <span class="menu-option-label">
                <MenuIcon :icon="item.icon" :icon-type="item.iconType" />
                {{ item.name }}
              </span>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="名称" required>
          <el-input v-model="form.name" placeholder="请输入按钮名称" maxlength="64" data-testid="button-form-name" />
        </el-form-item>
        <el-form-item label="权限码" required>
          <el-input v-model="form.code" placeholder="如 order:export" maxlength="128" data-testid="button-form-code" />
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
.manage-search {
  width: 220px;
}

.manage-filter-label {
  font-size: 13px;
  color: var(--lc-text-3);
}

.manage-filter {
  width: 180px;
}

.permission-code {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 12px;
  color: var(--lc-text);
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-border);
  padding: 1px 6px;
  border-radius: var(--lc-radius-sm);
}

.default-yes {
  color: var(--lc-success);
}

.default-no {
  color: var(--lc-text-faint);
}

.dialog-hint {
  margin-left: 84px;
}
</style>
