<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { createDept, deleteDept, fetchDeptTree, updateDept } from '@/api/depts';
import { ApiError } from '@/api/http';
import { fetchUsers } from '@/api/users';
import type { DeptTreeNode, MenuItem, UserItem } from '@/types/api';

/** 组织架构页面：在「组织架构」内置菜单的窗口中渲染，维护多级部门树 */
defineProps<{
  menu: MenuItem;
}>();

interface FlatDept {
  node: DeptTreeNode;
  depth: number;
}

interface DeptOption {
  id: number;
  label: string;
  disabled: boolean;
}

function flattenDepts(nodes: DeptTreeNode[], depth = 0, out: FlatDept[] = []): FlatDept[] {
  for (const node of nodes) {
    out.push({ node, depth });
    flattenDepts(node.children ?? [], depth + 1, out);
  }
  return out;
}

const deptTree = ref<DeptTreeNode[]>([]);
const users = ref<UserItem[]>([]);
const loading = ref(false);
const loadError = ref('');

const flatDepts = computed<FlatDept[]>(() => flattenDepts(deptTree.value));

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const [tree, userList] = await Promise.all([fetchDeptTree(), fetchUsers()]);
    deptTree.value = tree;
    users.value = userList;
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
/** parentId 为 0 表示顶级部门（提交时转换为 null） */
const form = reactive<{
  name: string;
  parentId: number;
  sort: number | null;
  leaderId: number | null;
}>({
  name: '',
  parentId: 0,
  sort: 0,
  leaderId: null,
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
  form.leaderId = null;
  dialogVisible.value = true;
}

function openEdit(dept: DeptTreeNode): void {
  dialogMode.value = 'edit';
  editing.value = dept;
  formError.value = '';
  form.name = dept.name;
  form.parentId = dept.parentId ?? 0;
  form.sort = dept.sort;
  form.leaderId = dept.leaderId;
  dialogVisible.value = true;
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
    leaderId: form.leaderId ?? null,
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
</script>

<template>
  <div class="manage-page" data-testid="org-manage-page">
    <header class="manage-toolbar">
      <span class="manage-summary" data-testid="org-summary">共 {{ flatDepts.length }} 个部门</span>
      <el-button type="primary" size="small" data-testid="org-create-btn" @click="openCreate(0)">新增部门</el-button>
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
        :expand-on-click-node="false"
        :props="{ label: 'name', children: 'children' }"
        class="org-tree"
        data-testid="org-tree"
      >
        <template #default="{ data }">
          <div class="dept-node" :data-dept-id="data.id">
            <span class="dept-node-name">{{ data.name }}</span>
            <span class="dept-node-sort">排序 {{ data.sort }}</span>
            <span class="dept-node-meta dept-node-leader">负责人：{{ data.leaderName ?? '未设置' }}</span>
            <span class="dept-node-meta dept-node-users">用户：{{ data.userCount }}</span>
            <span class="dept-node-actions">
              <el-button size="small" link type="primary" data-testid="org-node-add" @click.stop="openCreate(data.id)">
                新增子部门
              </el-button>
              <el-button size="small" link type="primary" data-testid="org-node-edit" @click.stop="openEdit(data)">
                编辑
              </el-button>
              <el-button size="small" link type="danger" data-testid="org-node-delete" @click.stop="handleDelete(data)">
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
      width="520px"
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
          <el-select
            v-model="form.leaderId"
            class="dialog-select"
            placeholder="不设置负责人"
            clearable
            data-testid="org-form-leader"
          >
            <el-option
              v-for="user in users"
              :key="user.id"
              :label="`${user.name}（${user.username}）`"
              :value="user.id"
            />
          </el-select>
        </el-form-item>
        <p class="dialog-hint">上级部门不可选择自身或自身的下级部门；部门下存在子部门或用户时不可删除。</p>
      </el-form>
      <template #footer>
        <el-button data-testid="org-form-cancel" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="org-form-submit" @click="handleSubmit">保存</el-button>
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

.manage-summary {
  font-size: 13px;
  color: #475569;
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

.org-tree-wrap {
  min-height: 160px;
  padding: 6px 4px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.55);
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
  color: #1e293b;
}

.dept-node-name {
  font-weight: 600;
}

.dept-node-sort,
.dept-node-meta {
  font-size: 12px;
  color: #64748b;
}

.dept-node-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  padding-left: 8px;
}

.dialog-error {
  margin-bottom: 12px;
}

.dialog-select {
  width: 100%;
}

.dialog-hint {
  margin: 0 0 0 88px;
  font-size: 12px;
  line-height: 1.6;
  color: #64748b;
}
</style>
