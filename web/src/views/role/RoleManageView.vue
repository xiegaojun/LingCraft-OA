<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox, type ElTree } from 'element-plus';
import { ApiError } from '@/api/http';
import { batchDeleteRoles, createRole, deleteRole, fetchRoleGrantOptions, fetchRoles, updateRole } from '@/api/roles';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { usePagedList } from '@/composables/usePagedList';
import type { MenuItem, RoleGrantMenuNode, RoleItem } from '@/types/api';

/** 角色管理页面：在「角色管理」内置菜单的窗口中渲染；通过菜单→按钮配置权限树勾选菜单权限与按钮权限并保存 */
defineProps<{
  menu: MenuItem;
}>();

const grantTree = ref<RoleGrantMenuNode[]>([]);
const grantTreeRef = ref<InstanceType<typeof ElTree>>();

const {
  items: roles,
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
} = usePagedList<RoleItem>((query) => fetchRoles(query), '角色加载失败，请稍后重试');

/** 被用户引用的角色不可删除，禁用勾选 */
function isRoleSelectable(row: RoleItem): boolean {
  return row.userCount === 0;
}

async function loadOptions(): Promise<void> {
  try {
    const options = await fetchRoleGrantOptions();
    grantTree.value = options.tree ?? [];
  } catch {
    // 授权树候选项加载失败不阻断角色列表展示
  }
}

/** 角色列表与授权树候选项一并刷新 */
async function reloadAll(): Promise<void> {
  await Promise.all([load(), loadOptions()]);
}

onMounted(() => {
  void reloadAll();
});

// ---------- 新增 / 编辑 ----------

type DialogMode = 'create' | 'edit';

const dialogVisible = ref(false);
const dialogMode = ref<DialogMode>('create');
const editing = ref<RoleItem | null>(null);
const formError = ref('');
const saving = ref(false);
const form = reactive<{
  name: string;
  remark: string;
  menuIds: number[];
  buttonConfigIds: number[];
}>({
  name: '',
  remark: '',
  menuIds: [],
  buttonConfigIds: [],
});

const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增角色' : '编辑角色'));

/** 回显已保存的菜单权限与按钮配置授权到权限树（勾选按钮联动父菜单由 el-tree 自动维护半选/全选状态） */
async function applyCheckedState(): Promise<void> {
  await nextTick();
  await nextTick();
  const tree = grantTreeRef.value;
  if (!tree) {
    return;
  }
  tree.setCheckedKeys([]);
  const grantedMenuIds = new Set(form.menuIds);
  const grantedConfigIds = new Set(form.buttonConfigIds);
  for (const menu of grantTree.value) {
    if (!grantedMenuIds.has(menu.id)) {
      continue;
    }
    if (menu.children.length === 0) {
      tree.setChecked(menu.key, true, false);
      continue;
    }
    let grantedChildren = 0;
    for (const child of menu.children) {
      if (grantedConfigIds.has(child.configId)) {
        tree.setChecked(child.key, true, false);
        grantedChildren += 1;
      }
    }
    if (grantedChildren === 0) {
      // 仅授予菜单权限（未授予其下任何按钮配置）：父节点保持勾选，不连带勾选子节点
      tree.setChecked(menu.key, true, false);
    }
    // 已勾选部分/全部按钮配置时：父节点状态由 el-tree 按子节点自动计算（全选为 checked，部分为 indeterminate 半选）
  }
}

/** 收集权限树勾选结果：菜单 = 全选节点 + 半选节点；按钮配置 = 勾选的按钮配置节点（去重升序） */
function collectGrantSelection(): { menuIds: number[]; buttonConfigIds: number[] } {
  const tree = grantTreeRef.value;
  if (!tree) {
    return {
      menuIds: [...form.menuIds].sort((a, b) => a - b),
      buttonConfigIds: [...form.buttonConfigIds].sort((a, b) => a - b),
    };
  }
  const checkedKeys = (tree.getCheckedKeys(false) as string[]) ?? [];
  const halfCheckedKeys = (tree.getHalfCheckedKeys() as string[]) ?? [];
  const menuIds = new Set<number>();
  const buttonConfigIds = new Set<number>();
  for (const key of [...checkedKeys, ...halfCheckedKeys]) {
    if (key.startsWith('menu:')) {
      menuIds.add(Number(key.slice('menu:'.length)));
    }
  }
  for (const key of checkedKeys) {
    if (key.startsWith('button:')) {
      const parts = key.split(':');
      const configId = Number(parts[2]);
      if (Number.isInteger(configId) && configId > 0) {
        buttonConfigIds.add(configId);
      }
    }
  }
  return {
    menuIds: [...menuIds].sort((a, b) => a - b),
    buttonConfigIds: [...buttonConfigIds].sort((a, b) => a - b),
  };
}

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.name = '';
  form.remark = '';
  form.menuIds = [];
  form.buttonConfigIds = [];
  dialogVisible.value = true;
}

function openEdit(role: RoleItem): void {
  dialogMode.value = 'edit';
  editing.value = role;
  formError.value = '';
  form.name = role.name;
  form.remark = role.remark ?? '';
  form.menuIds = [...role.menuIds];
  form.buttonConfigIds = [...role.buttonConfigIds];
  dialogVisible.value = true;
}

watch(dialogVisible, async (visible) => {
  if (visible) {
    await applyCheckedState();
  }
});

watch(grantTree, () => {
  if (dialogVisible.value) {
    void applyCheckedState();
  }
});

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  const selection = collectGrantSelection();
  const payload = {
    name: form.name.trim(),
    remark: form.remark.trim() === '' ? null : form.remark.trim(),
    menuIds: selection.menuIds,
    buttonConfigIds: selection.buttonConfigIds,
  };
  saving.value = true;
  try {
    if (dialogMode.value === 'create') {
      await createRole(payload);
      ElMessage.success('角色已创建');
    } else if (editing.value) {
      await updateRole(editing.value.id, payload);
      ElMessage.success('角色已保存');
    }
    dialogVisible.value = false;
    await reloadAll();
  } catch (error) {
    // 名称重复等业务错误在对话框内明确提示，不关闭对话框
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

// ---------- 删除 ----------

async function handleDelete(role: RoleItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除角色「${role.name}」吗？`, '删除角色', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteRole(role.id);
    ElMessage.success('角色已删除');
    await reloadAll();
  } catch (error) {
    // 角色已分配给用户时被拒绝并明确提示
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中角色：整批原子，任一被用户引用则整批失败并提示具体原因 */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(`确定删除选中的 ${ids.length} 个角色吗？被用户引用的角色不可删除。`, '批量删除角色', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await batchDeleteRoles(ids);
    ElMessage.success('已删除选中的角色');
    await reloadAfterBatchDelete(ids.length);
    await loadOptions();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="manage-page" data-testid="role-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索角色名称/备注"
          clearable
          size="small"
          data-testid="role-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="role-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="role-reset-btn" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="role-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button type="primary" size="small" data-testid="role-create-btn" @click="openCreate">新增角色</el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="role-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="reloadAll">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="roles"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的角色"
        data-testid="role-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column type="selection" width="44" :selectable="isRoleSelectable" />
        <el-table-column label="角色名称" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="role-name">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.remark">{{ row.remark }}</span>
            <span v-else class="role-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="菜单权限" width="100" align="center">
          <template #default="{ row }">
            <span data-testid="role-menu-count">{{ row.menuIds.length }} 个菜单</span>
          </template>
        </el-table-column>
        <el-table-column label="按钮权限" width="100" align="center">
          <template #default="{ row }">
            <span data-testid="role-button-count">{{ row.buttonConfigIds.length }} 个按钮</span>
          </template>
        </el-table-column>
        <el-table-column label="引用用户" width="84" align="center">
          <template #default="{ row }">
            <span
              data-testid="role-user-count"
              :title="row.userCount > 0 ? '角色已分配给用户，不可删除，不可勾选批量删除' : undefined"
              >{{ row.userCount }}</span
            >
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="role-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button size="small" link type="danger" data-testid="role-delete-btn" @click="handleDelete(row)">
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar :count="selectedCount" testid="role" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="role"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="660px"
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
        data-testid="role-form-error"
      />
      <el-form label-width="96px" data-testid="role-form" @submit.prevent>
        <el-form-item label="角色名称" required>
          <el-input v-model="form.name" placeholder="请输入角色名称" maxlength="64" data-testid="role-form-name" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.remark" placeholder="选填" maxlength="255" data-testid="role-form-remark" />
        </el-form-item>
        <el-form-item label="菜单与按钮权限">
          <div class="grant-section" data-testid="role-grant-options">
            <p v-if="grantTree.length === 0" class="grant-empty" data-testid="role-grant-empty">
              暂无可授权的菜单与按钮配置
            </p>
            <el-tree
              v-else
              ref="grantTreeRef"
              :data="grantTree"
              node-key="key"
              show-checkbox
              default-expand-all
              :expand-on-click-node="false"
              check-on-click-node
              :props="{ children: 'children', label: 'name' }"
              class="grant-tree"
              data-testid="role-grant-tree"
            >
              <template #default="{ data }">
                <span
                  v-if="data.nodeType === 'menu'"
                  class="grant-tree-node grant-menu-node"
                  :data-testid="`role-tree-menu-${data.id}`"
                  :data-menu-code="data.code ?? ''"
                >
                  <MenuIcon :icon="data.icon" :icon-type="data.iconType" />
                  <span class="grant-menu-name">{{ data.name }}</span>
                  <span v-if="data.children.length > 0" class="grant-node-meta">{{ data.children.length }} 个按钮</span>
                </span>
                <span
                  v-else
                  class="grant-tree-node grant-button-node"
                  :data-testid="`role-tree-button-${data.menuId}-${data.configId}`"
                  :data-button-code="data.buttonCode"
                  :data-config-id="data.configId"
                  :title="`${data.name}（${data.buttonCode}）`"
                >
                  <span class="grant-button-label">{{ data.label }}</span>
                  <span v-if="data.label !== data.name" class="grant-button-name">{{ data.name }}</span>
                  <code class="permission-code">{{ data.code }}</code>
                  <span class="grant-button-type">{{ data.type === 'standard' ? '标准' : '自定义' }}</span>
                </span>
              </template>
            </el-tree>
          </div>
        </el-form-item>
        <p class="dialog-hint">
          用户权限为其全部角色菜单权限与按钮权限的并集；勾选按钮会自动勾选所属菜单，取消菜单会连带取消其下按钮；流程按钮面向任务处理人，不参与角色授权。
        </p>
      </el-form>
      <template #footer>
        <el-button data-testid="role-form-cancel" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="role-form-submit" @click="handleSubmit">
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

.role-name {
  font-weight: 600;
  color: var(--lc-text);
}

.role-empty-cell {
  color: var(--lc-text-faint);
}

.grant-section {
  width: 100%;
  max-height: 260px;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface-sunken);
}

.grant-tree {
  background: transparent;
}

.grant-tree :deep(.el-tree-node__content) {
  height: auto;
  min-height: 28px;
  padding-top: 2px;
  padding-bottom: 2px;
}

.grant-tree-node {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  line-height: 1.5;
}

.grant-menu-name {
  font-weight: 600;
  color: var(--lc-text);
}

.grant-node-meta {
  font-size: 11px;
  color: var(--lc-text-faint);
}

.grant-button-label {
  color: var(--lc-text-2);
}

.grant-button-name {
  font-size: 11px;
  color: var(--lc-text-faint);
}

.grant-button-type {
  font-size: 11px;
  color: var(--lc-text-muted);
  border: 1px solid var(--lc-border);
  border-radius: 4px;
  padding: 0 4px;
}

.grant-empty {
  margin: 4px 0;
  font-size: 12px;
  color: var(--lc-text-faint);
}

.permission-code {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 11px;
  color: var(--lc-text-2);
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-border);
  padding: 0 4px;
  border-radius: 4px;
}

.dialog-hint {
  margin-left: 96px;
}
</style>
