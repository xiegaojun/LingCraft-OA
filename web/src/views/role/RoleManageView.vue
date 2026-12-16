<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { createRole, deleteRole, fetchRoleGrantOptions, fetchRoles, updateRole } from '@/api/roles';
import type { ButtonItem, MenuItem, RoleItem } from '@/types/api';

/** 角色管理页面：在「角色管理」内置菜单的窗口中渲染；勾选菜单权限与按钮权限并保存 */
defineProps<{
  menu: MenuItem;
}>();

const roles = ref<RoleItem[]>([]);
const menus = ref<MenuItem[]>([]);
const buttons = ref<ButtonItem[]>([]);
const loading = ref(false);
const loadError = ref('');
const keyword = ref('');

/** 按角色名称/备注过滤角色列表 */
const filteredRoles = computed<RoleItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) {
    return roles.value;
  }
  return roles.value.filter(
    (role) => role.name.toLowerCase().includes(kw) || (role.remark ?? '').toLowerCase().includes(kw),
  );
});

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const [roleList, options] = await Promise.all([fetchRoles(), fetchRoleGrantOptions()]);
    roles.value = roleList;
    menus.value = options.menus;
    buttons.value = options.buttons;
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '角色加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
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
  buttonIds: number[];
}>({
  name: '',
  remark: '',
  menuIds: [],
  buttonIds: [],
});

/** 按钮权限按所属菜单分组展示，可按所属菜单筛选 */
const buttonFilterMenuId = ref<number | ''>('');

interface ButtonGroup {
  menu: MenuItem;
  buttons: ButtonItem[];
}

const buttonGroups = computed<ButtonGroup[]>(() => {
  const source = buttonFilterMenuId.value === '' ? buttons.value : buttons.value.filter((b) => b.menuId === buttonFilterMenuId.value);
  const groups: ButtonGroup[] = [];
  for (const menu of menus.value) {
    const groupButtons = source.filter((button) => button.menuId === menu.id);
    if (groupButtons.length > 0) {
      groups.push({ menu, buttons: groupButtons });
    }
  }
  return groups;
});

/** 拥有按钮的菜单（供筛选下拉使用） */
const buttonMenuOptions = computed<MenuItem[]>(() => {
  const menuIdsWithButtons = new Set(buttons.value.map((button) => button.menuId));
  return menus.value.filter((menu) => menuIdsWithButtons.has(menu.id));
});

const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增角色' : '编辑角色'));

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.name = '';
  form.remark = '';
  form.menuIds = [];
  form.buttonIds = [];
  buttonFilterMenuId.value = '';
  dialogVisible.value = true;
}

function openEdit(role: RoleItem): void {
  dialogMode.value = 'edit';
  editing.value = role;
  formError.value = '';
  form.name = role.name;
  form.remark = role.remark ?? '';
  form.menuIds = [...role.menuIds];
  form.buttonIds = [...role.buttonIds];
  buttonFilterMenuId.value = '';
  dialogVisible.value = true;
}

watch(dialogVisible, (visible) => {
  if (!visible) {
    buttonFilterMenuId.value = '';
  }
});

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  const payload = {
    name: form.name.trim(),
    remark: form.remark.trim() === '' ? null : form.remark.trim(),
    menuIds: [...form.menuIds],
    buttonIds: [...form.buttonIds],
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
    await load();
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
    await load();
  } catch (error) {
    // 角色已分配给用户时被拒绝并明确提示
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="manage-page" data-testid="role-manage-page">
    <header class="manage-toolbar">
      <el-input
        v-model="keyword"
        class="manage-search"
        placeholder="搜索角色名称/备注"
        clearable
        size="small"
        data-testid="role-search-input"
      />
      <el-button type="primary" size="small" data-testid="role-create-btn" @click="openCreate">新增角色</el-button>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="role-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <el-table
      v-else
      v-loading="loading"
      :data="filteredRoles"
      row-key="id"
      size="small"
      border
      empty-text="暂无匹配的角色"
      data-testid="role-table"
    >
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
          <span data-testid="role-button-count">{{ row.buttonIds.length }} 个按钮</span>
        </template>
      </el-table-column>
      <el-table-column label="引用用户" width="84" align="center">
        <template #default="{ row }">
          <span data-testid="role-user-count">{{ row.userCount }}</span>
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
      <el-form label-width="84px" data-testid="role-form" @submit.prevent>
        <el-form-item label="角色名称" required>
          <el-input v-model="form.name" placeholder="请输入角色名称" maxlength="64" data-testid="role-form-name" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="form.remark"
            placeholder="选填"
            maxlength="255"
            data-testid="role-form-remark"
          />
        </el-form-item>
        <el-form-item label="菜单权限">
          <div class="grant-section" data-testid="role-menu-options">
            <el-checkbox-group v-model="form.menuIds" class="grant-checkbox-group">
              <el-checkbox
                v-for="item in menus"
                :key="item.id"
                :value="item.id"
                :data-testid="`role-menu-${item.code ?? `menu-${item.id}`}`"
              >
                {{ item.icon }} {{ item.name }}
              </el-checkbox>
            </el-checkbox-group>
          </div>
        </el-form-item>
        <el-form-item label="按钮权限">
          <div class="grant-section" data-testid="role-button-options">
            <div class="button-filter-row">
              <span class="button-filter-label">按所属菜单筛选</span>
              <el-select
                v-model="buttonFilterMenuId"
                class="button-filter"
                size="small"
                placeholder="全部菜单"
                data-testid="role-button-filter"
              >
                <el-option label="全部菜单" :value="''" />
                <el-option
                  v-for="item in buttonMenuOptions"
                  :key="item.id"
                  :label="`${item.icon} ${item.name}`"
                  :value="item.id"
                />
              </el-select>
            </div>
            <p v-if="buttons.length === 0" class="grant-empty" data-testid="role-button-empty">
              暂无可授权的按钮（可在「按钮管理」中为菜单新增按钮）
            </p>
            <p v-else-if="buttonGroups.length === 0" class="grant-empty">该菜单下暂无按钮</p>
            <div v-else class="button-groups" data-testid="role-button-groups">
              <div v-for="group in buttonGroups" :key="group.menu.id" class="button-group">
                <div class="button-group-title">{{ group.menu.icon }} {{ group.menu.name }}</div>
                <el-checkbox-group v-model="form.buttonIds" class="grant-checkbox-group">
                  <el-checkbox
                    v-for="button in group.buttons"
                    :key="button.id"
                    :value="button.id"
                    :data-testid="`role-button-${button.id}`"
                  >
                    {{ button.name }}
                    <code class="permission-code">{{ button.code }}</code>
                  </el-checkbox>
                </el-checkbox-group>
              </div>
            </div>
          </div>
        </el-form-item>
        <p class="dialog-hint">用户权限为其全部角色菜单权限与按钮权限的并集；按钮权限独立于菜单权限，可单独勾选。</p>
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

.role-name {
  font-weight: 600;
  color: #1e293b;
}

.role-empty-cell {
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

.grant-section {
  width: 100%;
  max-height: 180px;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.6);
}

.grant-checkbox-group {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
}

.button-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.button-filter-label {
  font-size: 12px;
  color: #64748b;
}

.button-filter {
  width: 180px;
}

.grant-empty {
  margin: 4px 0;
  font-size: 12px;
  color: #94a3b8;
}

.button-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.button-group-title {
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  margin-bottom: 2px;
}

.permission-code {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 11px;
  color: #475569;
  background: rgba(15, 23, 42, 0.06);
  padding: 0 4px;
  border-radius: 4px;
}

.dialog-hint {
  margin: 0 0 0 84px;
  font-size: 12px;
  line-height: 1.6;
  color: #64748b;
}
</style>
