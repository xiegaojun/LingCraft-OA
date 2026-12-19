<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { batchDeleteButtons, createButton, deleteButton, fetchButtons, updateButton } from '@/api/buttons';
import { ApiError } from '@/api/http';
import ElementIconPicker from '@/components/ElementIconPicker.vue';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { usePagedList } from '@/composables/usePagedList';
import {
  BUTTON_CATEGORY_OPTIONS,
  BUTTON_POSITION_OPTIONS,
  BUTTON_TYPE_OPTIONS,
  buttonCategoryLabel,
  buttonPositionLabel,
  buttonTypeLabel,
} from '@/utils/button';
import type { ButtonCategory, ButtonItem, ButtonPosition, ButtonType, MenuItem } from '@/types/api';

/** 按钮管理页面：全局按钮目录（内置标准按钮 + 自定义按钮），在「按钮管理」内置菜单窗口中渲染 */
defineProps<{
  menu: MenuItem;
}>();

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
} = usePagedList<ButtonItem>((query) => fetchButtons(query), '按钮加载失败，请稍后重试');

/** 内置按钮不可删除，禁用勾选 */
function isButtonSelectable(row: ButtonItem): boolean {
  return !row.builtin;
}

onMounted(() => {
  void load();
});

/** 重置：清空关键字并回到第 1 页 */
function handleReset(): void {
  reset();
}

// ---------- 新增 / 编辑 ----------

type DialogMode = 'create' | 'edit';

const dialogVisible = ref(false);
const dialogMode = ref<DialogMode>('create');
const editing = ref<ButtonItem | null>(null);
const formError = ref('');
const saving = ref(false);
const form = reactive<{
  name: string;
  code: string;
  icon: string;
  category: ButtonCategory;
  position: ButtonPosition;
  visible: boolean;
  type: ButtonType;
  script: string;
  sort: number | null;
}>({
  name: '',
  code: '',
  icon: '',
  category: 'view',
  position: 'toolbar',
  visible: true,
  type: 'custom',
  script: '',
  sort: 0,
});

const isBuiltinEditing = computed(() => dialogMode.value === 'edit' && Boolean(editing.value?.builtin));
const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增按钮' : '编辑按钮'));

function nextSort(): number {
  const maxSort = buttons.value.reduce((max, button) => Math.max(max, button.sort), 0);
  return maxSort + 10;
}

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.name = '';
  form.code = '';
  form.icon = '';
  form.category = 'view';
  form.position = 'toolbar';
  form.visible = true;
  form.type = 'custom';
  form.script = '';
  form.sort = nextSort();
  dialogVisible.value = true;
}

function openEdit(button: ButtonItem): void {
  dialogMode.value = 'edit';
  editing.value = button;
  formError.value = '';
  form.name = button.name;
  form.code = button.code;
  form.icon = button.icon;
  form.category = button.category;
  form.position = button.position;
  form.visible = button.visible;
  form.type = button.type;
  form.script = button.script ?? '';
  form.sort = button.sort;
  dialogVisible.value = true;
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  if (!form.name.trim()) {
    formError.value = '请输入按钮名称';
    return;
  }
  if (isBuiltinEditing.value) {
    // 内置标准按钮仅可修改名称、图标、是否显示与位置
    if (!editing.value) {
      return;
    }
    saving.value = true;
    try {
      await updateButton(editing.value.id, {
        name: form.name.trim(),
        icon: form.icon.trim(),
        visible: form.visible,
        position: form.position,
      });
      ElMessage.success('按钮已保存');
      dialogVisible.value = false;
      await load();
    } catch (error) {
      formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
    } finally {
      saving.value = false;
    }
    return;
  }
  if (!form.code.trim()) {
    formError.value = '请输入权限码';
    return;
  }
  if (form.sort === null || !Number.isInteger(form.sort)) {
    formError.value = '排序必须是整数';
    return;
  }
  const sort: number = form.sort;
  const script = form.type === 'custom' && form.script.trim() !== '' ? form.script : null;
  const payload = {
    name: form.name.trim(),
    code: form.code.trim(),
    icon: form.icon.trim(),
    category: form.category,
    position: form.position,
    visible: form.visible,
    type: form.type,
    script,
    sort,
  };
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
    await load();
  } catch (error) {
    // 权限码重复/格式错误/脚本语法错误等业务错误在对话框内明确提示，不关闭对话框
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

// ---------- 删除 ----------

async function handleDelete(button: ButtonItem): Promise<void> {
  if (button.builtin) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除按钮「${button.name}」（${button.code}）吗？删除后将同时清理菜单按钮配置与角色授权。`,
      '删除按钮',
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
      `确定删除选中的 ${ids.length} 个按钮吗？删除后将同时清理菜单按钮配置与角色对这些按钮的授权。`,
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
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="buttons"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的按钮"
        data-testid="button-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column type="selection" width="44" :selectable="isButtonSelectable" />
        <el-table-column label="图标" width="64" align="center">
          <template #default="{ row }">
            <span class="button-icon-cell" data-testid="button-icon-cell">
              <MenuIcon v-if="row.icon" :icon="row.icon" icon-type="element" />
              <span v-else class="button-icon-empty">—</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="名称" min-width="110" show-overflow-tooltip />
        <el-table-column label="权限码" min-width="170" show-overflow-tooltip>
          <template #default="{ row }">
            <code class="permission-code">{{ row.code }}</code>
          </template>
        </el-table-column>
        <el-table-column label="所属" width="76" align="center">
          <template #default="{ row }">
            <span>{{ buttonCategoryLabel(row.category) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="位置" width="96" align="center">
          <template #default="{ row }">
            <span>{{ buttonPositionLabel(row.position) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="76" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.type === 'standard' ? 'info' : 'success'">{{
              buttonTypeLabel(row.type)
            }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="是否显示" width="84" align="center">
          <template #default="{ row }">
            <span :class="row.visible ? 'button-visible-yes' : 'button-visible-no'">{{
              row.visible ? '显示' : '隐藏'
            }}</span>
          </template>
        </el-table-column>
        <el-table-column label="来源" width="76" align="center">
          <template #default="{ row }">
            <span
              :class="row.builtin ? 'button-origin-builtin' : 'button-origin-custom'"
              :title="row.builtin ? '内置按钮不可删除，不可勾选批量删除' : undefined"
            >
              {{ row.builtin ? '内置' : '自定义' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="sort" label="排序" width="68" align="center" />
        <el-table-column label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="button-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button
                size="small"
                link
                type="danger"
                :disabled="row.builtin"
                :title="row.builtin ? '内置按钮不可删除' : undefined"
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
      width="560px"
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
      <el-form label-width="96px" data-testid="button-form" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="form.name" placeholder="请输入按钮名称" maxlength="64" data-testid="button-form-name" />
        </el-form-item>
        <el-form-item label="权限码" required>
          <el-input
            v-model="form.code"
            placeholder="如 order:export"
            maxlength="128"
            :disabled="isBuiltinEditing"
            data-testid="button-form-code"
          />
        </el-form-item>
        <el-form-item label="按钮类型" required>
          <el-radio-group v-model="form.type" :disabled="isBuiltinEditing" data-testid="button-form-type">
            <el-radio-button v-for="option in BUTTON_TYPE_OPTIONS" :key="option.value" :value="option.value">
              {{ option.label }}
            </el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="所属" required>
          <el-select
            v-model="form.category"
            class="dialog-select"
            :disabled="isBuiltinEditing"
            data-testid="button-form-category"
          >
            <el-option
              v-for="option in BUTTON_CATEGORY_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="按钮位置" required>
          <el-select v-model="form.position" class="dialog-select" data-testid="button-form-position">
            <el-option
              v-for="option in BUTTON_POSITION_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="按钮图标">
          <div class="button-icon-editor" data-testid="button-form-icon">
            <ElementIconPicker v-model="form.icon" testid-prefix="button-form" />
          </div>
        </el-form-item>
        <el-form-item label="是否显示">
          <el-switch v-model="form.visible" data-testid="button-form-visible" />
        </el-form-item>
        <el-form-item v-if="!isBuiltinEditing" label="排序">
          <el-input-number
            v-model="form.sort"
            :step="10"
            :min="0"
            :max="999999"
            controls-position="right"
            data-testid="button-form-sort"
          />
        </el-form-item>
        <el-form-item v-if="form.type === 'custom' && !isBuiltinEditing" label="按钮脚本">
          <el-input
            v-model="form.script"
            type="textarea"
            :rows="5"
            placeholder="// 点击按钮时执行的自定义脚本；可使用 api 与 ctx"
            data-testid="button-form-script"
          />
        </el-form-item>
        <p v-if="isBuiltinEditing" class="dialog-hint" data-testid="button-form-builtin-hint">
          内置标准按钮不可删除，仅可修改名称、图标、是否显示与位置。
        </p>
        <p v-else class="dialog-hint" data-testid="button-form-script-hint">
          权限码格式为 &lt;模块&gt;:&lt;动作&gt;（如
          order:export），全系统唯一；自定义按钮脚本在用户浏览器中执行，保存时仅做语法校验（不执行）。仅拥有按钮/表单/视图设计权限的管理员可配置。
        </p>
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
  width: 240px;
}

.button-icon-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  line-height: 1;
}

.button-icon-empty {
  color: var(--lc-text-faint);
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

.button-visible-yes {
  color: var(--lc-success);
  font-size: 12px;
}

.button-visible-no {
  color: var(--lc-text-faint);
  font-size: 12px;
}

.button-origin-builtin {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.button-origin-custom {
  font-size: 12px;
  color: var(--lc-success);
}

.button-icon-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.dialog-hint {
  margin-left: 96px;
}
</style>
