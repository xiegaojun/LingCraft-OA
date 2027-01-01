<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { createUser, updateUser } from '@/api/users';
import { fetchCachedBasicDeptTree } from '@/api/depts';
import DeptPickerDialog from '@/components/pickers/DeptPickerDialog.vue';
import RoleTablePickerDialog from '@/components/pickers/RoleTablePickerDialog.vue';
import type { RoleSelection } from '@/components/RoleTable.vue';
import type { BasicDeptTreeNode, DataPermissionSource, UserItem } from '@/types/api';
import { isValidIdCard } from '@/utils/idcard';
import { nameToPinyin } from '@/utils/pinyin';

/**
 * 用户表单弹窗（用户管理新增/编辑使用）：
 * 选角色为弹窗内嵌角色选择弹窗；部门弹窗多选 + 主部门选择（轻量部门树走会话缓存，OrgManageView 部门变更时失效）；
 * 新增时输入姓名自动填充账号拼音（仅未手动修改时联动）；可通过 prefillDeptId 预填主部门。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    /** 编辑对象；null 为新增 */
    user?: UserItem | null;
    /** 新增时预填的主部门（组织架构部门用户弹窗） */
    prefillDeptId?: number | null;
  }>(),
  {
    user: null,
    prefillDeptId: null,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'saved', user: UserItem, mode: 'create' | 'edit'): void;
}>();

const deptTree = ref<BasicDeptTreeNode[]>([]);
const formError = ref('');
const saving = ref(false);
/** 账号是否被手动修改过：仅未手动修改时随姓名拼音联动 */
const usernameTouched = ref(false);
const selectedRoles = ref<RoleSelection[]>([]);
const form = reactive<{
  username: string;
  name: string;
  password: string;
  idCard: string;
  deptIds: number[];
  primaryDeptId: number | null;
  phone: string;
  email: string;
  dataPermission: boolean;
}>({
  username: '',
  name: '',
  password: '',
  idCard: '',
  deptIds: [],
  primaryDeptId: null,
  phone: '',
  email: '',
  dataPermission: false,
});

const isEdit = computed(() => props.user !== null);
const isEditingSuperAdmin = computed(() => isEdit.value && Boolean(props.user?.isSuperAdmin));
const dialogTitle = computed(() => (isEdit.value ? '编辑用户' : '新增用户'));

/** 数据权限自身开关（内置超管 admin 固定关闭且豁免） */
const ownDataPermission = computed(() => (isEditingSuperAdmin.value ? false : form.dataPermission));
/** 数据权限生效来源：编辑取服务端来源明细（自身开关随当前表单开关即时计算）；新增仅有自身开关 */
const dataPermissionSources = computed<DataPermissionSource[]>(() => {
  if (isEdit.value && props.user) {
    const sources = props.user.dataPermissionSources ?? [];
    if (sources.length === 0) {
      return [{ type: 'self', id: null, name: '自身开关', enabled: ownDataPermission.value }];
    }
    return sources.map((source) =>
      source.type === 'self' ? { ...source, name: '自身开关', enabled: ownDataPermission.value } : source,
    );
  }
  return [{ type: 'self', id: null, name: '自身开关', enabled: ownDataPermission.value }];
});
/** 角色或部门来源已开启（任一开启即受限） */
const roleOrDeptRestricted = computed(() =>
  dataPermissionSources.value.some((source) => source.type !== 'self' && source.enabled),
);
/** 任一来源开启（自身/角色/部门） */
const anyDataPermissionSourceOn = computed(() => ownDataPermission.value || roleOrDeptRestricted.value);
/** 当前实际是否受限（内置超管 admin 始终豁免） */
const dataPermissionRestricted = computed(() => !isEditingSuperAdmin.value && anyDataPermissionSourceOn.value);
/** 自身开关未开但因角色或部门开启而受限的继承提示 */
const dataPermissionInherited = computed(
  () => !isEditingSuperAdmin.value && !ownDataPermission.value && roleOrDeptRestricted.value,
);
const dataPermissionEffectText = computed(() => {
  if (isEditingSuperAdmin.value) {
    return '超管豁免：admin 可查看全部数据';
  }
  if (dataPermissionRestricted.value) {
    return '受限：仅可查看本人新建的数据';
  }
  return '不受限：可查看全部数据';
});

function dataPermissionSourceLabel(source: DataPermissionSource): string {
  const prefix = source.type === 'role' ? '角色：' : source.type === 'dept' ? '部门：' : '';
  const name = source.type === 'self' ? '自身开关' : source.name;
  return `${prefix}${name}（${source.enabled ? '已开' : '未开'}）`;
}

/** 部门 id → 名称（含全部层级） */
const deptNameById = computed<Map<number, string>>(() => {
  const map = new Map<number, string>();
  const walk = (nodes: BasicDeptTreeNode[]): void => {
    for (const node of nodes) {
      map.set(node.id, node.name);
      walk(node.children ?? []);
    }
  };
  walk(deptTree.value);
  return map;
});

async function loadDeptOptions(): Promise<void> {
  try {
    deptTree.value = await fetchCachedBasicDeptTree();
  } catch {
    // 部门候选项加载失败不阻断表单编辑；部门名称回退为「部门 #id」
  }
}

/** 按当前打开模式初始化表单（编辑回填用户资料；新增可预填主部门） */
function resetForm(): void {
  formError.value = '';
  const user = props.user;
  if (user) {
    usernameTouched.value = true;
    form.username = user.username;
    form.name = user.name;
    form.password = '';
    form.idCard = user.idCard ?? '';
    form.deptIds = [...(user.deptIds ?? [])];
    form.primaryDeptId = user.primaryDeptId ?? user.deptId ?? null;
    if (form.primaryDeptId !== null && !form.deptIds.includes(form.primaryDeptId)) {
      form.primaryDeptId = form.deptIds[0] ?? null;
    }
    form.phone = user.phone ?? '';
    form.email = user.email ?? '';
    form.dataPermission = Boolean(user.dataPermission);
    selectedRoles.value = user.roleIds.map((id, index) => ({
      id,
      name: user.roleNames[index] ?? `角色 #${id}`,
    }));
    return;
  }
  usernameTouched.value = false;
  form.username = '';
  form.name = '';
  form.password = '';
  form.idCard = '';
  const prefill = props.prefillDeptId;
  if (prefill !== null && prefill > 0) {
    form.deptIds = [prefill];
    form.primaryDeptId = prefill;
  } else {
    form.deptIds = [];
    form.primaryDeptId = null;
  }
  form.phone = '';
  form.email = '';
  form.dataPermission = false;
  selectedRoles.value = [];
}

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      resetForm();
      void loadDeptOptions();
    }
  },
  { immediate: true },
);

/** 姓名变更：新增且账号未手动修改时自动填为姓名全拼小写无声调（非汉字跳过） */
function handleNameInput(): void {
  if (isEdit.value || usernameTouched.value) {
    return;
  }
  form.username = nameToPinyin(form.name);
}

// 部门弹窗多选 + 主部门选择
const deptDialogVisible = ref(false);

function openDeptPicker(): void {
  deptDialogVisible.value = true;
}

function handleDeptConfirm(ids: number[]): void {
  form.deptIds = [...ids];
  if (form.primaryDeptId !== null && !form.deptIds.includes(form.primaryDeptId)) {
    form.primaryDeptId = form.deptIds[0] ?? null;
  }
  if (form.primaryDeptId === null && form.deptIds.length > 0) {
    form.primaryDeptId = form.deptIds[0];
  }
}

const primaryDeptOptions = computed(() =>
  form.deptIds.map((id) => ({ id, name: deptNameById.value.get(id) ?? `部门 #${id}` })),
);

function deptNameOf(id: number): string {
  return deptNameById.value.get(id) ?? `部门 #${id}`;
}

// 角色弹窗（内嵌全局 RoleTable 多选）
const roleDialogVisible = ref(false);

function openRolePicker(): void {
  roleDialogVisible.value = true;
}

function handleRoleConfirm(roles: RoleSelection[]): void {
  selectedRoles.value = [...roles];
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  const idCard = form.idCard.trim();
  if (idCard && !isValidIdCard(idCard)) {
    formError.value = '身份证号格式不正确';
    return;
  }
  const primaryDeptId =
    form.primaryDeptId !== null && form.deptIds.includes(form.primaryDeptId) ? form.primaryDeptId : null;
  const deptIds = [...form.deptIds];
  const roleIds = selectedRoles.value.map((role) => role.id);
  saving.value = true;
  try {
    let savedUser: UserItem;
    let mode: 'create' | 'edit';
    if (!isEdit.value) {
      savedUser = await createUser({
        username: form.username.trim(),
        name: form.name.trim(),
        password: form.password,
        idCard,
        deptIds,
        primaryDeptId,
        phone: form.phone.trim(),
        email: form.email.trim(),
        roleIds,
        dataPermission: ownDataPermission.value,
      });
      ElMessage.success('用户已创建');
      mode = 'create';
    } else if (props.user) {
      savedUser = await updateUser(props.user.id, {
        username: form.username.trim(),
        name: form.name.trim(),
        idCard,
        deptIds,
        primaryDeptId,
        phone: form.phone.trim(),
        email: form.email.trim(),
        roleIds,
        dataPermission: ownDataPermission.value,
      });
      ElMessage.success('用户已保存');
      mode = 'edit';
    } else {
      return;
    }
    emit('update:modelValue', false);
    emit('saved', savedUser, mode);
  } catch (error) {
    // 账号重复等业务错误在对话框内明确提示，不关闭对话框
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

function close(): void {
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    width="560px"
    :close-on-click-modal="false"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert
      v-if="formError"
      :title="formError"
      type="error"
      :closable="false"
      show-icon
      class="dialog-error"
      data-testid="user-form-error"
    />
    <el-form label-width="84px" data-testid="user-form" @submit.prevent>
      <el-form-item label="姓名" required>
        <el-input
          v-model="form.name"
          placeholder="请输入姓名"
          maxlength="64"
          autocomplete="off"
          data-testid="user-form-name"
          @input="handleNameInput"
        />
      </el-form-item>
      <el-form-item label="账号" required>
        <el-input
          v-model="form.username"
          placeholder="请输入账号（输入姓名可自动生成拼音）"
          maxlength="64"
          :disabled="isEditingSuperAdmin"
          autocomplete="off"
          data-testid="user-form-username"
          @input="usernameTouched = true"
        />
      </el-form-item>
      <el-form-item v-if="!isEdit" label="密码" required>
        <el-input
          v-model="form.password"
          type="password"
          show-password
          placeholder="6-64 个字符"
          maxlength="64"
          autocomplete="new-password"
          data-testid="user-form-password"
        />
      </el-form-item>
      <el-form-item label="身份证号">
        <el-input
          v-model="form.idCard"
          placeholder="选填，18 位身份证号"
          maxlength="18"
          autocomplete="off"
          data-testid="user-form-idcard"
        />
      </el-form-item>
      <el-form-item label="部门">
        <div class="picker-field">
          <div class="picker-trigger" data-testid="user-form-dept" @click="openDeptPicker">
            <template v-if="form.deptIds.length > 0">
              <el-tag
                v-for="id in form.deptIds"
                :key="id"
                size="small"
                :type="id === form.primaryDeptId ? 'warning' : 'info'"
                class="picker-tag"
              >
                {{ deptNameOf(id) }}{{ id === form.primaryDeptId ? '（主）' : '' }}
              </el-tag>
            </template>
            <span v-else class="picker-placeholder">点击选择部门（可多选）</span>
          </div>
          <el-select
            v-if="form.deptIds.length > 0"
            v-model="form.primaryDeptId"
            class="primary-dept-select"
            clearable
            placeholder="主部门（可选）"
            data-testid="user-form-primary-dept"
          >
            <el-option v-for="option in primaryDeptOptions" :key="option.id" :label="option.name" :value="option.id" />
          </el-select>
        </div>
      </el-form-item>
      <el-form-item label="角色">
        <div class="picker-field">
          <div class="picker-trigger" data-testid="user-form-roles" @click="openRolePicker">
            <template v-if="selectedRoles.length > 0">
              <el-tag
                v-for="role in selectedRoles"
                :key="role.id"
                size="small"
                type="info"
                class="picker-tag"
                data-testid="user-form-role-tag"
              >
                {{ role.name }}
              </el-tag>
            </template>
            <span v-else class="picker-placeholder">点击选择角色（可多选，权限取并集）</span>
          </div>
        </div>
      </el-form-item>
      <el-form-item label="手机">
        <el-input
          v-model="form.phone"
          placeholder="选填"
          maxlength="32"
          autocomplete="off"
          data-testid="user-form-phone"
        />
      </el-form-item>
      <el-form-item label="邮箱">
        <el-input
          v-model="form.email"
          placeholder="选填"
          maxlength="128"
          autocomplete="off"
          data-testid="user-form-email"
        />
      </el-form-item>
      <div class="dp-form-block" data-testid="user-form-data-permission">
        <div class="dp-card" :class="{ 'is-restricted': dataPermissionRestricted }" data-testid="user-form-dp-card">
          <div class="dp-card-head">
            <div class="dp-card-head-left">
              <span class="dp-card-title">数据权限</span>
              <span class="dp-card-sub">仅查看本人新建数据</span>
            </div>
            <div class="dp-card-right">
              <el-tag
                size="small"
                :type="dataPermissionRestricted ? 'warning' : 'info'"
                class="dp-state-tag"
                data-testid="user-form-dp-tag"
              >
                {{ dataPermissionRestricted ? '仅本人' : '全部数据' }}
              </el-tag>
              <el-switch
                v-model="form.dataPermission"
                :disabled="isEditingSuperAdmin"
                data-testid="user-form-dp-switch"
              />
            </div>
          </div>
          <div class="dp-card-line">
            <span class="dp-card-k">当前实际生效</span>
            <div class="dp-effect-row">
              <span
                class="dp-effect-text"
                :class="{ 'is-on': dataPermissionRestricted, 'is-exempt': isEditingSuperAdmin }"
                data-testid="user-form-dp-effect"
              >
                <i
                  class="dp-dot"
                  :class="isEditingSuperAdmin ? 'is-brand' : dataPermissionRestricted ? 'is-amber' : ''"
                ></i>
                {{ dataPermissionEffectText }}
              </span>
              <span
                v-if="!isEditingSuperAdmin && !anyDataPermissionSourceOn"
                class="dp-none-inline"
                data-testid="user-form-dp-none"
              >
                未开启任何限制
              </span>
            </div>
          </div>
          <div class="dp-card-line">
            <span class="dp-card-k">生效来源</span>
            <div class="dp-chips" data-testid="user-form-dp-sources">
              <span
                v-for="(source, index) in dataPermissionSources"
                :key="`${source.type}-${source.id ?? index}`"
                class="dp-chip"
                :class="{ 'is-on': source.enabled }"
                data-testid="user-form-dp-source-chip"
              >
                {{ dataPermissionSourceLabel(source) }}
              </span>
            </div>
          </div>
          <div v-if="dataPermissionInherited" class="dp-card-warn" data-testid="user-form-dp-inherit-warning">
            提示：自身开关未开，因所属角色或部门已开启，该用户当前仍受数据权限限制
          </div>
          <div class="dp-card-foot">不影响看板统计；参与审批/被抄送的流程记录仍可查看</div>
        </div>
      </div>
      <p v-if="isEditingSuperAdmin" class="dialog-hint">
        内置超管 admin 不可修改账号、不可停用、不可删除；admin 绕过所有权限校验，不受角色限制。
      </p>
      <p v-else class="dialog-hint">
        账号全局唯一；停用后该用户无法登录。已停用用户可在此重新启用；用户权限为其全部角色权限的并集。
      </p>
    </el-form>
    <template #footer>
      <el-button data-testid="user-form-cancel" @click="close">取消</el-button>
      <el-button type="primary" :loading="saving" data-testid="user-form-submit" @click="handleSubmit">保存</el-button>
    </template>
  </el-dialog>

  <DeptPickerDialog
    v-model="deptDialogVisible"
    title="选择部门（可多选）"
    :tree="deptTree"
    :selected-ids="form.deptIds"
    :multiple="true"
    testid="user-dept-picker"
    @confirm="handleDeptConfirm"
  />
  <RoleTablePickerDialog
    v-model="roleDialogVisible"
    title="选择角色"
    :selected-roles="selectedRoles"
    testid="user-role-picker"
    @confirm="handleRoleConfirm"
  />
</template>

<style scoped>
.picker-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.picker-trigger {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 3px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  cursor: pointer;
  box-sizing: border-box;
}

.picker-trigger:hover {
  border-color: var(--lc-signal);
}

.picker-tag {
  margin: 0;
}

.picker-placeholder {
  font-size: 13px;
  color: var(--lc-text-muted);
}

.primary-dept-select {
  width: 100%;
}

.dialog-hint {
  margin-left: 84px;
}

/* 数据权限卡片（方案 B：卡片分区 + 生效来源；令牌取自 desktop.css 双主题） */
.dp-form-block {
  margin: 0 0 10px 84px;
}

.dp-card {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-raised);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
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
  align-items: center;
  gap: 9px;
  flex: none;
}

.dp-state-tag {
  margin: 0;
}

.dp-card-line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: var(--lc-text-2);
}

.dp-card-k {
  flex: none;
  width: 72px;
  font-size: 11.5px;
  color: var(--lc-text-3);
  line-height: 20px;
}

.dp-effect-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dp-effect-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  line-height: 20px;
  font-weight: 500;
}

.dp-effect-text.is-on {
  color: var(--lc-signal-text);
}

.dp-effect-text.is-exempt {
  color: var(--lc-brand);
}

.dp-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--lc-text-faint);
  flex: none;
}

.dp-dot.is-amber {
  background: var(--lc-signal);
}

.dp-dot.is-brand {
  background: var(--lc-brand);
}

.dp-chips {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.dp-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--lc-border-strong);
  background: transparent;
  color: var(--lc-text-3);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.dp-chip.is-on {
  background: var(--lc-signal-soft-solid);
  border-color: rgba(var(--lc-signal-rgb), 0.6);
  color: var(--lc-signal-text);
  font-weight: 600;
}

.dp-none-inline {
  font-size: 11px;
  color: var(--lc-text-3);
  line-height: 20px;
  white-space: nowrap;
}

.dp-card-warn {
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-signal-text);
  font-weight: 500;
  background: var(--lc-signal-soft);
  border-radius: 4px;
  padding: 3px 7px;
}

.dp-card-foot {
  font-size: 11px;
  color: var(--lc-text-3);
  border-top: 1px dashed var(--lc-border);
  padding-top: 5px;
  line-height: 1.4;
}
</style>
