<script setup lang="ts">
import type { FormField, FormLayoutNode } from '@/types/api';

/**
 * 表单运行时布局递归渲染：按规范化 schema 渲染字段控件（Element Plus）与布局容器（分组/分栏/标签页）。
 */
defineOptions({ name: 'RuntimeLayoutNode' });

defineProps<{
  node: FormLayoutNode;
  fields: Record<string, FormField>;
  values: Record<string, unknown>;
}>();

function placeholderOf(field: FormField, fallback: string): string {
  return field.placeholder || fallback;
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
        v-model="(values[node.name] as string)"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        clearable
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-input
        v-else-if="fields[node.name].type === 'textarea'"
        v-model="(values[node.name] as string)"
        type="textarea"
        :rows="3"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-input-number
        v-else-if="fields[node.name].type === 'number'"
        v-model="(values[node.name] as number | undefined)"
        controls-position="right"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'date'"
        v-model="(values[node.name] as string | null)"
        type="date"
        value-format="YYYY-MM-DD"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'datetime'"
        v-model="(values[node.name] as string | null)"
        type="datetime"
        format="YYYY-MM-DD HH:mm:ss"
        value-format="YYYY-MM-DD HH:mm:ss"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-radio-group
        v-else-if="fields[node.name].type === 'radio'"
        v-model="(values[node.name] as string)"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-radio v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-radio>
      </el-radio-group>
      <el-checkbox-group
        v-else-if="fields[node.name].type === 'checkbox'"
        v-model="(values[node.name] as string[])"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-checkbox v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-checkbox>
      </el-checkbox-group>
      <el-select
        v-else-if="fields[node.name].type === 'select'"
        v-model="(values[node.name] as string)"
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
        v-model="(values[node.name] as string[])"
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
        v-model="(values[node.name] as boolean)"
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
