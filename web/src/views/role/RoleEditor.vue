<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue';
import { ElMessage, type ElTree } from 'element-plus';
import { ApiError } from '@/api/http';
import { createRole, fetchRoleGrantOptions, updateRole } from '@/api/roles';
import MenuIcon from '@/components/MenuIcon.vue';
import type { RoleGrantMenuNode, RoleItem } from '@/types/api';

/**
 * 角色编辑（窗口内子标签）：新建/编辑角色名称、备注、数据权限与权限树（含内置应用固定按钮，设置/工作台无按钮）；
 * 保存成功后通知父列表关闭子标签并刷新角色列表（由窗口标签机制 completeTab 完成）。
 */
const props = defineProps<{
  /** 编辑对象快照；null 为新建 */
  role: RoleItem | null;
}>();

const emit = defineEmits<{
  (event: 'saved', role: RoleItem): void;
  (event: 'cancel'): void;
}>();

const grantTree = ref<RoleGrantMenuNode[]>([]);
const grantTreeRef = ref<InstanceType<typeof ElTree>>();
const grantTreeLoaded = ref(false);
const formError = ref('');
const saving = ref(false);
const form = reactive<{
  name: string;
  remark: string;
  dataPermission: boolean;
  menuIds: number[];
  buttonConfigIds: number[];
}>({
  name: props.role?.name ?? '',
  remark: props.role?.remark ?? '',
  dataPermission: props.role?.dataPermission ?? false,
  menuIds: props.role ? [...props.role.menuIds] : [],
  buttonConfigIds: props.role ? [...props.role.buttonConfigIds] : [],
});

const isEdit = props.role !== null;
/** 数据权限影响说明：编辑已有角色带引用用户数，新增角色用通用表述 */
const impactText = isEdit
  ? `开启后，引用该角色的 ${props.role?.userCount ?? 0} 名用户仅能查看本人新建数据（任一角色开启即受限，即时生效）`
  : '开启后，引用该角色的用户仅能查看本人新建数据（任一角色开启即受限，即时生效）';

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

async function loadGrantTree(): Promise<void> {
  try {
    const options = await fetchRoleGrantOptions();
    grantTree.value = options.tree ?? [];
  } catch {
    // 授权树候选项加载失败不阻断角色信息展示；保存时仍按当前勾选收集
  } finally {
    grantTreeLoaded.value = true;
    await applyCheckedState();
  }
}

onMounted(() => {
  void loadGrantTree();
});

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
  // 授权树不展示已软删（如回收站中）的菜单/按钮配置：保留其原有授权，避免编辑保存时静默清空
  const visibleMenuIds = new Set(grantTree.value.map((menu) => menu.id));
  const visibleConfigIds = new Set(grantTree.value.flatMap((menu) => menu.children.map((child) => child.configId)));
  for (const menuId of form.menuIds) {
    if (!visibleMenuIds.has(menuId)) {
      menuIds.add(menuId);
    }
  }
  for (const configId of form.buttonConfigIds) {
    if (!visibleConfigIds.has(configId)) {
      buttonConfigIds.add(configId);
    }
  }
  return {
    menuIds: [...menuIds].sort((a, b) => a - b),
    buttonConfigIds: [...buttonConfigIds].sort((a, b) => a - b),
  };
}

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
    dataPermission: form.dataPermission,
  };
  saving.value = true;
  try {
    let savedRole: RoleItem;
    if (!isEdit) {
      savedRole = await createRole(payload);
      ElMessage.success('角色已创建');
    } else if (props.role) {
      savedRole = await updateRole(props.role.id, payload);
      ElMessage.success('角色已保存');
    } else {
      return;
    }
    emit('saved', savedRole);
  } catch (error) {
    // 名称重复等业务错误在子标签/弹窗内明确提示，不关闭编辑界面
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="role-editor" data-testid="role-editor">
    <el-alert
      v-if="formError"
      :title="formError"
      type="error"
      :closable="false"
      show-icon
      class="editor-error"
      data-testid="role-form-error"
    />
    <el-form label-width="132px" data-testid="role-form" @submit.prevent>
      <el-form-item label="角色名称" required>
        <el-input v-model="form.name" placeholder="请输入角色名称" maxlength="64" data-testid="role-form-name" />
      </el-form-item>
      <el-form-item label="备注">
        <el-input v-model="form.remark" placeholder="选填" maxlength="255" data-testid="role-form-remark" />
      </el-form-item>
      <div class="role-dp-block">
        <div class="dp-card" :class="{ 'is-restricted': form.dataPermission }" data-testid="role-dp-card">
          <div class="dp-card-head">
            <div class="dp-card-head-left">
              <span class="dp-card-title">数据权限</span>
              <span class="dp-card-sub" data-testid="role-dp-sub">
                {{ form.dataPermission ? '已开启 · 仅本人新建数据' : '默认关闭 · 全部业务数据' }}
              </span>
            </div>
            <div class="dp-card-right">
              <el-tag size="small" :type="form.dataPermission ? 'warning' : 'info'" data-testid="role-dp-status-tag">
                {{ form.dataPermission ? '已开启' : '未开启' }}
              </el-tag>
              <el-switch v-model="form.dataPermission" data-testid="role-dp-switch" />
            </div>
          </div>
          <div class="dp-card-impact" data-testid="role-dp-impact">{{ impactText }}</div>
          <div class="dp-card-foot">
            不影响看板统计与自定义 API 视图；流程参与人仍可只读查看；沿用现有「编辑角色」权限
          </div>
        </div>
      </div>
      <el-form-item label="菜单与按钮权限" class="grant-form-item">
        <div class="grant-section" data-testid="role-grant-options">
          <p v-if="grantTreeLoaded && grantTree.length === 0" class="grant-empty" data-testid="role-grant-empty">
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
      <p class="editor-hint">
        用户权限为其全部角色菜单权限与按钮权限的并集；勾选按钮会自动勾选所属菜单，取消菜单会连带取消其下按钮；流程按钮面向任务处理人，不参与角色授权。
      </p>
    </el-form>
    <footer class="editor-footer">
      <el-button data-testid="role-form-cancel" @click="emit('cancel')">取消</el-button>
      <el-button type="primary" :loading="saving" data-testid="role-form-submit" @click="handleSubmit">保存</el-button>
    </footer>
  </div>
</template>

<style scoped>
.role-editor {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  overflow-y: auto;
  height: 100%;
}

.editor-error {
  margin-bottom: 4px;
}

.role-dp-block {
  margin: 0 0 12px 132px;
}

.dp-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 11px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-raised);
  line-height: 1.45;
}

.dp-card.is-restricted {
  border-color: rgba(var(--lc-signal-rgb), 0.45);
}

.dp-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.dp-card-head-left {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.dp-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.dp-card-sub {
  font-size: 11.5px;
  color: var(--lc-text-3);
}

.dp-card-right {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 9px;
}

.dp-card-impact {
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-text-2);
}

.dp-card-foot {
  padding-top: 5px;
  border-top: 1px dashed var(--lc-border);
  font-size: 11px;
  line-height: 1.4;
  color: var(--lc-text-3);
}

.grant-form-item :deep(.el-form-item__label) {
  white-space: nowrap;
  flex-shrink: 0;
}

.grant-form-item :deep(.el-form-item__content) {
  min-width: 0;
}

.grant-section {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 160px;
  padding: 8px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface-sunken);
}

.grant-tree {
  width: 100%;
  min-width: 0;
  background: transparent;
}

.grant-tree :deep(.el-tree-node__content) {
  height: auto;
  min-height: 28px;
  min-width: 0;
  padding-top: 2px;
  padding-bottom: 2px;
}

.grant-tree-node {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
  max-width: 100%;
  line-height: 1.5;
  white-space: normal;
}

.grant-button-node {
  word-break: break-word;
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
  max-width: 100%;
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 11px;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
  color: var(--lc-text-2);
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-border);
  padding: 0 4px;
  border-radius: 4px;
}

.editor-hint {
  margin: 0 0 0 132px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.editor-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}
</style>
