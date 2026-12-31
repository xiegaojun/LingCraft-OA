<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import RoleTable from '@/components/RoleTable.vue';
import type { RoleSelection } from '@/components/RoleTable.vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { RoleItem } from '@/types/api';
import RoleEditor from '@/views/role/RoleEditor.vue';

/**
 * 用户管理选角色弹窗（票 #49）：内嵌全局 RoleTable 多选角色，勾选与表单已选角色同步回填；
 * 弹窗内保留 新增角色 / 编辑 / 删除（按角色管理固定按钮权限显示），隐藏「批量删除」；
 * 新增/编辑角色以浮层宽弹窗（约 900px、内容可滚动）复用 RoleEditor，保存后关闭并刷新角色表与已选角色；
 * 删除已勾选角色同步取消勾选；被用户引用的角色不可删（服务端拒绝并提示）。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    selectedRoles?: RoleSelection[];
    title?: string;
    /** data-testid 前缀：弹窗 `${testid}-dialog`、确定 `${testid}-confirm`，内嵌表格沿用该前缀 */
    testid?: string;
  }>(),
  {
    selectedRoles: () => [],
    title: '选择角色',
    testid: 'user-role-picker',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'confirm', roles: RoleSelection[]): void;
}>();

const auth = useAuthStore();
const desktop = useDesktopStore();
const roleTableRef = ref<{ reload: () => Promise<void> } | null>(null);
const selected = ref<RoleSelection[]>([]);
const roleEditorVisible = ref(false);
const editingRole = ref<RoleItem | null>(null);

const roleEditorTitle = computed(() => (editingRole.value ? `编辑角色：${editingRole.value.name}` : '新建角色'));
const roleMenuId = computed(() => desktop.menus.find((menu) => menu.code === 'role-manage')?.id ?? null);
const canAddRole = computed(() => roleMenuId.value !== null && auth.hasMenuButton(roleMenuId.value, 'add'));
const canEditRole = computed(() => roleMenuId.value !== null && auth.hasMenuButton(roleMenuId.value, 'edit'));
const canDeleteRole = computed(() => roleMenuId.value !== null && auth.hasMenuButton(roleMenuId.value, 'delete'));

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      selected.value = (props.selectedRoles ?? []).map((item) => ({ ...item }));
      editingRole.value = null;
      roleEditorVisible.value = false;
    }
  },
  { immediate: true },
);

function openCreateRole(): void {
  editingRole.value = null;
  roleEditorVisible.value = true;
}

function openEditRole(role: RoleItem): void {
  editingRole.value = role;
  roleEditorVisible.value = true;
}

/** 角色编辑弹窗保存成功：关闭弹窗并刷新角色表与已选角色（新增自动勾选；编辑同步更新已选名称） */
async function handleRoleSaved(savedRole: RoleItem): Promise<void> {
  const wasEdit = editingRole.value !== null;
  roleEditorVisible.value = false;
  editingRole.value = null;
  await roleTableRef.value?.reload();
  if (wasEdit) {
    selected.value = selected.value.map((item) =>
      item.id === savedRole.id ? { id: item.id, name: savedRole.name } : item,
    );
  } else if (!selected.value.some((item) => item.id === savedRole.id)) {
    selected.value = [...selected.value, { id: savedRole.id, name: savedRole.name }];
  }
}

function close(): void {
  emit('update:modelValue', false);
}

function confirm(): void {
  emit(
    'confirm',
    selected.value.map((item) => ({ ...item })),
  );
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="900px"
    top="6vh"
    :close-on-click-modal="false"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="role-picker-dialog-body" :data-testid="`${testid}-dialog`">
      <RoleTable
        ref="roleTableRef"
        v-model:selected-roles="selected"
        mode="pick"
        :show-batch-delete="false"
        :can-add="canAddRole"
        :can-edit="canEditRole"
        :can-delete="canDeleteRole"
        :testid="testid"
        @create="openCreateRole"
        @edit="openEditRole"
      />
      <p class="role-picker-hint">
        已选 {{ selected.length }} 个角色；用户权限为其全部角色权限的并集，被用户引用的角色不可删除。
      </p>
    </div>
    <template #footer>
      <el-button size="small" :data-testid="`${testid}-cancel`" @click="close">取消</el-button>
      <el-button size="small" type="primary" :data-testid="`${testid}-confirm`" @click="confirm">确定</el-button>
    </template>

    <el-dialog
      v-model="roleEditorVisible"
      :title="roleEditorTitle"
      width="900px"
      top="5vh"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <div class="role-editor-dialog-body" data-testid="role-editor-dialog">
        <RoleEditor :role="editingRole" @saved="handleRoleSaved" @cancel="roleEditorVisible = false" />
      </div>
    </el-dialog>
  </el-dialog>
</template>

<style scoped>
.role-picker-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 70vh;
  overflow-y: auto;
}

.role-picker-hint {
  margin: 0;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.role-editor-dialog-body {
  height: 64vh;
  overflow: hidden;
}

.role-editor-dialog-body :deep(.role-editor) {
  box-sizing: border-box;
  height: 100%;
}
</style>
