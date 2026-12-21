<script setup lang="ts">
import { computed, ref } from 'vue';
import DeptPickerDialog from '@/components/pickers/DeptPickerDialog.vue';
import RolePickerDialog from '@/components/pickers/RolePickerDialog.vue';
import UserPickerDialog from '@/components/pickers/UserPickerDialog.vue';
import type { DeptTreeNode, FormField, FormUserOption, FormUserTreeNode, RoleOption } from '@/types/api';
import { cityOptions } from './china-area';
import RuntimeDataSelect from './RuntimeDataSelect.vue';
import RuntimeDataTable from './RuntimeDataTable.vue';
import RuntimeVxeTable from './RuntimeVxeTable.vue';
import TdtMapPicker from './TdtMapPicker.vue';
import type { TdtPoint } from './tianditu';
import { useFormRuntimeContext } from './runtime-context';

/**
 * LingCraft 业务/高级字段运行时控件（#59）：由 @form-create/element-ui 自定义组件适配器渲染，
 * 按规则列名从运行时上下文取派生字段元数据与候选数据，保持与旧运行时等价的值语义/回显/带出/联动/禁用。
 */
defineOptions({ name: 'RuntimeFieldControl' });

const props = defineProps<{
  type: string;
  fieldName: string;
  modelValue?: unknown;
  disabled?: boolean;
  testid?: string;
  ruleProps?: Record<string, unknown>;
  clickHandler?: (event: MouseEvent) => void;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: unknown): void;
}>();

const ctx = useFormRuntimeContext();

interface PickOption {
  id: number;
  label: string;
}

const field = computed<FormField | undefined>(() => ctx.fields.value[props.fieldName]);
const isDisabled = computed(() => props.disabled === true || ctx.state.readOnly === true);
const testid = computed(() => props.testid || `runtime-field-${props.fieldName}`);

function emitValue(value: unknown): void {
  emit('update:modelValue', value);
}

function placeholderOf(target: FormField | undefined, fallback: string): string {
  return target?.placeholder || fallback;
}

function currentId(): number | null {
  const value = props.modelValue;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/** 已选值不在候选项中（如用户被停用/记录被删除）时追加回显项：优先显示服务端解析的名称，否则显示兜底文本 */
function withFallback(base: PickOption[], name: string, fallbackPrefix: string): PickOption[] {
  const value = currentId();
  if (value === null || base.some((option) => option.id === value)) {
    return base;
  }
  const display = ctx.displays[name];
  return [...base, { id: value, label: display ? display : `${fallbackPrefix} #${value}` }];
}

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

function userTree(): FormUserTreeNode[] {
  const value = currentId();
  if (value === null || containsUser(ctx.options.userTree, value)) {
    return ctx.options.userTree;
  }
  const display = ctx.displays[props.fieldName];
  return [
    ...ctx.options.userTree,
    { key: `u-fallback-${value}`, value, name: display ? display : `用户 #${value}`, isUser: true },
  ];
}

function relationOptions(): PickOption[] {
  return withFallback(
    (ctx.options.relations[props.fieldName] ?? []).map((record) => ({ id: record.id, label: record.title })),
    props.fieldName,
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

function deptTree(): DeptTreeNode[] {
  const value = currentId();
  if (value === null || containsDept(ctx.options.depts, value)) {
    return ctx.options.depts;
  }
  const display = ctx.displays[props.fieldName];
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
  return [...ctx.options.depts, fallback];
}

function mentionPrefix(): string {
  const prefix = props.ruleProps?.prefix;
  return typeof prefix === 'string' && prefix.length === 1 ? prefix : '@';
}

function mentionPlaceholder(): string {
  return placeholderOf(field.value, `请输入${field.value?.label ?? ''}，输入 @ 可提及其他人员`);
}

function dataSelectValue(): string | string[] | undefined {
  const value = props.modelValue;
  if (Array.isArray(value)) return value.map((item) => String(item));
  return typeof value === 'string' ? value : undefined;
}

function updateDataSelect(value: string | string[] | null): void {
  if (value === null) {
    emitValue(field.value?.multiple ? [] : undefined);
  } else {
    emitValue(value);
  }
}

function tableSelected(): Array<string | number> {
  return Array.isArray(props.modelValue) ? (props.modelValue as Array<string | number>) : [];
}

function updateTableSelection(value: Array<string | number>): void {
  emitValue(value);
}

function tdtPoint(): TdtPoint | null {
  const value = props.modelValue;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.lng !== 'number' || typeof record.lat !== 'number') {
    return null;
  }
  const point: TdtPoint = { lng: record.lng, lat: record.lat };
  if (typeof record.address === 'string' && record.address !== '') {
    point.address = record.address;
  }
  return point;
}

// ---------- 弹窗选择器（userPicker / deptPicker / rolePicker） ----------
const pickerVisible = ref(false);

function openPicker(): void {
  if (isDisabled.value) return;
  if (!['lcUserPicker', 'lcDeptPicker', 'lcRolePicker'].includes(props.type)) return;
  pickerVisible.value = true;
}

function pickerMultiple(target: FormField): boolean {
  return target.type === 'rolePicker' || target.multiple === true;
}

function pickerSelectedIds(target: FormField): number[] {
  const value = props.modelValue;
  if (pickerMultiple(target)) {
    return Array.isArray(value) ? value.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0) : [];
  }
  return typeof value === 'number' && value > 0 ? [value] : [];
}

function findDeptNameById(nodes: DeptTreeNode[], id: number): string | null {
  for (const node of nodes) {
    if (node.id === id) return node.name;
    const found = findDeptNameById(node.children ?? [], id);
    if (found) return found;
  }
  return null;
}

function pickerOptionName(target: FormField, id: number): string {
  if (target.type === 'userPicker') {
    return ctx.options.users.find((user) => user.id === id)?.name ?? `用户 #${id}`;
  }
  if (target.type === 'deptPicker') {
    return findDeptNameById(ctx.options.depts, id) ?? `部门 #${id}`;
  }
  return ctx.options.roles.find((role) => role.id === id)?.name ?? `角色 #${id}`;
}

function findByDept(nodes: DeptTreeNode[], id: number): DeptTreeNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findByDept(node.children ?? [], id);
    if (found) return found;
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
        node.parentId === null || node.parentId === undefined ? null : findByDept(ctx.options.depts, node.parentId);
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
  if (source === 'name') return role.name ?? '';
  if (source === 'remark') return role.remark ?? '';
  return '';
}

function carryValueOf(sourceField: FormField, id: number, source: string): string {
  if (sourceField.type === 'userPicker') {
    const user = ctx.options.users.find((item) => item.id === id);
    return user ? userCarryValue(user, source) : '';
  }
  if (sourceField.type === 'deptPicker') {
    const node = findByDept(ctx.options.depts, id);
    return node ? deptCarryValue(node, source) : '';
  }
  const role = ctx.options.roles.find((item) => item.id === id);
  return role ? roleCarryValue(role, source) : '';
}

function coerceCarryValue(targetField: FormField, text: string): unknown {
  if (targetField.type === 'checkbox' || targetField.type === 'multiSelect') {
    return text === '' ? [] : text.split(',').filter((item) => item !== '');
  }
  if (targetField.type === 'number') {
    return text === '' ? undefined : Number(text);
  }
  if (targetField.type === 'switch') {
    return text === 'true' || text === '1';
  }
  return text;
}

function applyCarryOver(sourceField: FormField, ids: number[]): void {
  const mappings = sourceField.carryOver;
  if (!mappings || mappings.length === 0) return;
  for (const mapping of mappings) {
    const targetField = ctx.fields.value[mapping.target];
    if (!targetField) continue;
    const text = ids
      .map((id) => carryValueOf(sourceField, id, mapping.source))
      .filter((value) => value !== '')
      .join(',');
    ctx.setValue(mapping.target, coerceCarryValue(targetField, text));
  }
}

function handlePickerConfirm(ids: number[]): void {
  const target = field.value;
  if (!target) return;
  if (pickerMultiple(target)) {
    const next = [...ids];
    emitValue(next);
    ctx.setDisplay(target.name, ids.length > 0 ? ids.map((id) => pickerOptionName(target, id)).join('、') : null);
    applyCarryOver(target, ids);
  } else {
    const id = ids[0];
    if (typeof id === 'number' && id > 0) {
      emitValue(id);
      ctx.setDisplay(target.name, pickerOptionName(target, id));
      applyCarryOver(target, [id]);
    } else {
      emitValue(undefined);
      ctx.setDisplay(target.name, null);
      applyCarryOver(target, []);
    }
  }
}

function pickerText(target: FormField): string {
  const display = ctx.displays[target.name];
  return typeof display === 'string' && display !== '' ? display : '';
}

const rolePickerOptions = computed(() => ctx.options.roles.map((role) => ({ id: role.id, name: role.name })));
const numberModelValue = computed(() => (typeof props.modelValue === 'number' ? props.modelValue : undefined));
const stringModelValue = computed(() => (typeof props.modelValue === 'string' ? props.modelValue : undefined));
const stringArrayModelValue = computed<string[] | undefined>(() =>
  Array.isArray(props.modelValue) ? props.modelValue.map((item) => String(item)) : undefined,
);
</script>

<template>
  <div v-if="field" class="lc-runtime-field" :class="`lc-runtime-field--${type}`" @click="clickHandler?.($event)">
    <el-tree-select
      v-if="type === 'lcUserSelect'"
      :model-value="numberModelValue"
      :data="userTree()"
      node-key="key"
      :props="USER_TREE_PROPS"
      check-strictly
      default-expand-all
      :render-after-expand="false"
      filterable
      clearable
      :disabled="isDisabled"
      :placeholder="placeholderOf(field, `请选择${field.label}`)"
      :data-testid="testid"
      @update:model-value="emitValue"
    />
    <el-tree-select
      v-else-if="type === 'lcDeptSelect'"
      :model-value="numberModelValue"
      :data="deptTree()"
      node-key="id"
      :props="{ label: 'name', children: 'children' }"
      check-strictly
      default-expand-all
      :render-after-expand="false"
      filterable
      clearable
      :disabled="isDisabled"
      :placeholder="placeholderOf(field, `请选择${field.label}`)"
      :data-testid="testid"
      @update:model-value="emitValue"
    />
    <el-select
      v-else-if="type === 'lcRelation'"
      :model-value="numberModelValue"
      filterable
      clearable
      :disabled="isDisabled"
      :placeholder="placeholderOf(field, `请选择${field.label}`)"
      :data-testid="testid"
      @update:model-value="emitValue"
    >
      <el-option v-for="option in relationOptions()" :key="option.id" :label="option.label" :value="option.id" />
    </el-select>
    <div
      v-else-if="type === 'lcUserPicker' || type === 'lcDeptPicker' || type === 'lcRolePicker'"
      class="runtime-picker-trigger"
      :class="{ 'is-empty': !pickerText(field), 'is-disabled': isDisabled }"
      :data-testid="testid"
      @click="openPicker"
    >
      <span class="runtime-picker-text">{{ pickerText(field) || placeholderOf(field, `请选择${field.label}`) }}</span>
    </div>
    <el-mention
      v-else-if="type === 'lcMention'"
      :model-value="stringModelValue"
      :options="field.options"
      :prefix="mentionPrefix()"
      :disabled="isDisabled"
      :placeholder="mentionPlaceholder()"
      :data-testid="testid"
      @update:model-value="emitValue"
    />
    <el-segmented
      v-else-if="type === 'lcSegmented'"
      :model-value="stringModelValue"
      :options="field.options"
      :disabled="isDisabled"
      :data-testid="testid"
      @update:model-value="emitValue"
    />
    <el-input
      v-else-if="type === 'lcSerial'"
      :model-value="typeof modelValue === 'string' ? modelValue : ''"
      disabled
      :placeholder="placeholderOf(field, '保存后自动生成')"
      :data-testid="testid"
    />
    <el-input
      v-else-if="type === 'lcId'"
      :model-value="typeof modelValue === 'string' ? modelValue : ''"
      readonly
      disabled
      :placeholder="placeholderOf(field, '新增时自动生成编号')"
      :data-testid="testid"
    />
    <div v-else-if="type === 'lcCity'" class="runtime-control-wrap" :data-testid="testid">
      <el-cascader
        :model-value="stringArrayModelValue"
        :options="cityOptions()"
        clearable
        filterable
        :disabled="isDisabled"
        :placeholder="placeholderOf(field, `请选择${field.label}`)"
        @update:model-value="emitValue"
      />
    </div>
    <TdtMapPicker
      v-else-if="type === 'lcTdtMap'"
      :model-value="tdtPoint()"
      :disabled="isDisabled"
      :testid="testid"
      @update:model-value="emitValue"
    />
    <RuntimeDataSelect
      v-else-if="type === 'lcDataSelect'"
      :field="field"
      :model-value="dataSelectValue() ?? null"
      :disabled="isDisabled"
      :testid="testid"
      @update:model-value="updateDataSelect"
    />
    <div v-else-if="type === 'lcDataTable'" class="runtime-control-wrap" :data-testid="testid">
      <RuntimeDataTable
        :field="field"
        :model-value="tableSelected()"
        :disabled="isDisabled"
        :testid="`runtime-table-${field.name}`"
        @update:model-value="updateTableSelection"
      />
    </div>
    <div v-else-if="type === 'lcVxeDataTable'" class="runtime-control-wrap" :data-testid="testid">
      <RuntimeVxeTable
        :field="field"
        :model-value="tableSelected()"
        :disabled="isDisabled"
        :testid="`runtime-vxetable-${field.name}`"
        @update:model-value="updateTableSelection"
      />
    </div>

    <UserPickerDialog
      v-if="field.type === 'userPicker'"
      v-model="pickerVisible"
      :title="`选择${field.label}`"
      :options="ctx.options.users"
      :selected-ids="pickerSelectedIds(field)"
      :multiple="pickerMultiple(field)"
      testid="runtime-user-picker"
      @confirm="handlePickerConfirm"
    />
    <DeptPickerDialog
      v-if="field.type === 'deptPicker'"
      v-model="pickerVisible"
      :title="`选择${field.label}`"
      :tree="ctx.options.depts"
      :selected-ids="pickerSelectedIds(field)"
      :multiple="pickerMultiple(field)"
      testid="runtime-dept-picker"
      @confirm="handlePickerConfirm"
    />
    <RolePickerDialog
      v-if="field.type === 'rolePicker'"
      v-model="pickerVisible"
      :title="`选择${field.label}`"
      :options="rolePickerOptions"
      :selected-ids="pickerSelectedIds(field)"
      testid="runtime-role-picker"
      @confirm="handlePickerConfirm"
    />
  </div>
</template>

<style scoped>
.lc-runtime-field {
  width: 100%;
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

.runtime-picker-trigger.is-disabled {
  cursor: not-allowed;
  opacity: 0.75;
}

.runtime-control-wrap {
  width: 100%;
}

.runtime-control-wrap > :deep(.el-cascader) {
  width: 100%;
}
</style>
