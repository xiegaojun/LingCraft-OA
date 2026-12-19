<script setup lang="ts">
import type { DeptTreeNode, FormField, FormLayoutNode, FormUserTreeNode } from '@/types/api';
import type { RuntimeFieldOptions } from './runtime-options';

/**
 * 表单运行时布局递归渲染：按规范化 schema 渲染字段控件（Element Plus）与布局容器（分组/分栏/标签页）。
 * 业务组件：用户选择（按部门分组的树形选择，部门分组节点不可选、仅用户叶子可选）、部门选择（部门树选择）、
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
}>();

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
</script>

<template>
  <template v-if="node.type === 'field'">
    <el-form-item
      v-if="fields[node.name]"
      :label="fields[node.name].label"
      :prop="node.name"
      :data-testid="`runtime-item-${node.name}`"
    >
      <el-input
        v-if="fields[node.name].type === 'input'"
        v-model="values[node.name] as string"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        clearable
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-input
        v-else-if="fields[node.name].type === 'textarea'"
        v-model="values[node.name] as string"
        type="textarea"
        :rows="3"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-input-number
        v-else-if="fields[node.name].type === 'number'"
        v-model="values[node.name] as number | undefined"
        controls-position="right"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'date'"
        v-model="values[node.name] as string | null"
        type="date"
        value-format="YYYY-MM-DD"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'datetime'"
        v-model="values[node.name] as string | null"
        type="datetime"
        format="YYYY-MM-DD HH:mm:ss"
        value-format="YYYY-MM-DD HH:mm:ss"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-radio-group
        v-else-if="fields[node.name].type === 'radio'"
        v-model="values[node.name] as string"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-radio v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-radio>
      </el-radio-group>
      <el-checkbox-group
        v-else-if="fields[node.name].type === 'checkbox'"
        v-model="values[node.name] as string[]"
        :data-testid="`runtime-field-${node.name}`"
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
      />
      <el-select
        v-else-if="fields[node.name].type === 'relation'"
        v-model="values[node.name] as number | undefined"
        filterable
        clearable
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-option
          v-for="option in relationOptions(node.name)"
          :key="option.id"
          :label="option.label"
          :value="option.id"
        />
      </el-select>
      <el-input
        v-else-if="fields[node.name].type === 'serial'"
        :model-value="serialText(node.name)"
        disabled
        :placeholder="placeholderOf(fields[node.name], '保存后自动生成')"
        :data-testid="`runtime-field-${node.name}`"
      />
    </el-form-item>
  </template>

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
      />
    </el-tab-pane>
  </el-tabs>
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
</style>
