<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { createDept, deleteDept, fetchDeptOptions, fetchDeptTree, moveDept, updateDept } from '@/api/depts';
import { ApiError } from '@/api/http';
import { useAuthStore } from '@/stores/auth';
import UserPickerDialog from '@/components/pickers/UserPickerDialog.vue';
import type { DeptTreeNode, DeptUserOption, MenuItem } from '@/types/api';
import DeptUsersDialog from './DeptUsersDialog.vue';

/** 组织架构页面：在「组织架构」内置菜单的窗口中渲染，维护多级部门树（多负责人、拖拽调整上级/排序）；操作按钮按固定按钮权限显隐 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));
/** 固定按钮「用户」：打开该部门用户表格弹窗 */
const canUser = computed(() => auth.hasMenuButton(props.menu.id, 'user'));

interface FlatDept {
  node: DeptTreeNode;
  depth: number;
}

interface DeptOption {
  id: number;
  label: string;
  disabled: boolean;
}

interface TreeNodeLike {
  data?: { id?: number };
  parent?: TreeNodeLike | null;
  childNodes?: TreeNodeLike[];
}

function flattenDepts(nodes: DeptTreeNode[], depth = 0, out: FlatDept[] = []): FlatDept[] {
  for (const node of nodes) {
    out.push({ node, depth });
    flattenDepts(node.children ?? [], depth + 1, out);
  }
  return out;
}

const deptTree = ref<DeptTreeNode[]>([]);
const users = ref<DeptUserOption[]>([]);
const loading = ref(false);
const loadError = ref('');

const flatDepts = computed<FlatDept[]>(() => flattenDepts(deptTree.value));

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const [tree, options] = await Promise.all([fetchDeptTree(), fetchDeptOptions()]);
    deptTree.value = tree;
    users.value = options.users;
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '组织架构加载失败，请稍后重试';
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
const editing = ref<DeptTreeNode | null>(null);
const formError = ref('');
const saving = ref(false);
/** parentId 为 0 表示顶级部门（提交时转换为 null）；leaderIds 可多选 */
const form = reactive<{
  name: string;
  parentId: number;
  sort: number | null;
  leaderIds: number[];
}>({
  name: '',
  parentId: 0,
  sort: 0,
  leaderIds: [],
});

const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增部门' : '编辑部门'));

/** 上级部门选项：编辑时禁用自身及其下级部门（防止成环，服务端同样校验） */
const parentOptions = computed<DeptOption[]>(() => {
  const blocked = new Set<number>();
  if (dialogMode.value === 'edit' && editing.value) {
    for (const item of flattenDepts([editing.value])) {
      blocked.add(item.node.id);
    }
  }
  return flatDepts.value.map(({ node, depth }) => ({
    id: node.id,
    label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${node.name}`,
    disabled: blocked.has(node.id),
  }));
});

function nextSort(parentId: number): number {
  const siblingSorts = flatDepts.value
    .filter(({ node }) => (node.parentId ?? 0) === parentId)
    .map(({ node }) => node.sort);
  return (siblingSorts.length > 0 ? Math.max(...siblingSorts) : 0) + 10;
}

function openCreate(parentId: number): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.name = '';
  form.parentId = parentId;
  form.sort = nextSort(parentId);
  form.leaderIds = [];
  dialogVisible.value = true;
}

function openEdit(dept: DeptTreeNode): void {
  dialogMode.value = 'edit';
  editing.value = dept;
  formError.value = '';
  form.name = dept.name;
  form.parentId = dept.parentId ?? 0;
  form.sort = dept.sort;
  form.leaderIds = dept.leaderIds?.length ? [...dept.leaderIds] : dept.leaderId ? [dept.leaderId] : [];
  dialogVisible.value = true;
}

// 负责人弹窗多选（复用用户选择弹窗）
const leaderDialogVisible = ref(false);
const leaderPickerOptions = computed(() =>
  users.value.map((user) => ({
    id: user.id,
    name: user.name,
    sub: `${user.username}${user.status === 'disabled' ? '（停用）' : ''}`,
  })),
);
const leaderNameById = computed(() => new Map(users.value.map((user) => [user.id, user.name])));
const selectedLeaderNames = computed(() => form.leaderIds.map((id) => leaderNameById.value.get(id) ?? `用户 #${id}`));

function openLeaderPicker(): void {
  leaderDialogVisible.value = true;
}

function handleLeaderConfirm(ids: number[]): void {
  form.leaderIds = [...ids];
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  if (form.sort === null || !Number.isInteger(form.sort)) {
    formError.value = '排序必须是整数';
    return;
  }
  const payload = {
    name: form.name.trim(),
    parentId: form.parentId === 0 ? null : form.parentId,
    sort: form.sort,
    leaderIds: [...form.leaderIds],
  };
  saving.value = true;
  try {
    if (dialogMode.value === 'create') {
      await createDept(payload);
      ElMessage.success('部门已创建');
    } else if (editing.value) {
      await updateDept(editing.value.id, payload);
      ElMessage.success('部门已保存');
    }
    dialogVisible.value = false;
    await load();
  } catch (error) {
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

// ---------- 删除 ----------

async function handleDelete(dept: DeptTreeNode): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除部门「${dept.name}」吗？存在子部门或用户时无法删除。`, '删除部门', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteDept(dept.id);
    ElMessage.success('部门已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

// ---------- 部门用户弹窗（固定按钮「用户」） ----------

const usersDialogVisible = ref(false);
const usersDept = ref<DeptTreeNode | null>(null);

function openDeptUsers(dept: DeptTreeNode): void {
  usersDept.value = dept;
  usersDialogVisible.value = true;
}

// ---------- 拖拽调整上级 / 同级排序 ----------

let lastDragWarnAt = 0;

/** dropNode 是 draggingNode 自身或其后代时禁止拖入（防止成环） */
function isSelfOrDescendant(draggingNode: TreeNodeLike, dropNode: TreeNodeLike): boolean {
  let cursor: TreeNodeLike | null | undefined = dropNode;
  while (cursor) {
    if (cursor.data?.id !== undefined && Number(cursor.data.id) === Number(draggingNode.data?.id)) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

/** el-tree 拖拽校验：禁止拖入自身或下级（提示并回弹）；其余允许 inner（调整上级）/ prev / next（同级排序） */
function handleAllowDrop(draggingNode: TreeNodeLike, dropNode: TreeNodeLike): boolean {
  if (isSelfOrDescendant(draggingNode, dropNode)) {
    const now = Date.now();
    if (now - lastDragWarnAt > 800) {
      lastDragWarnAt = now;
      ElMessage.warning('不能将部门拖入自身或其下级部门');
    }
    return false;
  }
  return true;
}

/** 在当前树数据中查找节点的新上级与同级位置（拖拽落位后 el-tree 已更新数据） */
function findDeptLocation(
  nodes: DeptTreeNode[],
  id: number,
  parentId: number | null,
): { parentId: number | null; index: number } | null {
  const index = nodes.findIndex((node) => node.id === id);
  if (index >= 0) {
    return { parentId, index };
  }
  for (const node of nodes) {
    const found = findDeptLocation(node.children ?? [], id, node.id);
    if (found) {
      return found;
    }
  }
  return null;
}

/** 拖拽落位：拖到节点上=成为其子部门并排末尾；拖到节点间隙=同级排序（更新 sort） */
async function handleNodeDrop(draggingNode: TreeNodeLike, dropNode: TreeNodeLike, dropType: string): Promise<void> {
  const draggingId = Number(draggingNode.data?.id);
  if (!Number.isInteger(draggingId) || draggingId <= 0) {
    return;
  }
  let target: { parentId: number | null; position: number | null };
  const located = findDeptLocation(deptTree.value, draggingId, null);
  if (located) {
    target = { parentId: located.parentId, position: located.index };
  } else if (dropType === 'inner') {
    target = { parentId: Number(dropNode.data?.id), position: null };
  } else {
    const parentNode = dropNode.parent;
    const parentId = parentNode?.data?.id !== undefined ? Number(parentNode.data.id) : null;
    const siblings = (parentNode?.childNodes ?? []).filter((node) => Number(node.data?.id) !== draggingId);
    const dropIndex = siblings.findIndex((node) => Number(node.data?.id) === Number(dropNode.data?.id));
    const position = Math.max(0, dropIndex) + (dropType === 'after' || dropType === 'next' ? 1 : 0);
    target = { parentId, position };
  }
  try {
    await moveDept(draggingId, target);
    ElMessage.success('部门已移动');
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '移动失败，请稍后重试');
  } finally {
    await load();
  }
}
</script>

<template>
  <div class="manage-page" data-testid="org-manage-page">
    <header class="manage-toolbar">
      <span class="manage-summary" data-testid="org-summary">共 {{ flatDepts.length }} 个部门</span>
      <span class="org-drag-tip">拖拽到部门上调整上级（排末尾），拖到间隙调整同级排序</span>
      <el-button v-if="canAdd" type="primary" size="small" data-testid="org-create-btn" @click="openCreate(0)">
        新增部门
      </el-button>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="org-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <div v-else v-loading="loading" class="org-tree-wrap">
      <el-tree
        :data="deptTree"
        node-key="id"
        default-expand-all
        draggable
        :allow-drop="handleAllowDrop"
        :expand-on-click-node="false"
        :props="{ label: 'name', children: 'children' }"
        class="org-tree"
        data-testid="org-tree"
        @node-drop="handleNodeDrop"
      >
        <template #default="{ data }">
          <div class="dept-node" :data-dept-id="data.id">
            <span class="dept-node-name">{{ data.name }}</span>
            <span class="dept-node-sort">排序 {{ data.sort }}</span>
            <span class="dept-node-meta dept-node-leader">
              负责人：{{ data.leaderNames?.length ? data.leaderNames.join('、') : '未设置' }}
            </span>
            <span class="dept-node-meta dept-node-users">用户：{{ data.userCount }}</span>
            <span class="dept-node-actions">
              <el-button
                v-if="canUser"
                size="small"
                link
                type="primary"
                data-testid="org-node-user"
                @click.stop="openDeptUsers(data)"
              >
                用户
              </el-button>
              <el-button
                v-if="canAdd"
                size="small"
                link
                type="primary"
                data-testid="org-node-add"
                @click.stop="openCreate(data.id)"
              >
                新增子部门
              </el-button>
              <el-button
                v-if="canEdit"
                size="small"
                link
                type="primary"
                data-testid="org-node-edit"
                @click.stop="openEdit(data)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="org-node-delete"
                @click.stop="handleDelete(data)"
              >
                删除
              </el-button>
            </span>
          </div>
        </template>
      </el-tree>
      <el-empty v-if="!loading && deptTree.length === 0" description="暂无部门" :image-size="72" />
    </div>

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
        data-testid="org-form-error"
      />
      <el-form label-width="88px" data-testid="org-form" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="form.name" placeholder="请输入部门名称" maxlength="64" data-testid="org-form-name" />
        </el-form-item>
        <el-form-item label="上级部门">
          <el-select v-model="form.parentId" class="dialog-select" data-testid="org-form-parent">
            <el-option label="无（顶级部门）" :value="0" />
            <el-option
              v-for="option in parentOptions"
              :key="option.id"
              :label="option.label"
              :value="option.id"
              :disabled="option.disabled"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="排序" required>
          <el-input-number
            v-model="form.sort"
            :step="10"
            :min="0"
            :max="999999"
            controls-position="right"
            data-testid="org-form-sort"
          />
        </el-form-item>
        <el-form-item label="负责人">
          <div class="picker-trigger" data-testid="org-form-leader" @click="openLeaderPicker">
            <template v-if="selectedLeaderNames.length > 0">
              <el-tag v-for="name in selectedLeaderNames" :key="name" size="small" type="info" class="picker-tag">
                {{ name }}
              </el-tag>
            </template>
            <span v-else class="picker-placeholder">点击选择负责人（可多选）</span>
          </div>
        </el-form-item>
        <p class="dialog-hint">
          上级部门不可选择自身或自身的下级部门；拖拽树节点可调整上级或同级排序；部门下存在子部门或用户时不可删除。
        </p>
      </el-form>
      <template #footer>
        <el-button data-testid="org-form-cancel" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="org-form-submit" @click="handleSubmit">保存</el-button>
      </template>
    </el-dialog>

    <UserPickerDialog
      v-model="leaderDialogVisible"
      title="选择部门负责人（可多选）"
      :options="leaderPickerOptions"
      :selected-ids="form.leaderIds"
      :multiple="true"
      testid="org-leader-picker"
      @confirm="handleLeaderConfirm"
    />

    <DeptUsersDialog v-model="usersDialogVisible" :dept="usersDept" @changed="load" />
  </div>
</template>

<style scoped>
.manage-summary {
  font-size: 13px;
  color: var(--lc-text-3);
}

.org-drag-tip {
  flex: 1;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.org-tree-wrap {
  min-height: 160px;
  padding: 6px 4px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.org-tree {
  background: transparent;
}

.dept-node {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 10px;
  padding: 3px 6px 3px 0;
  font-size: 13px;
  color: var(--lc-text-2);
}

.dept-node-name {
  font-weight: 600;
  color: var(--lc-text);
}

.dept-node-sort,
.dept-node-meta {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.dept-node-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  padding-left: 8px;
}

.picker-trigger {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-height: 32px;
  padding: 3px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-md, 6px);
  background: var(--lc-surface);
  cursor: pointer;
  box-sizing: border-box;
}

.picker-trigger:hover {
  border-color: var(--lc-accent);
}

.picker-tag {
  margin: 0;
}

.picker-placeholder {
  font-size: 13px;
  color: var(--lc-text-muted);
}
</style>
