<script setup lang="ts">
import { computed, ref } from 'vue';
import DeptPickerDialog from '@/components/pickers/DeptPickerDialog.vue';
import RolePickerDialog from '@/components/pickers/RolePickerDialog.vue';
import UserPickerDialog from '@/components/pickers/UserPickerDialog.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { useAuthStore } from '@/stores/auth';
import type {
  ButtonItem,
  DeptTreeNode,
  FormButtonLayoutNode,
  FormButtonStyle,
  FormField,
  FormLayoutNode,
  FormUserOption,
  FormUserTreeNode,
  RoleOption,
} from '@/types/api';
import { resolveButtonDisplay } from './form-buttons';
import ApprovalRecordPanel from './ApprovalRecordPanel.vue';
import RuntimeSubform from './RuntimeSubform.vue';
import type { RuntimeFieldOptions } from './runtime-options';

/**
 * 表单运行时布局递归渲染：按规范化 schema 渲染字段控件（Element Plus）与布局容器（分组/分栏/标签页）。
 * 业务组件：用户选择（按部门分组的树形选择，部门分组节点不可选、仅用户叶子可选）、部门选择（部门树选择）、
 * 弹窗选择器（userPicker/deptPicker/rolePicker：点击触发器打开弹窗选择，单选存 ID / 多选存 ID 数组，显示名称回显）、
 * 关联表单（目标表单记录下拉）、流水号（只读展示）。
 */
defineOptions({ name: 'RuntimeLayoutNode' });

interface PickOption {
  id: number;
  label: string;
}

const props = defineProps<{
  node: FormLayoutNode;
  fields: Record<string, FormField>;
  values: Record<string, unknown>;
  options: RuntimeFieldOptions;
  /** 业务组件回显名称（记录响应中的 <列名>Name / <列名>Title，缺失为 null） */
  displays: Record<string, string | null>;
  /** 全局按钮目录按 id 索引（按钮业务组件按定义解析名称/图标/类型/脚本） */
  buttons?: Record<number, ButtonItem>;
  /** 按钮有效权限码所属窗口菜单 id */
  buttonMenuId?: number;
  /** 按钮节点点击回调（表单运行时执行标准/自定义动作与点击事件脚本） */
  buttonClickHandler?: (node: FormButtonLayoutNode) => void;
  /** 字段值变更/点击回调（表单运行时触发组件事件脚本） */
  fieldChangeHandler?: (name: string, value: unknown) => void;
  fieldClickHandler?: (name: string) => void;
  /** 审批记录组件上下文：当前表单/记录/流程实例（只读展示流程进度与审批历史） */
  formId?: number | null;
  recordId?: number | null;
  flowInstanceId?: number | null;
}>();

const auth = useAuthStore();

function buttonDisplay(node: FormButtonLayoutNode) {
  return resolveButtonDisplay(node, props.buttons ?? {}, props.buttonMenuId ?? 0, (code) => auth.hasButton(code));
}

function elButtonType(style: FormButtonStyle): 'primary' | 'success' | 'warning' | 'danger' | 'info' | undefined {
  return style === 'default' ? undefined : style;
}

function placeholderOf(field: FormField, fallback: string): string {
  return field.placeholder || fallback;
}

function currentId(fieldName: string): number | null {
  const value = props.values[fieldName];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/** 已选值不在候选项中（如用户被停用/记录被删除）时追加回显项：优先显示服务端解析的名称，否则显示兜底文本 */
function withFallback(base: PickOption[], fieldName: string, fallbackPrefix: string): PickOption[] {
  const value = currentId(fieldName);
  if (value === null || base.some((option) => option.id === value)) {
    return base;
  }
  const display = props.displays[fieldName];
  return [...base, { id: value, label: display ? display : `${fallbackPrefix} #${value}` }];
}

/** 用户选择树节点值字段映射：树节点唯一键用 key（部门 d-<id> / 用户 u-<id>），选中值为用户 id（value） */
const USER_TREE_PROPS = { value: 'value', label: 'name', children: 'children', disabled: 'disabled' };

function containsUser(nodes: FormUserTreeNode[], id: number): boolean {
  for (const node of nodes) {
    if (node.isUser && node.value === id) {
      return true;
    }
    if (node.children && containsUser(node.children, id)) {
      return true;
    }
  }
  return false;
}

/** 用户选择树：已选用户不在候选中（如已停用/已删除）时追加回显叶子，优先显示服务端解析的名称 */
function userTree(fieldName: string): FormUserTreeNode[] {
  const value = currentId(fieldName);
  if (value === null || containsUser(props.options.userTree, value)) {
    return props.options.userTree;
  }
  const display = props.displays[fieldName];
  return [
    ...props.options.userTree,
    { key: `u-fallback-${value}`, value, name: display ? display : `用户 #${value}`, isUser: true },
  ];
}

function relationOptions(fieldName: string): PickOption[] {
  return withFallback(
    (props.options.relations[fieldName] ?? []).map((record) => ({ id: record.id, label: record.title })),
    fieldName,
    '记录不存在或已删除',
  );
}

function containsDept(nodes: DeptTreeNode[], id: number): boolean {
  for (const node of nodes) {
    if (node.id === id || containsDept(node.children ?? [], id)) {
      return true;
    }
  }
  return false;
}

function deptTree(fieldName: string): DeptTreeNode[] {
  const value = currentId(fieldName);
  if (value === null || containsDept(props.options.depts, value)) {
    return props.options.depts;
  }
  const display = props.displays[fieldName];
  const fallback: DeptTreeNode = {
    id: value,
    name: display ? display : `部门 #${value}`,
    parentId: null,
    sort: 0,
    leaderId: null,
    leaderName: null,
    leaderIds: [],
    leaderNames: [],
    userCount: 0,
    children: [],
  };
  return [...props.options.depts, fallback];
}

function serialText(fieldName: string): string {
  const value = props.values[fieldName];
  return typeof value === 'string' ? value : '';
}

// ---------- 弹窗选择器（userPicker / deptPicker / rolePicker） ----------

const pickerVisible = ref(false);
const activePickerField = ref<FormField | null>(null);

function openPicker(field: FormField): void {
  activePickerField.value = field;
  pickerVisible.value = true;
}

function pickerMultiple(field: FormField): boolean {
  return field.type === 'rolePicker' || field.multiple === true;
}

function pickerSelectedIds(): number[] {
  const field = activePickerField.value;
  if (!field) {
    return [];
  }
  const value = props.values[field.name];
  if (pickerMultiple(field)) {
    return Array.isArray(value) ? value.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0) : [];
  }
  return typeof value === 'number' && value > 0 ? [value] : [];
}

function findDeptNameById(nodes: DeptTreeNode[], id: number): string | null {
  for (const node of nodes) {
    if (node.id === id) {
      return node.name;
    }
    const found = findDeptNameById(node.children ?? [], id);
    if (found) {
      return found;
    }
  }
  return null;
}

function pickerOptionName(field: FormField, id: number): string {
  if (field.type === 'userPicker') {
    return props.options.users.find((user) => user.id === id)?.name ?? `用户 #${id}`;
  }
  if (field.type === 'deptPicker') {
    return findDeptNameById(props.options.depts, id) ?? `部门 #${id}`;
  }
  return props.options.roles.find((role) => role.id === id)?.name ?? `角色 #${id}`;
}

/** 写入当前表单值（values 为运行时表单的响应式对象） */
function setFieldValue(name: string, value: unknown): void {
  const target = props.values as Record<string, unknown>;
  target[name] = value;
}

/** 子表单行数组（运行时会 resetValues/fillFromRecord 初始化为响应式数组；兜底返回空数组） */
function subformRows(name: string): Array<Record<string, unknown>> {
  const value = props.values[name];
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

/** 写入业务组件回显名称（displays 为运行时表单的响应式对象） */
function setFieldDisplay(name: string, value: string | null): void {
  const target = props.displays as Record<string, string | null>;
  target[name] = value;
}

/** 带出字段：弹窗选择器选中后把源字段数据写入目标字段（多选写为英文逗号分隔字符串；目标字段响应式更新） */
function findByDept(nodes: DeptTreeNode[], id: number): DeptTreeNode | null {
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const found = findByDept(node.children ?? [], id);
    if (found) {
      return found;
    }
  }
  return null;
}

function userCarryValue(user: FormUserOption, source: string): string {
  switch (source) {
    case 'name':
      return user.name ?? '';
    case 'username':
      return user.username ?? '';
    case 'phone':
      return user.phone ?? '';
    case 'email':
      return user.email ?? '';
    case 'dept':
      return user.deptName ?? '';
    case 'roles':
      return (user.roleNames ?? []).join(',');
    case 'status':
      return user.status === 'enabled' ? '启用' : user.status === 'disabled' ? '停用' : (user.status ?? '');
    default:
      return '';
  }
}

function deptCarryValue(node: DeptTreeNode, source: string): string {
  switch (source) {
    case 'name':
      return node.name ?? '';
    case 'parent': {
      const parent =
        node.parentId === null || node.parentId === undefined ? null : findByDept(props.options.depts, node.parentId);
      return parent ? parent.name : '';
    }
    case 'leader':
      return (node.leaderNames ?? []).join(',');
    case 'sort':
      return String(node.sort ?? '');
    default:
      return '';
  }
}

function roleCarryValue(role: RoleOption, source: string): string {
  if (source === 'name') {
    return role.name ?? '';
  }
  if (source === 'remark') {
    return role.remark ?? '';
  }
  return '';
}

function carryValueOf(field: FormField, id: number, source: string): string {
  if (field.type === 'userPicker') {
    const user = props.options.users.find((item) => item.id === id);
    return user ? userCarryValue(user, source) : '';
  }
  if (field.type === 'deptPicker') {
    const node = findByDept(props.options.depts, id);
    return node ? deptCarryValue(node, source) : '';
  }
  const role = props.options.roles.find((item) => item.id === id);
  return role ? roleCarryValue(role, source) : '';
}

/** 按目标字段类型写入带出值（字符串/逗号分隔选项/数字/布尔） */
function coerceCarryValue(field: FormField, text: string): unknown {
  if (field.type === 'checkbox' || field.type === 'multiSelect') {
    return text === '' ? [] : text.split(',').filter((item) => item !== '');
  }
  if (field.type === 'number') {
    return text === '' ? undefined : Number(text);
  }
  if (field.type === 'switch') {
    return text === 'true' || text === '1';
  }
  return text;
}

function applyCarryOver(field: FormField, ids: number[]): void {
  const mappings = field.carryOver;
  if (!mappings || mappings.length === 0) {
    return;
  }
  for (const mapping of mappings) {
    const targetField = props.fields[mapping.target];
    if (!targetField) {
      continue;
    }
    const text = ids
      .map((id) => carryValueOf(field, id, mapping.source))
      .filter((value) => value !== '')
      .join(',');
    setFieldValue(mapping.target, coerceCarryValue(targetField, text));
  }
}

function handlePickerConfirm(ids: number[]): void {
  const field = activePickerField.value;
  if (!field) {
    return;
  }
  if (pickerMultiple(field)) {
    setFieldValue(field.name, [...ids]);
    setFieldDisplay(field.name, ids.length > 0 ? ids.map((id) => pickerOptionName(field, id)).join('、') : null);
    applyCarryOver(field, ids);
    props.fieldChangeHandler?.(field.name, [...ids]);
  } else {
    const id = ids[0];
    if (typeof id === 'number' && id > 0) {
      setFieldValue(field.name, id);
      setFieldDisplay(field.name, pickerOptionName(field, id));
      applyCarryOver(field, [id]);
      props.fieldChangeHandler?.(field.name, id);
    } else {
      setFieldValue(field.name, undefined);
      setFieldDisplay(field.name, null);
      applyCarryOver(field, []);
      props.fieldChangeHandler?.(field.name, undefined);
    }
  }
}

function pickerText(field: FormField): string {
  const display = props.displays[field.name];
  return typeof display === 'string' && display !== '' ? display : '';
}

const rolePickerOptions = computed(() => props.options.roles.map((role) => ({ id: role.id, name: role.name })));
</script>

<template>
  <template v-if="node.type === 'field'">
    <el-form-item
      v-if="fields[node.name] && fields[node.name].type !== 'hidden'"
      :label="fields[node.name].label"
      :prop="node.name"
      :data-testid="`runtime-item-${node.name}`"
      @click="fieldClickHandler?.(node.name)"
    >
      <el-input
        v-if="fields[node.name].type === 'input'"
        v-model="values[node.name] as string"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        clearable
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-input
        v-else-if="fields[node.name].type === 'textarea'"
        v-model="values[node.name] as string"
        type="textarea"
        :rows="3"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-input-number
        v-else-if="fields[node.name].type === 'number'"
        v-model="values[node.name] as number | undefined"
        controls-position="right"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'date'"
        v-model="values[node.name] as string | null"
        type="date"
        value-format="YYYY-MM-DD"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'datetime'"
        v-model="values[node.name] as string | null"
        type="datetime"
        format="YYYY-MM-DD HH:mm:ss"
        value-format="YYYY-MM-DD HH:mm:ss"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-radio-group
        v-else-if="fields[node.name].type === 'radio'"
        v-model="values[node.name] as string"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-radio v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-radio>
      </el-radio-group>
      <el-checkbox-group
        v-else-if="fields[node.name].type === 'checkbox'"
        v-model="values[node.name] as string[]"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-checkbox v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-checkbox>
      </el-checkbox-group>
      <el-select
        v-else-if="fields[node.name].type === 'select'"
        v-model="values[node.name] as string"
        clearable
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-option
          v-for="option in fields[node.name].options"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-select
        v-else-if="fields[node.name].type === 'multiSelect'"
        v-model="values[node.name] as string[]"
        multiple
        clearable
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-option
          v-for="option in fields[node.name].options"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-switch
        v-else-if="fields[node.name].type === 'switch'"
        v-model="values[node.name] as boolean"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-tree-select
        v-else-if="fields[node.name].type === 'userSelect'"
        v-model="values[node.name] as number | undefined"
        :data="userTree(node.name)"
        node-key="key"
        :props="USER_TREE_PROPS"
        check-strictly
        default-expand-all
        :render-after-expand="false"
        filterable
        clearable
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-tree-select
        v-else-if="fields[node.name].type === 'deptSelect'"
        v-model="values[node.name] as number | undefined"
        :data="deptTree(node.name)"
        node-key="id"
        :props="{ label: 'name', children: 'children' }"
        check-strictly
        default-expand-all
        :render-after-expand="false"
        filterable
        clearable
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-select
        v-else-if="fields[node.name].type === 'relation'"
        v-model="values[node.name] as number | undefined"
        filterable
        clearable
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-option
          v-for="option in relationOptions(node.name)"
          :key="option.id"
          :label="option.label"
          :value="option.id"
        />
      </el-select>
      <div
        v-else-if="
          fields[node.name].type === 'userPicker' ||
          fields[node.name].type === 'deptPicker' ||
          fields[node.name].type === 'rolePicker'
        "
        class="runtime-picker-trigger"
        :class="{ 'is-empty': !pickerText(fields[node.name]) }"
        :data-testid="`runtime-field-${node.name}`"
        @click="openPicker(fields[node.name])"
      >
        <span class="runtime-picker-text">{{
          pickerText(fields[node.name]) || placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)
        }}</span>
      </div>
      <RuntimeSubform
        v-else-if="fields[node.name].type === 'subform'"
        :field="fields[node.name]"
        :rows="subformRows(node.name)"
        @update:rows="setFieldValue(node.name, $event)"
      />
      <el-input
        v-else-if="fields[node.name].type === 'serial'"
        :model-value="serialText(node.name)"
        disabled
        :placeholder="placeholderOf(fields[node.name], '保存后自动生成')"
        :data-testid="`runtime-field-${node.name}`"
      />
    </el-form-item>
  </template>

  <template v-else-if="node.type === 'button'">
    <el-button
      v-if="node.position === 'formInline' && buttonDisplay(node)"
      :type="elButtonType(node.buttonStyle)"
      class="runtime-layout-button"
      :data-testid="`runtime-button-${buttonDisplay(node)!.button.code}`"
      :data-button-id="node.buttonId"
      @click="buttonClickHandler?.(node)"
    >
      <MenuIcon
        v-if="buttonDisplay(node)!.icon"
        :icon="buttonDisplay(node)!.icon"
        icon-type="element"
        class="runtime-button-icon"
      />
      <span>{{ buttonDisplay(node)!.label }}</span>
    </el-button>
  </template>

  <ApprovalRecordPanel
    v-else-if="node.type === 'approvalRecord'"
    :form-id="formId ?? null"
    :record-id="recordId ?? null"
    :flow-instance-id="flowInstanceId ?? null"
    :title="node.title"
  />

  <el-card v-else-if="node.type === 'group'" shadow="never" class="runtime-group" data-testid="runtime-group">
    <template #header>
      <span>{{ node.title || '分组' }}</span>
    </template>
    <RuntimeLayoutNode
      v-for="(child, index) in node.children"
      :key="index"
      :node="child"
      :fields="fields"
      :values="values"
      :options="options"
      :displays="displays"
      :buttons="buttons"
      :button-menu-id="buttonMenuId"
      :button-click-handler="buttonClickHandler"
      :field-change-handler="fieldChangeHandler"
      :field-click-handler="fieldClickHandler"
      :form-id="formId"
      :record-id="recordId"
      :flow-instance-id="flowInstanceId"
    />
  </el-card>

  <el-row v-else-if="node.type === 'grid'" :gutter="16" class="runtime-grid" data-testid="runtime-grid">
    <el-col v-for="(cell, cellIndex) in node.cells" :key="cellIndex" :span="Math.max(1, Math.floor(24 / node.cols))">
      <RuntimeLayoutNode
        v-for="(child, index) in cell"
        :key="index"
        :node="child"
        :fields="fields"
        :values="values"
        :options="options"
        :displays="displays"
        :buttons="buttons"
        :button-menu-id="buttonMenuId"
        :button-click-handler="buttonClickHandler"
        :field-change-handler="fieldChangeHandler"
        :field-click-handler="fieldClickHandler"
        :form-id="formId"
        :record-id="recordId"
        :flow-instance-id="flowInstanceId"
      />
    </el-col>
  </el-row>

  <el-tabs v-else-if="node.type === 'tabs'" class="runtime-tabs" data-testid="runtime-tabs">
    <el-tab-pane v-for="(tab, tabIndex) in node.tabs" :key="tabIndex" :label="tab.label">
      <RuntimeLayoutNode
        v-for="(child, index) in tab.children"
        :key="index"
        :node="child"
        :fields="fields"
        :values="values"
        :options="options"
        :displays="displays"
        :buttons="buttons"
        :button-menu-id="buttonMenuId"
        :button-click-handler="buttonClickHandler"
        :field-change-handler="fieldChangeHandler"
        :field-click-handler="fieldClickHandler"
        :form-id="formId"
        :record-id="recordId"
        :flow-instance-id="flowInstanceId"
      />
    </el-tab-pane>
  </el-tabs>

  <UserPickerDialog
    v-if="activePickerField && activePickerField.type === 'userPicker'"
    v-model="pickerVisible"
    :title="`选择${activePickerField.label}`"
    :options="options.users"
    :selected-ids="pickerSelectedIds()"
    :multiple="pickerMultiple(activePickerField)"
    testid="runtime-user-picker"
    @confirm="handlePickerConfirm"
  />
  <DeptPickerDialog
    v-if="activePickerField && activePickerField.type === 'deptPicker'"
    v-model="pickerVisible"
    :title="`选择${activePickerField.label}`"
    :tree="options.depts"
    :selected-ids="pickerSelectedIds()"
    :multiple="pickerMultiple(activePickerField)"
    testid="runtime-dept-picker"
    @confirm="handlePickerConfirm"
  />
  <RolePickerDialog
    v-if="activePickerField && activePickerField.type === 'rolePicker'"
    v-model="pickerVisible"
    :title="`选择${activePickerField.label}`"
    :options="rolePickerOptions"
    :selected-ids="pickerSelectedIds()"
    testid="runtime-role-picker"
    @confirm="handlePickerConfirm"
  />
</template>

<style scoped>
.runtime-group {
  margin-bottom: 14px;
  border-radius: 10px;
}

.runtime-grid {
  margin-bottom: 4px;
}

.runtime-tabs {
  margin-bottom: 12px;
}

.runtime-picker-trigger {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-md, 6px);
  background: var(--lc-surface);
  cursor: pointer;
  box-sizing: border-box;
}

.runtime-picker-trigger:hover {
  border-color: var(--lc-accent);
}

.runtime-picker-text {
  font-size: 13px;
  color: var(--lc-text);
}

.runtime-picker-trigger.is-empty .runtime-picker-text {
  color: var(--lc-text-muted);
}

.runtime-layout-button {
  margin-bottom: 10px;
}

.runtime-button-icon {
  margin-right: 4px;
}
</style>
