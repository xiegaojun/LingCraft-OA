<script setup lang="ts">
import { computed, inject } from 'vue';

/**
 * 嵌套表格表单族（lcNestedTableForm / lcNestedSubTableForm / lcInfiniteTableForm）配置面板（#62）：
 * 直接编辑当前激活规则的 `props.subFields`（主列）与 `props.nestedSubFields`（嵌套列，仅一层）：
 * 子字段名/显示名/类型（ADR-0008 白名单 10 种）/必填/选项（逗号分隔）。
 */
interface SubFieldRow {
  name: string;
  label: string;
  type: string;
  required?: boolean;
  options?: string[];
}

interface ActiveRule {
  type?: string;
  props?: Record<string, unknown>;
}

interface DesignerVm {
  setupState?: {
    activeRule?: ActiveRule | null;
  };
}

const SUB_FIELD_TYPES = [
  { value: 'input', label: '输入框' },
  { value: 'textarea', label: '多行文本' },
  { value: 'number', label: '数字' },
  { value: 'date', label: '日期' },
  { value: 'datetime', label: '日期时间' },
  { value: 'radio', label: '单选' },
  { value: 'checkbox', label: '多选' },
  { value: 'select', label: '下拉选择' },
  { value: 'multiSelect', label: '下拉多选' },
  { value: 'switch', label: '开关' },
];
const OPTION_TYPES = new Set(['radio', 'checkbox', 'select', 'multiSelect']);

const designer = inject<DesignerVm>('designer', {});
const rule = computed<ActiveRule | null>(() => designer?.setupState?.activeRule ?? null);
const visible = computed(() => {
  const type = rule.value?.type;
  return type === 'lcNestedTableForm' || type === 'lcNestedSubTableForm' || type === 'lcInfiniteTableForm';
});
const hasNested = computed(() => rule.value?.type !== 'lcInfiniteTableForm');

function ensureProps(): Record<string, unknown> {
  if (!rule.value) return {};
  if (!rule.value.props) rule.value.props = {};
  return rule.value.props;
}

function rowsOf(key: 'subFields' | 'nestedSubFields'): SubFieldRow[] {
  const raw = rule.value?.props?.[key];
  return Array.isArray(raw) ? (raw as SubFieldRow[]) : [];
}

function updateRows(key: 'subFields' | 'nestedSubFields', rows: SubFieldRow[]): void {
  ensureProps()[key] = rows;
}

function addRow(key: 'subFields' | 'nestedSubFields'): void {
  const rows = rowsOf(key).map((row) => ({ ...row }));
  rows.push({
    name: `${key === 'subFields' ? 'col' : 'nested'}_${rows.length + 1}`,
    label: '列',
    type: 'input',
    required: false,
  });
  updateRows(key, rows);
}

function removeRow(key: 'subFields' | 'nestedSubFields', index: number): void {
  const rows = rowsOf(key).map((row) => ({ ...row }));
  rows.splice(index, 1);
  updateRows(key, rows);
}

function updateOptions(key: 'subFields' | 'nestedSubFields', index: number, text: string): void {
  patchRow(key, index, {
    options: text
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  });
}

function patchRow(key: 'subFields' | 'nestedSubFields', index: number, patch: Partial<SubFieldRow>): void {
  const rows = rowsOf(key).map((row) => ({ ...row }));
  if (!rows[index]) return;
  rows[index] = { ...rows[index], ...patch };
  if (patch.type && OPTION_TYPES.has(patch.type)) {
    const options = rows[index].options && rows[index].options!.length > 0 ? rows[index].options : ['选项1', '选项2'];
    rows[index].options = options;
  }
  if (patch.type && !OPTION_TYPES.has(patch.type)) {
    delete rows[index].options;
  }
  updateRows(key, rows);
}
</script>

<template>
  <div v-if="visible" class="lc-subfields-config" data-testid="lc-subfields-config">
    <div class="lc-subfields-config-title">主列配置</div>
    <div
      v-for="(row, index) in rowsOf('subFields')"
      :key="`main-${index}`"
      class="lc-subfields-config-row"
      :data-testid="`lc-subfields-main-row-${index}`"
    >
      <el-input
        :model-value="row.label"
        size="small"
        placeholder="列名"
        data-testid="lc-subfield-label"
        @update:model-value="patchRow('subFields', index, { label: $event })"
      />
      <el-input
        :model-value="row.name"
        size="small"
        placeholder="列 ID"
        data-testid="lc-subfield-name"
        @update:model-value="patchRow('subFields', index, { name: $event })"
      />
      <el-select
        :model-value="row.type"
        size="small"
        class="lc-subfields-config-type"
        data-testid="lc-subfield-type"
        @change="patchRow('subFields', index, { type: String($event) })"
      >
        <el-option v-for="option in SUB_FIELD_TYPES" :key="option.value" :label="option.label" :value="option.value" />
      </el-select>
      <el-switch
        :model-value="row.required === true"
        size="small"
        data-testid="lc-subfield-required"
        @update:model-value="patchRow('subFields', index, { required: Boolean($event) })"
      />
      <el-button link type="danger" size="small" @click="removeRow('subFields', index)">删除</el-button>
      <el-input
        v-if="row.options && row.options.length > 0"
        :model-value="row.options.join(',')"
        size="small"
        class="lc-subfields-config-options"
        placeholder="选项（英文逗号分隔）"
        data-testid="lc-subfield-options"
        @update:model-value="updateOptions('subFields', index, String($event))"
      />
    </div>
    <el-button size="small" data-testid="lc-subfields-main-add" @click="addRow('subFields')">添加主列</el-button>

    <template v-if="hasNested">
      <div class="lc-subfields-config-title lc-subfields-config-subtitle">嵌套列配置</div>
      <div
        v-for="(row, index) in rowsOf('nestedSubFields')"
        :key="`nested-${index}`"
        class="lc-subfields-config-row"
        :data-testid="`lc-subfields-nested-row-${index}`"
      >
        <el-input
          :model-value="row.label"
          size="small"
          placeholder="列名"
          data-testid="lc-subfield-label"
          @update:model-value="patchRow('nestedSubFields', index, { label: $event })"
        />
        <el-input
          :model-value="row.name"
          size="small"
          placeholder="列 ID"
          data-testid="lc-subfield-name"
          @update:model-value="patchRow('nestedSubFields', index, { name: $event })"
        />
        <el-select
          :model-value="row.type"
          size="small"
          class="lc-subfields-config-type"
          data-testid="lc-subfield-type"
          @change="patchRow('nestedSubFields', index, { type: String($event) })"
        >
          <el-option
            v-for="option in SUB_FIELD_TYPES"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
        <el-switch
          :model-value="row.required === true"
          size="small"
          data-testid="lc-subfield-required"
          @update:model-value="patchRow('nestedSubFields', index, { required: Boolean($event) })"
        />
        <el-button link type="danger" size="small" @click="removeRow('nestedSubFields', index)">删除</el-button>
        <el-input
          v-if="row.options && row.options.length > 0"
          :model-value="row.options.join(',')"
          size="small"
          class="lc-subfields-config-options"
          placeholder="选项（英文逗号分隔）"
          data-testid="lc-subfield-options"
          @update:model-value="updateOptions('nestedSubFields', index, String($event))"
        />
      </div>
      <el-button size="small" data-testid="lc-subfields-nested-add" @click="addRow('nestedSubFields')">
        添加嵌套列
      </el-button>
    </template>
    <p class="lc-subfields-config-hint">
      子字段支持标量/选项类 10 种类型；嵌套列仅一层（ADR-0008）。保存由服务端从 props 派生 subFields/nestedSubFields。
    </p>
  </div>
</template>

<style scoped>
.lc-subfields-config {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--lc-border);
}

.lc-subfields-config-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.lc-subfields-config-subtitle {
  margin-top: 12px;
}

.lc-subfields-config-row {
  display: grid;
  grid-template-columns: 1fr 1fr 110px auto auto;
  gap: 6px;
  align-items: center;
  margin-bottom: 6px;
}

.lc-subfields-config-type {
  width: 110px;
}

.lc-subfields-config-options {
  grid-column: 1 / -1;
}

.lc-subfields-config-hint {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}
</style>
